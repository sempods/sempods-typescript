// @vitest-environment jsdom
/**
 * The foreground refresh recipe (#447): a load reads again on return to the
 * tab, on a back/forward-cache restore and periodically while visible,
 * through the loader's own reload, and never asks a refusal again.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import { useSyncExternalStore } from 'react';
import { SdkError } from '@sempods/client-sdk';
import {
  refreshable,
  useForegroundRefresh,
} from '../../../../examples/todo/recipes/foreground-refresh.js';
import { createViewLoader, type LoadState } from '../authoring/load.js';
import type { BoundPod } from '../runtime/view.js';
import { deferred } from '../runtime/fixture.test.js';

let visibility: DocumentVisibilityState = 'visible';
beforeEach(() => {
  vi.useFakeTimers();
  visibility = 'visible';
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => visibility,
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});
const show = (state: DocumentVisibilityState) =>
  act(() => {
    visibility = state;
    document.dispatchEvent(new Event('visibilitychange'));
  });
const restore = (persisted = true) =>
  act(() => {
    window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted }));
  });

const ready: LoadState<string> = { kind: 'ready', data: 'rows' };
/** A load whose reload the test settles. */
function load(state: LoadState<string> = ready) {
  const pending: (() => void)[] = [];
  const reload = vi.fn(
    () => new Promise<void>((resolve) => void pending.push(resolve)),
  );
  return {
    state,
    reload,
    settle: () => act(async () => pending.splice(0).forEach((r) => r())),
  };
}
function Refresh({
  load,
  interval,
}: {
  readonly load: { state: LoadState<string>; reload(): Promise<unknown> };
  readonly interval?: number;
}) {
  useForegroundRefresh(load, interval === undefined ? {} : { interval });
  return null;
}

it('reads again on return to the tab, not when it hides', async () => {
  const l = load();
  render(<Refresh load={l} />);
  show('hidden');
  expect(l.reload).not.toHaveBeenCalled();
  show('visible');
  expect(l.reload).toHaveBeenCalledTimes(1);
});

it('reads again when the page is restored from the back/forward cache', () => {
  const l = load();
  render(<Refresh load={l} />);
  restore(false);
  expect(l.reload).not.toHaveBeenCalled();
  restore();
  expect(l.reload).toHaveBeenCalledTimes(1);
});

it('overlapping returns read once, and a later return reads again', async () => {
  const l = load();
  render(<Refresh load={l} />);
  restore();
  show('visible');
  restore();
  expect(l.reload).toHaveBeenCalledTimes(1);
  await l.settle();
  show('visible');
  expect(l.reload).toHaveBeenCalledTimes(2);
});

it('refreshes periodically only while the page is visible', async () => {
  const l = load();
  render(<Refresh load={l} interval={60_000} />);
  await act(() => vi.advanceTimersByTimeAsync(60_000));
  expect(l.reload).toHaveBeenCalledTimes(1);
  await l.settle();
  show('hidden');
  await act(() => vi.advanceTimersByTimeAsync(10 * 60_000));
  expect(l.reload).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0);
  // Back: one read at once, then the interval starts again from there.
  show('visible');
  expect(l.reload).toHaveBeenCalledTimes(2);
  await l.settle();
  await act(() => vi.advanceTimersByTimeAsync(59_999));
  expect(l.reload).toHaveBeenCalledTimes(2);
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(l.reload).toHaveBeenCalledTimes(3);
});

it('never asks a refusal again; a transient failure is asked again', () => {
  const refused = load({
    kind: 'failed',
    error: { kind: 'refused', status: 403 },
  });
  const { unmount } = render(<Refresh load={refused} interval={1000} />);
  show('visible');
  restore();
  act(() => void vi.advanceTimersByTime(10_000));
  expect(refused.reload).not.toHaveBeenCalled();
  unmount();
  const transient = load({
    kind: 'failed',
    error: new SdkError({ code: 'http', status: 503 }, 'test'),
  });
  render(<Refresh load={transient} />);
  show('visible');
  expect(transient.reload).toHaveBeenCalledTimes(1);
});

