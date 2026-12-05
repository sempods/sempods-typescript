// @vitest-environment jsdom
/** Naming a row's source without choosing a Context (#425). */
import { webcrypto } from 'node:crypto';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  AppAccess,
  SempodsProvider,
  useContextSources,
  usePodContexts,
  type ContextSourceList,
} from './index.js';
import { podTints, sourceTints } from './app.js';
import type { BrowserRuntime } from '../runtime/types.js';
import {
  catalogue,
  deferred,
  personal,
  pod,
  restart,
  restored,
  returnedSession,
  twoPods,
  work,
} from '../runtime/fixture.test.js';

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
const keep = (runtime: BrowserRuntime) => void runtimes.push(runtime);

const bobUrl = 'https://pod.example/bob';
const shop = bobUrl + '/_system/contexts/shop';
const archive = bobUrl + '/_system/contexts/archive';
const sd = 'http://www.w3.org/ns/sparql-service-description#';
const description = (iri: string, label: string) =>
  Response.json({
    '@id': iri,
    '@type': [`${sd}NamedGraph`],
    [`${sd}name`]: [{ '@id': iri }],
    'https://schema.sempods.org/public': [{ '@value': false }],
    'http://www.w3.org/2000/01/rdf-schema#label': [{ '@value': label }],
  });
const labels: Record<string, string> = {
  [work]: 'Shopping',
  [personal]: 'Home',
  [shop]: 'Shopping',
  [archive]: 'Archive',
};
const podNames = { [bobUrl]: 'Bob' };

function Probe({ api }: { readonly api: { sources?: ContextSourceList } }) {
  api.sources = useContextSources({ podNames });
  return null;
}
function Chooser() {
  usePodContexts({ podNames });
  return null;
}

async function onePod() {
  const f = await returnedSession(keep);
  f.setCatalogue(async () => catalogue([work, personal], [work]));
  f.setDescriptions(async (url) => description(url, labels[url] ?? 'Other'));
  await f.runtime.initialize();
  await restored(f.runtime);
  return f;
}

async function bothPods(mode: 'required' | 'on-demand' = 'required') {
  const { f, runtime, other } = await twoPods(keep);
  const answers = {
    alice: () => Promise.resolve(catalogue([work, personal], [work])),
    bob: () => Promise.resolve(catalogue([shop, archive], [shop], bobUrl)),
  };
  f.setCatalogue((url) =>
    url.startsWith(bobUrl) ? answers.bob() : answers.alice(),
  );
  f.setDescriptions(async (url) => description(url, labels[url] ?? 'Other'));
  const api: { sources?: ContextSourceList } = {};
  render(
    <SempodsProvider runtime={runtime} contextSelection={mode}>
      <Probe api={api} />
    </SempodsProvider>,
  );
  await waitFor(() => expect(api.sources?.choices).toHaveLength(4));
  await waitFor(() =>
    expect(api.sources?.of({ context: shop })?.text).toBe('Shopping · Bob'),
  );
  return {
    runtime,
    api: api as Required<typeof api>,
    alice: f.id,
    bob: other.id,
    answers,
  };
}

it.each([
  ['useContextSources', 'sources', true],
  ['usePodContexts', 'chooser', false],
] as const)(
  'with only %s mounted, AppAccess offers its chooser: %s',
  async (_name, hook, chooser) => {
    const f = await onePod();
    const api: { sources?: ContextSourceList } = {};
    render(
      <SempodsProvider runtime={f.runtime}>
        {hook === 'chooser' ? <Chooser /> : <Probe api={api} />}
        <AppAccess appName="Tasks" />
      </SempodsProvider>,
    );
    if (chooser) {
      await screen.findByRole('combobox', { name: 'Data context' });
      await waitFor(() =>
        expect(api.sources?.choices.map((c) => c.text)).toEqual([
          'Shopping',
          'Home',
        ]),
      );
    } else {
      // An app-owned chooser takes the choice over; nothing selects here.
      await screen.findByRole('status');
      expect(
        screen.queryByRole('combobox', { name: 'Data context' }),
      ).toBeNull();
    }
    // Naming sources never selects a Context.
    expect(f.runtime.getSnapshot()[0]?.selectedContext ?? null).toBeNull();
  },
);

