/**
 * The memory Pod of `@sempods/app-sdk/testing` (#435): a `BoundPod` over an
 * app's own store, decoded by the real client and bound by the runtime's own
 * read rules. Oxigraph stands in for the app's store, as the guide shows.
 */
import { createRequire } from 'node:module';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { sdkFailure, SdkError } from '@sempods/client-sdk';
import { createMemoryPod, type MemoryQuery } from './index.js';
import { createViewLoader } from '../authoring/load.js';
import { RuntimeError } from '../runtime/errors.js';

/**
 * Oxigraph 0.5.13 ships declarations that fail `skipLibCheck: false`
 * (`UInt8Array`), so the test loads it with the few members it uses.
 */
interface OxigraphStore {
  load(input: string, options: { readonly format: string }): void;
  query(
    query: string,
    options: {
      readonly results_format: string;
      readonly use_default_graph_as_union: boolean;
    },
  ): unknown;
}
const { Store } = createRequire(import.meta.url)('oxigraph') as {
  readonly Store: new () => OxigraphStore;
};

const contexts = 'https://pod.example/memory/_system/contexts/';
function store() {
  const s = new Store();
  s.load(
    [
      `<urn:ada> <urn:name> "Ada" <${contexts}people> .`,
      `<urn:ada> <urn:age> "36"^^<http://www.w3.org/2001/XMLSchema#integer> <${contexts}people> .`,
      `<urn:ada> <urn:note> "Hallo"@de <${contexts}notes> .`,
    ].join('\n'),
    { format: 'application/n-quads' },
  );
  return s;
}
/** The adapter the local-testing guide shows. */
const oxigraph =
  (s: OxigraphStore): MemoryQuery =>
  ({ query, accept }) =>
    s.query(query, {
      results_format: accept,
      use_default_graph_as_union: true,
    }) as string;
const empty = JSON.stringify({ head: { vars: [] }, results: { bindings: [] } });

afterEach(() => {
  vi.useRealTimers();
});

describe('reads', () => {
  it('answers SELECT over all graphs, decoded as the client decodes a Pod answer', async () => {
    const pod = createMemoryPod({ query: oxigraph(store()) });
    const result = await pod.sparql.select(
      'SELECT ?p ?o ?g WHERE { GRAPH ?g { <urn:ada> ?p ?o } } ORDER BY ?p',
    );
    expect(result).toEqual({
      kind: 'ok',
      body: {
        variables: ['p', 'o', 'g'],
        rows: [
          {
            p: { type: 'iri', value: 'urn:age' },
            o: {
              type: 'literal',
              value: '36',
              datatype: 'http://www.w3.org/2001/XMLSchema#integer',
            },
            g: { type: 'iri', value: `${contexts}people` },
          },
          {
            p: { type: 'iri', value: 'urn:name' },
            o: { type: 'literal', value: 'Ada' },
            g: { type: 'iri', value: `${contexts}people` },
          },
          {
            p: { type: 'iri', value: 'urn:note' },
            o: { type: 'literal', value: 'Hallo', language: 'de' },
            g: { type: 'iri', value: `${contexts}notes` },
          },
        ],
      },
    });
    // A query without GRAPH reads the union, as on a Pod.
    const union = await pod.sparql.select(
      'SELECT (COUNT(*) AS ?n) WHERE { <urn:ada> ?p ?o }',
    );
    expect(union.kind === 'ok' && union.body.rows[0]?.['n']).toMatchObject({
      value: '3',
    });
  });

  it('answers CONSTRUCT as JSON-LD nodes', async () => {
    const pod = createMemoryPod({ query: oxigraph(store()) });
    expect(
      await pod.sparql.construct(
        'CONSTRUCT { ?s <urn:name> ?o } WHERE { ?s <urn:name> ?o }',
      ),
    ).toEqual({
      kind: 'ok',
      body: [{ '@id': 'urn:ada', 'urn:name': [{ '@value': 'Ada' }] }],
    });
  });

  it('passes the query, the expected format and the read’s signal to the store', async () => {
    const query = vi.fn<MemoryQuery>(() => empty);
    const pod = createMemoryPod({ query, podUrl: 'https://pod.example/ada' });
    expect(pod.podUrl).toBe('https://pod.example/ada');
    await pod.sparql.select('SELECT * WHERE { ?s ?p ?o }');
    expect(query).toHaveBeenCalledWith({
      query: 'SELECT * WHERE { ?s ?p ?o }',
      accept: 'application/sparql-results+json',
      signal: expect.any(AbortSignal),
    });
  });

  it('answers a Response as the Pod would: refusals are results, failures throw', async () => {
    let answer: () => Response = () => new Response(null, { status: 403 });
    const pod = createMemoryPod({ query: () => answer() });
    expect(await pod.sparql.select('SELECT * {}')).toEqual({
      kind: 'refused',
      status: 403,
    });
    answer = () => new Response(null, { status: 503 });
    const failure: unknown = await pod.sparql
      .select('SELECT * {}')
      .catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(SdkError);
    expect(sdkFailure(failure)).toEqual({ code: 'http', status: 503 });
    answer = () => {
      throw new TypeError('offline');
    };
    const lost: unknown = await pod.sparql
      .select('SELECT * {}')
      .catch((error: unknown) => error);
    expect(sdkFailure(lost)).toEqual({
      code: 'transport',
      problem: 'network',
    });
  });

  it('does not emulate find: it fails with 501', async () => {
    const query = vi.fn<MemoryQuery>(() => empty);
    const pod = createMemoryPod({ query });
    for (const search of [pod.find('Ada'), pod.findFlat('Ada')])
      expect(sdkFailure(await search.catch((error: unknown) => error))).toEqual(
        { code: 'http', status: 501 },
      );
    expect(query).not.toHaveBeenCalled();
  });

  it('gives every memory Pod its own key', () => {
    const query = () => empty;
    expect(createMemoryPod({ query }).key).not.toBe(
      createMemoryPod({ query }).key,
    );
  });
});

