// @vitest-environment jsdom
/**
 * `ResourceEditor`'s frame is chosen independently of `onClose` (#191): the
 * same close, save and recovery behaviour in a row card and on a plain screen.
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
import { fields, text } from '@sempods/client-sdk/edit';
import type { JsonLd } from '@sempods/client-sdk';
import { Activity, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import {
  ResourceEditor,
  SempodsProvider,
  TargetScreen,
  useResourceEditor,
  useSelection,
} from './index.js';
import type { BrowserRuntime } from '../runtime/types.js';
import { fixture, resourceIri } from '../runtime/fixture.test.js';

const definition = fields(
  { title: text('urn:title', { language: null }) },
  { type: 'urn:Task' },
);
const runtimes: BrowserRuntime[] = [];
beforeEach(async () => {
  vi.stubGlobal('crypto', webcrypto);
  vi.stubGlobal(
    'ArrayBuffer',
    (await webcrypto.subtle.digest('SHA-256', new Uint8Array())).constructor,
  );
});
const nativeScroll = Object.getOwnPropertyDescriptor(
  Element.prototype,
  'scrollIntoView',
);
afterEach(() => {
  cleanup();
  if (nativeScroll)
    Object.defineProperty(Element.prototype, 'scrollIntoView', nativeScroll);
  else
    delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
  runtimes.splice(0).forEach((r) => r.dispose());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  outerKeys.splice(0);
});

type Props = Pick<Parameters<typeof ResourceEditor>[0], 'presentation'> & {
  readonly closable: boolean;
  /** Another resource than `urn:one`, which the Pod does not have. */
  readonly missing?: boolean;
  /** The enclosing dialog is a host frame, as app-ui's ScreenDialog content. */
  readonly framed?: boolean;
};
/** Hides and reveals the screen with `<Activity>`. */
const activity: { show?: (visible: boolean) => void } = {};
function Shown({ children }: { readonly children: ReactNode }) {
  const [visible, setVisible] = useState(true);
  activity.show = setVisible;
  return <Activity mode={visible ? 'visible' : 'hidden'}>{children}</Activity>;
}
const outerKeys: string[] = [];

