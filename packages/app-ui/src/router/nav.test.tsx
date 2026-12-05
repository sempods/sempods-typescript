// @vitest-environment jsdom
// The router's history bookkeeping with a stand-in for the SDK's navigate.
// The routing matrix of the packed UI gate (`pnpm test:ui`) checks it with
// the real SDK in Chromium, WebKit and Firefox.
import { runInNewContext } from 'node:vm';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import type { AddressModel, Nav } from './nav.js';

/** The pending decision of the stand-in navigate, or none: leave at once. */
let ask: ((left: boolean) => void) | null = null;
let asking = false;
/** Resolves "left" without running the action, like a disposed runtime. */
let skipping = false;
const navigate = vi.fn((action: () => void) => {
  if (skipping) return Promise.resolve(true);
  if (!asking) {
    action();
    return Promise.resolve(true);
  }
  return new Promise<boolean>((resolve) => {
    ask = (left) => {
      ask = null;
      if (left) action();
      resolve(left);
    };
  });
});
/** The navigate the next mounted frame gets. */
let frameNavigate = navigate;
vi.mock('@sempods/app-sdk/react', () => ({
  useApp: () => ({ navigate: frameNavigate }),
}));

type Place = { readonly page: string };
const model: AddressModel<Place> = {
  parse(pathname, search) {
    const page = pathname.slice(1);
    // A legacy query link becomes canonical; unknown addresses keep theirs.
    if (page === '' && search.startsWith('?old='))
      return {
        place: { page: search.slice(5) },
        canonical: '/' + search.slice(5),
      };
    if (['', 'list', 'task', 'other'].includes(page))
      return { place: { page }, canonical: pathname + search };
    return { place: { page: 'missing' }, canonical: pathname + search };
  },
  format: (place) => '/' + place.page,
};

let nav: Nav<Place>;
function Frame() {
  nav = useNav(model);
  return (
    <a data-testid="link" {...nav.link({ page: 'other' })}>
      {nav.place.page}
    </a>
  );
}
/** Links to several places, as a frame's tabs and rows have them. */
const pages = ['list', 'list?sort=due', 'list#top', 'task', 'li st'];
/** Each render's address and the links it marked as current. */
let marked: [string, string[]][] = [];
function Links() {
  nav = useNav(model);
  const links = pages.map((page) => ({ page, ...nav.link({ page }) }));
  marked.push([
    location.pathname + location.search,
    links.filter((l) => l['aria-current'] === 'page').map((l) => l.page),
  ]);
  return links.map(({ page, ...props }) => (
    <a key={page} data-testid={page} {...props} />
  ));
}
const current = () =>
  pages.filter(
    (page) => screen.getByTestId(page).getAttribute('aria-current') === 'page',
  );
let useNav: typeof import('./nav.js').useNav;
let replaceUrl: typeof import('./nav.js').replaceUrl;
beforeAll(async () => {
  // Browsers keep a copy of an entry's state, which throws for a value they
  // cannot copy, and hand out a new copy after each move to the entry; jsdom
  // keeps and hands out the object it was given.
  for (const name of ['pushState', 'replaceState'] as const) {
    const write = History.prototype[name];
    History.prototype[name] = function (this: History, data, ...rest) {
      write.call(this, structuredClone(data), ...rest);
    };
  }
  const { get } = Object.getOwnPropertyDescriptor(History.prototype, 'state')!;
  let copy: { of: unknown; value: unknown } | undefined;
  Object.defineProperty(History.prototype, 'state', {
    configurable: true,
    get(this: History) {
      const kept = get!.call(this) as unknown;
      if (!copy || copy.of !== kept)
        copy = { of: kept, value: structuredClone(kept) };
      return copy.value;
    },
  });
  addEventListener('popstate', () => (copy = undefined), { capture: true });
  // The module keeps the document's history from its first use on.
  history.replaceState(null, '', '/?old=list');
  ({ useNav, replaceUrl } = await import('./nav.js'));
});
afterEach(() => {
  cleanup();
  asking = false;
  skipping = false;
  ask = null;
  frameNavigate = navigate;
  marked = [];
});

