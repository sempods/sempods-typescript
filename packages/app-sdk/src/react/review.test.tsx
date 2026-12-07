// @vitest-environment jsdom
/**
 * `ResourceEditor`'s review (#437): a heading before the fields names the
 * decision, the fields that differ come first and every field on demand, a
 * field continuing takes from the Pod says so (`Review.edited`), and the
 * actions end with Continue. The person's own Save or Delete moves the focus
 * to the heading; a review a read opens or one shown again takes nothing.
 * The editor's commands decide; writes stay conditional.
 */
import { webcrypto } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { Activity, useState, type ReactNode } from 'react';
import {
  fields,
  text,
  type EditState,
  type ResourceEditor as Editor,
  type Review,
  type SaveOutcome,
  type TextVariant,
} from '@sempods/client-sdk/edit';
import type { JsonLd } from '@sempods/client-sdk';
import {
  ResourceEditor,
  SempodsProvider,
  TargetScreen,
  useResourceEditor,
  useSelection,
} from './index.js';
import { sameShown } from './comparison.js';
import type { UiMessages } from '../locale.js';
import type { BrowserRuntime } from '../runtime/types.js';
import { fixture, resourceIri } from '../runtime/fixture.test.js';

const taskFields = fields(
  {
    title: text('urn:title', { language: null }),
    note: text('urn:note', { language: null, optional: true }),
  },
  { type: 'urn:Task' },
);
type Task = { readonly title: string; readonly note?: string | undefined };

const runtimes: BrowserRuntime[] = [];
const hosts: Element[] = [];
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
  hosts.splice(0).forEach((host) => host.remove());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const literal = (value: string) => [{ '@value': value }];
/**
 * A task on a Pod that answers conditional writes as a Pod does: a stale
 * `If-Match` is a 412. `other` is a second writer.
 */
async function setup({
  copy = false,
  framed = false,
  afterWrite,
  before,
  shadow = false,
}: {
  /** A copy of the `fields()` definition: continuing keeps the whole draft. */
  readonly copy?: boolean;
  readonly framed?: boolean;
  /** A second writer right after each accepted write. */
  readonly afterWrite?: (pod: { title: string; version: number }) => void;
  /** Controls before the fields. */
  readonly before?: ReactNode;
  /** Mounted inside a shadow root. */
  readonly shadow?: boolean;
} = {}) {
  const f = fixture();
  const session = await f.login();
  runtimes.push(session.runtime);
  const pod = { version: 1, title: 'One', note: '' };
  const writes: { readonly match: string | null; readonly body: JsonLd }[] = [];
  f.setResource(async (url, init) => {
    if (resourceIri(url) !== 'urn:one')
      return new Response(null, { status: 404 });
    if ((init?.method ?? 'GET') === 'GET')
      return Response.json(
        {
          '@id': 'urn:one',
          '@type': ['urn:Task'],
          'urn:title': literal(pod.title),
          ...(pod.note ? { 'urn:note': literal(pod.note) } : {}),
        } satisfies JsonLd,
        { headers: { etag: `"v${pod.version}"` } },
      );
    const match = new Headers(init?.headers).get('if-match');
    const body = JSON.parse(String(init?.body)) as JsonLd;
    writes.push({ match, body });
    if (match !== `"v${pod.version}"`)
      return new Response(null, { status: 412 });
    const value = (key: string) =>
      (body[key] as [{ '@value': string }] | null | undefined)?.[0]?.['@value'];
    if ('urn:title' in body) pod.title = value('urn:title') ?? '';
    if ('urn:note' in body) pod.note = value('urn:note') ?? '';
    pod.version++;
    afterWrite?.(pod);
    return new Response(null, { status: 204 });
  });
  const definition = copy ? { ...taskFields } : taskFields;
  const api = {} as {
    selection: ReturnType<typeof useSelection<string>>;
    editor: Editor<Task, Task> | null;
    show: (visible: boolean) => void;
  };
  function Screen() {
    api.selection = useSelection();
    const editor = useResourceEditor(
      api.selection.selected,
      definition,
    ) as Editor<Task, Task> | null;
    api.editor = editor;
    if (!api.selection.selected) return <p>Closed</p>;
    return (
      <ResourceEditor
        editor={editor}
        presentation="plain"
        labels={{ title: 'Title', note: 'Note' }}
      >
        {(draft, change) => (
          <>
            {before}
            <label>
              Title
              <input
                value={draft.title}
                onChange={(e) => change({ ...draft, title: e.target.value })}
              />
            </label>
            <label>
              Note
              <textarea
                value={draft.note ?? ''}
                onChange={(e) => change({ ...draft, note: e.target.value })}
              />
            </label>
          </>
        )}
      </ResourceEditor>
    );
  }
  function Shown({ children }: { readonly children: ReactNode }) {
    const [visible, setVisible] = useState(true);
    api.show = setVisible;
    return (
      <Activity mode={visible ? 'visible' : 'hidden'}>{children}</Activity>
    );
  }
  let mount: HTMLElement | undefined;
  let focusRoot: DocumentOrShadowRoot = document;
  if (shadow) {
    const host = document.body.appendChild(document.createElement('div'));
    hosts.push(host);
    const root = host.attachShadow({ mode: 'open' });
    mount = root.appendChild(document.createElement('div'));
    focusRoot = root;
  }
  const view = mount ? within(mount) : screen;
  render(
    <SempodsProvider runtime={session.runtime}>
      <TargetScreen>
        <div data-sempods-frame={framed ? '' : undefined}>
          <Shown>
            <Screen />
          </Shown>
        </div>
      </TargetScreen>
    </SempodsProvider>,
    mount ? { container: mount } : {},
  );
  await waitFor(() => expect(api.selection).toBeDefined());
  await act(async () => {
    await api.selection.select('urn:one');
  });
  await view.findByLabelText('Title');
  return {
    pod,
    writes,
    api,
    view,
    /** The focused element in the editor's own document or shadow root. */
    active: () => focusRoot.activeElement,
    field: (name: 'Title' | 'Note') =>
      view.getByLabelText(name) as HTMLInputElement,
    /** A second writer changes the task on the Pod. */
    other: (change: { readonly title?: string; readonly note?: string }) => {
      Object.assign(pod, change);
      pod.version++;
    },
  };
}