async function setup(props: Props) {
  const f = fixture();
  const session = await f.login();
  runtimes.push(session.runtime);
  let version = 1;
  let answer = 204;
  let read = 200;
  let held: Promise<void> | undefined;
  let title = 'One';
  const writes: string[] = [];
  f.setResource(async (url, init) => {
    if ((init?.method ?? 'GET') === 'GET')
      return read !== 200
        ? new Response(null, { status: read })
        : resourceIri(url) === 'urn:one'
          ? Response.json(
              {
                '@id': 'urn:one',
                '@type': ['urn:Task'],
                'urn:title': [{ '@value': title }],
              } satisfies JsonLd,
              { headers: { etag: `"v${version}"` } },
            )
          : new Response(null, { status: 404 });
    writes.push(init?.method ?? '');
    await held;
    if (answer === 204) {
      version++;
      const patch = JSON.parse(String(init?.body)) as JsonLd;
      title = (patch['urn:title'] as [{ '@value': string }])[0]['@value'];
    }
    return new Response(null, { status: answer });
  });
  const api = {} as {
    selection: ReturnType<typeof useSelection<string>>;
    editor: { refresh(): Promise<void> } | null;
  };
  function Screen() {
    api.selection = useSelection();
    const editor = useResourceEditor(api.selection.selected, definition);
    api.editor = editor;
    if (!api.selection.selected) return <p>Closed</p>;
    return (
      <ResourceEditor
        editor={editor}
        {...(props.presentation ? { presentation: props.presentation } : {})}
        {...(props.closable
          ? { onClose: () => void api.selection.select(null) }
          : {})}
      >
        {(draft, change) => (
          <>
            <label>
              Title
              <input
                value={draft.title}
                onChange={(e) => change({ title: e.target.value })}
              />
            </label>
            <div role="group" aria-label="Custom control" />
            {/* A child chooser inside the fields, and one in a portal. */}
            <div role="dialog" aria-label="Chooser">
              <button>Close chooser</button>
            </div>
            {createPortal(<button>Portal chooser</button>, document.body)}
          </>
        )}
      </ResourceEditor>
    );
  }
  render(
    <SempodsProvider runtime={session.runtime}>
      <TargetScreen>
        {/* An enclosing app dialog that closes on Escape. */}
        <div
          role="dialog"
          data-sempods-frame={props.framed ? '' : undefined}
          onKeyDown={(e) => outerKeys.push(e.key)}
        >
          <Shown>
            <Screen />
          </Shown>
        </div>
      </TargetScreen>
    </SempodsProvider>,
  );
  await waitFor(() => expect(api.selection).toBeDefined());
  await act(async () => {
    expect(
      await api.selection.select(props.missing ? 'urn:missing' : 'urn:one'),
    ).toBe(true);
  });
  if (props.missing) await screen.findByRole('button', { name: 'Check again' });
  const field = (
    props.missing ? null : await screen.findByLabelText('Title')
  ) as HTMLInputElement;
  return {
    field,
    editor: document.querySelector('[data-sempods-ui="editor"]')!,
    writes,
    answer: (status: number) => {
      answer = status;
    },
    /** The Pod's answer to later reads. */
    reads: (status: number) => {
      read = status;
    },
    /** Another writer renames the task on the Pod. */
    rename: (name: string) => {
      title = name;
      version++;
    },
    /** Reads the task again, as a background refresh does. */
    refresh: () => act(() => api.editor!.refresh()),
    /** Holds the Pod's answers to writes until the returned release. */
    hold: () => {
      let release!: () => void;
      held = new Promise((resolve) => (release = resolve));
      return release;
    },
  };
}