describe('latency and lifetime', () => {
  it('waits its latency, and a read cancelled meanwhile never reaches the store', async () => {
    vi.useFakeTimers();
    const query = vi.fn<MemoryQuery>(oxigraph(store()));
    const pod = createMemoryPod({ query, latency: () => 300 });
    const controller = new AbortController();
    const cancelled = pod.sparql.select('SELECT * {}', {
      signal: controller.signal,
    });
    const answered = pod.sparql.select('SELECT * WHERE { ?s ?p ?o }');
    await vi.advanceTimersByTimeAsync(299);
    controller.abort();
    expect(await cancelled).toEqual({ kind: 'cancelled' });
    expect(query).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect((await answered).kind).toBe('ok');
    expect(query).toHaveBeenCalledTimes(1);
  });

  it('changed grants invalidate running reads, notify and raise the revision', async () => {
    vi.useFakeTimers();
    const pod = createMemoryPod({ query: oxigraph(store()), latency: 100 });
    const seen: number[] = [];
    pod.subscribe(() => seen.push(pod.getSnapshot().revision));
    const before = pod.getSnapshot();
    const running = pod.sparql.select('SELECT * WHERE { ?s ?p ?o }');
    pod.changeGrants();
    expect(await running).toEqual({ kind: 'invalidated' });
    expect(pod.getSnapshot()).toEqual({
      current: true,
      read: true,
      revision: before.revision + 1,
    });
    expect(seen).toEqual([before.revision + 1]);
    const after = pod.sparql.select('SELECT * WHERE { ?s ?p ?o }');
    await vi.advanceTimersByTimeAsync(100);
    expect((await after).kind).toBe('ok');
  });

  it('lost read access invalidates running and later reads until it is back', async () => {
    vi.useFakeTimers();
    const query = vi.fn<MemoryQuery>(oxigraph(store()));
    const pod = createMemoryPod({ query, latency: 100 });
    const running = pod.sparql.select('SELECT * WHERE { ?s ?p ?o }');
    pod.setReadable(false);
    expect(await running).toEqual({ kind: 'invalidated' });
    expect(pod.getSnapshot()).toMatchObject({ current: true, read: false });
    expect(await pod.sparql.select('SELECT * {}')).toEqual({
      kind: 'invalidated',
    });
    pod.setReadable(true);
    const later = pod.sparql.select('SELECT * WHERE { ?s ?p ?o }');
    await vi.advanceTimersByTimeAsync(100);
    expect((await later).kind).toBe('ok');
    expect(query).toHaveBeenCalledTimes(1);
  });

  it('a retired handle reads nothing again and ignores later changes', async () => {
    const pod = createMemoryPod({ query: oxigraph(store()) });
    const listener = vi.fn();
    pod.subscribe(listener);
    pod.retire();
    expect(pod.getSnapshot()).toMatchObject({ current: false, read: false });
    expect(listener).toHaveBeenCalledTimes(1);
    pod.changeGrants();
    pod.setReadable(false);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(await pod.sparql.select('SELECT * {}')).toEqual({
      kind: 'invalidated',
    });
  });

  it('drives a loader like a runtime handle: grants refresh, lost access withdraws', async () => {
    const pod = createMemoryPod({ query: oxigraph(store()) });
    const loader = createViewLoader(pod, (p, signal) =>
      p.sparql.select('SELECT ?o WHERE { <urn:ada> <urn:name> ?o }', {
        signal,
      }),
    );
    await loader.reload();
    expect(loader.getSnapshot().kind).toBe('ready');
    pod.changeGrants();
    expect(loader.getSnapshot().kind).toBe('loading');
    await vi.waitFor(() => expect(loader.getSnapshot().kind).toBe('ready'));
    pod.setReadable(false);
    expect(loader.getSnapshot()).toEqual({ kind: 'unavailable' });
    loader.dispose();
  });
});