const CHANGED = 'Keep your changes or use the pod’s version?';
const KEEPS = 'Continuing keeps the pod’s value';
/** Each row of a list as `label: draft | current (note)`. */
function pairs(list: Element | null) {
  return [...(list?.querySelectorAll(':scope > div') ?? [])].map((row) => {
    const [mine, current] = [
      ...row.querySelectorAll(':scope > dd > .sp-sdk-pair > div > dd'),
    ];
    const note = row.querySelector('.sp-sdk-note')?.textContent;
    return `${row.querySelector(':scope > dt')!.textContent}: ${mine!.textContent} | ${current!.textContent}${note ? ` (${note})` : ''}`;
  });
}
const review = () => document.querySelector('[data-sempods-ui="review"]')!;
const differing = () =>
  pairs(review().querySelector(':scope > dl[data-sempods-ui="comparison"]'));
const all = () =>
  pairs(
    review().querySelector(
      ':scope > details > dl[data-sempods-ui="comparison"]',
    ),
  );
/** The review's actions as `label` or `label (primary)`, `[off]` if disabled. */
const actions = () =>
  [
    ...review().querySelectorAll<HTMLButtonElement>(
      ':scope > .sp-sdk-actions > button',
    ),
  ].map(
    (b) =>
      `${b.textContent}${b.classList.contains('sp-sdk-primary') ? ' (primary)' : ''}${b.disabled ? ' [off]' : ''}`,
  );
const button = (name: string) => screen.getByRole('button', { name });
/** The review's explanation and hint: the description of its heading. */
const described = () =>
  review()
    .querySelector(':scope > h3')!
    .getAttribute('aria-describedby')!
    .split(' ')
    .map((id) => document.getElementById(id)!.textContent);
const CONFLICT = 'The pod has changed. Compare before continuing.';

/** Saves a changed note while another writer renamed the task and left a note. */
async function conflict(options: Parameters<typeof setup>[0] = {}) {
  const t = await setup(options);
  fireEvent.change(t.field('Note'), { target: { value: 'Mine' } });
  t.other({ title: 'Theirs', note: 'Their note' });
  fireEvent.click(button('Save'));
  const heading = await screen.findByRole('heading', { name: CHANGED });
  await waitFor(() => expect(document.activeElement).toBe(heading));
  return { ...t, heading };
}