it('a plain editor keeps the close semantics of onClose without the card', async () => {
  const { field, editor, writes } = await setup({
    presentation: 'plain',
    closable: true,
  });
  expect(editor.hasAttribute('data-inline')).toBe(false);
  expect(editor.getAttribute('data-presentation')).toBe('plain');
  // onClose still decides the actions: Cancel, not Discard changes.
  expect(screen.getByRole('button', { name: 'Cancel' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Discard changes' })).toBeNull();
  fireEvent.keyDown(field, { key: 'Escape' });
  await screen.findByText('Closed');
  expect(writes).toEqual([]);
});

it('a plain editor stays open with the draft on a conflict', async () => {
  const { field, writes, answer } = await setup({
    presentation: 'plain',
    closable: true,
  });
  answer(412);
  fireEvent.change(field, { target: { value: 'Mine' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(writes).toEqual(['PATCH']));
  await screen.findByRole('region', {
    name: 'Keep your changes or use the pod’s version?',
  });
  expect(screen.queryByText('Closed')).toBeNull();
  expect((screen.getByLabelText('Title') as HTMLInputElement).value).toBe(
    'Mine',
  );
});

it('the card stays the default with onClose and can frame an editor without it', async () => {
  const closable = await setup({ closable: true });
  expect(closable.editor.hasAttribute('data-inline')).toBe(true);
  expect(closable.editor.hasAttribute('data-presentation')).toBe(false);
  cleanup();
  const card = await setup({ presentation: 'card', closable: false });
  expect(card.editor.hasAttribute('data-inline')).toBe(true);
  // Without onClose the actions and Escape stay those of an editor in place.
  expect(screen.getByRole('button', { name: 'Discard changes' })).toBeTruthy();
  fireEvent.change(card.field, { target: { value: 'Changed' } });
  fireEvent.keyDown(card.field, { key: 'Escape' });
  expect((screen.getByLabelText('Title') as HTMLInputElement).value).toBe(
    'Changed',
  );
  cleanup();
  const unframed = await setup({ closable: false });
  expect(unframed.editor.hasAttribute('data-inline')).toBe(false);
  expect(unframed.editor.hasAttribute('data-presentation')).toBe(false);
});

it('a plain editor closes after a confirmed save', async () => {
  const { field, writes } = await setup({
    presentation: 'plain',
    closable: true,
  });
  fireEvent.change(field, { target: { value: 'Saved' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await screen.findByText('Closed');
  expect(writes).toEqual(['PATCH']);
});

it('Escape with changes asks first and never reaches the enclosing dialog', async () => {
  const { field, writes } = await setup({
    presentation: 'plain',
    closable: true,
  });
  fireEvent.change(field, { target: { value: 'Changed' } });
  fireEvent.keyDown(field, { key: 'Escape' });
  const question = await screen.findByRole('alertdialog');
  expect(question.textContent).toContain('Discard unsaved changes?');
  expect(outerKeys).toEqual([]);
  // Escape in the question keeps editing and stays out of the app dialog too.
  fireEvent.keyDown(question, { key: 'Escape' });
  expect(screen.queryByRole('alertdialog')).toBeNull();
  expect(outerKeys).toEqual([]);
  expect((screen.getByLabelText('Title') as HTMLInputElement).value).toBe(
    'Changed',
  );
  fireEvent.keyDown(field, { key: 'Escape' });
  fireEvent.click(
    within(await screen.findByRole('alertdialog')).getByRole('button', {
      name: 'Keep editing',
    }),
  );
  expect(screen.queryByRole('alertdialog')).toBeNull();
  expect((screen.getByLabelText('Title') as HTMLInputElement).value).toBe(
    'Changed',
  );
  fireEvent.keyDown(field, { key: 'Escape' });
  fireEvent.click(
    within(await screen.findByRole('alertdialog')).getByRole('button', {
      name: 'Discard and continue',
    }),
  );
  await screen.findByText('Closed');
  expect(writes).toEqual([]);
});

it("Escape on the editor's buttons asks like in a field (#218)", async () => {
  const { field, writes } = await setup({
    presentation: 'plain',
    closable: true,
  });
  fireEvent.change(field, { target: { value: 'Changed' } });
  for (const name of ['Save', 'Cancel', 'Delete']) {
    fireEvent.keyDown(screen.getByRole('button', { name }), { key: 'Escape' });
    fireEvent.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', {
        name: 'Keep editing',
      }),
    );
    expect(screen.queryByRole('alertdialog')).toBeNull();
  }
  expect(outerKeys).toEqual([]);
  expect((screen.getByLabelText('Title') as HTMLInputElement).value).toBe(
    'Changed',
  );
  // Without changes, Escape on Cancel closes at once.
  fireEvent.change(field, { target: { value: 'One' } });
  fireEvent.keyDown(screen.getByRole('button', { name: 'Cancel' }), {
    key: 'Escape',
  });
  await screen.findByText('Closed');
  expect(outerKeys).toEqual([]);
  expect(writes).toEqual([]);
});

it('Escape in a nested chooser or a portal leaves the parent draft alone', async () => {
  const { field, writes } = await setup({ closable: true });
  fireEvent.change(field, { target: { value: 'Changed' } });
  for (const name of ['Close chooser', 'Portal chooser'])
    fireEvent.keyDown(screen.getByRole('button', { name }), { key: 'Escape' });
  fireEvent.keyDown(screen.getByRole('button', { name: 'Close chooser' }), {
    key: 'Enter',
  });
  expect(screen.queryByRole('alertdialog')).toBeNull();
  expect((screen.getByLabelText('Title') as HTMLInputElement).value).toBe(
    'Changed',
  );
  expect(writes).toEqual([]);
  // The chooser's own keys still reach the app around it.
  expect(outerKeys).toEqual(['Escape', 'Escape', 'Enter']);
});

/** The footer's buttons in DOM order, the order keyboard and assistive technology follow. */
const actions = (editor: Element) =>
  [...editor.querySelectorAll(':scope > .sp-sdk-actions > button')].map(
    (button) => button.textContent,
  );

it('the footer leads with Delete and ends with Cancel or Discard, then Save (#401)', async () => {
  for (const presentation of ['plain', 'card'] as const) {
    const closable = await setup({ presentation, closable: true });
    expect(actions(closable.editor)).toEqual(['Delete', 'Cancel', 'Save']);
    cleanup();
  }
  const inPlace = await setup({ closable: false });
  expect(actions(inPlace.editor)).toEqual([
    'Delete',
    'Discard changes',
    'Save',
  ]);
  cleanup();
  // Blocked: recovery right after Delete, ahead of the editing actions, with
  // only Cancel enabled besides it.
  const blocked = await setup({
    presentation: 'plain',
    closable: true,
    missing: true,
  });
  expect(actions(blocked.editor)).toEqual([
    'Delete',
    'Check again',
    'Cancel',
    'Save',
  ]);
  expect(
    [
      ...blocked.editor.querySelectorAll<HTMLButtonElement>(
        ':scope > .sp-sdk-actions > button',
      ),
    ].map((button) => button.disabled),
  ).toEqual([true, false, false, true]);
});

/** Records the messages a framed editor scrolls into view (#471). */
function recordScrolls(reduce = false) {
  const scrolled: { element: Element; options: unknown }[] = [];
  Element.prototype.scrollIntoView = function (options?: unknown) {
    scrolled.push({ element: this as Element, options });
  };
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: reduce && query === '(prefers-reduced-motion: reduce)',
  }));
  return scrolled;
}

/** A render or two for effects after an awaited outcome. */
const settled = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
  });