/** Runs `action` and waits for the history event it causes. */
async function after(event: 'popstate' | 'hashchange', action: () => void) {
  await act(async () => {
    const fired = new Promise((resolve) =>
      addEventListener(event, resolve, { once: true }),
    );
    action();
    await fired;
  });
}
/** Moves through the history and waits for its popstate. */
const traverse = (delta: number) => after('popstate', () => history.go(delta));
const shown = () => screen.getByTestId('link').textContent;
const address = () => location.pathname + location.search;
const state = () => history.state as { position?: number; from?: number };

it('replaces a known address by its canonical form in place', () => {
  const length = history.length;
  const { rerender } = render(<Frame />);
  expect(shown()).toBe('list');
  expect(address()).toBe('/list');
  expect(history.length).toBe(length);
  expect(state().position).toBe(0);
  // The same place keeps the same `nav`.
  const first = nav;
  rerender(<Frame />);
  expect(nav).toBe(first);
});

it('pushes a switch with its opener position and replaces in place', async () => {
  render(<Frame />);
  const length = history.length;
  act(() => nav.go({ page: 'task' }));
  expect([address(), shown(), history.length]).toEqual([
    '/task',
    'task',
    length + 1,
  ]);
  expect(state()).toEqual({ position: 1, from: 0 });
  act(() => nav.go({ page: 'other' }, { replace: true }));
  expect([address(), history.length]).toEqual(['/other', length + 1]);
  // The opener stays with the entry.
  expect(state()).toEqual({ position: 1, from: 0 });
  await traverse(-1);
  expect(shown()).toBe('list');
});

it('switches on a plain click and leaves modified clicks to the browser', () => {
  render(<Frame />);
  const link = screen.getByTestId('link');
  expect(link.getAttribute('href')).toBe('/other');
  expect(fireEvent.click(link, { ctrlKey: true })).toBe(true);
  expect(address()).toBe('/list');
  expect(fireEvent.click(link)).toBe(false);
  expect(address()).toBe('/other');
});

it('closes to the opener, or replaces with the fallback after a direct entry', async () => {
  render(<Frame />);
  expect(state().from).toBe(0);
  await after('popstate', () => nav.close({ page: '' }));
  expect([address(), shown()]).toEqual(['/list', 'list']);
  // The document's first entry has no opener.
  const length = history.length;
  act(() => nav.close({ page: '' }));
  expect([address(), shown(), history.length]).toEqual(['/', '', length]);
});

it('undoes a declined Back and decides once for moves during the question', async () => {
  render(<Frame />);
  act(() => nav.go({ page: 'task' }));
  const at = state().position!;
  asking = true;
  navigate.mockClear();
  await traverse(-1);
  expect(navigate).toHaveBeenCalledTimes(1);
  // Forward and Back again while the question is open: no second question.
  await traverse(1);
  await traverse(-1);
  expect(navigate).toHaveBeenCalledTimes(1);
  expect(shown()).toBe('task');
  // Staying returns to the shown entry; its popstate asks nothing.
  await after('popstate', () => ask!(false));
  expect([address(), shown(), state().position]).toEqual(['/task', 'task', at]);
  expect(navigate).toHaveBeenCalledTimes(1);
  // Leaving applies to where the browser is when the answer comes.
  await traverse(-1);
  await traverse(1);
  await act(async () => ask!(true));
  expect([address(), shown(), state().position]).toEqual(['/task', 'task', at]);
  expect(navigate).toHaveBeenCalledTimes(2);
});

it('keeps unknown addresses and shows the address again on a foreign entry', async () => {
  render(<Frame />);
  act(() => nav.go({ page: 'nowhere' } as Place));
  expect([address(), shown()]).toEqual(['/nowhere', 'missing']);
  // An entry the router did not write, declined: the shown address returns.
  await act(async () => history.pushState(null, '', '/list'));
  asking = true;
  await traverse(-1);
  await traverse(1);
  await act(async () => ask!(false));
  expect([address(), shown(), state().position]).toEqual([
    '/nowhere',
    'missing',
    expect.any(Number),
  ]);
});