it('puts the decision before the fields, with what continuing keeps from a fields() draft', async () => {
  const { heading, writes, pod, field } = await conflict();
  const editor = document.querySelector('[data-sempods-ui="editor"]')!;
  // The review is the editor's first part, named by its heading.
  expect(editor.firstElementChild).toBe(review());
  expect(review().nextElementSibling?.tagName).toBe('FIELDSET');
  expect(screen.getByRole('region', { name: CHANGED })).toBe(review());
  expect(heading.getAttribute('tabindex')).toBe('-1');
  // The focused heading reads the explanation and hint as its description.
  expect(described()).toEqual([CONFLICT, HINT]);
  // The person changed the note; the title only differs because the Pod's
  // changed, so continuing takes it from there: listed after the note.
  expect(differing()).toEqual([
    'Note: Mine | Their note',
    `Title: One | Theirs (${KEEPS})`,
  ]);
  expect(all()).toEqual([
    `Title: One | Theirs (${KEEPS})`,
    'Note: Mine | Their note',
  ]);
  expect(review().querySelector('details')!.open).toBe(false);
  expect(actions()).toEqual([
    'Check current version',
    'Use the pod’s version',
    'Continue with my changes (primary)',
  ]);
  // Save stays unavailable until the person continues.
  expect((button('Save') as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(button('Continue with my changes'));
  // Continuing builds on the Pod's version and says so; Save takes the focus.
  await waitFor(() => expect(document.activeElement).toBe(button('Save')));
  expect(screen.getByRole('status').textContent).toBe(
    'Your changes now build on the pod’s version. Save to store them.',
  );
  expect(review()).toBeNull();
  expect(field('Title').value).toBe('Theirs');
  expect(field('Note').value).toBe('Mine');
  expect(writes).toHaveLength(1);
  fireEvent.click(button('Save'));
  await waitFor(() => expect(writes).toHaveLength(2));
  // One conditional write on the compared version keeps the other title.
  expect(writes[1]!.match).toBe('"v2"');
  await waitFor(() =>
    expect(pod).toMatchObject({ title: 'Theirs', note: 'Mine' }),
  );
});

it('says that continuing a copied definition keeps the whole draft, the old title included', async () => {
  const { writes, pod } = await conflict({ copy: true });
  // No evidence of the person's own edits: no row claims the Pod's value.
  expect(differing()).toEqual([
    'Title: One | Theirs',
    'Note: Mine | Their note',
  ]);
  expect(review().textContent).not.toContain(KEEPS);
  fireEvent.click(button('Continue with my changes'));
  await waitFor(() => expect(document.activeElement).toBe(button('Save')));
  fireEvent.click(button('Save'));
  await waitFor(() => expect(writes).toHaveLength(2));
  expect(writes[1]!.match).toBe('"v2"');
  // As the comparison showed: the draft's title goes back over the rename.
  await waitFor(() =>
    expect(pod).toMatchObject({ title: 'One', note: 'Mine' }),
  );
});

it('keeps its rows while the person edits and recomputes them for a new comparison', async () => {
  const { field, other } = await conflict();
  // The title now matches the Pod's and is the person's own edit: its row
  // stays where it was, with live values and without the note.
  fireEvent.change(field('Title'), { target: { value: 'Theirs' } });
  expect(differing()).toEqual([
    'Note: Mine | Their note',
    'Title: Theirs | Theirs',
  ]);
  fireEvent.change(field('Title'), { target: { value: 'Mine too' } });
  expect(differing()).toEqual([
    'Note: Mine | Their note',
    'Title: Mine too | Theirs',
  ]);
  // Check again: the focus stays on the button, the rows follow the new version.
  other({ note: 'Mine' });
  const check = button('Check current version');
  check.focus();
  fireEvent.click(check);
  await waitFor(() =>
    expect(differing()).toEqual(['Title: Mine too | Theirs']),
  );
  expect(document.activeElement).toBe(check);
});

it("uses the pod's version without writing and moves the focus to the first field", async () => {
  const { writes, field } = await conflict();
  fireEvent.click(button('Use the pod’s version'));
  await waitFor(() => expect(document.activeElement).toBe(field('Title')));
  expect(review()).toBeNull();
  expect(field('Title').value).toBe('Theirs');
  expect(field('Note').value).toBe('Their note');
  expect((button('Save') as HTMLButtonElement).disabled).toBe(true);
  expect(screen.queryByRole('status')).toBeNull();
  expect(writes).toHaveLength(1);
});

it('continuing a draft that equals the Pod moves the focus to the first field', async () => {
  const { field } = await conflict();
  fireEvent.change(field('Title'), { target: { value: 'Theirs' } });
  fireEvent.change(field('Note'), { target: { value: 'Their note' } });
  fireEvent.click(button('Continue with my changes'));
  // Nothing to save: Save stays unavailable, so the first field.
  await waitFor(() => expect(document.activeElement).toBe(field('Title')));
});

it('a review a read opens, or one shown again, takes no focus and stays an alert', async () => {
  const t = await setup();
  fireEvent.change(t.field('Note'), { target: { value: 'Mine' } });
  t.field('Note').focus();
  t.other({ note: 'Their note' });
  await act(() => t.api.editor!.refresh());
  const shown = await screen.findByRole('region', { name: CHANGED });
  expect(document.activeElement).toBe(t.field('Note'));
  expect(within(shown).getByRole('alert').textContent).toBe(
    'The pod has changed. Compare before continuing.',
  );
  // Hidden and shown again (a reopened draft): the same review, no focus.
  act(() => t.api.show(false));
  act(() => t.api.show(true));
  await act(async () => {});
  expect(screen.getByRole('region', { name: CHANGED })).toBeTruthy();
  expect(document.activeElement).not.toBe(
    screen.getByRole('heading', { name: CHANGED }),
  );
});

it('an own review hidden before it showed takes no focus when shown again', async () => {
  const t = await setup();
  fireEvent.change(t.field('Note'), { target: { value: 'Mine' } });
  t.other({ note: 'Their note' });
  t.field('Note').focus();
  fireEvent.click(button('Save'));
  act(() => t.api.show(false));
  await waitFor(() => expect(t.writes).toHaveLength(1));
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
  });
  act(() => t.api.show(true));
  await act(async () => {});
  const heading = screen.getByRole('heading', { name: CHANGED });
  expect(document.activeElement).not.toBe(heading);
  // Its heading never took the focus: the review is announced.
  expect(within(review() as HTMLElement).getByRole('alert').textContent).toBe(
    CONFLICT,
  );
});

it("an own review's explanation is no alert before its heading took the focus", async () => {
  const t = await setup();
  // Every alert the page gets, also one replaced in a later render.
  const alerts: string[] = [];
  const observer = new MutationObserver((records) => {
    for (const record of records)
      for (const node of record.addedNodes)
        if (node instanceof Element)
          for (const alert of [
            ...(node.matches('[role="alert"]') ? [node] : []),
            ...node.querySelectorAll('[role="alert"]'),
          ])
            alerts.push(alert.textContent ?? '');
  });
  observer.observe(document.body, { childList: true, subtree: true });
  try {
    fireEvent.change(t.field('Note'), { target: { value: 'Mine' } });
    t.other({ title: 'Theirs', note: 'Their note' });
    fireEvent.click(button('Save'));
    const heading = await screen.findByRole('heading', { name: CHANGED });
    await waitFor(() => expect(document.activeElement).toBe(heading));
    await act(async () => {});
  } finally {
    observer.disconnect();
  }
  expect(alerts).toEqual([]);
});

it('an own review shown again after its heading had the focus is announced', async () => {
  const t = await conflict();
  expect(within(review() as HTMLElement).queryByRole('alert')).toBeNull();
  t.field('Note').focus();
  act(() => t.api.show(false));
  act(() => t.api.show(true));
  await act(async () => {});
  expect(within(review() as HTMLElement).getByRole('alert').textContent).toBe(
    CONFLICT,
  );
  expect(document.activeElement).not.toBe(t.heading);
});