it('names sources by Context in one Pod and adds the Pod on every source once two are connected', async () => {
  const one = await onePod();
  const api: { sources?: ContextSourceList } = {};
  const view = render(
    <SempodsProvider runtime={one.runtime}>
      <Probe api={api} />
    </SempodsProvider>,
  );
  await waitFor(() =>
    expect(api.sources?.of({ context: work })?.text).toBe('Shopping'),
  );
  expect(api.sources?.of({ context: personal })).toMatchObject({
    text: 'Home',
    label: 'Home',
    writable: false,
    contextIri: personal,
  });
  view.unmount();
  const { api: two } = await bothPods();
  // Every source, not only the repeated name.
  expect(two.sources.choices.map((c) => c.text).sort()).toEqual([
    'Archive · Bob',
    'Home · pod.example/alice',
    'Shopping · Bob',
    'Shopping · pod.example/alice',
  ]);
});

it("adds the Pod while the other Pod's Contexts are still loading", async () => {
  const { f, runtime, other } = await twoPods(keep);
  const held = deferred<Response>();
  f.setCatalogue((url) =>
    url.startsWith(bobUrl)
      ? Promise.resolve(catalogue([shop, archive], [shop], bobUrl))
      : held.promise,
  );
  f.setDescriptions(async (url) => description(url, labels[url] ?? 'Other'));
  const api: { sources?: ContextSourceList } = {};
  render(
    <SempodsProvider runtime={runtime} contextSelection="on-demand">
      <Probe api={api} />
    </SempodsProvider>,
  );
  // Bob is active; Alice's Pod counts before it lists anything.
  await waitFor(() =>
    expect(api.sources?.of({ context: shop })?.text).toBe('Shopping · Bob'),
  );
  expect(
    api.sources?.pods.find((p) => p.connectionId !== other.id)?.status,
  ).toBe('loading');
  await act(async () => held.resolve(catalogue()));
});

it("looks rows up by their own connection, else the active one's", async () => {
  const { api, alice, bob } = await bothPods();
  // Bob is active.
  expect(api.sources.of({ context: shop })?.connectionId).toBe(bob);
  expect(api.sources.of({ context: work })).toBeNull();
  expect(api.sources.of({ context: work, connection: alice })).toMatchObject({
    connectionId: alice,
    contextIri: work,
    key: `${alice}\n${work}`,
  });
  expect(api.sources.of({ context: shop, connection: alice })).toBeNull();
  expect(
    api.sources.of({ context: bobUrl + '/_system/contexts/unknown' }),
  ).toBeNull();
});

it('reads catalogues and labels on demand and selects nothing', async () => {
  const { runtime } = await bothPods('on-demand');
  expect(runtime.getSnapshot().map((c) => c.selectedContext ?? null)).toEqual([
    null,
    null,
  ]);
});

it("says whether a row's Context is listed, unlisted or not known yet", async () => {
  const { api, runtime, alice, bob, answers } = await bothPods();
  const gone = bobUrl + '/_system/contexts/gone';
  expect(api.sources.listing({ context: shop })).toBe('listed');
  // Bob's catalogue was read without it.
  expect(api.sources.listing({ context: gone })).toBe('unlisted');
  // Read-only is listed.
  expect(api.sources.listing({ context: personal, connection: alice })).toBe(
    'listed',
  );
  expect(api.sources.listing({ context: work, connection: 'nobody' })).toBe(
    'unlisted',
  );
  // While a reload runs, and after it failed, the kept listing still counts.
  const held = deferred<Response>();
  answers.bob = () => held.promise;
  act(() => void runtime.loadContexts(bob).catch(() => {}));
  await waitFor(() =>
    expect(api.sources.pods.find((p) => p.connectionId === bob)?.status).toBe(
      'loading',
    ),
  );
  expect(api.sources.listing({ context: shop })).toBe('listed');
  expect(api.sources.listing({ context: gone })).toBe('unlisted');
  await act(async () => held.resolve(new Response(null, { status: 500 })));
  await waitFor(() =>
    expect(api.sources.pods.find((p) => p.connectionId === bob)?.status).toBe(
      'failed',
    ),
  );
  expect(api.sources.listing({ context: shop })).toBe('listed');
  expect(api.sources.listing({ context: gone })).toBe('unlisted');
  // A connection that no longer reads lists nothing.
  await act(() => runtime.disconnect(alice).then(() => {}));
  expect(api.sources.listing({ context: work, connection: alice })).toBe(
    'unlisted',
  );
});

