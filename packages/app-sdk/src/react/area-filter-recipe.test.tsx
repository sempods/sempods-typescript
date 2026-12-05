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
  useDraftGuard,
  type ContextSourceList,
} from '@sempods/app-sdk/react';
import {
  AreaOverview,
  LinkedTask,
  linkedSource,
  taskLink,
  type AreaRow,
} from '../../../../examples/todo/recipes/area-filter.js';
import { taskFields } from '../../../../examples/todo/src/domain.js';
import type { BrowserRuntime } from '../runtime/types.js';
import {
  catalogue,
  deferred,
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
let setDirty: (dirty: boolean) => void;
let sources: ContextSourceList;
function Host() {
  const [rows, set] = useState<readonly AreaRow[]>([]);
  setRows = set;
  // Another unsaved draft of the app, which a Pod change asks about.
  const [dirty, setOwn] = useState(false);
  setDirty = setOwn;
  useDraftGuard(dirty, () => setOwn(false));
  sources = useContextSources();
  return <AreaOverview rows={rows} />;
}

/** Alice and Bob signed in, Bob active, each with their own tasks. */
async function setup() {
  const { f, runtime, other } = await twoPods((r) => void runtimes.push(r));
  const alice = f.id;
  const bob = other.id;
  const bobAreas = {
    list: [shop, garden],
    writable: null as string[] | null,
    answer: null as (() => Promise<Response>) | null,
  };
  f.setCatalogue(async (url) =>
    url.startsWith(bobUrl)
      ? (bobAreas.answer?.() ??
        catalogue(bobAreas.list, bobAreas.writable ?? bobAreas.list, bobUrl))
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
  // Writes of these resources reach the Pod, but their answer is lost.
  const unconfirmed = new Set<string>();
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
    if (unconfirmed.has(iri)) return new Response(null, { status: 202 });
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
  await waitFor(() =>
    expect(options()).toEqual(
      expect.arrayContaining([
        'Tasks · pod.example/alice',
        'Tasks · pod.example/bob',
      ]),
    ),
  );
  return { runtime, alice, bob, writes, bobAreas, unconfirmed, rows };
}

/** A source control's trigger, by the visible label that names it. */
const control = (label: string) => {
  const labels = screen.getByText(label, { selector: 'span' }).id;
  return screen
    .getAllByRole('button')
    .find((b) =>
      b.getAttribute('aria-labelledby')?.split(' ').includes(labels),
    )!;
};
/** What a control shows as its value. */
const shown = (label: string) =>
  control(label).querySelector('[data-slot=select-value]')!.textContent;
/** Opens a control, reads its options and Pod groups, and closes it. */
const listed = (label: string) => {
  fireEvent.click(control(label));
  const list = screen.getByRole('listbox');
  const result = {
    options: within(list)
      .getAllByRole('option')
      .map((o) => o.textContent ?? ''),
    groups: [...list.querySelectorAll('[data-slot=select-label]')].map(
      (g) => g.textContent,
    ),
  };
  fireEvent.keyDown(list, { key: 'Escape' });
  return result;
};
const options = () =>
  listed('Area').options.map((text) => text.replace(/ · Read only$/, ''));
const choose = (text: string) => {
  fireEvent.click(control('Area'));
  fireEvent.click(
    within(screen.getByRole('listbox'))
      .getAllByRole('option')
      .find((o) => o.textContent?.startsWith(text))!,
  );
};
const titles = () =>
  screen
    .queryAllByRole('checkbox')
    .map((box) => box.getAttribute('aria-label')?.split(' · ')[0])
    .sort();
/** The badges under the rows' titles. */
const rowBadges = () =>
  [...document.querySelectorAll('li [data-slot=source-badge]')].map(
    (b) => b.textContent,
  );

it('starts on All areas, lists every readable area by its source and filters without selecting', async () => {
  const { runtime } = await setup();
  const before = runtime.getSnapshot().map((c) => c.selectedContext ?? null);
  expect(shown('Area')).toBe('All areas');
  // Equal labels on two Pods read apart; empty and read-only areas count.
  // In connection order, which the runtime decides.
  expect(options()[0]).toBe('All areas');
  expect(options().slice(1).sort()).toEqual([
    'Garden · pod.example/bob',
    'Home · pod.example/alice',
    'Tasks · pod.example/alice',
    'Tasks · pod.example/bob',
  ]);
  const { groups, options: texts } = listed('Area');
  expect(groups.sort()).toEqual(['pod.example/alice', 'pod.example/bob']);
  expect(texts.find((t) => t.startsWith('Home'))).toBe(
    'Home · pod.example/alice · Read only',
  );
  expect(titles()).toEqual(['Bread', 'Call Ann', 'Eggs', 'Milk', 'Soap']);
  expect(screen.getByRole('heading', { name: 'Open (2)' })).toBeTruthy();
  // All areas: each row names its source, by badge and in its name.
  expect(rowBadges().sort()).toEqual([
    'Home · pod.example/alice',
    'Tasks · pod.example/alice',
    'Tasks · pod.example/alice',
    'Tasks · pod.example/bob',
    'Tasks · pod.example/bob',
  ]);
  expect(
    screen.getByRole('checkbox', { name: 'Soap · Tasks · pod.example/bob' }),
  ).toBeTruthy();
  choose('Tasks · pod.example/alice');
  expect(titles()).toEqual(['Bread', 'Milk']);
  // One area: the header names it, the rows do not repeat it.
  expect(rowBadges()).toEqual([]);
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
  expect(shown('Save in')).toBe('Choose an area');
  // Only writable areas are destinations, never the read-only filter.
  const destinations = listed('Save in');
  expect(destinations.groups.sort()).toEqual([
    'pod.example/alice',
    'pod.example/bob',
  ]);
  expect(destinations.options.sort()).toEqual([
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
  const add = screen.getByRole('button', {
    name: 'Add in Tasks · pod.example/alice',
  });
  // A long destination wraps and grows the button, never the page.
  const classes = add.className.split(' ');
  expect(classes).toEqual(
    expect.arrayContaining(['h-auto', 'max-w-full', 'whitespace-normal']),
  );
  expect(classes).not.toContain('h-14');
  expect(classes).not.toContain('whitespace-nowrap');
  fireEvent.click(add);
  await waitFor(() =>
    expect(
      runtime.getSnapshot().find((c) => c.id === alice)?.selectedContext,
    ).toBe(work),
  );
  const own = await screen.findByLabelText('Title');
  await waitFor(() => expect((own as HTMLInputElement).disabled).toBe(false));
  fireEvent.change(own, { target: { value: 'Butter' } });
  fireEvent.click(screen.getByRole('button', { name: 'Add task' }));
  await waitFor(() =>
    expect(writes).toEqual(['PUT Tasks bob', 'PUT Tasks alice']),
  );
  // The filter stays as it was.
  expect(shown('Area')).toBe('Tasks · pod.example/alice');
});

it('keeps a draft while its area reloads', async () => {
  const { runtime, bob, bobAreas } = await setup();
  choose('Tasks · pod.example/bob');
  const field = await screen.findByLabelText('Title');
  await waitFor(() => expect((field as HTMLInputElement).disabled).toBe(false));
  fireEvent.change(field, { target: { value: 'Rake' } });
  bobAreas.answer = () => Promise.resolve(new Response(null, { status: 500 }));
  await act(() => runtime.loadContexts(bob).catch(() => {}));
  await waitFor(() =>
    expect(sources.pods.find((p) => p.connectionId === bob)?.status).toBe(
      'failed',
    ),
  );
  expect((screen.getByLabelText('Title') as HTMLInputElement).value).toBe(
    'Rake',
  );
});

it.each([
  [
    'becomes read-only',
    (areas: { writable: string[] | null }) => void (areas.writable = [garden]),
  ],
  [
    'is no longer listed',
    (areas: { list: string[] }) => void (areas.list = [garden]),
  ],
] as const)(
  'keeps a typed task while its area %s, and sends it once the area takes it again',
  async (_case, revoke) => {
    const { runtime, bob, bobAreas, writes } = await setup();
    choose('Tasks · pod.example/bob');
    const field = await screen.findByLabelText('Title');
    await waitFor(() =>
      expect((field as HTMLInputElement).disabled).toBe(false),
    );
    fireEvent.change(field, { target: { value: 'Rake' } });
    revoke(bobAreas as never);
    await act(() => runtime.loadContexts(bob));
    await screen.findByText(
      'This area cannot take new tasks right now; the task waits here.',
    );
    expect((screen.getByLabelText('Title') as HTMLInputElement).value).toBe(
      'Rake',
    );
    expect(screen.getByText('Save in').textContent).toContain(
      'Tasks · pod.example/bob',
    );
    await waitFor(() =>
      expect(
        (screen.getByRole('button', { name: 'Add task' }) as HTMLButtonElement)
          .disabled,
      ).toBe(true),
    );
    // Access comes back: the same draft, sendable again.
    bobAreas.list = [shop, garden];
    bobAreas.writable = null;
    await act(() => runtime.loadContexts(bob));
    await waitFor(() =>
      expect(
        screen.queryByText(
          'This area cannot take new tasks right now; the task waits here.',
        ),
      ).toBeNull(),
    );
    expect((screen.getByLabelText('Title') as HTMLInputElement).value).toBe(
      'Rake',
    );
    await waitFor(() =>
      expect(
        (screen.getByRole('button', { name: 'Add task' }) as HTMLButtonElement)
          .disabled,
      ).toBe(false),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Add task' }));
    await waitFor(() => expect(writes).toEqual(['PUT Tasks bob']));
  },
);

it('returns to All areas when the filtered area goes away, and stays there', async () => {
  const { runtime, bob, bobAreas } = await setup();
  choose('Garden');
  expect(titles()).toEqual([]);
  bobAreas.list = [shop];
  await act(() => runtime.loadContexts(bob));
  await screen.findByText('That area is no longer available; showing all.');
  expect(shown('Area')).toBe('All areas');
  expect(titles()).toEqual(['Bread', 'Call Ann', 'Eggs', 'Milk', 'Soap']);
  // The area comes back: the view does not narrow again by itself.
  bobAreas.list = [shop, garden];
  await act(() => runtime.loadContexts(bob));
  await waitFor(() => expect(options()).toContain('Garden · pod.example/bob'));
  expect(shown('Area')).toBe('All areas');
  expect(titles()).toHaveLength(5);
  choose('Tasks · pod.example/bob');
  expect(
    screen.queryByText('That area is no longer available; showing all.'),
  ).toBeNull();
});

it('drops the rows of an area that can no longer be read, with their counts', async () => {
  const { runtime, bob, bobAreas } = await setup();
  choose('Tasks · pod.example/bob');
  expect(titles()).toEqual(['Eggs', 'Soap']);
  bobAreas.list = [garden];
  await act(() => runtime.loadContexts(bob));
  await screen.findByText('That area is no longer available; showing all.');
  expect(titles()).toEqual(['Bread', 'Call Ann', 'Milk']);
  expect(screen.getByRole('heading', { name: 'Open (1)' })).toBeTruthy();
  expect(screen.getByRole('heading', { name: 'Done (2)' })).toBeTruthy();
});

it('keeps a removed area out of All areas while its Pod reloads or the reload fails', async () => {
  const { runtime, bob, bobAreas } = await setup();
  bobAreas.list = [garden];
  await act(() => runtime.loadContexts(bob));
  await waitFor(() => expect(titles()).toEqual(['Bread', 'Call Ann', 'Milk']));
  // The listing read last still says the area is gone.
  const held = deferred<Response>();
  bobAreas.answer = () => held.promise;
  act(() => void runtime.loadContexts(bob).catch(() => {}));
  await waitFor(() =>
    expect(sources.pods.find((p) => p.connectionId === bob)?.status).toBe(
      'loading',
    ),
  );
  expect(titles()).toEqual(['Bread', 'Call Ann', 'Milk']);
  await act(async () => held.resolve(new Response(null, { status: 500 })));
  await waitFor(() =>
    expect(sources.pods.find((p) => p.connectionId === bob)?.status).toBe(
      'failed',
    ),
  );
  expect(titles()).toEqual(['Bread', 'Call Ann', 'Milk']);
  expect(screen.getByRole('heading', { name: 'Open (1)' })).toBeTruthy();
  // A read that lists it again brings its rows back.
  bobAreas.answer = null;
  bobAreas.list = [shop, garden];
  await act(() => runtime.loadContexts(bob));
  await waitFor(() => expect(titles()).toHaveLength(5));
});

it('keeps the badges of a kept listing when a reload fails', async () => {
  const { runtime, bob, bobAreas } = await setup();
  bobAreas.answer = async () => new Response(null, { status: 500 });
  await act(() => runtime.loadContexts(bob).catch(() => {}));
  await waitFor(() =>
    expect(sources.pods.find((p) => p.connectionId === bob)?.status).toBe(
      'failed',
    ),
  );
  expect(titles()).toEqual(['Bread', 'Call Ann', 'Eggs', 'Milk', 'Soap']);
  expect(
    screen.getByRole('checkbox', { name: 'Eggs · Tasks · pod.example/bob' }),
  ).toBeTruthy();
});

it('keeps the notice of a row the filter hides', async () => {
  const { unconfirmed, writes } = await setup();
  unconfirmed.add('urn:eggs');
  const eggs = screen.getByRole('checkbox', {
    name: 'Eggs · Tasks · pod.example/bob',
  });
  await waitFor(() => expect((eggs as HTMLInputElement).disabled).toBe(false));
  fireEvent.click(eggs);
  expect(await screen.findByText(/The result is unconfirmed/)).toBeTruthy();
  expect(writes).toHaveLength(1);
  choose('Tasks · pod.example/alice');
  expect(titles()).toEqual(['Bread', 'Milk']);
  // Outside the lists, with its recovery.
  expect(screen.getByText(/The result is unconfirmed/)).toBeTruthy();
});

it('links a task by its exact source and resolves only that source', async () => {
  const { runtime, bob, bobAreas } = await setup();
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
  ).toEqual({ problem: 'not-connected' });
  expect(linkedSource(sources, '?pod=' + encodeURIComponent(pod))).toEqual({
    problem: 'invalid',
  });
  // While that Pod reads its Contexts, neither an unlisted Context nor one
  // it listed before is known: the new read may no longer list it.
  const later = params(bobUrl, bobUrl + '/_system/contexts/later');
  const held = deferred<Response>();
  bobAreas.answer = () => held.promise;
  act(() => void runtime.loadContexts(bob).catch(() => {}));
  await waitFor(() =>
    expect(linkedSource(sources, later)).toEqual({ problem: 'pending' }),
  );
  expect(linkedSource(sources, link)).toEqual({ problem: 'pending' });
  bobAreas.answer = null;
  await act(async () =>
    held.resolve(catalogue([shop, garden], [shop, garden], bobUrl)),
  );
  await waitFor(() =>
    expect(linkedSource(sources, later)).toEqual({ problem: 'unreadable' }),
  );
  // A failed reload keeps the area for its rows, but not for a link.
  bobAreas.answer = async () => new Response(null, { status: 500 });
  await act(() => runtime.loadContexts(bob).catch(() => {}));
  await waitFor(() =>
    expect(linkedSource(sources, link)).toEqual({ problem: 'failed' }),
  );
  expect(sources.of({ connection: bob, context: shop })?.key).toBe(tasks.key);
  bobAreas.answer = null;
  await act(() => runtime.loadContexts(bob));
  await waitFor(() =>
    expect(linkedSource(sources, link)).toEqual({
      source: expect.objectContaining({ key: tasks.key }),
      task: 'urn:soap',
    }),
  );
  // A resolved link hands its exact task to the app's focused view.
  const view = (search: string) =>
    render(
      <LinkedTask sources={sources} search={search}>
        {({ source, task }) => (
          <p data-testid="linked">{`${task} in ${source.key}`}</p>
        )}
      </LinkedTask>,
    );
  view(link);
  view(taskLink(tasks, 'urn:eggs'));
  expect(screen.getAllByTestId('linked').map((p) => p.textContent)).toEqual([
    `urn:soap in ${tasks.key}`,
    `urn:eggs in ${tasks.key}`,
  ]);
  // Every row links to its own source.
  expect(
    screen
      .getByRole('link', { name: 'Soap · Tasks · pod.example/bob' })
      .getAttribute('href'),
  ).toBe(link);
});

it('reports nothing when the person declines to leave a draft for another Pod', async () => {
  const { runtime, alice, writes } = await setup();
  act(() => setDirty(true));
  choose('Tasks · pod.example/alice');
  fireEvent.click(
    screen.getByRole('button', { name: 'Add in Tasks · pod.example/alice' }),
  );
  const question = await screen.findByRole('alertdialog');
  fireEvent.click(
    within(question).getByRole('button', { name: 'Keep editing' }),
  );
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  expect(
    runtime.getSnapshot().find((c) => c.id === alice)?.selectedContext ?? null,
  ).toBeNull();
  // Declined is the person's choice, not a failure.
  expect(
    screen.queryByText('That area could not be opened for adding.'),
  ).toBeNull();
  expect(
    screen.getByRole('button', { name: 'Add in Tasks · pod.example/alice' }),
  ).toBeTruthy();
  expect(writes).toEqual([]);
});

it('keeps a typed task when the filter shows another area and comes back', async () => {
  await setup();
  choose('Tasks · pod.example/bob');
  const field = await screen.findByLabelText('Title');
  await waitFor(() => expect((field as HTMLInputElement).disabled).toBe(false));
  fireEvent.change(field, { target: { value: 'Rake' } });
  choose('Garden');
  // The typed task keeps its destination, not the filter's empty area.
  expect(screen.getByText('Save in').textContent).toContain(
    'Tasks · pod.example/bob',
  );
  expect((screen.getByLabelText('Title') as HTMLInputElement).value).toBe(
    'Rake',
  );
  choose('Tasks · pod.example/bob');
  expect((screen.getByLabelText('Title') as HTMLInputElement).value).toBe(
    'Rake',
  );
});