it('a review that the read after a stored write opens is announced and takes no focus', async () => {
  // Another client renames the task right after this save is stored.
  const t = await setup({
    afterWrite: (pod) => {
      pod.title = 'Theirs';
      pod.version++;
    },
  });
  fireEvent.change(t.field('Note'), { target: { value: 'Mine' } });
  t.field('Note').focus();
  fireEvent.click(button('Save'));
  await screen.findByRole('region', { name: CHANGED });
  await waitFor(() =>
    expect(within(review() as HTMLElement).getByRole('alert').textContent).toBe(
      CONFLICT,
    ),
  );
  expect(document.activeElement).toBe(t.field('Note'));
  expect(t.writes).toHaveLength(1);
});

it("an own review whose heading refuses the focus is announced and comes into a frame's view", async () => {
  const scrolled: { element: Element; options: unknown }[] = [];
  Element.prototype.scrollIntoView = function (options?: unknown) {
    scrolled.push({ element: this as Element, options });
  };
  // An engine that does not focus the heading (a host's focus trap).
  HTMLHeadingElement.prototype.focus = () => {};
  try {
    const t = await setup({ framed: true });
    fireEvent.change(t.field('Note'), { target: { value: 'Mine' } });
    t.other({ title: 'Theirs', note: 'Their note' });
    fireEvent.click(button('Save'));
    await waitFor(() =>
      expect(
        within(review() as HTMLElement).getByRole('alert').textContent,
      ).toBe(CONFLICT),
    );
    await act(async () => {});
    expect(scrolled.at(-1)).toEqual({
      element: review(),
      options: expect.objectContaining({ block: 'nearest' }),
    });
  } finally {
    delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    delete (HTMLHeadingElement.prototype as { focus?: unknown }).focus;
  }
});

it("a review that the read after a stored write opens comes into a frame's view", async () => {
  const scrolled: { element: Element; options: unknown }[] = [];
  Element.prototype.scrollIntoView = function (options?: unknown) {
    scrolled.push({ element: this as Element, options });
  };
  try {
    const t = await setup({
      framed: true,
      afterWrite: (pod) => {
        pod.title = 'Theirs';
        pod.version++;
      },
    });
    fireEvent.change(t.field('Note'), { target: { value: 'Mine' } });
    fireEvent.click(button('Save'));
    await waitFor(() =>
      expect(within(review() as HTMLElement).getByRole('alert')).toBeTruthy(),
    );
    await act(async () => {});
    // The review, not the "Saved" notice after it, is the newest message.
    expect(scrolled.at(-1)).toEqual({
      element: review(),
      options: expect.objectContaining({ block: 'nearest' }),
    });
  } finally {
    delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
  }
});

it("announces what checking an own review's current version finds", async () => {
  const { other } = await conflict();
  expect(within(review() as HTMLElement).queryByRole('alert')).toBeNull();
  // The other client takes the draft's values: nothing differs any more.
  other({ title: 'One', note: 'Mine' });
  const check = button('Check current version');
  check.focus();
  fireEvent.click(check);
  await waitFor(() =>
    expect(within(review() as HTMLElement).getByRole('alert').textContent).toBe(
      'The pod has a newer version; the fields here match it.',
    ),
  );
  expect(document.activeElement).toBe(check);
  // The other client changes the note again: the first text is back, and
  // announced too.
  other({ note: 'Their note' });
  fireEvent.click(check);
  await waitFor(() =>
    expect(within(review() as HTMLElement).getByRole('alert').textContent).toBe(
      CONFLICT,
    ),
  );
  expect(document.activeElement).toBe(check);
});

it('says the fields match a newer version only while they do', async () => {
  const t = await setup();
  // Both clients write the same note: the save is refused, nothing differs.
  fireEvent.change(t.field('Note'), { target: { value: 'Mine' } });
  t.other({ note: 'Mine' });
  fireEvent.click(button('Save'));
  await screen.findByRole('heading', { name: CHANGED });
  expect(described()).toEqual([
    'The pod has a newer version; the fields here match it.',
  ]);
  expect(differing()).toEqual([]);
  // Typing again: the text follows the values; the rows stay as they were.
  fireEvent.change(t.field('Note'), { target: { value: 'Mine again' } });
  expect(described()).toEqual([CONFLICT, HINT]);
  expect(differing()).toEqual([]);
  expect(all()).toEqual(['Title: One | One', 'Note: Mine again | Mine']);
});

it("the pod's version moves the focus past hidden, inert and unfocusable controls", async () => {
  const t = await conflict({
    before: (
      <>
        <div hidden>
          <input aria-label="Hidden" />
        </div>
        <div inert>
          <input aria-label="Inert" />
        </div>
        {/* An engine refuses the focus of a control it does not render. */}
        <input
          aria-label="Unrendered"
          ref={(input) => {
            if (input) input.focus = () => {};
          }}
        />
      </>
    ),
  });
  fireEvent.click(button('Use the pod’s version'));
  await waitFor(() => expect(document.activeElement).toBe(t.field('Title')));
});

it("the pod's version tries an editable region first, unless its tabindex is negative", async () => {
  // As in browsers, an editing host without tabindex reports tabIndex -1,
  // yet Tab reaches it. jsdom focuses none: what counts is that it is tried.
  const tried: string[] = [];
  const editable = (value: string, tabIndex?: number) => (
    <div
      tabIndex={tabIndex}
      ref={(div) => {
        if (!div) return;
        div.setAttribute('contenteditable', value);
        div.focus = () => void tried.push(`${value}${tabIndex ?? ''}`);
      }}
    />
  );
  const t = await conflict({
    before: (
      <>
        {editable('false')}
        {editable('true', -1)}
        {editable('')}
        {editable('plaintext-only')}
      </>
    ),
  });
  expect(
    [...document.querySelectorAll<HTMLElement>('[contenteditable]')].map(
      (div) => div.tabIndex,
    ),
  ).toEqual([-1, -1, -1, -1]);
  fireEvent.click(button('Use the pod’s version'));
  await waitFor(() => expect(document.activeElement).toBe(t.field('Title')));
  expect(tried).toEqual(['', 'plaintext-only']);
});

