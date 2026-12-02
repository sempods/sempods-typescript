// @vitest-environment jsdom
/**
 * Keyed Pod loads (#434): one loader per key; keys that leave are kept and
 * never aborted, and come back with their last state; grants refresh the
 * requested keys and drop the others. Driven by a memory Pod (#435).
 */
import { webcrypto } from 'node:crypto';
import { Activity, StrictMode } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import type { SparqlTerm } from '@sempods/client-sdk';
import type { BoundPod, BrowserRuntime } from '../index.js';
import {
  SempodsProvider,
  usePodLoads,
  type PodLoads,
  type PodLoadsOptions,
} from './index.js';
import { createMemoryPod, type MemoryPod } from '../testing/index.js';
import { deferred, fixture, returnedSession } from '../runtime/fixture.test.js';

const runtimes: BrowserRuntime[] = [];
beforeEach(async () => {
  vi.stubGlobal('crypto', webcrypto);
  vi.stubGlobal(
    'ArrayBuffer',
    (await webcrypto.subtle.digest('SHA-256', new Uint8Array())).constructor,
  );
});
afterEach(() => {
  cleanup();
  runtimes.splice(0).forEach((r) => r.dispose());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const rows = (value: string) =>
  JSON.stringify({
    head: { vars: ['v'] },
    results: { bindings: [{ v: { type: 'literal', value } }] },
  });
const literal = (term: SparqlTerm | undefined) =>
  term?.type === 'literal' ? term.value : undefined;

/**
 * A memory Pod whose answers the test releases per key: `answer(key)`
 * answers the oldest open query of that key, `fail(key, status)` refuses or
 * fails it. Records every query that reached the store, with its signal.
 */
function store(options: { podReadLimit?: { perPod: number } } = {}) {
  const open: {
    key: string;
    signal: AbortSignal;
    settle: (answer: string | Response) => void;
  }[] = [];
  const sent: { key: string; signal: AbortSignal }[] = [];
  const pod = createMemoryPod({
    ...options,
    query: ({ query, signal }) => {
      const key = /# (\S+)$/.exec(query)![1]!;
      sent.push({ key, signal });
      const answer = deferred<string | Response>();
      open.push({ key, signal, settle: answer.resolve });
      return answer.promise;
    },
  });
  const take = (key: string) => {
    const index = open.findIndex((entry) => entry.key === key);
    if (index < 0) throw new Error(`No open query for ${key}`);
    return open.splice(index, 1)[0]!;
  };
  return {
    pod,
    sent,
    keys: () => sent.map((entry) => entry.key),
    async answer(key: string, value = `${key}!`) {
      await act(async () => take(key).settle(rows(value)));
    },
    async fail(key: string, status: number) {
      await act(async () => take(key).settle(new Response(null, { status })));
    },
  };
}

const read = (pod: BoundPod, key: string, signal: AbortSignal) =>
  pod.sparql.select(`SELECT ?v WHERE { ?s ?p ?v } # ${key}`, { signal });

let latest: PodLoads<unknown> | undefined;
function Counts({
  pod,
  keys,
  options,
}: {
  readonly pod: BoundPod | null;
  readonly keys: readonly string[];
  readonly options?: PodLoadsOptions;
}) {
  // An inline callback: the hook uses the latest one and never loops.
  const loads = usePodLoads(
    pod,
    keys,
    (p, key, signal) => read(p, key, signal),
    options,
  );
  latest = loads as PodLoads<unknown>;
  return (
    <ul>
      {[...new Set(keys)].map((key) => {
        const state = loads.state(key);
        const data = loads.data(key);
        return (
          <li key={key} data-testid={key}>
            {data ? literal(data.rows[0]?.['v']) : (state?.kind ?? 'none')}
          </li>
        );
      })}
    </ul>
  );
}
const shown = (key: string) => screen.getByTestId(key).textContent;
const stateOf = (key: string) => latest?.state(key)?.kind ?? 'none';

it('reads each requested key once, each with its own state and failure', async () => {
  const s = store();
  render(<Counts pod={s.pod} keys={['a', 'b', 'a', 'c']} />);
  expect(shown('a')).toBe('loading');
  await waitFor(() => expect(s.keys().sort()).toEqual(['a', 'b', 'c']));
  await s.answer('a');
  await s.fail('b', 403);
  await s.fail('c', 503);
  expect(shown('a')).toBe('a!');
  expect(shown('b')).toBe('failed');
  expect(latest!.state('b')).toEqual({
    kind: 'failed',
    error: { kind: 'refused', status: 403 },
  });
  expect(shown('c')).toBe('failed');
  expect(latest!.state('unknown')).toBeUndefined();
  // Rendering again with an inline callback reads nothing more.
  expect(s.keys()).toHaveLength(3);
});

it('keeps a key that leaves without aborting it, and shows it again at once when it returns', async () => {
  const s = store();
  const { rerender } = render(<Counts pod={s.pod} keys={['a', 'b']} />);
  await waitFor(() => expect(s.keys()).toHaveLength(2));
  await s.answer('a');
  // `b` still runs while it leaves: its query is not aborted.
  rerender(<Counts pod={s.pod} keys={[]} />);
  expect(s.sent.find((e) => e.key === 'b')!.signal.aborted).toBe(false);
  expect(stateOf('a')).toBe('ready');
  expect(stateOf('b')).toBe('loading');
  await s.answer('b');
  expect(stateOf('b')).toBe('ready');
  rerender(<Counts pod={s.pod} keys={['b', 'a']} />);
  expect(shown('a')).toBe('a!');
  expect(shown('b')).toBe('b!');
  expect(s.keys()).toEqual(['a', 'b']);
});

it('lowers the priority of a key that leaves in place, under podReadLimit', async () => {
  const s = store({ podReadLimit: { perPod: 1 } });
  const { rerender } = render(
    <Counts
      pod={s.pod}
      keys={['busy', 'x', 'y']}
      options={{ priority: 'current' }}
    />,
  );
  await waitFor(() => expect(s.keys()).toEqual(['busy']));
  // `x` leaves while it waits: `y`, still current, goes first; `x` is sent
  // later, once, without a restart.
  rerender(
    <Counts
      pod={s.pod}
      keys={['busy', 'y']}
      options={{ priority: 'current' }}
    />,
  );
  await s.answer('busy');
  await waitFor(() => expect(s.keys()).toEqual(['busy', 'y']));
  await s.answer('y');
  await waitFor(() => expect(s.keys()).toEqual(['busy', 'y', 'x']));
  await s.answer('x');
  expect(stateOf('x')).toBe('ready');
});

it('drops the oldest settled keys beyond keep, never a running one', async () => {
  const s = store();
  const { rerender } = render(
    <Counts pod={s.pod} keys={['a', 'b', 'c']} options={{ keep: 1 }} />,
  );
  await waitFor(() => expect(s.keys()).toHaveLength(3));
  await s.answer('a');
  await s.answer('b');
  // `c` still runs; `a` was requested before `b`, so `a` goes.
  rerender(<Counts pod={s.pod} keys={['b']} options={{ keep: 1 }} />);
  rerender(<Counts pod={s.pod} keys={[]} options={{ keep: 1 }} />);
  expect(stateOf('a')).toBe('none');
  expect(stateOf('c')).toBe('loading');
  expect(s.sent.find((e) => e.key === 'c')!.signal.aborted).toBe(false);
  // Once `c` settles, one settled key stays: `b`, requested after `c`.
  await s.answer('c');
  expect(stateOf('c')).toBe('none');
  expect(stateOf('b')).toBe('ready');
  // A dropped key that returns reads again.
  rerender(<Counts pod={s.pod} keys={['a']} options={{ keep: 1 }} />);
  await waitFor(() => expect(s.keys()).toEqual(['a', 'b', 'c', 'a']));
});

it('changed grants refresh the requested keys and drop the others without reading them', async () => {
  const s = store();
  const { rerender } = render(<Counts pod={s.pod} keys={['a', 'b', 'r']} />);
  await waitFor(() => expect(s.keys()).toHaveLength(3));
  await s.answer('a');
  await s.answer('b');
  await s.fail('r', 403);
  rerender(<Counts pod={s.pod} keys={['a', 'r']} />);
  act(() => (s.pod as MemoryPod).changeGrants());
  // `a` (ready) and `r` (refused under the old grants) read again; `b` is
  // dropped and reads only when it is requested again.
  await waitFor(() => expect(s.keys()).toEqual(['a', 'b', 'r', 'a', 'r']));
  expect(stateOf('b')).toBe('none');
  await s.answer('a', 'new a');
  await s.answer('r', 'admitted');
  expect(shown('a')).toBe('new a');
  expect(shown('r')).toBe('admitted');
});

it('lost read access withdraws every key; only requested keys read when it is back', async () => {
  const s = store();
  const { rerender } = render(<Counts pod={s.pod} keys={['a', 'b']} />);
  await waitFor(() => expect(s.keys()).toHaveLength(2));
  await s.answer('a');
  await s.answer('b');
  rerender(<Counts pod={s.pod} keys={['a']} />);
  act(() => s.pod.setReadable(false));
  expect(shown('a')).toBe('unavailable');
  expect(stateOf('b')).toBe('none');
  act(() => s.pod.setReadable(true));
  await waitFor(() => expect(s.keys()).toEqual(['a', 'b', 'a']));
  await s.answer('a');
  expect(shown('a')).toBe('a!');
});

it('reload(key) reads one key; reload() every requested key that is not running', async () => {
  const s = store();
  const { rerender } = render(<Counts pod={s.pod} keys={['a', 'b', 'c']} />);
  await waitFor(() => expect(s.keys()).toHaveLength(3));
  await s.answer('a');
  await s.fail('b', 403);
  rerender(<Counts pod={s.pod} keys={['a', 'b']} />);
  act(() => latest!.reload('b'));
  await waitFor(() => expect(s.keys()).toEqual(['a', 'b', 'c', 'b']));
  await s.answer('b');
  // `c` is no longer requested and still runs: reload() leaves it alone.
  act(() => latest!.reload());
  await waitFor(() => expect(s.keys()).toEqual(['a', 'b', 'c', 'b', 'a', 'b']));
  expect(stateOf('c')).toBe('loading');
});

it('repeats a transient failure of one key with retry', async () => {
  vi.spyOn(Math, 'random').mockReturnValue(0);
  const s = store();
  render(
    <Counts
      pod={s.pod}
      keys={['a', 'b']}
      options={{ retry: { transient: 1 } }}
    />,
  );
  await waitFor(() => expect(s.keys()).toHaveLength(2));
  await s.fail('a', 503);
  await s.answer('b');
  expect(shown('a')).toBe('loading');
  await waitFor(() => expect(s.keys()).toEqual(['a', 'b', 'a']), {
    timeout: 3000,
  });
  await s.answer('a');
  expect(shown('a')).toBe('a!');
});

it('a new handle starts every key fresh; unmount stops running reads', async () => {
  const first = store();
  const second = store();
  const { rerender, unmount } = render(<Counts pod={first.pod} keys={['a']} />);
  await waitFor(() => expect(first.keys()).toEqual(['a']));
  await first.answer('a');
  rerender(<Counts pod={second.pod} keys={['a']} />);
  expect(shown('a')).toBe('loading');
  await waitFor(() => expect(second.keys()).toEqual(['a']));
  unmount();
  expect(second.sent[0]!.signal.aborted).toBe(true);
});

it('without a provider, no handle is unavailable', () => {
  render(<Counts pod={null} keys={['a']} />);
  expect(shown('a')).toBe('unavailable');
});

it('reads the active Pod under the provider', async () => {
  const f = await returnedSession(
    (runtime) => void runtimes.push(runtime),
    fixture({ preferences: null }),
  );
  f.setQuery(async (_url, init) =>
    Response.json([
      { '@id': `urn:${/# (\S+)$/.exec(String(init?.body))![1]}` },
    ]),
  );
  function Active() {
    const loads = usePodLoads(['x', 'y'], (pod, key, signal) =>
      pod.sparql.construct(`CONSTRUCT {} WHERE {} # ${key}`, { signal }),
    );
    return (
      <output data-testid="active">
        {['x', 'y']
          .map((key) => {
            const data = loads.data(key);
            return data ? String(data[0]?.['@id']) : loads.state(key)?.kind;
          })
          .join(' ')}
      </output>
    );
  }
  render(
    <SempodsProvider runtime={f.runtime} contextSelection="on-demand">
      <Active />
    </SempodsProvider>,
  );
  await waitFor(() =>
    expect(screen.getByTestId('active').textContent).toBe('urn:x urn:y'),
  );
});

it('the active-Pod form requires the provider', () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  function Active() {
    usePodLoads(['x'], read);
    return null;
  }
  expect(() => render(<Active />)).toThrow('SempodsProvider is required.');
});

it('reads each key once after an Activity hides and shows it again, and leaks no loader', async () => {
  const s = store();
  const view = (mode: 'visible' | 'hidden') => (
    <Activity mode={mode}>
      <Counts pod={s.pod} keys={['a']} />
    </Activity>
  );
  const { rerender, unmount } = render(view('visible'));
  await waitFor(() => expect(s.keys()).toEqual(['a']));
  await s.answer('a');
  rerender(view('hidden'));
  rerender(view('visible'));
  await waitFor(() => expect(s.keys()).toEqual(['a', 'a']));
  // Nothing else is sent: no loader of the disposed store read again.
  await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
  expect(s.keys()).toEqual(['a', 'a']);
  // The read of the new store, still open, stops with the unmount.
  unmount();
  expect(s.sent[1]!.signal.aborted).toBe(true);
});

it('reads each key once in StrictMode', async () => {
  const s = store();
  render(
    <StrictMode>
      <Counts pod={s.pod} keys={['a', 'b']} />
    </StrictMode>,
  );
  await waitFor(() => expect(s.keys().sort()).toEqual(['a', 'b']));
  await s.answer('a');
  await s.answer('b');
  expect(shown('a')).toBe('a!');
  await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
  expect(s.keys()).toHaveLength(2);
});

it('a key withdrawn by lost access and then hidden does not read when access is back', async () => {
  const s = store();
  const { rerender } = render(<Counts pod={s.pod} keys={['a', 'b']} />);
  await waitFor(() => expect(s.keys()).toHaveLength(2));
  await s.answer('a');
  await s.answer('b');
  act(() => s.pod.setReadable(false));
  expect(shown('a')).toBe('unavailable');
  rerender(<Counts pod={s.pod} keys={['b']} />);
  act(() => s.pod.setReadable(true));
  await waitFor(() => expect(s.keys()).toEqual(['a', 'b', 'b']));
  await s.answer('b');
  await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
  expect(s.keys()).toEqual(['a', 'b', 'b']);
  expect(stateOf('a')).toBe('none');
});

it('a changed priority moves the requested keys’ waiting reads ahead in place', async () => {
  const s = store({ podReadLimit: { perPod: 1 } });
  void s.pod.sparql.select('SELECT * {} # busy');
  void s.pod.sparql.select('SELECT * {} # z');
  const { rerender } = render(<Counts pod={s.pod} keys={['x']} />);
  await waitFor(() => expect(s.keys()).toEqual(['busy']));
  await act(() => new Promise((resolve) => setTimeout(resolve, 10)));
  rerender(
    <Counts pod={s.pod} keys={['x']} options={{ priority: 'current' }} />,
  );
  await s.answer('busy');
  await waitFor(() => expect(s.keys()).toEqual(['busy', 'x']));
  await s.answer('x');
  await waitFor(() => expect(s.keys()).toEqual(['busy', 'x', 'z']));
  await s.answer('z');
});

it('a smaller keep drops kept keys at once', async () => {
  const s = store();
  const { rerender } = render(
    <Counts pod={s.pod} keys={['a', 'b']} options={{ keep: 5 }} />,
  );
  await waitFor(() => expect(s.keys()).toHaveLength(2));
  await s.answer('a');
  await s.answer('b');
  rerender(<Counts pod={s.pod} keys={[]} options={{ keep: 5 }} />);
  expect(stateOf('a')).toBe('ready');
  rerender(<Counts pod={s.pod} keys={[]} options={{ keep: 0 }} />);
  expect(stateOf('a')).toBe('none');
  expect(stateOf('b')).toBe('none');
});
