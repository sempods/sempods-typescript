/**
 * Transient failures and changed grants (#436): `retry` repeats a transient
 * failure a bounded number of times; a failed Pod load reads again once when
 * the grants change. Nothing repeats a refusal under the same grants.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SdkError } from '@sempods/client-sdk';
import { createViewLoader, type LoadState } from './load.js';
import type { BoundPod, BoundView } from '../runtime/view.js';
import { deferred } from '../runtime/fixture.test.js';

beforeEach(() => {
  vi.useFakeTimers();
  // The backoff's jitter at its middle: exactly 1, 4 and 16 seconds.
  vi.spyOn(Math, 'random').mockReturnValue(0.5);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** A handle with controllable access facts; the loader reads nothing else. */
function handle(kind: 'context' | 'pod') {
  let access = { current: true, read: true, write: true, revision: 1 };
  const listeners = new Set<() => void>();
  const target = {
    ...(kind === 'context' ? { contextIri: 'urn:context' } : {}),
    getSnapshot: () => access,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return {
    view: target as unknown as BoundView & BoundPod,
    change(next: Partial<typeof access>) {
      access = { ...access, ...next };
      listeners.forEach((listener) => listener());
    },
  };
}
type Answer = { kind: 'ok'; body: string } | { kind: 'refused'; status: 403 };
/** Each read waits for its answer: a result, or a thrown failure. */
function reads() {
  const answers: ReturnType<typeof deferred<Answer>>[] = [];
  const signals: AbortSignal[] = [];
  const read = vi.fn((_view: unknown, signal: AbortSignal) => {
    signals.push(signal);
    const answer = deferred<Answer>();
    answers.push(answer);
    return answer.promise;
  });
  return { read, answers, signals };
}
const status = (code: number) =>
  new SdkError({ code: 'http', status: code }, 'test');
const offline = () =>
  new SdkError({ code: 'transport', problem: 'network' }, 'test');
const kinds = (seen: LoadState<unknown>[]) => seen.map((s) => s.kind);
function states<T>(loader: {
  getSnapshot(): LoadState<T>;
  subscribe(l: () => void): () => void;
}) {
  const seen: LoadState<T>[] = [];
  loader.subscribe(() => seen.push(loader.getSnapshot()));
  return seen;
}
/** Lets settled promises run their continuations. */
const settle = () => vi.advanceTimersByTimeAsync(0);

it.each(['context', 'pod'] as const)(
  'repeats a transient failure of a %s read after a pause and stays loading meanwhile',
  async (kind) => {
    const { view } = handle(kind);
    const { read, answers, signals } = reads();
    const loader = createViewLoader(view, read, { retry: { transient: 1 } });
    const seen = states(loader);
    const done = loader.reload();
    answers[0]!.reject(status(503));
    await settle();
    expect(loader.getSnapshot()).toEqual({ kind: 'loading' });
    await vi.advanceTimersByTimeAsync(999);
    expect(read).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(read).toHaveBeenCalledTimes(2);
    // The same signal: the repeat follows the loader's priority and lifetime.
    expect(signals[1]).toBe(signals[0]);
    answers[1]!.resolve({ kind: 'ok', body: 'rows' });
    await done;
    expect(loader.getSnapshot()).toEqual({ kind: 'ready', data: 'rows' });
    // No failure was shown in between.
    expect(kinds(seen)).toEqual(['loading', 'ready']);
    loader.dispose();
  },
);

it('shows the last failure once the repeats are spent, waiting 1, 4 and 16 seconds', async () => {
  const { view } = handle('pod');
  const { read, answers } = reads();
  const loader = createViewLoader(view, read, { retry: { transient: 3 } });
  const seen = states(loader);
  const done = loader.reload();
  for (const [index, wait] of [1000, 4000, 16000].entries()) {
    answers[index]!.reject(offline());
    await settle();
    await vi.advanceTimersByTimeAsync(wait - 1);
    expect(read).toHaveBeenCalledTimes(index + 1);
    await vi.advanceTimersByTimeAsync(1);
    expect(read).toHaveBeenCalledTimes(index + 2);
  }
  const last = status(504);
  answers[3]!.reject(last);
  await done;
  expect(loader.getSnapshot()).toEqual({ kind: 'failed', error: last });
  expect(kinds(seen)).toEqual(['loading', 'failed']);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(read).toHaveBeenCalledTimes(4);
  loader.dispose();
});

it('caps the repeats at three and repeats nothing by default', async () => {
  const { view } = handle('pod');
  for (const [retry, calls] of [
    [undefined, 1],
    [{ transient: 0 }, 1],
    [{ transient: 10 }, 4],
    [{ transient: Number.NaN }, 1],
    [{ transient: -2 }, 1],
  ] as const) {
    const { read } = reads();
    read.mockImplementation(() => Promise.reject(status(503)));
    const loader = createViewLoader(view, read, retry ? { retry } : {});
    const done = loader.reload();
    await vi.advanceTimersByTimeAsync(60_000);
    await done;
    expect(loader.getSnapshot().kind).toBe('failed');
    expect(read).toHaveBeenCalledTimes(calls);
    loader.dispose();
  }
});

it('never repeats a refusal or a failure that is not transient', async () => {
  const { view } = handle('pod');
  for (const outcome of [
    { kind: 'refused', status: 403 } as const,
    status(501),
    status(404),
    new SdkError({ code: 'response', problem: 'body' }, 'test'),
    new TypeError('a bug'),
  ]) {
    const { read } = reads();
    read.mockImplementation(() =>
      outcome instanceof Error
        ? Promise.reject(outcome)
        : Promise.resolve(outcome),
    );
    const loader = createViewLoader(view, read, { retry: { transient: 3 } });
    await loader.reload();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(loader.getSnapshot()).toEqual({ kind: 'failed', error: outcome });
    expect(read).toHaveBeenCalledTimes(1);
    loader.dispose();
  }
});

it('keeps retained data while it repeats and after the last failure', async () => {
  const { view } = handle('pod');
  const { read, answers } = reads();
  const loader = createViewLoader(view, read, {
    retain: true,
    retry: { transient: 1 },
  });
  const first = loader.reload();
  answers[0]!.resolve({ kind: 'ok', body: 'rows' });
  await first;
  const second = loader.reload();
  answers[1]!.reject(status(503));
  await settle();
  expect(loader.getSnapshot()).toEqual({ kind: 'loading', previous: 'rows' });
  await vi.advanceTimersByTimeAsync(1000);
  const last = status(503);
  answers[2]!.reject(last);
  await second;
  expect(loader.getSnapshot()).toEqual({
    kind: 'failed',
    error: last,
    previous: 'rows',
  });
  loader.dispose();
});

it('a waiting repeat sends nothing after cancel, dispose or lost read access', async () => {
  for (const stop of ['cancel', 'dispose', 'access'] as const) {
    const { view, change } = handle('pod');
    const { read, answers } = reads();
    const loader = createViewLoader(view, read, { retry: { transient: 1 } });
    void loader.reload();
    answers[0]!.reject(status(503));
    await settle();
    if (stop === 'cancel') loader.cancel();
    else if (stop === 'dispose') loader.dispose();
    else change({ read: false });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(read).toHaveBeenCalledTimes(1);
    if (stop === 'cancel')
      expect(loader.getSnapshot()).toEqual({ kind: 'cancelled' });
    if (stop === 'access')
      expect(loader.getSnapshot()).toEqual({ kind: 'unavailable' });
    loader.dispose();
  }
});

it('reload() during a waiting repeat reads at once with a fresh budget', async () => {
  const { view } = handle('pod');
  const { read, answers } = reads();
  const loader = createViewLoader(view, read, { retry: { transient: 1 } });
  void loader.reload();
  answers[0]!.reject(status(503));
  await settle();
  const again = loader.reload();
  expect(read).toHaveBeenCalledTimes(2);
  answers[1]!.reject(status(503));
  await settle();
  // The new cycle has its own repeat; the old pause sends nothing.
  await vi.advanceTimersByTimeAsync(1000);
  expect(read).toHaveBeenCalledTimes(3);
  answers[2]!.resolve({ kind: 'ok', body: 'rows' });
  await again;
  await vi.advanceTimersByTimeAsync(60_000);
  expect(read).toHaveBeenCalledTimes(3);
  expect(loader.getSnapshot()).toEqual({ kind: 'ready', data: 'rows' });
  loader.dispose();
});

it('changed grants during a waiting repeat read again at once', async () => {
  const { view, change } = handle('pod');
  const { read, answers } = reads();
  const loader = createViewLoader(view, read, { retry: { transient: 1 } });
  void loader.reload();
  answers[0]!.reject(status(503));
  await settle();
  change({ revision: 2 });
  expect(read).toHaveBeenCalledTimes(2);
  answers[1]!.resolve({ kind: 'ok', body: 'new grants' });
  await settle();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(read).toHaveBeenCalledTimes(2);
  expect(loader.getSnapshot()).toEqual({ kind: 'ready', data: 'new grants' });
  loader.dispose();
});

it.each([
  ['a refusal', { kind: 'refused', status: 403 } as const],
  ['a thrown failure', status(500)],
])(
  'a failed Pod load after %s reads again once per grant change (0.10.0)',
  async (_name, outcome) => {
    const { view, change } = handle('pod');
    const { read, answers } = reads();
    const loader = createViewLoader(view, read);
    const answer = (index: number) =>
      outcome instanceof Error
        ? answers[index]!.reject(outcome)
        : answers[index]!.resolve(outcome);
    void loader.reload();
    answer(0);
    await settle();
    expect(loader.getSnapshot()).toEqual({ kind: 'failed', error: outcome });
    // Under the same grants nothing asks again.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(read).toHaveBeenCalledTimes(1);
    change({ revision: 2 });
    expect(read).toHaveBeenCalledTimes(2);
    expect(loader.getSnapshot()).toEqual({ kind: 'loading' });
    // Still failing under the new grants: it stays failed until the next change.
    answer(1);
    await settle();
    expect(loader.getSnapshot()).toEqual({ kind: 'failed', error: outcome });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(read).toHaveBeenCalledTimes(2);
    change({ revision: 3 });
    expect(read).toHaveBeenCalledTimes(3);
    answers[2]!.resolve({ kind: 'ok', body: 'admitted' });
    await settle();
    expect(loader.getSnapshot()).toEqual({ kind: 'ready', data: 'admitted' });
    loader.dispose();
  },
);

it('a failed Context load and a cancelled Pod load wait for reload when the revision changes', async () => {
  const context = handle('context');
  const refused = reads();
  const failed = createViewLoader(context.view, refused.read);
  void failed.reload();
  refused.answers[0]!.resolve({ kind: 'refused', status: 403 });
  await settle();
  context.change({ revision: 2 });
  expect(refused.read).toHaveBeenCalledTimes(1);
  expect(failed.getSnapshot().kind).toBe('failed');
  failed.dispose();

  const pod = handle('pod');
  const stopped = reads();
  const cancelled = createViewLoader(pod.view, stopped.read);
  void cancelled.reload();
  cancelled.cancel();
  pod.change({ revision: 2 });
  expect(stopped.read).toHaveBeenCalledTimes(1);
  expect(cancelled.getSnapshot()).toEqual({ kind: 'cancelled' });
  cancelled.dispose();
});

it('a grant change during a pause spends no recovery retry, also after a recovery', async () => {
  const { view, change } = handle('pod');
  const { read, answers } = reads();
  const loader = createViewLoader(view, read, { retry: { transient: 1 } });
  void loader.reload();
  // A grant change while the first read runs: its one recovery.
  change({ revision: 2 });
  expect(read).toHaveBeenCalledTimes(2);
  answers[1]!.reject(status(503));
  await settle();
  // Pausing before the repeat: nothing in flight, so not a recovery.
  change({ revision: 3 });
  expect(read).toHaveBeenCalledTimes(3);
  expect(loader.getSnapshot()).toEqual({ kind: 'loading' });
  answers[2]!.reject(status(503));
  await settle();
  change({ revision: 4 });
  expect(read).toHaveBeenCalledTimes(4);
  answers[3]!.resolve({ kind: 'ok', body: 'rows' });
  await settle();
  expect(loader.getSnapshot()).toEqual({ kind: 'ready', data: 'rows' });
  loader.dispose();
});

it('leaves no timer behind when a pause ends by cancel or dispose', async () => {
  for (const stop of ['cancel', 'dispose'] as const) {
    const { view } = handle('pod');
    const { read, answers } = reads();
    const loader = createViewLoader(view, read, { retry: { transient: 1 } });
    void loader.reload();
    answers[0]!.reject(status(503));
    await settle();
    expect(vi.getTimerCount()).toBe(1);
    loader[stop]();
    await settle();
    expect(vi.getTimerCount()).toBe(0);
    loader.dispose();
  }
});

it('takes an unbounded or fractional budget as at most three whole repeats', async () => {
  const { view } = handle('pod');
  for (const [transient, calls] of [
    [Number.POSITIVE_INFINITY, 4],
    [1.9, 2],
  ] as const) {
    const { read } = reads();
    read.mockImplementation(() => Promise.reject(status(503)));
    const loader = createViewLoader(view, read, { retry: { transient } });
    const done = loader.reload();
    await vi.advanceTimersByTimeAsync(60_000);
    await done;
    expect(read).toHaveBeenCalledTimes(calls);
    loader.dispose();
  }
});