it("in a shadow root the heading takes the focus quietly and the pod's version focuses the first field", async () => {
  const t = await setup({ shadow: true });
  fireEvent.change(t.field('Note'), { target: { value: 'Mine' } });
  t.other({ title: 'Theirs', note: 'Their note' });
  fireEvent.click(t.view.getByRole('button', { name: 'Save' }));
  const heading = await t.view.findByRole('heading', { name: CHANGED });
  await waitFor(() => expect(t.active()).toBe(heading));
  await act(async () => {});
  const shown = heading.closest<HTMLElement>('[data-sempods-ui="review"]')!;
  expect(within(shown).queryByRole('alert')).toBeNull();
  fireEvent.click(
    t.view.getByRole('button', { name: 'Use the pod’s version' }),
  );
  await waitFor(() => expect(t.active()).toBe(t.field('Title')));
  await act(async () => {});
  expect(t.active()).toBe(t.field('Title'));
});

it('a second conflict after continuing takes the focus again', async () => {
  const { other, heading } = await conflict();
  fireEvent.click(button('Continue with my changes'));
  await waitFor(() => expect(document.activeElement).toBe(button('Save')));
  // The note again: a change of other fields alone would be saved alongside.
  other({ note: 'Third note' });
  fireEvent.click(button('Save'));
  const again = await screen.findByRole('heading', { name: CHANGED });
  expect(again).not.toBe(heading);
  await waitFor(() => expect(document.activeElement).toBe(again));
});

// The review of a custom editor in each state of the design's table.
type Case<T = Task> = {
  readonly review: Review<T>;
  readonly canDiscard?: boolean;
  readonly draft?: T;
};
const mine: Task = { title: 'Buy milk', note: 'Done' };
const theirs: Task = { title: 'Buy oat milk', note: 'Done' };
const cases: Record<string, Case> = {
  changed: {
    review: { kind: 'changed-on-pod', intent: 'save', mine, current: theirs },
  },
  removeChanged: {
    review: {
      kind: 'changed-on-pod',
      intent: 'remove',
      mine: null,
      current: theirs,
    },
  },
  unconfirmed: {
    review: {
      kind: 'unconfirmed',
      intent: 'save',
      mine,
      current: theirs,
      desiredObserved: false,
    },
  },
  observed: {
    review: {
      kind: 'unconfirmed',
      intent: 'save',
      mine,
      current: mine,
      desiredObserved: true,
    },
  },
  absent: {
    review: { kind: 'changed-on-pod', intent: 'save', mine, current: null },
    canDiscard: false,
  },
  unknown: {
    review: {
      kind: 'unconfirmed',
      intent: 'save',
      mine,
      current: undefined,
      desiredObserved: false,
    },
    canDiscard: false,
  },
  same: {
    review: {
      kind: 'changed-on-pod',
      intent: 'save',
      mine,
      current: { ...mine },
    },
  },
  unconfirmedSame: {
    review: {
      kind: 'unconfirmed',
      intent: 'save',
      mine: theirs,
      current: { ...mine },
      desiredObserved: false,
    },
  },
};
function stub<T = Task>(c: Case<T>) {
  const state: EditState<T> = {
    phase: 'review',
    draft: c.draft ?? (mine as T),
    dirty: true,
    valid: true,
    canSave: false,
    canRemove: false,
    canDiscard: c.canDiscard ?? true,
    problem: null,
    review: c.review,
  };
  return {
    iri: 'urn:one',
    state,
    loaded: Promise.resolve(state),
    subscribe: () => () => {},
    change: vi.fn(),
    save: vi.fn(),
    remove: vi.fn(),
    discard: vi.fn(),
    refresh: vi.fn(async () => {}),
    continueFromCurrent: vi.fn(),
    setAccess: vi.fn(),
    dispose: vi.fn(),
  } satisfies Editor<T, T>;
}
async function shown(
  c: Case,
  options: Omit<
    Parameters<typeof SempodsProvider>[0],
    'runtime' | 'children'
  > = {},
) {
  const f = fixture();
  runtimes.push(f.runtime);
  const editor = stub(c);
  render(
    <SempodsProvider runtime={f.runtime} {...options}>
      <ResourceEditor editor={editor} labels={{ title: 'Title', note: 'Note' }}>
        {() => null}
      </ResourceEditor>
    </SempodsProvider>,
  );
  await act(async () => {});
  const section = review();
  const described = section
    .querySelector(':scope > h3')!
    .getAttribute('aria-describedby')!
    .split(' ')
    .map((id) => document.getElementById(id)!.textContent);
  return {
    editor,
    heading: section.querySelector('h3')!.textContent,
    described,
    actions: actions(),
    differing: differing(),
    open: section.querySelector('details')?.open,
  };
}

const HINT =
  'Continuing returns to editing on top of the pod’s version. Nothing is stored until you save.';