it('refreshes only ready loads and transient failures', () => {
  const states: [LoadState<unknown>, boolean][] = [
    [{ kind: 'ready', data: 1 }, true],
    [{ kind: 'loading' }, false],
    [{ kind: 'loading', previous: 1 }, false],
    [{ kind: 'cancelled' }, false],
    [{ kind: 'unavailable' }, false],
    [{ kind: 'failed', error: { kind: 'refused', status: 401 } }, false],
    [
      {
        kind: 'failed',
        error: new SdkError({ code: 'http', status: 501 }, 'x'),
      },
      false,
    ],
    [
      {
        kind: 'failed',
        error: new SdkError({ code: 'transport', problem: 'network' }, 'x'),
      },
      true,
    ],
  ];
  for (const [state, expected] of states)
    expect(refreshable(state)).toBe(expected);
});

it('registers again for a new reload and removes everything on unmount', () => {
  const first = load();
  const second = load();
  const { rerender, unmount } = render(
    <Refresh load={first} interval={1000} />,
  );
  rerender(<Refresh load={second} interval={1000} />);
  show('visible');
  expect(first.reload).not.toHaveBeenCalled();
  expect(second.reload).toHaveBeenCalledTimes(1);
  unmount();
  expect(vi.getTimerCount()).toBe(0);
  show('visible');
  restore();
  expect(second.reload).toHaveBeenCalledTimes(1);
});

it('keeps retained data on screen while a real loader refreshes, and reads once per return', async () => {
  const access = { current: true, read: true, revision: 1 };
  const pod = {
    getSnapshot: () => access,
    subscribe: () => () => {},
  } as unknown as BoundPod;
  const answers: ReturnType<typeof deferred<{ kind: 'ok'; body: string }>>[] =
    [];
  const read = vi.fn(() => {
    const answer = deferred<{ kind: 'ok'; body: string }>();
    answers.push(answer);
    return answer.promise;
  });
  const loader = createViewLoader(pod, read, { retain: true });
  const seen: LoadState<string>[] = [];
  function Feed() {
    const state = useSyncExternalStore(loader.subscribe, loader.getSnapshot);
    seen.push(state);
    useForegroundRefresh({ state, reload: loader.reload });
    return null;
  }
  render(<Feed />);
  const first = act(() => loader.reload());
  answers[0]!.resolve({ kind: 'ok', body: 'one' });
  await first;
  restore();
  show('visible');
  expect(read).toHaveBeenCalledTimes(2);
  expect(seen.at(-1)).toEqual({ kind: 'loading', previous: 'one' });
  await act(async () => answers[1]!.resolve({ kind: 'ok', body: 'two' }));
  expect(seen.at(-1)).toEqual({ kind: 'ready', data: 'two' });
  loader.dispose();
});

it('uses the current state: a load that turned into a refusal is not asked again', () => {
  const l = load();
  const { rerender } = render(<Refresh load={l} />);
  rerender(
    <Refresh
      load={{
        ...l,
        state: { kind: 'failed', error: { kind: 'refused', status: 403 } },
      }}
    />,
  );
  show('visible');
  restore();
  expect(l.reload).not.toHaveBeenCalled();
});

it('mounted hidden, it starts no timer and a restore into a hidden tab reads nothing', () => {
  visibility = 'hidden';
  const l = load();
  render(<Refresh load={l} interval={1000} />);
  expect(vi.getTimerCount()).toBe(0);
  restore();
  act(() => void vi.advanceTimersByTime(10_000));
  expect(l.reload).not.toHaveBeenCalled();
});

it('a restore restarts the interval from the return', async () => {
  const l = load();
  render(<Refresh load={l} interval={60_000} />);
  await act(() => vi.advanceTimersByTimeAsync(30_000));
  restore();
  expect(l.reload).toHaveBeenCalledTimes(1);
  await l.settle();
  await act(() => vi.advanceTimersByTimeAsync(59_999));
  expect(l.reload).toHaveBeenCalledTimes(1);
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(l.reload).toHaveBeenCalledTimes(2);
});

it('frequent renders with a new callback neither restart the interval nor read twice', async () => {
  const l = load();
  const { rerender } = render(<Refresh load={l} interval={60_000} />);
  for (let i = 0; i < 6; i++) {
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    // An unstable reload, as `{ state, reload: () => feed.reload() }`.
    rerender(
      <Refresh
        load={{ state: l.state, reload: () => l.reload() }}
        interval={60_000}
      />,
    );
  }
  expect(l.reload).toHaveBeenCalledTimes(1);
});
