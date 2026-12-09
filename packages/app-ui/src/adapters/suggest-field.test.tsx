// @vitest-environment jsdom
import { createRef, useState, type ReactNode, type Ref } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import {
  Calendar,
  CalendarCell,
  CalendarGrid,
  I18nProvider,
} from 'react-aria-components';
import { CalendarDate } from '@internationalized/date';
import { SdkLocaleProvider } from '@sempods/app-sdk/react';
import {
  act,
  cleanup,
  createEvent,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { SuggestField, type Suggestion } from './suggest-field.js';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const alice: Suggestion = {
  id: 'https://pod.example/alice#me',
  label: 'Alice',
  detail: 'https://pod.example/alice#me',
  source: 'Work',
};
const bob: Suggestion = {
  id: 'https://pod.example/bob#me',
  label: 'Bob',
  detail: 'https://pod.example/bob#me',
};
const carol: Suggestion = {
  id: 'https://pod.example/carol#me',
  label: 'Carol',
};

function Field(props: {
  readonly items?: readonly Suggestion[];
  readonly loading?: boolean;
  readonly failed?: 'some' | 'all';
  readonly onSelect?: (item: Suggestion) => void;
  readonly onSubmit?: (value: string) => void;
  /** Whether the field suggests, or which text it suggests for. */
  readonly suggest?: boolean | ((value: string) => boolean);
  readonly notice?: ReactNode;
  readonly inputRef?: Ref<HTMLInputElement>;
}) {
  const [value, setValue] = useState('');
  const suggest =
    typeof props.suggest === 'function' ? props.suggest(value) : props.suggest;
  return (
    <SuggestField
      label="Address or search"
      value={value}
      onChange={setValue}
      items={props.items ?? []}
      loading={props.loading}
      failed={props.failed}
      onSelect={props.onSelect ?? (() => {})}
      onSubmit={props.onSubmit}
      suggest={suggest}
      notice={props.notice}
      ref={props.inputRef}
    />
  );
}

const input = () => screen.getByRole('combobox', { name: 'Address or search' });

async function type(text: string) {
  await act(async () => {
    input().focus();
    fireEvent.change(input(), { target: { value: text } });
  });
}

async function key(name: string, init: Record<string, unknown> = {}) {
  await act(async () => {
    fireEvent.keyDown(input(), { key: name, ...init });
  });
}

const active = () => {
  const id = input().getAttribute('aria-activedescendant');
  return id ? document.getElementById(id)?.textContent : undefined;
};

it('chooses the active suggestion with Enter, not the typed text', async () => {
  const onSelect = vi.fn();
  const onSubmit = vi.fn();
  render(
    <Field items={[alice, bob]} onSelect={onSelect} onSubmit={onSubmit} />,
  );
  await type('al');
  expect(screen.getAllByRole('option')).toHaveLength(2);
  await key('ArrowDown');
  expect(active()).toContain('Alice');
  await key('Enter');
  expect(onSelect).toHaveBeenCalledWith(alice);
  expect(onSubmit).not.toHaveBeenCalled();
});

it('submits the typed text with Enter when no suggestion is active', async () => {
  const onSelect = vi.fn();
  const onSubmit = vi.fn();
  render(<Field items={[alice]} onSelect={onSelect} onSubmit={onSubmit} />);
  await type('  https://pod.example/carol  ');
  await key('Enter');
  expect(onSubmit).toHaveBeenCalledWith('https://pod.example/carol');
  expect(onSelect).not.toHaveBeenCalled();
});

it('does not submit while an input method composes text', async () => {
  const onSubmit = vi.fn();
  render(<Field onSubmit={onSubmit} />);
  await type('にほ');
  await key('Enter', { isComposing: true });
  await key('Enter', { keyCode: 229 });
  expect(onSubmit).not.toHaveBeenCalled();
});

it('keeps the active suggestion when the results reorder', async () => {
  const { rerender } = render(<Field items={[alice, bob]} />);
  await type('a');
  await key('ArrowDown');
  await key('ArrowDown');
  expect(active()).toContain('Bob');
  await act(async () => {
    rerender(<Field items={[bob, alice]} />);
  });
  expect(active()).toContain('Bob');
});

it('announces a running, an empty, a partial and a failed search', async () => {
  const { rerender } = render(<Field loading />);
  const status = () => screen.getByRole('status').textContent;
  expect(status()).toBe('');
  await type('x');
  expect(status()).toBe('Searching …');
  await act(async () => {
    rerender(<Field />);
  });
  expect(status()).toBe('No suggestions.');
  await act(async () => {
    rerender(<Field items={[alice]} loading failed="some" />);
  });
  expect(status()).toBe(
    '1 suggestion. Searching for more … Some sources could not be searched.',
  );
  await act(async () => {
    rerender(<Field failed="all" />);
  });
  expect(status()).toBe('The search failed.');
});

it('speaks in no live region but its status while results load, arrive and change (#326)', async () => {
  const { rerender } = render(<Field loading />);
  const heard = listen();
  await type('x');
  // Not React Aria's "0 options available." next to it.
  expect(heard()).toEqual(['Searching …']);
  for (const props of [
    { items: [alice], loading: true },
    { items: [alice, bob] },
    { items: [bob] },
    {},
  ])
    await act(async () => {
      rerender(<Field {...props} />);
    });
  expect(heard()).toEqual([
    'Searching …',
    '1 suggestion. Searching for more …',
    '2 suggestions.',
    '1 suggestion.',
    'No suggestions.',
  ]);
});

it('speaks only in the provider language under a German browser locale (#326)', async () => {
  const german = ({ children }: { readonly children: ReactNode }) => (
    <I18nProvider locale="de-DE">
      <SdkLocaleProvider locale="de-DE">{children}</SdkLocaleProvider>
    </I18nProvider>
  );
  const { rerender } = render(<Field loading />, { wrapper: german });
  const heard = listen();
  await type('x');
  await act(async () => {
    rerender(<Field items={[alice, bob]} />);
  });
  // Not "0 Optionen verfügbar." or "2 Optionen verfügbar."
  expect(heard()).toEqual(['Suche läuft …', '2 Vorschläge.']);
});

it('leaves the active suggestion to the screen reader on Apple devices (#326)', async () => {
  // Since react-aria 3.54 VoiceOver reads the active option from
  // aria-activedescendant; React Aria announces only a section change.
  vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel');
  const flat: Suggestion = { id: 'https://pod.example/flat3', label: 'Flat 3' };
  render(<Field items={[alice, flat]} />);
  const heard = listen();
  await type('a');
  await key('ArrowDown');
  await key('ArrowDown');
  expect(active()).toBe('Flat 3');
  // Neither its count on opening ("2 options available.") nor an option.
  expect(heard()).toEqual(['2 suggestions.']);
});

it.each([
  ['the field', true],
  ['another control', false],
])(
  "keeps another component's announcement with a number while %s has the focus (#326)",
  async (_, inField) => {
    // React Aria's calendar announces a new date through the same announcer.
    const Page = ({ day }: { readonly day: number }) => (
      <>
        <Field suggest={false} />
        <Calendar aria-label="Date" value={new CalendarDate(2026, 11, day)}>
          <CalendarGrid>{(date) => <CalendarCell date={date} />}</CalendarGrid>
        </Calendar>
        <button type="button">Elsewhere</button>
      </>
    );
    const { rerender } = render(<Page day={15} />);
    await act(async () => {
      (inField
        ? input()
        : screen.getByRole('button', { name: 'Elsewhere' })
      ).focus();
    });
    const heard = listen();
    await act(async () => {
      rerender(<Page day={16} />);
    });
    expect(heard()).toContain('Selected Date: Monday, November 16, 2026');
  },
);

it('shows the exact value and the source with the label', async () => {
  render(<Field items={[alice]} />);
  await type('a');
  const option = screen.getByRole('option');
  expect(option.textContent).toContain('https://pod.example/alice#me');
  expect(option.textContent).toContain('Work');
  expect(option.getAttribute('aria-labelledby')).toBeTruthy();
});

/** A suggestion with a picture, as an app loads it, by its alt text. */
const pictured = (item: Suggestion, picture: string): Suggestion => ({
  ...item,
  media: <img src={`https://pod.example/${picture}.jpg`} alt={picture} />,
});

const boxes = () => [
  ...document.querySelectorAll(
    '[role="option"] [data-slot="suggestion-media"]',
  ),
];

it('shows a visual in a box before the label, hidden from assistive technology (#361)', async () => {
  render(<Field items={[pictured(alice, 'alice-photo'), bob]} />);
  await type('a');
  const [first, second] = screen.getAllByRole('option');
  // Both rows keep the box, so that their labels line up.
  expect(boxes()).toHaveLength(2);
  const box = first!.querySelector('[data-slot="suggestion-media"]')!;
  expect(box.getAttribute('aria-hidden')).toBe('true');
  expect(box.querySelector('img')?.getAttribute('src')).toBe(
    'https://pod.example/alice-photo.jpg',
  );
  // The box comes before the label.
  const label = first!.querySelector('[slot="label"]')!;
  expect(
    box.compareDocumentPosition(label) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(
    second!.querySelector('[data-slot="suggestion-media"]')?.childNodes,
  ).toHaveLength(0);
  // Named and described as without the picture.
  expect(screen.getByRole('option', { name: 'Alice' })).toBe(first);
  expect(
    document.getElementById(first!.getAttribute('aria-describedby')!)
      ?.textContent,
  ).toBe('https://pod.example/alice#meWork');
  expect(screen.queryByRole('img')).toBeNull();
});

it('keeps the box out of suggestions without a visual (#361)', async () => {
  const { rerender } = render(<Field items={[alice, bob]} />);
  await type('a');
  expect(screen.getAllByRole('option')).toHaveLength(2);
  expect(boxes()).toHaveLength(0);
  // The same suggestion objects show the box once another one has a visual.
  await act(async () => {
    rerender(<Field items={[alice, bob, pictured(carol, 'carol-photo')]} />);
  });
  expect(boxes()).toHaveLength(3);
  await act(async () => {
    rerender(<Field items={[alice, bob]} />);
  });
  expect(boxes()).toHaveLength(0);
});

it('keeps the active suggestion while its visual is replaced and the results reorder (#361)', async () => {
  const { rerender } = render(
    <Field items={[alice, pictured(bob, 'bob-icon')]} />,
  );
  await type('a');
  await key('ArrowDown');
  await key('ArrowDown');
  expect(active()).toContain('Bob');
  await act(async () => {
    rerender(
      <Field
        items={[
          pictured(carol, 'carol-icon'),
          pictured(bob, 'bob-photo'),
          alice,
        ]}
      />,
    );
  });
  expect(active()).toContain('Bob');
  const bobOption = screen.getByRole('option', { name: 'Bob' });
  expect(bobOption.querySelector('img')?.getAttribute('alt')).toBe('bob-photo');
  await key('ArrowDown');
  expect(active()).toContain('Alice');
});

it('shows the notice under the open suggestions and announces nothing of it (#361)', async () => {
  const notice = 'Showing the first 50 results.';
  const { rerender } = render(<Field items={[alice]} notice={notice} />);
  // Not while the suggestions are closed.
  expect(screen.queryByText(notice)).toBeNull();
  const heard = listen();
  await type('a');
  const shown = screen.getByText(notice);
  expect(shown.closest('[data-slot="suggest-notice"]')).toBeTruthy();
  // Under the list, inside the suggestions' popover.
  const list = screen.getByRole('listbox');
  expect(
    list.compareDocumentPosition(shown) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(shown.closest('[data-slot="combobox-content"]')).toBeTruthy();
  expect(shown.closest('[aria-live], [role="status"]')).toBeNull();
  // Also with nothing found, for example before any source is connected.
  await act(async () => {
    rerender(<Field notice={notice} />);
  });
  expect(screen.getByText(notice)).toBeTruthy();
  expect(heard()).toEqual(['1 suggestion.', 'No suggestions.']);
  expect(screen.getByRole('status').textContent).toBe('No suggestions.');
  // Nothing, or nothing to render, adds no line.
  await act(async () => {
    rerender(<Field items={[alice]} notice={false} />);
  });
  expect(document.querySelector('[data-slot="suggest-notice"]')).toBeNull();
});

it('calls the latest onSelect for suggestions it keeps across a rerender', async () => {
  const first = vi.fn();
  const latest = vi.fn();
  const items = [alice, bob];
  const { rerender } = render(<Field items={items} onSelect={first} />);
  await type('al');
  // The same suggestion objects, a new handler with the app's newer state.
  rerender(<Field items={items} onSelect={latest} />);
  await key('ArrowDown');
  await key('Enter');
  expect(latest).toHaveBeenCalledWith(alice);
  expect(first).not.toHaveBeenCalled();
});

/** As an address bar decides: no search for an address or one character. */
const searchable = (value: string) =>
  !URL.canParse(value.trim()) && value.trim().length >= 2;

it('neither suggests nor announces for text the app does not search', async () => {
  const onSubmit = vi.fn();
  render(<Field suggest={searchable} onSubmit={onSubmit} />);
  const status = () => screen.getByRole('status').textContent;
  const field = input();
  await type('https://pod.example/carol');
  await key('ArrowDown');
  expect(screen.queryByRole('listbox')).toBeNull();
  expect(field.getAttribute('aria-expanded')).toBe('false');
  expect(status()).toBe('');
  await key('Enter', { isComposing: true });
  expect(onSubmit).not.toHaveBeenCalled();
  await key('Enter');
  expect(onSubmit).toHaveBeenCalledWith('https://pod.example/carol');
  await type('c');
  expect(screen.queryByRole('listbox')).toBeNull();
  expect(status()).toBe('');
  // A searchable text suggests again, in the same input.
  await type('ca');
  expect(screen.getByRole('listbox')).toBeTruthy();
  expect(status()).toBe('No suggestions.');
  expect(input()).toBe(field);
  expect(document.activeElement).toBe(field);
});

it('ignores loading and failed searches while it does not suggest', async () => {
  const { rerender } = render(
    <Field suggest={false} items={[alice]} loading failed="some" />,
  );
  await type('al');
  expect(screen.queryByRole('listbox')).toBeNull();
  expect(screen.getByRole('status').textContent).toBe('');
  await act(async () => {
    rerender(<Field suggest={false} failed="all" />);
  });
  expect(screen.getByRole('status').textContent).toBe('');
});

it('opens and closes the suggestions as the field starts and stops suggesting', async () => {
  const onSelect = vi.fn();
  const { rerender } = render(
    <Field suggest={false} items={[alice]} onSelect={onSelect} />,
  );
  const field = input();
  await type('al');
  expect(screen.queryByRole('listbox')).toBeNull();
  // The app's search starts for the typed text without another key.
  await act(async () => {
    rerender(<Field items={[alice]} onSelect={onSelect} />);
  });
  expect(screen.getAllByRole('option')).toHaveLength(1);
  expect(screen.getByRole('status').textContent).toBe('1 suggestion.');
  await act(async () => {
    rerender(<Field suggest={false} items={[alice]} onSelect={onSelect} />);
  });
  expect(screen.queryByRole('listbox')).toBeNull();
  expect(screen.getByRole('status').textContent).toBe('');
  await act(async () => {
    rerender(<Field items={[alice]} onSelect={onSelect} />);
  });
  await key('ArrowDown');
  await key('Enter');
  expect(onSelect).toHaveBeenCalledWith(alice);
  expect(input()).toBe(field);
});

it('gives the app its input through ref, to focus and select it', async () => {
  const ref = createRef<HTMLInputElement>();
  render(<Field inputRef={ref} />);
  await type('https://pod.example/carol');
  expect(ref.current).toBe(input());
  act(() => {
    ref.current?.blur();
    ref.current?.focus();
    ref.current?.select();
  });
  expect(document.activeElement).toBe(input());
  expect(ref.current?.selectionStart).toBe(0);
  expect(ref.current?.selectionEnd).toBe('https://pod.example/carol'.length);
});

/**
 * What any live region says from now on: the field's own and React Aria's
 * announcer, which lives outside the field. A region says what it still
 * holds once the task's microtasks have run, as assistive technology reads
 * it: the field takes React Aria's count out again when React Aria creates
 * its announcer with it.
 */
function listen() {
  const said: string[] = [];
  const live = '[aria-live], [role="status"], [role="log"], [role="alert"]';
  const read = (records: readonly MutationRecord[]) => {
    for (const record of records) {
      const target =
        record.target instanceof Element
          ? record.target
          : record.target.parentElement;
      if (!target?.closest(live)) continue;
      const texts =
        record.type === 'characterData'
          ? [record.target.textContent]
          : [...record.addedNodes]
              .filter((node) => node.isConnected)
              .map((node) => node.textContent);
      for (const text of texts) if (text?.trim()) said.push(text.trim());
    }
  };
  const observer = new MutationObserver((records) =>
    queueMicrotask(() => read(records)),
  );
  observer.observe(document.body, {
    subtree: true,
    childList: true,
    characterData: true,
  });
  return () => {
    read(observer.takeRecords());
    return said;
  };
}

it('announces nothing when it stops suggesting while its suggestions show', async () => {
  render(<Field suggest={searchable} items={[alice]} />);
  await type('al');
  expect(screen.getAllByRole('option')).toHaveLength(1);
  const heard = listen();
  // The person pastes an address over the searched text.
  await type('https://pod.example/carol');
  expect(screen.queryByRole('listbox')).toBeNull();
  expect(input().getAttribute('aria-expanded')).toBe('false');
  expect(heard()).toEqual([]);
});

it('does not open on a touch on the input centre while it does not suggest', async () => {
  render(<Field suggest={false} />);
  await type('https://pod.example/carol');
  const heard = listen();
  // React Aria takes a touch on the exact centre for an iPad's virtual
  // click; jsdom measures the input as an empty box at 0, 0.
  const touch = createEvent.touchEnd(input(), {
    changedTouches: [{ clientX: 0, clientY: 0 }],
  });
  Object.defineProperty(touch, 'timeStamp', { value: 10_000 });
  await act(async () => {
    fireEvent(input(), touch);
  });
  expect(screen.queryByRole('listbox')).toBeNull();
  expect(input().getAttribute('aria-expanded')).toBe('false');
  expect(heard()).toEqual([]);
});