it.each([
  [
    'changed',
    CHANGED,
    ['The pod has changed. Compare before continuing.', HINT],
    [
      'Check current version',
      'Use the pod’s version',
      'Continue with my changes (primary)',
    ],
  ],
  [
    'removeChanged',
    'The pod changed before deleting',
    ['The pod has changed. Compare before continuing.', HINT],
    [
      'Check current version',
      'Use the pod’s version',
      'Continue with my changes (primary)',
    ],
  ],
  [
    'unconfirmed',
    'Check whether your change reached the pod',
    [
      'The result is unconfirmed. Check the pod before deciding; nothing is retried automatically.',
      HINT,
    ],
    [
      'Check current version',
      'Use the pod’s version',
      'Continue with my changes (primary)',
    ],
  ],
  [
    'observed',
    'Check whether your change reached the pod',
    [
      'The pod shows the values you were saving. This does not confirm that this change wrote them; nothing is retried.',
    ],
    ['Check current version', 'Continue with my changes (primary)'],
  ],
  [
    'absent',
    'No longer on the pod',
    ['This resource is not currently present on the pod.'],
    ['Check current version', 'I have checked the pod (primary)'],
  ],
  [
    'unknown',
    'Check whether your change reached the pod',
    [
      'The current version could not be read. Check again before deciding; your draft is kept.',
    ],
    ['Check current version (primary)', 'Continue with my changes [off]'],
  ],
  [
    'same',
    CHANGED,
    ['The pod has a newer version; the fields here match it.'],
    [
      'Check current version',
      'Use the pod’s version',
      'Continue with my changes (primary)',
    ],
  ],
  // An unconfirmed write is no evidence of a change on the Pod.
  [
    'unconfirmedSame',
    'Check whether your change reached the pod',
    [
      'The result is unconfirmed. Check the pod before deciding; nothing is retried automatically.',
      HINT,
    ],
    [
      'Check current version',
      'Use the pod’s version',
      'Continue with my changes (primary)',
    ],
  ],
] as const)(
  'a %s review names its decision and actions',
  async (name, heading, described, buttons) => {
    const r = await shown(cases[name]!);
    expect(r.heading).toBe(heading);
    expect(r.described).toEqual(described);
    expect(r.actions).toEqual(buttons);
    // Rows only for a compared version; every field opens when none differs.
    const read = name !== 'absent' && name !== 'unknown';
    expect(r.open).toBe(read ? r.differing.length === 0 : undefined);
  },
);

it('the review speaks German and takes an app catalog, falling back without the new texts', async () => {
  const de = await shown(cases.changed!, { language: 'de' });
  expect(de.heading).toBe(
    'Deine Änderungen behalten oder den Stand im Pod übernehmen?',
  );
  expect(de.described).toEqual([
    'Der Pod wurde geändert. Vergleiche vor dem Fortfahren.',
    'Fortfahren führt zurück zur Bearbeitung auf Basis des Stands im Pod. Gespeichert wird erst, wenn du speicherst.',
  ]);
  expect(de.actions).toEqual([
    'Aktuellen Stand prüfen',
    'Stand im Pod übernehmen',
    'Mit meinen Änderungen fortfahren (primary)',
  ]);
  expect(de.differing).toEqual(['Title: Buy milk | Buy oat milk']);
  cleanup();
  const overridden = await shown(cases.absent!, {
    messages: { controls: { reviewAbsent: 'Gone', acknowledge: 'Understood' } },
  });
  expect(overridden.heading).toBe('Gone');
  expect(overridden.actions).toEqual([
    'Check current version',
    'Understood (primary)',
  ]);
  cleanup();
  // A catalog without the 0.10.0 texts, as plain JavaScript may pass it.
  const old = await shown(cases.changed!, {
    messages: {
      controls: {
        reviewChanged: undefined,
        continueHint: undefined,
        takeCurrent: undefined,
        differing: undefined,
        allFields: undefined,
        keepsCurrent: undefined,
      } as unknown as Partial<UiMessages>,
    },
  });
  expect(old.heading).toBe('The pod has changed. Compare before continuing.');
  expect(old.described).toEqual([
    'The pod has changed. Compare before continuing.',
  ]);
  expect(old.actions).toEqual([
    'Check current version',
    'Discard changes',
    'Continue with my changes (primary)',
  ]);
  expect(review().querySelector('summary')!.textContent).toBe(
    'Your draft · Current on the pod',
  );
});

it('the actions call the editor and nothing else', async () => {
  const { editor } = await shown(cases.changed!);
  fireEvent.click(button('Check current version'));
  expect(editor.refresh).toHaveBeenCalledOnce();
  fireEvent.click(button('Use the pod’s version'));
  expect(editor.discard).toHaveBeenCalledOnce();
  fireEvent.click(button('Continue with my changes'));
  expect(editor.continueFromCurrent).toHaveBeenCalledOnce();
  expect(editor.save).not.toHaveBeenCalled();
  expect(editor.remove).not.toHaveBeenCalled();
});

it("'Use the pod's version' follows the editor's discard check", async () => {
  const r = await shown({ ...cases.changed!, canDiscard: false });
  expect(r.actions).toEqual([
    'Check current version',
    'Use the pod’s version [off]',
    'Continue with my changes (primary)',
  ]);
});

it("an observed write whose draft changed since offers the pod's version again", async () => {
  const r = await shown({
    ...cases.observed!,
    draft: { ...mine, note: 'Later' },
  });
  // The observation still describes the values that were being saved.
  expect(r.described).toEqual([
    'The pod shows the values you were saving. This does not confirm that this change wrote them; nothing is retried.',
    HINT,
  ]);
  expect(r.actions).toEqual([
    'Check current version',
    'Use the pod’s version',
    'Continue with my changes (primary)',
  ]);
});