it('counts a fragment entry, so a declined Back returns to the shown entry', async () => {
  render(<Frame />);
  act(() => nav.go({ page: 'list' }));
  const list = state().position!;
  // A fragment link: a new entry at the same address, without a position.
  await after('hashchange', () => (location.hash = 'section'));
  expect(state().position).toBe(list + 1);
  act(() => nav.go({ page: 'task' }));
  expect(state().position).toBe(list + 2);
  asking = true;
  await traverse(-2);
  await after('popstate', () => ask!(false));
  expect([address(), shown(), state().position]).toEqual([
    '/task',
    'task',
    list + 2,
  ]);
});

it('closes to the opener past a fragment entry of the screen', async () => {
  render(<Frame />);
  act(() => nav.go({ page: 'list' }));
  act(() => nav.go({ page: 'task' }));
  const task = state();
  await after('hashchange', () => (location.hash = 'notes'));
  expect(state()).toEqual({ ...task, position: task.position! + 1 });
  await after('popstate', () => nav.close({ page: '' }));
  expect([address(), shown(), state().position]).toEqual([
    '/list',
    'list',
    task.position! - 1,
  ]);
});

it('follows moves made while no frame was mounted', () => {
  render(<Frame />);
  cleanup();
  act(() => history.pushState({ position: 40 }, '', '/task'));
  render(<Frame />);
  expect([shown(), address()]).toEqual(['task', '/task']);
  act(() => nav.go({ page: 'list' }));
  expect(state()).toEqual({ position: 41, from: 40 });
});

it('compares addresses as the browser keeps them', () => {
  render(<Frame />);
  act(() => nav.go({ page: 'li st' }));
  expect(address()).toBe('/li%20st');
  const length = history.length;
  act(() => nav.go({ page: 'li st' }));
  expect(history.length).toBe(length);
});

it("asks a remaining frame's navigate after another frame unmounts", async () => {
  render(<Frame />);
  act(() => nav.go({ page: 'task' }));
  const other = vi.fn((action: () => void) => navigate(action));
  frameNavigate = other;
  const second = render(<Frame />);
  second.unmount();
  navigate.mockClear();
  await traverse(-1);
  expect(other).not.toHaveBeenCalled();
  expect(navigate).toHaveBeenCalledTimes(1);
});

it('decides once when navigate leaves without running the move', async () => {
  render(<Frame />);
  act(() => nav.go({ page: 'task' }));
  skipping = true;
  navigate.mockClear();
  await traverse(-1);
  await act(async () => {});
  expect(navigate).toHaveBeenCalledTimes(1);
  expect(shown()).toBe('task');
});

it('keeps a path that starts with two slashes on this origin', () => {
  render(<Frame />);
  act(() => nav.go({ page: '/unknown' }));
  expect([location.origin, address(), shown()]).toEqual([
    new URL(document.baseURI).origin,
    '//unknown',
    'missing',
  ]);
});

it('marks the links to the shown place by its address', () => {
  render(<Links />);
  act(() => nav.go({ page: 'list' }));
  // A fragment is not part of the address.
  expect(current()).toEqual(['list', 'list#top']);
  // The query is.
  act(() => nav.go({ page: 'list?sort=due' }));
  expect(current()).toEqual(['list?sort=due']);
  // A screen over a view marks only its own links, not the view's.
  act(() => nav.go({ page: 'task' }));
  expect(current()).toEqual(['task']);
  // Addresses compare as the browser keeps them.
  act(() => nav.go({ page: 'li st' }));
  expect(current()).toEqual(['li st']);
  act(() => nav.go({ page: 'nowhere' }));
  expect(current()).toEqual([]);
  expect(screen.getByTestId('list').getAttribute('href')).toBe('/list');
});