const message = (selector: string) => document.querySelector(selector)!;
const notice = '[data-sempods-ui="editor"] > [data-sempods-ui="notice"]';
const review = '[data-sempods-ui="editor"] > [data-sempods-ui="review"]';
const heading = `${review} > h3`;
const problem = '[data-sempods-ui="editor"] > p[role="alert"]';

it.each([
  // A refused save: not saved, the notice after the actions.
  ['a failed save', 400, notice],
  // A lost read: the problem above the actions, the notice last.
  ['a lost read', 403, notice],
] as const)(
  'in a host frame, %s scrolls its message into view without moving the focus (#471)',
  async (_, status, shown) => {
    const scrolled = recordScrolls();
    const { field, answer } = await setup({
      presentation: 'plain',
      closable: true,
      framed: true,
    });
    expect(scrolled).toEqual([]);
    answer(status);
    fireEvent.change(field, { target: { value: 'Mine' } });
    field.focus();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(scrolled.at(-1)?.element).toBe(message(shown)));
    await settled();
    // The newest message last; a refused save shows its problem a render
    // before its notice.
    expect(scrolled.at(-1)!.element).toBe(message(shown));
    expect(
      scrolled.every(
        (s) => s.element === message(shown) || s.element.matches(problem),
      ),
    ).toBe(true);
    expect(scrolled.at(-1)!.options).toMatchObject({
      block: 'nearest',
      behavior: 'smooth',
    });
    // It only scrolls: the focus stays in the field.
    expect(document.activeElement).toBe(field);
  },
);