it('a save that opens a review moves the focus only if its editor is still shown', async () => {
  const f = fixture();
  runtimes.push(f.runtime);
  let answer!: (outcome: SaveOutcome) => void;
  const shownFirst = stub(cases.changed!);
  const saving = {
    ...shownFirst,
    state: { ...shownFirst.state, phase: 'ready', canSave: true, review: null },
    save: vi.fn(
      () =>
        new Promise<SaveOutcome>((resolve) => {
          answer = resolve;
        }),
    ),
  } satisfies Editor<Task, Task>;
  const other = stub(cases.changed!);
  const ui = (editor: Editor<Task, Task>) => (
    <SempodsProvider runtime={f.runtime}>
      <ResourceEditor editor={editor}>
        {() => <input aria-label="Field" />}
      </ResourceEditor>
    </SempodsProvider>
  );
  const mounted = render(ui(saving));
  await act(async () => {});
  fireEvent.click(button('Save'));
  // Another row's editor, with a review of its own, while the save runs.
  mounted.rerender(ui(other));
  await act(async () => {});
  const field = screen.getByLabelText('Field');
  field.focus();
  await act(async () => {
    answer({ kind: 'review' });
  });
  expect(document.activeElement).toBe(field);
  expect(within(review() as HTMLElement).getByRole('alert').textContent).toBe(
    CONFLICT,
  );
});

it("a late review of an editor no longer shown leaves the shown one's own review quiet", async () => {
  const f = fixture();
  runtimes.push(f.runtime);
  let answer!: (outcome: SaveOutcome) => void;
  const ready = stub(cases.changed!);
  const first = {
    ...ready,
    state: { ...ready.state, phase: 'ready', canSave: true, review: null },
    save: vi.fn(
      () =>
        new Promise<SaveOutcome>((resolve) => {
          answer = resolve;
        }),
    ),
  } satisfies Editor<Task, Task>;
  // The second editor's own Save opens its review.
  const second: Editor<Task, Task> = {
    ...ready,
    state: { ...ready.state, phase: 'ready', canSave: true, review: null },
    save: vi.fn(async () => {
      Object.assign(second, { state: ready.state });
      return { kind: 'review' } as const;
    }),
  };
  const ui = (editor: Editor<Task, Task>) => (
    <SempodsProvider runtime={f.runtime}>
      <ResourceEditor editor={editor}>{() => null}</ResourceEditor>
    </SempodsProvider>
  );
  const mounted = render(ui(first));
  await act(async () => {});
  fireEvent.click(button('Save'));
  mounted.rerender(ui(second));
  await act(async () => {});
  fireEvent.click(button('Save'));
  const heading = await screen.findByRole('heading', { name: CHANGED });
  await waitFor(() => expect(document.activeElement).toBe(heading));
  await act(async () => {
    answer({ kind: 'review' });
  });
  expect(document.activeElement).toBe(heading);
  expect(within(review() as HTMLElement).queryByRole('alert')).toBeNull();
});

it("another editor's review is announced, also with the same explanation", async () => {
  const f = fixture();
  runtimes.push(f.runtime);
  const ready = stub(cases.changed!);
  const own: Editor<Task, Task> = {
    ...ready,
    state: { ...ready.state, phase: 'ready', canSave: true, review: null },
    save: vi.fn(async () => {
      Object.assign(own, { state: ready.state });
      return { kind: 'review' } as const;
    }),
  };
  const ui = (editor: Editor<Task, Task>) => (
    <SempodsProvider runtime={f.runtime}>
      <ResourceEditor editor={editor}>{() => null}</ResourceEditor>
    </SempodsProvider>
  );
  const mounted = render(ui(own));
  await act(async () => {});
  fireEvent.click(button('Save'));
  const heading = await screen.findByRole('heading', { name: CHANGED });
  await waitFor(() => expect(document.activeElement).toBe(heading));
  expect(within(review() as HTMLElement).queryByRole('alert')).toBeNull();
  // Another row's editor, whose review reads the same.
  mounted.rerender(ui(stub(cases.changed!)));
  await act(async () => {});
  const shown = within(review() as HTMLElement).getByRole('alert');
  expect(shown.textContent).toBe(CONFLICT);
  // From one announced review to another's: a new alert, said again.
  mounted.rerender(ui(stub(cases.changed!)));
  await act(async () => {});
  const next = within(review() as HTMLElement).getByRole('alert');
  expect(next.textContent).toBe(CONFLICT);
  expect(next).not.toBe(shown);
});

it('a Continue that replaces the focus on the review still ends the step', async () => {
  const f = fixture();
  runtimes.push(f.runtime);
  const ready = stub(cases.changed!);
  const editable = { ...ready.state, phase: 'ready', canSave: true } as const;
  let answer!: (outcome: SaveOutcome) => void;
  // A review is shown while Save is still possible (a custom editor).
  const editor: Editor<Task, Task> = {
    ...ready,
    state: editable,
    save: vi.fn(
      () =>
        new Promise<SaveOutcome>((resolve) => {
          answer = resolve;
        }),
    ),
    continueFromCurrent: vi.fn(() => {
      Object.assign(editor, { state: { ...editable, review: null } });
    }),
  };
  const ui = () => (
    <SempodsProvider runtime={f.runtime}>
      <ResourceEditor editor={editor}>{() => null}</ResourceEditor>
    </SempodsProvider>
  );
  const mounted = render(ui());
  await act(async () => {});
  fireEvent.click(button('Save'));
  // The save ends with a review, and Continue is pressed before React
  // renders the focus step to it: only Continue's step runs.
  await act(async () => {
    answer({ kind: 'review' });
    await new Promise((resolve) => setTimeout(resolve, 0));
    fireEvent.click(button('Continue with my changes'));
  });
  expect(review()).toBeNull();
  // A review a read opens later is announced.
  Object.assign(editor, { state: ready.state });
  mounted.rerender(ui());
  await act(async () => {});
  expect(within(review() as HTMLElement).getByRole('alert').textContent).toBe(
    CONFLICT,
  );
});