it("marks a legacy address's links before it becomes canonical", () => {
  render(<Links />);
  act(() => nav.go({ page: 'task' }));
  marked = [];
  act(() => replaceUrl('/?old=list'));
  expect(marked.filter(([at]) => at === '/?old=list')).not.toEqual([]);
  for (const [at, links] of marked)
    expect([at, links]).toEqual([at, ['list', 'list#top']]);
  expect(address()).toBe('/list');
});

/** The app's value on the current history entry. */
const app = () => (history.state as { app?: unknown }).app;

it("keeps the app's value with its entry, opener and fragment entries", async () => {
  render(<Frame />);
  act(() => nav.go({ page: 'list' }));
  act(() => nav.go({ page: 'task' }));
  const task = state();
  expect(nav.state).toBeUndefined();
  // A canonical address in place of the screen's, with the app's value.
  act(() =>
    nav.go({ page: 'other' }, { replace: true, state: { edition: 1 } }),
  );
  expect([address(), shown(), nav.state]).toEqual([
    '/other',
    'other',
    { edition: 1 },
  ]);
  expect(state()).toEqual({ ...task, app: { edition: 1 } });
  // Replacing a legacy address by its canonical form keeps the value.
  act(() => replaceUrl('/?old=other'));
  expect([address(), app()]).toEqual(['/other', { edition: 1 }]);
  // A fragment link's entry gets it, and moving back to its entry asks nothing.
  await after('hashchange', () => (location.hash = 'notes'));
  expect(state()).toEqual({
    ...task,
    position: task.position! + 1,
    app: { edition: 1 },
  });
  navigate.mockClear();
  await traverse(-1);
  expect(navigate).not.toHaveBeenCalled();
  await traverse(1);
  // Close still returns to the opener.
  await after('popstate', () => nav.close({ page: '' }));
  expect([address(), nav.state]).toEqual(['/list', undefined]);
  await traverse(1);
  expect([address(), nav.state]).toEqual(['/other', { edition: 1 }]);
  // A replace without a value leaves the entry without one.
  act(() => nav.go({ page: 'task' }, { replace: true }));
  expect([address(), nav.state]).toEqual(['/task', undefined]);
  expect(state()).toEqual(task);
});

it('moves between entries at the same address by their values, under the leave policy', async () => {
  render(<Links />);
  act(() => nav.go({ page: 'list' }));
  act(() => nav.go({ page: 'task' }, { state: { edition: 1 } }));
  const first = state().position!;
  const length = history.length;
  // The shown address with the same value, by content: nothing to do; a
  // link to it keeps the entry and its value.
  act(() => nav.go({ page: 'task' }, { state: { edition: 1 } }));
  expect(fireEvent.click(screen.getByTestId('task'))).toBe(false);
  expect([history.length, state()]).toEqual([
    length,
    { position: first, from: first - 1, app: { edition: 1 } },
  ]);
  // Another value at the same address is a move: a new entry.
  act(() => nav.go({ page: 'task' }, { state: { edition: 2 } }));
  expect([address(), history.length, nav.state]).toEqual([
    '/task',
    length + 1,
    { edition: 2 },
  ]);
  expect(state()).toEqual({
    position: first + 1,
    from: first,
    app: { edition: 2 },
  });
  // Back and Forward between the two show each entry's value, through the
  // SDK's navigate; the place stays, `nav` changes.
  const second = nav;
  navigate.mockClear();
  await traverse(-1);
  expect([address(), nav.state, state().position]).toEqual([
    '/task',
    { edition: 1 },
    first,
  ]);
  expect(nav.place).toEqual(second.place);
  expect(nav).not.toBe(second);
  expect(navigate).toHaveBeenCalledTimes(1);
  await traverse(1);
  expect(nav.state).toEqual({ edition: 2 });
  // Declined: back to the shown entry, which keeps its value. The browser's
  // copy of the value equals it by content, so the undo asks nothing.
  navigate.mockClear();
  asking = true;
  await traverse(-1);
  expect(nav.state).toEqual({ edition: 2 });
  await after('popstate', () => ask!(false));
  expect([address(), nav.state, state().position]).toEqual([
    '/task',
    { edition: 2 },
    first + 1,
  ]);
  expect([navigate.mock.calls.length, ask]).toEqual([1, null]);
  // Leaving shows the other entry's value.
  await traverse(-1);
  await act(async () => ask!(true));
  expect([nav.state, state().position]).toEqual([{ edition: 1 }, first]);
  // A declined `go` writes neither the address nor the value.
  act(() => nav.go({ page: 'task' }, { replace: true, state: { edition: 3 } }));
  await act(async () => ask!(false));
  expect([address(), app(), nav.state, history.length]).toEqual([
    '/task',
    { edition: 1 },
    { edition: 1 },
    length + 1,
  ]);
});