it('knows nothing of a Context before the first catalogue read', async () => {
  const { f, runtime, other } = await twoPods(keep);
  const held = deferred<Response>();
  f.setCatalogue((url) =>
    url.startsWith(bobUrl)
      ? Promise.resolve(catalogue([shop, archive], [shop], bobUrl))
      : held.promise,
  );
  f.setDescriptions(async (url) => description(url, labels[url] ?? 'Other'));
  const api: { sources?: ContextSourceList } = {};
  render(
    <SempodsProvider runtime={runtime} contextSelection="on-demand">
      <Probe api={api} />
    </SempodsProvider>,
  );
  await waitFor(() =>
    expect(api.sources?.listing({ context: shop })).toBe('listed'),
  );
  expect(api.sources?.listing({ context: work, connection: f.id })).toBe(
    'unknown',
  );
  // A first read that fails leaves it unknown.
  await act(async () => held.resolve(new Response(null, { status: 500 })));
  await waitFor(() =>
    expect(
      api.sources?.pods.find((p) => p.connectionId !== other.id)?.status,
    ).toBe('failed'),
  );
  expect(api.sources?.listing({ context: work, connection: f.id })).toBe(
    'unknown',
  );
});

it('leaves out the Contexts an exact preset excludes before any catalogue read', async () => {
  const { f, runtime, other } = await twoPods(keep, {
    preset: { podUrl: pod, contextIri: work },
  });
  const held = deferred<Response>();
  f.setCatalogue((url) =>
    url.startsWith(bobUrl)
      ? Promise.resolve(catalogue([shop, archive], [shop], bobUrl))
      : held.promise,
  );
  f.setDescriptions(async (url) => description(url, labels[url] ?? 'Other'));
  const api: { sources?: ContextSourceList } = {};
  render(
    <SempodsProvider runtime={runtime} contextSelection="on-demand">
      <Probe api={api} />
    </SempodsProvider>,
  );
  await waitFor(() =>
    expect(api.sources?.listing({ context: shop })).toBe('listed'),
  );
  const alice = runtime.getSnapshot().find((c) => c.id !== other.id)!.id;
  expect(api.sources?.listing({ context: work, connection: alice })).toBe(
    'unknown',
  );
  expect(api.sources?.listing({ context: personal, connection: alice })).toBe(
    'unlisted',
  );
  // Also when that first read fails.
  await act(async () => held.resolve(new Response(null, { status: 500 })));
  await waitFor(() =>
    expect(
      api.sources?.pods.find((p) => p.connectionId === alice)?.status,
    ).toBe('failed'),
  );
  expect(api.sources?.listing({ context: personal, connection: alice })).toBe(
    'unlisted',
  );
  expect(api.sources?.listing({ context: work, connection: alice })).toBe(
    'unknown',
  );
});

it('knows nothing of a Context while its Pod cannot be reached to restore', async () => {
  const { f, runtime, other } = await twoPods(keep);
  f.setCatalogue((url) =>
    Promise.resolve(
      url.startsWith(bobUrl)
        ? catalogue([shop, archive], [shop], bobUrl)
        : catalogue([work, personal], [work]),
    ),
  );
  const original = f.fetch.getMockImplementation()!;
  f.fetch.mockImplementation((url, init) =>
    url.startsWith(bobUrl + '/.well-known')
      ? Promise.reject(new TypeError('offline'))
      : original(url, init),
  );
  const next = await restart(f, runtime, keep);
  await waitFor(() =>
    expect(
      next.getSnapshot().find((c) => c.id === other.id)?.session,
    ).toMatchObject({ kind: 'ended', restorable: true }),
  );
  const api: { sources?: ContextSourceList } = {};
  render(
    <SempodsProvider runtime={next}>
      <Probe api={api} />
    </SempodsProvider>,
  );
  await waitFor(() =>
    expect(api.sources?.listing({ context: work, connection: f.id })).toBe(
      'listed',
    ),
  );
  expect(api.sources?.listing({ context: shop, connection: other.id })).toBe(
    'unknown',
  );
});