it('a command that throws ends the step: a later review is announced', async () => {
  const f = fixture();
  runtimes.push(f.runtime);
  const ready = stub(cases.changed!);
  const failing: Editor<Task, Task> = {
    ...ready,
    state: { ...ready.state, phase: 'ready', canSave: true, review: null },
    save: vi.fn(() => Promise.reject(new Error('custom editor failed'))),
  };
  const ui = () => (
    <SempodsProvider runtime={f.runtime}>
      <ResourceEditor editor={failing}>{() => null}</ResourceEditor>
    </SempodsProvider>
  );
  const mounted = render(ui());
  await act(async () => {});
  // The rejection stays visible as an unhandled one; collected here.
  const listeners = process.listeners('unhandledRejection');
  const rejections: unknown[] = [];
  const collect = (reason: unknown) => void rejections.push(reason);
  process.removeAllListeners('unhandledRejection');
  process.on('unhandledRejection', collect);
  try {
    fireEvent.click(button('Save'));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  } finally {
    process.off('unhandledRejection', collect);
    for (const listener of listeners)
      process.on('unhandledRejection', listener);
  }
  expect(rejections).toEqual([new Error('custom editor failed')]);
  // A read opens a review afterwards: not the failed step's.
  Object.assign(failing, { state: ready.state });
  mounted.rerender(ui());
  await act(async () => {});
  expect(within(review() as HTMLElement).getByRole('alert').textContent).toBe(
    CONFLICT,
  );
  expect(document.activeElement).not.toBe(
    screen.getByRole('heading', { name: CHANGED }),
  );
});

it('a long value shows whole in the compact rows, and a draft without fields is one pair', async () => {
  const note = 'Long. '.repeat(400);
  const long = await shown({
    review: {
      kind: 'changed-on-pod',
      intent: 'save',
      mine,
      current: { ...mine, note },
    },
  });
  expect(long.differing).toEqual([`Note: Done | ${note}`]);
  cleanup();
  const f = fixture();
  runtimes.push(f.runtime);
  const custom = stub<string>({
    draft: 'Mine',
    review: {
      kind: 'changed-on-pod',
      intent: 'save',
      mine: 'Mine',
      current: 'Theirs',
    },
  });
  render(
    <SempodsProvider runtime={f.runtime}>
      <ResourceEditor editor={custom}>{() => null}</ResourceEditor>
    </SempodsProvider>,
  );
  await act(async () => {});
  expect(
    [...review().querySelectorAll(':scope > .sp-sdk-pair > div')].map(
      (pair) => pair.textContent,
    ),
  ).toEqual(['Your draftMine', 'Current on the podTheirs']);
  expect(review().querySelector('details')).toBeNull();
});

it('a whole value of NaN on the pod opens the review once', async () => {
  const f = fixture();
  runtimes.push(f.runtime);
  const custom = stub<number>({
    draft: 3,
    review: { kind: 'changed-on-pod', intent: 'save', mine: 3, current: NaN },
  });
  render(
    <SempodsProvider runtime={f.runtime}>
      <ResourceEditor editor={custom}>{() => null}</ResourceEditor>
    </SempodsProvider>,
  );
  await act(async () => {});
  expect(
    [...review().querySelectorAll(':scope > .sp-sdk-pair > div')].map(
      (pair) => pair.textContent,
    ),
  ).toEqual(['Your draft3', 'Current on the podNaN']);
  expect(
    review().querySelectorAll(':scope > .sp-sdk-actions button'),
  ).toHaveLength(3);
});

const variant = (
  language: string | null,
  values: readonly string[],
): TextVariant => ({
  language,
  value: values.length === 1 ? values[0]! : null,
  values: [...values],
  ambiguous: values.length > 1,
});
it.each([
  ['missing and null', undefined, null, true],
  ['no value and no items', null, [], true],
  ['no value and an empty record', undefined, {}, true],
  [
    'no value and an untagged variant without values',
    null,
    variant(null, []),
    true,
  ],
  [
    'no value and a tagged variant without values',
    null,
    variant('de', []),
    false,
  ],
  ['no value and empty text', undefined, '', false],
  [
    'the same variant',
    variant('de', ['a', 'b']),
    variant('de', ['a', 'b']),
    true,
  ],
  [
    'variants in other languages',
    variant('de', ['a']),
    variant('en', ['a']),
    false,
  ],
  [
    'variants in another order',
    variant('de', ['a', 'b']),
    variant('de', ['b', 'a']),
    false,
  ],
  ['a variant and its text', variant(null, ['a']), 'a', false],
  ['dates of one instant', new Date(5), new Date(5), true],
  ['dates of two instants', new Date(5), new Date(6), false],
  ['invalid dates', new Date(NaN), new Date(NaN), true],
  ['exact numbers', 0.1 + 0.2, 0.3, false],
  ['a number and its text', 1, '1', false],
  ['equal lists', ['a', { b: 1 }], ['a', { b: 1 }], true],
  ['lists of other lengths', ['a'], ['a', 'b'], false],
  ['records with another key', { a: 1 }, { b: 1 }, false],
  ['records missing a value', { a: 1, b: undefined }, { a: 1 }, false],
] as const)('%s', (_, a, b, same) => {
  expect(sameShown(a, b)).toBe(same);
  expect(sameShown(b, a)).toBe(same);
});

it('a cycle is never taken as equal', () => {
  const a: Record<string, unknown> = {};
  a.self = a;
  const b: Record<string, unknown> = {};
  b.self = b;
  expect(sameShown(a, a)).toBe(true);
  expect(sameShown(a, b)).toBe(false);
});