it('follows a value changed while no frame was mounted', () => {
  render(<Frame />);
  act(() => nav.go({ page: 'task' }, { state: { edition: 1 } }));
  const at = state().position!;
  cleanup();
  act(() =>
    history.pushState(
      { position: at + 1, from: at, app: { edition: 2 } },
      '',
      '/task',
    ),
  );
  render(<Frame />);
  expect([shown(), nav.state]).toEqual(['task', { edition: 2 }]);
});

it('shows the value again when it stays on a foreign entry', async () => {
  render(<Frame />);
  act(() => nav.go({ page: 'task' }, { state: { edition: 4 } }));
  await act(async () => history.pushState(null, '', '/list'));
  asking = true;
  await traverse(-1);
  await traverse(1);
  await act(async () => ask!(false));
  expect([address(), app(), nav.state]).toEqual([
    '/task',
    { edition: 4 },
    { edition: 4 },
  ]);
});

it.each([
  ['an array and an object', { at: [1] }, { at: { 0: 1 } }],
  ['other keys', { a: 1, b: null }, { a: 1, c: null }],
])('tells values apart by content: %s', (_, first, second) => {
  render(<Frame />);
  act(() => nav.go({ page: 'task' }, { state: first }));
  const length = history.length;
  act(() => nav.go({ page: 'task' }, { state: second }));
  expect(history.length).toBe(length + 1);
});

const cycle: Record<string, unknown> = {};
cycle.self = cycle;
it.each([
  ['a function', { save() {} }, /state\.save is not/],
  ['a date', { at: new Date(0) }, /state\.at is not/],
  ['a map', new Map(), /state is not/],
  ['an instance', new (class Edition {})(), /state is not/],
  ['undefined', { edition: undefined }, /state\.edition is not/],
  ['NaN', [1, Number.NaN], /state\[1\] is not/],
  ['Infinity', { at: Number.POSITIVE_INFINITY }, /state\.at is not/],
  ['a hole', Object.assign([1], { 2: 3 }), /state\[1\] is not/],
  ['a cycle', cycle, /state\.self refers to itself/],
])('rejects %s before asking or counting', (_, value, message) => {
  render(<Frame />);
  act(() => nav.go({ page: 'list' }));
  const at = state().position!;
  navigate.mockClear();
  asking = true;
  for (const replace of [false, true])
    expect(() =>
      act(() => nav.go({ page: 'task' }, { replace, state: value })),
    ).toThrow(message);
  // Also at the shown address.
  expect(() => act(() => nav.go({ page: 'list' }, { state: value }))).toThrow(
    TypeError,
  );
  expect([navigate.mock.calls.length, ask]).toEqual([0, null]);
  asking = false;
  act(() => nav.go({ page: 'task' }));
  expect(state()).toEqual({ position: at + 1, from: at });
});