it.each([
  ['a conflict', 412, 'Keep your changes or use the pod’s version?'],
  ['an unconfirmed save', 500, 'Check whether your change reached the pod'],
] as const)(
  "%s after the person's own Save moves the focus to the review's heading, scrolled to the top (#437)",
  async (_, status, title) => {
    for (const framed of [true, false]) {
      const scrolled = recordScrolls();
      const { field, answer } = await setup({
        presentation: 'plain',
        closable: true,
        framed,
      });
      answer(status);
      fireEvent.change(field, { target: { value: 'Mine' } });
      field.focus();
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      const named = await screen.findByRole('heading', { name: title });
      await waitFor(() => expect(document.activeElement).toBe(named));
      await settled();
      expect(message(heading)).toBe(named);
      // The decision from its top, in a host frame or not, and only once.
      expect(scrolled).toEqual([
        {
          element: named,
          options: expect.objectContaining({
            block: 'start',
            behavior: 'smooth',
          }) as unknown,
        },
      ]);
      // The heading reads the decision: its explanation is no second alert.
      expect(within(message(review) as HTMLElement).queryByRole('alert')).toBe(
        null,
      );
      expect(
        message(review)
          .querySelector(':scope > h3')!
          .getAttribute('aria-describedby')!
          .split(' ')
          .map((id) => document.getElementById(id)!.textContent),
      ).toEqual([
        status === 412
          ? 'The pod has changed. Compare before continuing.'
          : 'The result is unconfirmed. Check the pod before deciding; nothing is retried automatically.',
        'Continuing returns to editing on top of the pod’s version. Nothing is stored until you save.',
      ]);
      cleanup();
      runtimes.splice(0).forEach((r) => r.dispose());
    }
  },
);

it('a review that a read opens while someone types takes no focus; in a host frame it scrolls into view (#437, #471)', async () => {
  for (const framed of [true, false]) {
    const scrolled = recordScrolls();
    const { field, rename, refresh } = await setup({
      presentation: 'plain',
      closable: true,
      framed,
    });
    fireEvent.change(field, { target: { value: 'Mine' } });
    field.focus();
    rename('Theirs');
    await refresh();
    const shown = await screen.findByRole('region', {
      name: 'Keep your changes or use the pod’s version?',
    });
    await settled();
    expect(document.activeElement).toBe(field);
    expect(scrolled).toEqual(
      framed
        ? [
            {
              element: shown,
              options: expect.objectContaining({
                block: 'nearest',
              }) as unknown,
            },
          ]
        : [],
    );
    cleanup();
    runtimes.splice(0).forEach((r) => r.dispose());
  }
});