const tintsOf = (api: { sources: ContextSourceList }) =>
  Object.fromEntries(api.sources.choices.map((c) => [c.key, c.tint]));

it("keeps a source's name and tint while its Pod's catalogue failed", async () => {
  const { api, runtime, bob, answers } = await bothPods();
  const tints = tintsOf(api);
  answers.bob = () => Promise.resolve(new Response(null, { status: 500 }));
  await act(() => runtime.loadContexts(bob).catch(() => {}));
  await waitFor(() =>
    expect(api.sources.pods.find((p) => p.connectionId === bob)?.status).toBe(
      'failed',
    ),
  );
  expect(api.sources.of({ context: shop })?.text).toBe('Shopping · Bob');
  expect(tintsOf(api)).toEqual(tints);
});

it("gives each Pod's Contexts different tints, kept when write access changes", async () => {
  const { api, runtime, alice, answers } = await bothPods();
  // Alice's two Contexts prefer the same slot, so one of them moves on.
  expect(sourceTints(pod, [work]).get(work)).toBe(
    sourceTints(pod, [personal]).get(personal),
  );
  for (const group of api.sources.pods) {
    const tints = api.sources.choices
      .filter((c) => c.connectionId === group.connectionId)
      .map((c) => c.tint);
    expect(new Set(tints).size).toBe(tints.length);
    expect(tints.every((t) => Number.isInteger(t) && t >= 0 && t < 8)).toBe(
      true,
    );
  }
  const tints = tintsOf(api);
  answers.alice = () =>
    Promise.resolve(catalogue([work, personal], [work, personal]));
  await act(() => runtime.loadContexts(alice));
  await waitFor(() =>
    expect(
      api.sources.of({ context: personal, connection: alice }),
    ).toMatchObject({ writable: true }),
  );
  expect(tintsOf(api)).toEqual(tints);
});

const context = (n: number) => `${bobUrl}/_system/contexts/c${n}`;
const preferred = (iri: string) => sourceTints(bobUrl, [iri]).get(iri)!;

it('keeps tints apart up to eight Contexts of a Pod, whatever their order', () => {
  // Two Contexts whose own slots collide.
  const first = context(0);
  let second = 1;
  while (preferred(context(second)) !== preferred(first)) second++;
  const pair = sourceTints(bobUrl, [context(second), first]);
  expect(pair.get(first)).toBe(preferred(first));
  expect(pair.get(context(second))).not.toBe(preferred(first));
  // Eight Contexts take all eight slots; order of input does not matter.
  const eight = Array.from({ length: 8 }, (_, n) => context(n));
  const tints = sourceTints(bobUrl, eight);
  expect(new Set(tints.values()).size).toBe(8);
  expect(sourceTints(bobUrl, [...eight].reverse())).toEqual(tints);
  // A ninth Context sorting last moves none of them; only it repeats a slot.
  const nine = sourceTints(bobUrl, [...eight, context(9)]);
  for (const iri of eight) expect(nine.get(iri)).toBe(tints.get(iri));
});

it('gives connections to the same Pod one listing for the tints', () => {
  // Two saved addresses of one Pod, each listing one of two Contexts whose
  // own slots collide: apart they would look alike, together they differ.
  const first = context(0);
  let n = 1;
  while (preferred(context(n)) !== preferred(first)) n++;
  const tints = podTints([
    { podUrl: bobUrl, iris: [first] },
    { podUrl: bobUrl, iris: [context(n)] },
    { podUrl: pod, iris: [work] },
  ]);
  const union = sourceTints(bobUrl, [first, context(n)]);
  expect(tints.get(`${bobUrl}\n${first}`)).toBe(union.get(first));
  expect(tints.get(`${bobUrl}\n${context(n)}`)).toBe(union.get(context(n)));
  expect(tints.get(`${bobUrl}\n${first}`)).not.toBe(
    tints.get(`${bobUrl}\n${context(n)}`),
  );
  expect(tints.get(`${pod}\n${work}`)).toBe(sourceTints(pod, [work]).get(work));
});