it('accepts a JSON-like value with shared parts and writes its JSON copy', () => {
  render(<Frame />);
  const part = { n: -0 };
  const value = Object.assign(Object.create(null) as object, {
    a: part,
    b: [part, part],
  });
  act(() => nav.go({ page: 'task' }, { state: value }));
  expect(app()).toEqual({ a: { n: 0 }, b: [{ n: 0 }, { n: 0 }] });
  expect(Object.is((app() as { a: { n: number } }).a.n, 0)).toBe(true);
  // The same value by content, -0 included, is the shown entry's.
  const length = history.length;
  act(() =>
    nav.go({ page: 'task' }, { state: { a: { n: 0 }, b: [part, part] } }),
  );
  expect(history.length).toBe(length);
});

it('writes the value as it was when `go` was called', async () => {
  render(<Frame />);
  asking = true;
  const value = { edition: 6 } as { edition: number; save?: () => void };
  act(() => nav.go({ page: 'task' }, { state: value }));
  value.save = () => {};
  await act(async () => ask!(true));
  expect(app()).toEqual({ edition: 6 });
});

it('shows each value past a foreign entry at the same address', async () => {
  render(<Frame />);
  act(() => nav.go({ page: 'task' }, { state: { edition: 7 } }));
  // A foreign entry shifts the browser's count against the router's.
  await act(async () => history.pushState(null, '', '/task'));
  act(() => nav.go({ page: 'task' }, { state: { edition: 8 } }));
  await traverse(-2);
  expect(nav.state).toEqual({ edition: 7 });
  await traverse(1);
  navigate.mockClear();
  await traverse(1);
  expect([nav.state, app(), navigate.mock.calls.length]).toEqual([
    { edition: 8 },
    { edition: 8 },
    1,
  ]);
});

// Without the Navigation API, an adopted entry can repeat a later entry's
// position; a declined Back onto it must not leave the browser there.
it.each([
  ['the same address with another value', { page: 'task' }, { edition: 8 }],
  ['another address', { page: 'other' }, undefined],
])(
  'stays after a declined Back onto an entry that repeats the position: %s',
  async (_, place, value) => {
    render(<Frame />);
    act(() => nav.go({ page: 'task' }, { state: { edition: 7 } }));
    await act(async () => history.pushState(null, '', '/task'));
    act(() => nav.go(place, { state: value }));
    const shownEntry = state();
    // The foreign entry is adopted with the next position, the later one's.
    await traverse(-2);
    await traverse(1);
    expect(state().position).toBe(shownEntry.position);
    await traverse(1);
    asking = true;
    await traverse(-1);
    await act(async () => ask!(false));
    expect([address(), shown(), nav.state, state()]).toEqual([
      '/' + place.page,
      place.page,
      value,
      shownEntry,
    ]);
  },
);

it('keeps no opener of the declined entry when it stays in place', async () => {
  // An entry without an opener, as a direct entry has none.
  const at = state().position! + 1;
  act(() => history.pushState({ position: at }, '', '/list'));
  render(<Frame />);
  await act(async () => history.pushState(null, '', '/list'));
  act(() => nav.go({ page: 'task' }));
  // The foreign entry is adopted with the next position, the task's.
  await traverse(-2);
  await traverse(1);
  expect(state()).toEqual({ position: at + 1 });
  asking = true;
  await traverse(1);
  await act(async () => ask!(false));
  expect([address(), state()]).toEqual(['/list', { position: at + 1 }]);
  // So `close` replaces with the fallback instead of going Back.
  asking = false;
  act(() => nav.close({ page: 'other' }));
  expect([address(), state()]).toEqual(['/other', { position: at + 1 }]);
});

it('keeps `nav` when a replace writes an equal value', () => {
  render(<Frame />);
  act(() => nav.go({ page: 'task' }, { state: { edition: 5 } }));
  const before = nav;
  act(() => replaceUrl('/task'));
  expect(nav).toBe(before);
});

it('keeps the entry it renames after moves while no frame was mounted', async () => {
  render(<Frame />);
  act(() => nav.go({ page: 'task' }, { state: { edition: 1 } }));
  const first = state();
  act(() => nav.go({ page: 'task' }, { state: { edition: 2 } }));
  cleanup();
  await traverse(-1);
  act(() => replaceUrl('/task?canonical'));
  expect([address(), state()]).toEqual(['/task?canonical', first]);
});