it('in a host frame with reduced motion a message jumps into view (#471)', async () => {
  const scrolled = recordScrolls(true);
  const { field, answer } = await setup({
    presentation: 'plain',
    closable: true,
    framed: true,
  });
  answer(400);
  fireEvent.change(field, { target: { value: 'Mine' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(scrolled.at(-1)?.element).toBe(message(notice)));
  expect(scrolled.at(-1)!.options).toMatchObject({ behavior: 'auto' });
});

it('in a host frame a problem that appears without a save scrolls into view, and typing or comparing again does not (#471)', async () => {
  const scrolled = recordScrolls();
  const { field, answer, reads } = await setup({
    presentation: 'plain',
    closable: true,
    framed: true,
  });
  answer(412);
  fireEvent.change(field, { target: { value: 'Mine' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(scrolled.at(-1)?.element).toBe(message(heading)));
  await settled();
  const after = scrolled.length;
  fireEvent.change(screen.getByLabelText('Title'), {
    target: { value: 'Mine, edited' },
  });
  fireEvent.change(screen.getByLabelText('Title'), {
    target: { value: 'One' },
  });
  fireEvent.click(
    screen.getByRole('button', { name: 'Check current version' }),
  );
  await settled();
  expect(scrolled).toHaveLength(after);
  // The Pod stops answering the read: the lost read scrolls into view.
  reads(403);
  fireEvent.click(
    screen.getByRole('button', { name: 'Check current version' }),
  );
  await waitFor(() => expect(scrolled.at(-1)?.element).toBe(message(problem)));
});

it('in a host frame a second failed save brings the same message back into view (#471)', async () => {
  const scrolled = recordScrolls();
  const { field, answer } = await setup({
    presentation: 'plain',
    closable: true,
    framed: true,
  });
  answer(400);
  fireEvent.change(field, { target: { value: 'Mine' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(scrolled.at(-1)?.element).toBe(message(notice)));
  await settled();
  const after = scrolled.length;
  fireEvent.change(screen.getByLabelText('Title'), {
    target: { value: 'Mine again' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(scrolled.length).toBeGreaterThan(after));
  expect(scrolled.at(-1)!.element).toBe(message(notice));
});

it.each([
  ['outside a host frame', { presentation: 'plain', framed: false }],
  ['a card in a host frame', { presentation: 'card', framed: true }],
] as const)('%s, a message does not scroll (#471)', async (_, props) => {
  const scrolled = recordScrolls();
  const { field, answer } = await setup({ ...props, closable: true });
  answer(400);
  fireEvent.change(field, { target: { value: 'Mine' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await screen.findAllByRole('alert');
  await settled();
  expect(scrolled).toEqual([]);
});

it('in a host frame without scrollIntoView a message still shows (#471)', async () => {
  // As a DOM without layout, such as a test DOM.
  Object.defineProperty(Element.prototype, 'scrollIntoView', {
    value: undefined,
    configurable: true,
    writable: true,
  });
  const { field, answer } = await setup({
    presentation: 'plain',
    closable: true,
    framed: true,
  });
  answer(412);
  fireEvent.change(field, { target: { value: 'Mine' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  const named = await screen.findByRole('heading', {
    name: 'Keep your changes or use the pod’s version?',
  });
  await waitFor(() => expect(document.activeElement).toBe(named));
});

it('in a host frame an outcome that arrives while hidden does not scroll on reveal (#471)', async () => {
  const scrolled = recordScrolls();
  const { field, answer, hold } = await setup({
    presentation: 'plain',
    closable: true,
    framed: true,
  });
  answer(400);
  const release = hold();
  fireEvent.change(field, { target: { value: 'Mine' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  act(() => activity.show!(false));
  release();
  await settled();
  act(() => activity.show!(true));
  await settled();
  // The outcome shows where it is, as on a first render.
  expect(message(notice)).toBeTruthy();
  expect(scrolled).toEqual([]);
});

// The wrapped height itself is the UI gate's (`screen-footer-*-wrapped-caret`);
// this proves the contract: in a host frame the plain editor reports its
// actions' height to the frame (`--sempods-frame-footer`, its scroll padding)
// and to its review (`--sp-footer`) as it changes, and drops it when it goes;
// outside a frame it reports nothing (#498).
it('in a host frame a plain editor tells the frame its footer height (#498)', async () => {
  let report = () => {};
  let observed: { target: Element; box?: string | undefined } | undefined;
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: () => void) {
        report = callback;
      }
      observe(target: Element, options?: { box?: string }) {
        observed = { target, box: options?.box };
      }
      disconnect() {}
    },
  );
  let height = 77;
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(
    () => height,
  );
  const framed = await setup({
    presentation: 'plain',
    closable: true,
    framed: true,
  });
  const frame = framed.editor.closest<HTMLElement>('[data-sempods-frame]')!;
  const row = framed.editor.querySelector(':scope > .sp-sdk-actions');
  const footer = () => [
    frame.style.getPropertyValue('--sempods-frame-footer'),
    (framed.editor as HTMLElement).style.getPropertyValue('--sp-footer'),
  ];
  expect(observed).toEqual({ target: row, box: 'border-box' });
  expect(footer()).toEqual(['77px', '77px']);
  height = 129;
  act(() => report());
  expect(footer()).toEqual(['129px', '129px']);
  // Closed, the editor goes and so does its footer.
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  await screen.findByText('Closed');
  expect(footer()).toEqual(['', '']);
  cleanup();
  observed = undefined;
  const plain = await setup({ presentation: 'plain', closable: true });
  expect(observed).toBeUndefined();
  expect(
    (plain.editor as HTMLElement).style.getPropertyValue('--sp-footer'),
  ).toBe('');
});
