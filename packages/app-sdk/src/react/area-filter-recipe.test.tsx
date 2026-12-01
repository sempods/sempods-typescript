// @vitest-environment jsdom
/** A view-only area filter over a combined task overview (#443). */
import { webcrypto } from 'node:crypto';
import { useState } from 'react';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { listSubjects } from '@sempods/client-sdk/edit';
import {
  SempodsProvider,
  useContextSources,
  type ContextSourceList,
} from '@sempods/app-sdk/react';
import {
  AreaOverview,
  linkedSource,
  taskLink,
  type AreaRow,
} from '../../../../examples/todo/recipes/area-filter.js';
import { taskFields } from '../../../../examples/todo/src/domain.js';
import type { BrowserRuntime } from '../runtime/types.js';
import {
  catalogue,
  personal,
  pod,
  resourceIri,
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

const schema = 'https://schema.org/';
const bobUrl = 'https://pod.example/bob';
const shop = bobUrl + '/_system/contexts/shop';
const garden = bobUrl + '/_system/contexts/garden';
const sd = 'http://www.w3.org/ns/sparql-service-description#';
// "Tasks" on both Pods; Alice's Home is read-only, Bob's Garden empty.
const labels: Record<string, string> = {
  [work]: 'Tasks',
  [personal]: 'Home',
  [shop]: 'Tasks',
  [garden]: 'Garden',
};
type Stored = { title: string; done: boolean; version: number };

let setRows: (rows: readonly AreaRow[]) => void;
let sources: ContextSourceList;
function Host() {
  const [rows, set] = useState<readonly AreaRow[]>([]);
  setRows = set;
  sources = useContextSources();
  return <AreaOverview rows={rows} />;
}

/** Alice and Bob signed in, Bob active, each with their own tasks. */
async function setup() {
  const { f, runtime, other } = await twoPods((r) => void runtimes.push(r));
  const alice = f.id;
  const bob = other.id;
  const bobAreas = { list: [shop, garden] };
  f.setCatalogue(async (url) =>
    url.startsWith(bobUrl)
      ? catalogue(bobAreas.list, bobAreas.list, bobUrl)
      : catalogue([work, personal], [work]),
  );
  f.setDescriptions(async (url) =>
    Response.json({
      '@id': url,
      '@type': [`${sd}NamedGraph`],
      [`${sd}name`]: [{ '@id': url }],
      'https://schema.sempods.org/public': [{ '@value': false }],
      'http://www.w3.org/2000/01/rdf-schema#label': [
        { '@value': labels[url] ?? 'Other' },
      ],
    }),
  );
  const store = new Map<string, Map<string, Stored>>([
    [
      work,
      new Map([
        ['urn:milk', { title: 'Milk', done: false, version: 1 }],
        ['urn:bread', { title: 'Bread', done: true, version: 1 }],
      ]),
    ],
    [
      personal,
      new Map([['urn:ann', { title: 'Call Ann', done: true, version: 1 }]]),
    ],
    [
      shop,
      new Map([
        ['urn:soap', { title: 'Soap', done: true, version: 1 }],
        ['urn:eggs', { title: 'Eggs', done: false, version: 1 }],
      ]),
    ],
    [garden, new Map()],
  ]);
  const body = (iri: string, t: Stored) => ({
    '@id': iri,
    '@type': [schema + 'Action'],
    [schema + 'name']: [{ '@value': t.title }],
    [schema + 'actionStatus']: [
      {
        '@id':
          schema + (t.done ? 'CompletedActionStatus' : 'PotentialActionStatus'),
      },
    ],
  });
  f.setQuery(async (url) => {
    const context = new URL(url).searchParams.get('default-graph-uri')!;
    return Response.json(
      [...(store.get(context) ?? [])].map(([iri, t]) => body(iri, t)),
    );
  });
  const writes: string[] = [];
  f.setResource(async (url, init) => {
    const context = new URL(url).searchParams.get('context')!;
    const iri = resourceIri(url);
    const items = store.get(context);
    const t = items?.get(iri);
    const method = init?.method ?? 'GET';
    if (method === 'GET')
      return t
        ? Response.json(body(iri, t), { headers: { etag: `"t${t.version}"` } })
        : new Response(null, { status: 404 });
    writes.push(
      `${method} ${labels[context]} ${context.startsWith(bobUrl) ? 'bob' : 'alice'}`,
    );
    if (method === 'PUT' && !t) return new Response(null, { status: 201 });
    if (!t) return new Response(null, { status: 404 });
    if (method === 'DELETE') items!.delete(iri);
    return new Response(null, { status: 204 });
  });
  render(
    <SempodsProvider runtime={runtime} contextSelection="on-demand">
      <Host />
    </SempodsProvider>,
  );
  const read = async (connection: string, context: string) => {
    await runtime.loadContexts(connection);
    const result = await listSubjects(
      runtime.bindContext(connection, context),
      taskFields,
    );
    if (result.kind !== 'ok') throw new Error(result.kind);
    return result.body.items.map((snapshot): AreaRow => ({
      connection,
      context,
      snapshot,
    }));
  };
  const rows = [
    ...(await read(alice, work)),
    ...(await read(alice, personal)),
    ...(await read(bob, shop)),
    ...(await read(bob, garden)),
  ];
  act(() => setRows(rows));
  await waitFor(() => expect(options()).toContain('Tasks · pod.example/bob'));
  return { runtime, alice, bob, writes, bobAreas };
}

const area = () => screen.getByLabelText('Area') as HTMLSelectElement;
const options = () =>
  [...area().options].map((o) => o.textContent?.replace(/ \(read only\)$/, ''));
const choose = (text: string) => {
  const option = [...area().options].find((o) =>
    o.textContent?.startsWith(text),
  )!;
  fireEvent.change(area(), { target: { value: option.value } });
};
const titles = () =>
  screen
    .queryAllByRole('checkbox')
    .map((box) => box.getAttribute('aria-label'))
    .sort();

it('starts on All areas, lists every readable area by its source and filters without selecting', async () => {
  const { runtime } = await setup();
  const before = runtime.getSnapshot().map((c) => c.selectedContext ?? null);
  expect(area().value).toBe('all');
  // Equal labels on two Pods read apart; empty and read-only areas count.
  // In connection order, which the runtime decides.
  expect(options()[0]).toBe('All areas');
  expect(options().slice(1).sort()).toEqual([
    'Garden · pod.example/bob',
    'Home · pod.example/alice',
    'Tasks · pod.example/alice',
    'Tasks · pod.example/bob',
  ]);
  expect(
    [...area().querySelectorAll('optgroup')].map((g) => g.label).sort(),
  ).toEqual(['pod.example/alice', 'pod.example/bob']);
  expect(
    [...area().options].find((o) => o.textContent?.startsWith('Home'))
      ?.textContent,
  ).toBe('Home · pod.example/alice (read only)');
  expect(titles()).toEqual(['Bread', 'Call Ann', 'Eggs', 'Milk', 'Soap']);
  expect(screen.getByRole('heading', { name: 'Open (2)' })).toBeTruthy();
  // All areas: each row names its source.
  expect(screen.getAllByText('Tasks · pod.example/bob').length).toBeGreaterThan(
    0,
  );
  choose('Tasks · pod.example/alice');
  expect(titles()).toEqual(['Bread', 'Milk']);
  expect(screen.getByRole('heading', { name: 'Open (1)' })).toBeTruthy();
  expect(screen.getByRole('heading', { name: 'Done (1)' })).toBeTruthy();
  choose('Garden');
  expect(titles()).toEqual([]);
  expect(screen.getByRole('heading', { name: 'Open (0)' })).toBeTruthy();
  // The filter is the view's own: no Pod or Context was selected.
  expect(runtime.getSnapshot().map((c) => c.selectedContext ?? null)).toEqual(
    before,
  );
});

it('keeps a read-only area usable and asks where to save', async () => {
  await setup();
  choose('Home');
  expect(titles()).toEqual(['Call Ann']);
  await waitFor(() =>
    expect(
      (screen.getByRole('checkbox', { name: 'Call Ann' }) as HTMLInputElement)
        .disabled,
    ).toBe(true),
  );
  const saveIn = screen.getByLabelText('Save in') as HTMLSelectElement;
  expect(saveIn.value).toBe('');
  // Only writable areas are destinations, never the read-only filter.
  const destinations = [...saveIn.options].map((o) => o.textContent);
  expect(destinations[0]).toBe('Choose an area');
  expect(destinations.slice(1).sort()).toEqual([
    'Garden · pod.example/bob',
    'Tasks · pod.example/alice',
    'Tasks · pod.example/bob',
  ]);
  expect(screen.queryByLabelText('Title')).toBeNull();
});

it('narrows Clear done to the visible rows and names their areas', async () => {
  const { writes } = await setup();
  await waitFor(() =>
    expect(
      (
        screen.getByRole('button', {
          name: 'Clear done tasks',
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(false),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Clear done tasks' }));
  let dialog = await screen.findByRole('dialog');
  // All areas: Bread and Soap; Call Ann is read-only and kept.
  expect(dialog.textContent).toContain('Delete 2 done tasks?');
  expect(within(dialog).getByText('1 read-only task is kept.')).toBeTruthy();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  choose('Tasks · pod.example/bob');
  fireEvent.click(screen.getByRole('button', { name: 'Clear done tasks' }));
  dialog = await screen.findByRole('dialog');
  expect(dialog.textContent).toContain('Delete 1 done task?');
  expect(within(dialog).getByText('Tasks · pod.example/bob')).toBeTruthy();
  expect(within(dialog).queryByText(/read-only/)).toBeNull();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
  await waitFor(() => expect(writes).toEqual(['DELETE Tasks bob']));
});

it("creates in the filter's writable area, and in another Pod's only after selecting it", async () => {
  const { runtime, alice, writes } = await setup();
  choose('Tasks · pod.example/bob');
  // Bob is active: his filtered area is the destination at once.
  expect(screen.getByText('Save in').textContent).toContain(
    'Tasks · pod.example/bob',
  );
  const field = await screen.findByLabelText('Title');
  await waitFor(() => expect((field as HTMLInputElement).disabled).toBe(false));
  fireEvent.change(field, { target: { value: 'Rake' } });
  fireEvent.click(screen.getByRole('button', { name: 'Add task' }));
  await waitFor(() => expect(writes).toEqual(['PUT Tasks bob']));
  // Alice's area: creating there first makes it the active target.
  choose('Tasks · pod.example/alice');
  expect(screen.queryByLabelText('Title')).toBeNull();
  fireEvent.click(
    screen.getByRole('button', { name: 'Add in Tasks · pod.example/alice' }),
  );
  await waitFor(() =>
    expect(
      runtime.getSnapshot().find((c) => c.id === alice)?.selectedContext,
    ).toBe(work),
  );
  await screen.findByLabelText('Title');
  // The filter stays as it was.
  expect(area().selectedOptions[0]?.textContent).toBe(
    'Tasks · pod.example/alice',
  );
});

it('returns to All areas when the filtered area goes away', async () => {
  const { runtime, bob, bobAreas } = await setup();
  choose('Garden');
  bobAreas.list = [shop];
  await act(() => runtime.loadContexts(bob));
  await screen.findByText('That area is no longer available; showing all.');
  expect(titles()).toEqual(['Bread', 'Call Ann', 'Eggs', 'Milk', 'Soap']);
});

it('links a task by its exact source and resolves only that source', async () => {
  await setup();
  const tasks = sources.choices.find(
    (s) => s.podUrl === bobUrl && s.contextIri === shop,
  )!;
  const link = taskLink(tasks, 'urn:soap');
  expect(Object.fromEntries(new URLSearchParams(link.slice(1)))).toEqual({
    pod: bobUrl,
    context: shop,
    task: 'urn:soap',
  });
  expect(linkedSource(sources, link)).toEqual({
    source: tasks,
    task: 'urn:soap',
  });
  // Never another area with the same label, nor another Pod.
  const params = (pod: string, context: string) =>
    `?${new URLSearchParams({ pod, context, task: 'urn:soap' })}`;
  expect(linkedSource(sources, params(bobUrl, work))).toEqual({
    problem: 'unreadable',
  });
  expect(
    linkedSource(sources, params('https://pod.example/carol', shop)),
  ).toEqual({
    problem: 'not-connected',
  });
  expect(linkedSource(sources, '?pod=' + encodeURIComponent(pod))).toEqual({
    problem: 'invalid',
  });
  // Every row links to its own source.
  expect(screen.getByRole('link', { name: 'Soap' }).getAttribute('href')).toBe(
    link,
  );
});