describe('stopping a read that already reached the store or its latency', () => {
  const changes = {
    changeGrants: (pod: ReturnType<typeof createMemoryPod>) =>
      pod.changeGrants(),
    'setReadable(false)': (pod: ReturnType<typeof createMemoryPod>) =>
      pod.setReadable(false),
    retire: (pod: ReturnType<typeof createMemoryPod>) => pod.retire(),
  };
  it.each(Object.entries(changes))(
    '%s aborts the store’s signal and ends the read invalidated',
    async (_name, change) => {
      const signals: AbortSignal[] = [];
      const pod = createMemoryPod({
        query: ({ signal }) => {
          signals.push(signal);
          return new Promise<string>(() => {});
        },
      });
      const running = pod.sparql.select('SELECT * {}');
      await vi.waitFor(() => expect(signals).toHaveLength(1));
      expect(signals[0]!.aborted).toBe(false);
      change(pod);
      expect(await running).toEqual({ kind: 'invalidated' });
      expect(signals[0]!.aborted).toBe(true);
    },
  );

  it.each(Object.entries(changes))(
    '%s during the latency never reaches the store',
    async (_name, change) => {
      vi.useFakeTimers();
      const query = vi.fn<MemoryQuery>(() => empty);
      const pod = createMemoryPod({ query, latency: 100 });
      const running = pod.sparql.select('SELECT * {}');
      await vi.advanceTimersByTimeAsync(50);
      change(pod);
      expect(await running).toEqual({ kind: 'invalidated' });
      await vi.advanceTimersByTimeAsync(100);
      expect(query).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
    },
  );
});

describe('podReadLimit', () => {
  it('admits reads like the runtime, a current read first', async () => {
    const order: string[] = [];
    const answers: (() => void)[] = [];
    const pod = createMemoryPod({
      podReadLimit: { perPod: 1 },
      query: ({ query }) =>
        new Promise((resolve) => {
          order.push(query);
          answers.push(() => resolve(empty));
        }),
    });
    const reads = [
      pod.sparql.select('SELECT * {} # first'),
      pod.sparql.select('SELECT * {} # older'),
      pod.sparql.select('SELECT * {} # current', { priority: 'current' }),
    ];
    await vi.waitFor(() => expect(order).toHaveLength(1));
    answers[0]!();
    await vi.waitFor(() => expect(order).toHaveLength(2));
    answers[1]!();
    await vi.waitFor(() => expect(order).toHaveLength(3));
    answers[2]!();
    await Promise.all(reads);
    expect(order).toEqual([
      'SELECT * {} # first',
      'SELECT * {} # current',
      'SELECT * {} # older',
    ]);
  });

  it('rejects an invalid limit as the runtime does', () => {
    expect(() =>
      createMemoryPod({ query: () => empty, podReadLimit: { perPod: 0 } }),
    ).toThrow(new RuntimeError('configuration'));
  });
});