it('gives a fragment entry followed while no frame was mounted the shown value', async () => {
  render(<Frame />);
  act(() => nav.go({ page: 'task' }, { state: { edition: 3 } }));
  const task = state();
  cleanup();
  await after('hashchange', () => (location.hash = '#section'));
  render(<Frame />);
  expect([nav.state, state()]).toEqual([
    { edition: 3 },
    { ...task, position: task.position! + 1 },
  ]);
});

it('gives a fragment entry the value of the entry it was followed from while no frame was mounted', async () => {
  render(<Frame />);
  act(() => nav.go({ page: 'task' }, { state: { edition: 1 } }));
  const first = state();
  act(() => nav.go({ page: 'task' }, { state: { edition: 2 } }));
  cleanup();
  await traverse(-1);
  await after('hashchange', () => (location.hash = '#section'));
  render(<Frame />);
  expect([nav.state, state()]).toEqual([
    { edition: 1 },
    { ...first, position: first.position! + 1 },
  ]);
});

it('moves from a stored array with holes to an empty one', () => {
  render(<Frame />);
  act(() => nav.go({ page: 'task' }));
  cleanup();
  act(() => history.replaceState({ ...state(), app: new Array(3) }, ''));
  render(<Frame />);
  const length = history.length;
  act(() => nav.go({ page: 'task' }, { state: [] }));
  expect([history.length, app(), (nav.state as unknown[]).length]).toEqual([
    length + 1,
    [],
    0,
  ]);
});

it('compares a stored value that refers to itself without looping', () => {
  render(<Frame />);
  act(() => nav.go({ page: 'task' }));
  cleanup();
  const looped: Record<string, unknown> = { edition: 1 };
  looped.self = looped;
  act(() => history.replaceState({ ...state(), app: looped }, ''));
  render(<Frame />);
  expect(() => act(() => replaceUrl('/task'))).not.toThrow();
  const value = nav.state as typeof looped;
  expect([value.edition, value.self]).toEqual([1, value]);
});

it('accepts plain data from another window and rejects its other objects', () => {
  render(<Frame />);
  const frame = (code: string) => runInNewContext(code) as unknown;
  act(() =>
    nav.go({ page: 'task' }, { state: frame('JSON.parse(\'{"day":[1,2]}\')') }),
  );
  expect(app()).toEqual({ day: [1, 2] });
  for (const code of ['new Date(0)', '[new (class Edition {})()]'])
    expect(() =>
      act(() => nav.go({ page: 'list' }, { state: frame(code) })),
    ).toThrow(TypeError);
});

it('copies an array by its indices, not by its iterator', () => {
  render(<Frame />);
  const days = Object.assign([1, 2], {
    *[Symbol.iterator]() {
      yield 3;
    },
  });
  act(() => nav.go({ page: 'task' }, { state: { days } }));
  expect(app()).toEqual({ days: [1, 2] });
});

// Last: the reloaded module serves the tests after it.
it('reads the value again after a reload, and none on a direct entry', async () => {
  // A direct entry: a document at an address without history state.
  history.pushState(null, '', '/task');
  vi.resetModules();
  ({ useNav, replaceUrl } = await import('./nav.js'));
  render(<Frame />);
  expect([shown(), nav.state, state()]).toEqual([
    'task',
    undefined,
    { position: 0 },
  ]);
  act(() => nav.go({ page: 'task' }, { replace: true, state: { edition: 2 } }));
  expect(state()).toEqual({ position: 0, app: { edition: 2 } });
  // Reload: a new document on the same entry.
  cleanup();
  vi.resetModules();
  ({ useNav, replaceUrl } = await import('./nav.js'));
  render(<Frame />);
  expect([shown(), nav.state, state()]).toEqual([
    'task',
    { edition: 2 },
    { position: 0, app: { edition: 2 } },
  ]);
});
