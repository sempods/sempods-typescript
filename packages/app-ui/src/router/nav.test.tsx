// @vitest-environment jsdom
// The router's history bookkeeping with a stand-in for the SDK's navigate.
// The routing matrix of the packed UI gate (`pnpm test:ui`) checks it with
// the real SDK in Chromium, WebKit and Firefox.
import { runInNewContext } from 'node:vm';
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from 'vitest';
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
/**
 * How the document came to the entry it loaded on, as the browser's
 * navigation timing tells: each test's document began there, and `reload`
 * loads it again.
 */
let loaded: 'navigate' | 'reload' = 'navigate';
/**
 * Announces a move to the stand-in for the Navigation API, where a test has
 * one: browsers fire its `navigate` event before they make the move.
 */
const announce = (navigationType: string, hashChange: boolean) =>
  (
    globalThis as { navigation?: Partial<EventTarget> }
  ).navigation?.dispatchEvent?.(
    Object.assign(new Event('navigate'), {
      navigationType,
      hashChange,
      destination: { sameDocument: true },
    }),
  );
beforeAll(async () => {
  Object.defineProperty(performance, 'getEntriesByType', {
    configurable: true,
    value: (type: string) => (type === 'navigation' ? [{ type: loaded }] : []),
  });
  // Browsers keep a copy of an entry's state, which throws for a value they
  // cannot copy, and hand out a new copy after each move to the entry; jsdom
  // keeps and hands out the object it was given. They announce the write as
  // a push or replace that changes no fragment.
  for (const name of ['pushState', 'replaceState'] as const) {
    const write = History.prototype[name];
    History.prototype[name] = function (this: History, data, ...rest) {
      const copy: unknown = structuredClone(data);
      announce(name === 'pushState' ? 'push' : 'replace', false);
      write.call(this, copy, ...rest);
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
  history.replaceState(null, '', '/?old=list');
});
/** The router's popstate listeners, one for each module the tests loaded. */
let listening: MockInstance<typeof addEventListener>;
// The module keeps the document's history from its first use on: each test
// loads it anew, as a reload of the document on the entry the test before it
// left the browser on, and stops the one before it.
/**
 * An entry of unknown position keeps it across a reload, and so does another
 * script's string or array state: a test the one before left on such an
 * entry starts on a direct entry instead.
 */
const startKnown = () => {
  const state: unknown = history.state;
  if (
    state !== null &&
    (typeof state !== 'object' ||
      Array.isArray(state) ||
      (state as { position?: unknown }).position === null)
  )
    history.pushState(null, '', location.href);
};
/** Stops the routers loaded so far, as their documents are gone. */
const unlisten = () => {
  for (const [type, listener, options] of listening.mock.calls)
    if (type === 'popstate' && options === undefined)
      removeEventListener(type, listener);
};
/**
 * Loads the document again on the entry the browser is on: by a reload, or,
 * with `navigate`, as a document that began there.
 */
async function reload(type: typeof loaded = 'reload') {
  loaded = type;
  cleanup();
  unlisten();
  vi.resetModules();
  ({ useNav, replaceUrl } = await import('./nav.js'));
}
beforeEach(async () => {
  loaded = 'navigate';
  startKnown();
  listening = vi.spyOn(window, 'addEventListener');
  vi.resetModules();
  ({ useNav, replaceUrl } = await import('./nav.js'));
});
afterEach(() => {
  cleanup();
  unlisten();
  listening.mockRestore();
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
/**
 * Declines the pending decision and lets its undo arrive: a move back, or,
 * where positions cannot tell, a rewrite in place without one.
 */
const decline = () =>
  act(async () => {
    ask!(false);
    await new Promise((resolve) => setTimeout(resolve, 10));
  });
/**
 * Closes the screen and lets the move arrive: Back to the opener, or the
 * fallback in place without one.
 */
const closing = (fallback: Place) =>
  act(async () => {
    nav.close(fallback);
    await new Promise((resolve) => setTimeout(resolve, 10));
  });
const shown = () => screen.getByTestId('link').textContent;
const address = () => location.pathname + location.search;
/** The entry's `history.state` as the browser hands it out. */
const raw = () => (history.state ?? {}) as Record<string, unknown>;
/**
 * The router's positions and the app's value on the current entry; its keys
 * are checked apart.
 */
const state = () => {
  const { position, from, app } = raw() as {
    position?: number;
    from?: number;
    app?: unknown;
  };
  return { position, from, app };
};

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
  // The router does not know where the foreign entry lies: the screen is
  // shown again in place on it, without a position.
  expect([address(), shown(), state().position]).toEqual([
    '/nowhere',
    'missing',
    null,
  ]);
  // An entry opened from there has none either, so `close` replaces it with
  // the fallback.
  asking = false;
  act(() => nav.go({ page: 'task' }));
  expect(state().position).toBeNull();
  const length = history.length;
  act(() => nav.close({ page: 'list' }));
  expect([address(), shown(), history.length]).toEqual([
    '/list',
    'list',
    length,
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
  // A fragment link's entry gets it, and moving back to its entry asks
  // nothing. Without the Navigation API, the router cannot tell that entry
  // from another script's, so it has no known position.
  await after('hashchange', () => (location.hash = 'notes'));
  expect(state()).toEqual({ ...task, position: null, app: { edition: 1 } });
  navigate.mockClear();
  await traverse(-1);
  expect(navigate).not.toHaveBeenCalled();
  await traverse(-1);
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

it('shows the entry again in place, without the declined entry’s opener, where positions repeat', async () => {
  // An entry without an opener, as a direct entry has none.
  const at = state().position! + 1;
  act(() => history.pushState({ position: at }, '', '/list'));
  render(<Frame />);
  const list = raw();
  // Another script's entry that repeats the shown position and has an
  // opener of its own; without the Navigation API, the router cannot find
  // the shown entry from it.
  await act(async () =>
    history.pushState({ position: at, from: at - 1, opener: 'o' }, '', '/task'),
  );
  await traverse(-1);
  asking = true;
  await traverse(1);
  await act(async () => ask!(false));
  expect([address(), state()]).toEqual(['/list', { position: at }]);
  // The entry keeps a key of its own: no two entries share one.
  expect(raw()).toEqual({ ...list, key: expect.any(String) });
  expect(raw().key).not.toBe(list.key);
  // So `close` replaces with the fallback instead of going Back.
  asking = false;
  act(() => nav.close({ page: 'other' }));
  expect([address(), state()]).toEqual(['/other', { position: at }]);
});

// Without the Navigation API, positions are a hint: the undo checks the key
// of the entry it lands on.
it.each([
  ['its position: shows the shown entry there', 7, ['/task', 'x', 1]],
  ['no position: shows the shown entry there', undefined, ['/task', 'x', 1]],
  ['another position: a move like any other', 9, ['/other', 'x', 2]],
])(
  'checks where an undo lands on another entry at %s',
  async (_, position, [at, key, asked]) => {
    render(<Frame />);
    cleanup();
    // Another script's entries with router positions that do not match the
    // history.
    act(() => {
      history.pushState({ position: 6, key: 't' }, '', '/list');
      history.pushState({ position, key: 'x' }, '', '/other');
      history.pushState({ position: 7, key: 's' }, '', '/task');
    });
    render(<Frame />);
    asking = true;
    navigate.mockClear();
    await traverse(-2);
    await after('popstate', () => ask!(false));
    if (asked === 2) await act(async () => ask!(true));
    expect([address(), raw().key, navigate.mock.calls.length]).toEqual([
      at,
      key,
      asked,
    ]);
  },
);

/**
 * jsdom's session history, which the stand-in for the Navigation API reads:
 * `pushState` and a fragment link add an entry object, `replaceState`
 * changes the current one, and a replaced fragment adds one and removes the
 * one before it.
 */
interface Slots {
  readonly _entries: Slot[];
  readonly _currentIndex: number;
  traverseHistory(
    slot: Slot,
    flags?: { replacement?: boolean; nonBlockingEvents?: boolean },
  ): void;
}
/** An entry of jsdom's session history. */
interface Slot {
  readonly url: { readonly fragment: string | null };
}
const slots = () =>
  (globalThis as unknown as { jsdom: { window: { _sessionHistory: Slots } } })
    .jsdom.window._sessionHistory;
/** The browser's key of each entry, as Chromium, WebKit and Firefox keep it. */
const slotKeys = new WeakMap<object, string>();
let slotCount = 0;
const slotKey = (slot: object) => {
  let key = slotKeys.get(slot);
  if (key === undefined) slotKeys.set(slot, (key = `slot-${++slotCount}`));
  return key;
};
/** How the stand-in's list of entries is off, as engines' lists are. */
type Quirk = 'none' | 'twice' | 'phantom' | 'repeated' | 'misplaced' | 'absent';
/**
 * A stand-in for the Navigation API: every entry has a key, which a replace
 * keeps, also a replaced fragment's, and an added entry gets anew. The
 * current entry's index is found by its key. `twice` lists the entry before
 * the last one twice, as WebKit lists a document loaded again at its own
 * address. `phantom` lists one entry more, as Firefox keeps listing the
 * entry such a load replaced, and, once the browser is not on the last
 * entry, drops the one after it: the list then has as many entries as the
 * history, but not the right ones. `absent` names no current entry, as
 * Firefox does once its list dropped the entry the browser is on. `repeated`
 * names the first entry like the one before the last, and `misplaced` gives
 * the current entry the index after its own: lists no engine was seen to
 * hand out, which the router checks for all the same. It announces each
 * move by a `navigate` event (see `announce`).
 */
const navigationOver = (quirk: Quirk) => {
  const entries = () => {
    const { _entries, _currentIndex } = slots();
    const keys = _entries.map(slotKey);
    if (quirk === 'twice' && keys.length > 1) keys.splice(-1, 0, keys.at(-2)!);
    if (quirk === 'repeated' && keys.length > 2) keys[0] = keys.at(-2)!;
    if (quirk === 'phantom') {
      if (_currentIndex < keys.length - 1) keys.splice(_currentIndex + 1, 1);
      keys.unshift('phantom');
    }
    return keys.map((key, index) => ({ key, index }));
  };
  const events = new EventTarget();
  return {
    get currentEntry() {
      if (quirk === 'absent') return null;
      const { _entries, _currentIndex } = slots();
      const key = slotKey(_entries[_currentIndex]!);
      const index = entries().findIndex((e) => e.key === key);
      return { key, index: quirk === 'misplaced' ? index + 1 : index };
    },
    entries,
    addEventListener: events.addEventListener.bind(events),
    removeEventListener: events.removeEventListener.bind(events),
    dispatchEvent: events.dispatchEvent.bind(events),
  };
};
const stubbedNavigation = navigationOver('none');
/**
 * The current entry: its key, the browser's where it names the current
 * entry, else the router's, and its `history.state`.
 */
const entryOf = () => ({
  key: (globalThis as { navigation?: { currentEntry: unknown } }).navigation
    ?.currentEntry
    ? stubbedNavigation.currentEntry!.key
    : (raw().key as string),
  state: raw(),
});

/** Opens the list on an entry of its own, also when it is shown already. */
const openList = () => {
  if (shown() === 'list') act(() => nav.go({ page: 'other' }));
  act(() => nav.go({ page: 'list' }));
};

// The entries the router did not write, between two of its own, with and
// without the Navigation API: the router finds the shown entry and the
// opener by key (#468).
describe.each([
  ['without the Navigation API', false, 'none'],
  ['with the Navigation API', true, 'none'],
  // The router goes by positions there, checking keys.
  ['with WebKit’s list naming an entry twice', true, 'twice'],
  ['with Firefox’s list keeping a replaced entry', true, 'phantom'],
  // The router keeps keys of its own and goes by positions there.
  ['with Firefox naming no current entry', true, 'absent'],
] as const)('%s', (_, api, quirk) => {
  /** Whether the router can go by the browser's list. */
  const listed = api && quirk === 'none';
  /** Whether the browser names the entries' keys. */
  const keyed = api && quirk !== 'absent';
  beforeAll(() => {
    const history = slots();
    const traverse = history.traverseHistory.bind(history);
    // jsdom adds or replaces a fragment's entry before it traverses to it,
    // flagging its events as not blocking; a Back or Forward traverses only.
    // A replaced fragment keeps the replaced entry's key.
    history.traverseHistory = (slot, flags) => {
      const fragment = Boolean(flags?.nonBlockingEvents);
      announce(
        fragment ? (flags!.replacement ? 'replace' : 'push') : 'traverse',
        slot.url.fragment !==
          history._entries[history._currentIndex]!.url.fragment,
      );
      const at = history._entries.indexOf(slot);
      if (flags?.replacement && at > 0)
        slotKeys.set(slot, slotKey(history._entries[at - 1]!));
      traverse(slot, flags);
    };
  });
  beforeEach(async () => {
    // Firefox's list is off from the document's start on, where the browser
    // is on the last entry.
    const { _entries, _currentIndex } = slots();
    if (quirk === 'phantom' && _currentIndex < _entries.length - 1)
      await new Promise((resolve) => {
        addEventListener('popstate', resolve, { once: true });
        history.go(_entries.length - 1 - _currentIndex);
      });
    startKnown();
    if (api)
      Object.defineProperty(globalThis, 'navigation', {
        configurable: true,
        value: navigationOver(quirk),
      });
  });
  afterEach(() => {
    delete (globalThis as { navigation?: unknown }).navigation;
  });

  it.each([
    ['at another address', { foreign: true }, '/other'],
    ['at the same address', null, '/list'],
  ])(
    'returns from a declined Back or Forward past another script’s entry %s',
    async (_, data, at) => {
      render(<Frame />);
      openList();
      const list = entryOf();
      await act(async () => history.pushState(data, '', at));
      act(() => nav.go({ page: 'task' }));
      const task = [address(), shown(), entryOf()];
      asking = true;
      navigate.mockClear();
      // Onto the foreign entry, and past it to the list: back on the task.
      for (const delta of [-1, -2]) {
        await traverse(delta);
        await after('popstate', () => ask!(false));
        expect([address(), shown(), entryOf()]).toEqual(task);
      }
      expect(navigate).toHaveBeenCalledTimes(2);
      // On the list, a declined Forward past the foreign entry returns to
      // the list.
      asking = false;
      await traverse(-2);
      expect([address(), shown(), entryOf()]).toEqual(['/list', 'list', list]);
      asking = true;
      navigate.mockClear();
      await traverse(2);
      await after('popstate', () => ask!(false));
      expect([address(), shown(), entryOf()]).toEqual(['/list', 'list', list]);
      expect(navigate).toHaveBeenCalledTimes(1);
      // The foreign entry keeps what its script wrote.
      asking = false;
      await traverse(1);
      expect([address(), raw()]).toEqual([
        at,
        expect.objectContaining(data ?? {}),
      ]);
    },
  );

  it('closes to the opener past another script’s entry', async () => {
    render(<Frame />);
    openList();
    const list = entryOf();
    await act(async () => history.pushState(null, '', '/list'));
    act(() => nav.go({ page: 'task' }));
    await after('popstate', () => nav.close({ page: '' }));
    expect([address(), shown(), entryOf()]).toEqual(['/list', 'list', list]);
  });

  it('closes from another script’s entry over the screen', async () => {
    render(<Frame />);
    openList();
    const list = entryOf();
    act(() => nav.go({ page: 'task' }));
    const task = entryOf();
    // Another script's entry over the screen, such as a dialog's.
    await act(async () => history.pushState({ dialog: true }, ''));
    await after('popstate', () => nav.close({ page: '' }));
    // By positions, `close` reaches the screen's own entry.
    expect([address(), entryOf()]).toEqual(
      listed ? ['/list', list] : ['/task', task],
    );
  });

  it('counts a fragment link’s entry, so a declined Back returns to the shown entry', async () => {
    render(<Frame />);
    openList();
    const list = entryOf();
    // A fragment link: a new entry at the same address, without router
    // state. Without the Navigation API, which announces it, the router
    // cannot tell it from another script's entry: it has no position.
    await after('hashchange', () => (location.hash = 'section'));
    expect(state().position).toBe(
      api ? (list.state.position as number) + 1 : null,
    );
    act(() => nav.go({ page: 'task' }));
    const task = entryOf();
    asking = true;
    await traverse(-2);
    await decline();
    // Without a position, staying shows the task again in place on the
    // list's entry.
    expect([address(), shown(), entryOf().key]).toEqual([
      '/task',
      'task',
      api ? task.key : list.key,
    ]);
  });

  it('closes to the opener past a fragment link’s entry of the screen', async () => {
    render(<Frame />);
    openList();
    const list = entryOf();
    act(() => nav.go({ page: 'task' }, { state: { edition: 1 } }));
    const task = state();
    await after('hashchange', () => (location.hash = 'notes'));
    expect(state()).toEqual({
      ...task,
      position: api ? task.position! + 1 : null,
    });
    // Without a position, `close` shows the fallback in place.
    await closing({ page: '' });
    expect([address(), shown()]).toEqual(api ? ['/list', 'list'] : ['/', '']);
    if (api) expect(entryOf()).toEqual(list);
  });

  it('counts a replaced fragment between two entries', async () => {
    render(<Frame />);
    openList();
    const list = entryOf();
    await after('hashchange', () => (location.hash = 'top'));
    await after('hashchange', () => location.replace('#bottom'));
    const fragment = entryOf();
    act(() => nav.go({ page: 'task' }));
    const task = entryOf();
    // A declined Back past the fragment to the list: back on the task;
    // without the Navigation API, which announces fragments, the task again
    // in place on the list's entry.
    asking = true;
    await traverse(-2);
    await decline();
    expect([address(), shown(), entryOf().key]).toEqual([
      '/task',
      'task',
      api ? task.key : list.key,
    ]);
    if (!api) return;
    // Close goes to the opener: the list at its fragment.
    asking = false;
    await after('popstate', () => nav.close({ page: '' }));
    expect([location.hash, shown(), entryOf()]).toEqual([
      '#bottom',
      'list',
      fragment,
    ]);
    // A declined Forward from there returns to it.
    asking = true;
    await traverse(1);
    await after('popstate', () => ask!(false));
    expect([location.hash, shown(), entryOf()]).toEqual([
      '#bottom',
      'list',
      fragment,
    ]);
  });

  it('closes to the opener past a fragment replaced on the screen', async () => {
    render(<Frame />);
    openList();
    const list = entryOf();
    act(() => nav.go({ page: 'task' }));
    await after('hashchange', () => location.replace('#notes'));
    // Without the Navigation API, the replaced fragment has no position, so
    // `close` shows the fallback in place.
    await closing({ page: '' });
    expect([address(), location.hash, shown()]).toEqual(
      api ? ['/list', '', 'list'] : ['/', '', ''],
    );
    if (api) expect(entryOf()).toEqual(list);
  });

  it('renames the entry a pending decision is about, keeping its state', async () => {
    render(<Frame />);
    act(() => nav.go({ page: 'task' }, { state: { edition: 1 } }));
    const first = raw();
    act(() => nav.go({ page: 'task' }, { state: { edition: 2 } }));
    const second = raw();
    asking = true;
    await traverse(-1);
    // The browser is on edition 1 while the screen still shows edition 2.
    act(() => replaceUrl('/task?canonical'));
    expect([address(), raw(), nav.state]).toEqual([
      '/task?canonical',
      first,
      { edition: 2 },
    ]);
    // Declined: back on edition 2, unchanged.
    await after('popstate', () => ask!(false));
    expect([address(), raw(), nav.state]).toEqual([
      '/task',
      second,
      { edition: 2 },
    ]);
    // Accepted: edition 1 at its new address.
    await traverse(-1);
    await act(async () => ask!(true));
    expect([address(), raw(), nav.state]).toEqual([
      '/task?canonical',
      first,
      { edition: 1 },
    ]);
  });

  it('decides once when a declined move returns to an entry with a legacy value', async () => {
    render(<Frame />);
    act(() => nav.go({ page: 'task' }));
    cleanup();
    // A value no router version writes, such as another script's under the
    // router's key; the browser hands out a new copy on each return.
    act(() => history.replaceState({ ...raw(), app: new Date(0) }, ''));
    render(<Frame />);
    act(() => nav.go({ page: 'other' }));
    await traverse(-1);
    expect(nav.state).toEqual(new Date(0));
    asking = true;
    navigate.mockClear();
    await traverse(1);
    await after('popstate', () => ask!(false));
    await act(async () => {});
    expect([address(), shown(), nav.state]).toEqual([
      '/task',
      'task',
      new Date(0),
    ]);
    expect([navigate.mock.calls.length, ask]).toEqual([1, null]);
  });

  it('keeps the entry a declined move is undone from as it is, renamed', async () => {
    render(<Frame />);
    openList();
    const list = entryOf();
    act(() => nav.go({ page: 'task' }));
    asking = true;
    navigate.mockClear();
    await traverse(-1);
    // Renamed after the decision, before the undo arrives.
    const go = history.go.bind(history);
    const renaming = vi.spyOn(history, 'go').mockImplementationOnce((delta) => {
      go(delta);
      replaceUrl('/list?renamed');
    });
    await after('popstate', () => ask!(false));
    renaming.mockRestore();
    expect([address(), shown(), navigate.mock.calls.length]).toEqual([
      '/task',
      'task',
      1,
    ]);
    asking = false;
    await traverse(-1);
    expect([address(), shown(), entryOf()]).toEqual([
      '/list?renamed',
      'list',
      list,
    ]);
  });

  it('returns from a declined Forward to an entry another script emptied', async () => {
    render(<Frame />);
    openList();
    act(() => nav.go({ page: 'task' }));
    await traverse(-1);
    await act(async () => history.replaceState(null, '', '/list'));
    await traverse(1);
    // Back onto the emptied entry: no position or router key tells where
    // it is.
    await traverse(-1);
    asking = true;
    navigate.mockClear();
    await traverse(1);
    await decline();
    expect([address(), shown(), navigate.mock.calls.length, ask]).toEqual([
      '/list',
      'list',
      1,
      null,
    ]);
  });

  it('returns from declined Backs to another script’s entry the app reached', async () => {
    render(<Frame />);
    openList();
    act(() => nav.go({ page: 'task' }));
    await act(async () => history.pushState(null, '', '/other'));
    await traverse(-1);
    await traverse(1);
    expect(shown()).toBe('other');
    asking = true;
    navigate.mockClear();
    // Twice: an undo that miscounted the entry would go past the end.
    for (let time = 0; time < 2; time++) {
      await traverse(-1);
      await decline();
      expect([address(), shown()]).toEqual(['/other', 'other']);
    }
    expect([navigate.mock.calls.length, ask]).toEqual([2, null]);
  });

  it('gives another script’s entry that drops the one ahead a key of its own', async () => {
    render(<Frame />);
    openList();
    const list = entryOf();
    act(() => nav.go({ page: 'task' }));
    await traverse(-1);
    // Keeps the history's length: without the Navigation API, read as
    // taking the list's place.
    await act(async () => history.pushState(null, '', '/other'));
    act(() => nav.go({ page: 'task' }));
    await traverse(-1);
    expect([address(), shown()]).toEqual(['/other', 'other']);
    expect(entryOf().key).not.toBe(list.key);
    await traverse(-1);
    expect([address(), shown(), entryOf()]).toEqual(['/list', 'list', list]);
  });

  it('returns from a declined Forward onto another script’s entry the app showed', async () => {
    render(<Frame />);
    openList();
    act(() => nav.go({ page: 'task' }));
    await act(async () => history.pushState(null, '', '/other'));
    await traverse(-1);
    await traverse(1);
    await traverse(-1);
    asking = true;
    navigate.mockClear();
    await traverse(1);
    await decline();
    expect([address(), shown(), navigate.mock.calls.length]).toEqual([
      '/task',
      'task',
      1,
    ]);
    // By positions, the router does not know where the entry lies, so the
    // task was shown again in place on it.
    if (!listed) return;
    asking = false;
    await traverse(1);
    expect([address(), shown()]).toEqual(['/other', 'other']);
  });

  it('gives the shown entry its state back after another script wrote over it', async () => {
    render(<Frame />);
    openList();
    act(() => nav.go({ page: 'task' }, { state: { edition: 1 } }));
    const task = state();
    await act(async () => history.replaceState(null, '', '/task'));
    act(() => nav.go({ page: 'other' }));
    await traverse(-1);
    expect([address(), shown(), nav.state, state()]).toEqual([
      '/task',
      'task',
      { edition: 1 },
      task,
    ]);
  });

  it('keeps the position of the shown entry another script wrote over while no frame was mounted', async () => {
    render(<Frame />);
    openList();
    const { position } = state();
    cleanup();
    await act(async () => history.replaceState(null, '', '/list?written'));
    act(() => replaceUrl('/list?renamed'));
    expect([address(), state().position]).toEqual(['/list?renamed', position]);
  });

  it('counts a switch made while a declined move is undone from the entry the browser is on', async () => {
    render(<Frame />);
    openList();
    const list = entryOf();
    act(() => nav.go({ page: 'task' }));
    asking = true;
    await traverse(-1);
    const go = history.go.bind(history);
    const switching = vi
      .spyOn(history, 'go')
      .mockImplementationOnce((delta) => {
        go(delta);
        asking = false;
        nav.go({ page: 'other' });
      });
    await decline();
    switching.mockRestore();
    expect([address(), shown()]).toEqual(['/other', 'other']);
    // A declined Back returns to it, and the list kept its state.
    asking = true;
    await traverse(-1);
    await decline();
    expect([address(), shown()]).toEqual(['/other', 'other']);
    asking = false;
    await traverse(-1);
    expect([address(), shown(), entryOf()]).toEqual(['/list', 'list', list]);
  });

  it('never goes past the end after Back and Forward over other scripts’ entries at the shown address', async () => {
    render(<Frame />);
    openList();
    act(() => nav.go({ page: 'task' }));
    await act(async () => {
      history.pushState(null, '', '/task');
      history.pushState(null, '', '/task');
    });
    // Back to the task, Forward to the last entry and Back onto the first
    // one: entries of the shown address, reached both ways.
    await traverse(-2);
    await traverse(2);
    await traverse(-1);
    act(() => nav.go({ page: 'other' }));
    asking = true;
    navigate.mockClear();
    await traverse(-2);
    // By positions, the entries reached both ways have none: the undo shows
    // the screen again in place, and never overshoots, where no popstate
    // would arrive.
    for (let time = 0; time < 3 && ask; time++) await decline();
    expect([address(), shown(), navigate.mock.calls.length, ask]).toEqual([
      '/other',
      'other',
      1,
      null,
    ]);
  });

  it('never goes past the end after a Back onto another script’s entry the router never saw', async () => {
    render(<Frame />);
    openList();
    act(() => nav.go({ page: 'task' }));
    // Two entries of another script at the task's address: the router sees
    // only the one the browser is on when the app moves on.
    await act(async () => {
      history.pushState(null, '', '/task');
      history.pushState(null, '', '/task');
    });
    act(() => nav.go({ page: 'task' }, { state: { edition: 1 } }));
    // Back onto the first one: at the shown address, without router state,
    // like an entry of a fragment.
    await traverse(-2);
    act(() => nav.go({ page: 'other' }));
    asking = true;
    navigate.mockClear();
    await traverse(-3);
    for (let time = 0; time < 3 && ask; time++) await decline();
    expect([address(), shown(), navigate.mock.calls.length, ask]).toEqual([
      '/other',
      'other',
      1,
      null,
    ]);
  });

  it('never goes past the end after a Back onto another script’s entry and a push from it', async () => {
    render(<Frame />);
    openList();
    await act(async () => {
      history.pushState(null, '', '/list');
      history.pushState(null, '', '/list');
    });
    act(() => nav.go({ page: 'task' }));
    // Back onto the first of the other script's entries, which then drops
    // the rest by an entry of its own.
    await traverse(-2);
    await act(async () => history.pushState(null, '', '/list'));
    act(() => nav.go({ page: 'other' }));
    asking = true;
    navigate.mockClear();
    await traverse(-3);
    for (let time = 0; time < 3 && ask; time++) await decline();
    expect([address(), shown(), navigate.mock.calls.length, ask]).toEqual([
      '/other',
      'other',
      1,
      null,
    ]);
  });

  it('never goes past the end after a Back onto the first of two entries another script added', async () => {
    render(<Frame />);
    openList();
    act(() => nav.go({ page: 'task' }));
    // The history grew by two before the Back: no fragment link, which adds
    // one entry.
    await act(async () => {
      history.pushState(null, '', '/task');
      history.pushState(null, '', '/task');
    });
    await traverse(-1);
    act(() => nav.go({ page: 'other' }));
    asking = true;
    navigate.mockClear();
    await traverse(-3);
    for (let time = 0; time < 3 && ask; time++) await decline();
    expect([address(), shown(), navigate.mock.calls.length, ask]).toEqual([
      '/other',
      'other',
      1,
      null,
    ]);
  });

  it('reads no fragment link into another script’s entry a Forward reaches after the script went back', async () => {
    render(<Frame />);
    openList();
    act(() => nav.go({ page: 'task' }));
    const task = state();
    // The history keeps its length between the Back and the Forward, as
    // after a replaced fragment, but the entry lay ahead all along.
    await act(async () => history.pushState(null, '', '/task'));
    await traverse(-1);
    await traverse(1);
    expect(state().position).toBe(listed ? task.position! + 1 : null);
  });

  it('asks about the shown entry another script renamed, and stays at its address', async () => {
    render(<Frame />);
    openList();
    act(() => nav.go({ page: 'task' }));
    const task = entryOf();
    // Another script renames the shown entry and adds one over it.
    await act(async () => {
      history.replaceState(history.state, '', '/other');
      history.pushState(null, '', '/overlay');
    });
    asking = true;
    navigate.mockClear();
    await traverse(-1);
    expect(navigate).toHaveBeenCalledTimes(1);
    await decline();
    expect([address(), shown(), entryOf(), ask]).toEqual([
      '/task',
      'task',
      task,
      null,
    ]);
  });

  it('keeps the shown screen when replaceUrl runs while the SDK asks about the shown entry another script renamed', async () => {
    render(<Frame />);
    openList();
    act(() => nav.go({ page: 'task' }));
    await act(async () => {
      history.replaceState(history.state, '', '/other');
      history.pushState(null, '', '/overlay');
    });
    asking = true;
    navigate.mockClear();
    await traverse(-1);
    expect(navigate).toHaveBeenCalledTimes(1);
    // The runtime replaces the address while the SDK asks.
    act(() => replaceUrl('/other?tab=2'));
    expect([address(), shown()]).toEqual(['/other?tab=2', 'task']);
    await decline();
    expect([address(), shown(), ask]).toEqual(['/task', 'task', null]);
  });

  // Another script's state that is not a plain object.
  const foreign: [string, unknown][] = [
    ['a string', 'filters-open'],
    ['an array', ['filters']],
  ];

  it.each([['its state', undefined], ...foreign])(
    'restores the shown address when an undo returns to the shown entry another script renamed, keeping %s',
    async (_, data) => {
      render(<Frame />);
      openList();
      act(() => nav.go({ page: 'task' }));
      const task = entryOf();
      // Another script renames the shown entry, keeping its state or
      // writing its own.
      await act(async () =>
        history.replaceState(data ?? history.state, '', '/other'),
      );
      asking = true;
      navigate.mockClear();
      await traverse(-1);
      await decline();
      expect([
        address(),
        shown(),
        history.state,
        navigate.mock.calls.length,
        ask,
      ]).toEqual(['/task', 'task', data ?? task.state, 1, null]);
    },
  );

  it.each(foreign)(
    'keeps another script’s %s on the entry the router starts on',
    async (_, data) => {
      history.pushState(data, '', '/other');
      render(<Frame />);
      expect([address(), shown(), history.state]).toEqual([
        '/other',
        'other',
        data,
      ]);
      act(() => nav.go({ page: 'task' }));
      await traverse(-1);
      expect([address(), shown(), history.state]).toEqual([
        '/other',
        'other',
        data,
      ]);
    },
  );

  it.each(foreign)(
    'keeps another script’s %s on its entry',
    async (_, data) => {
      render(<Frame />);
      openList();
      const list = state().position!;
      await act(async () => history.pushState(data, '', '/other'));
      act(() => nav.go({ page: 'task' }));
      await traverse(-1);
      expect([address(), history.state]).toEqual(['/other', data]);
      act(() => replaceUrl('/other?tab=2'));
      expect([address(), history.state]).toEqual(['/other?tab=2', data]);
      // An entry opened from it: by the browser's list, the one after it;
      // else of no known position, as the router cannot tell where the
      // foreign entry lies.
      act(() => nav.go({ page: 'task' }));
      expect(state().position).toBe(listed ? list + 2 : null);
      await traverse(-1);
      expect([address(), history.state]).toEqual(['/other?tab=2', data]);
    },
  );

  it('counts a fragment link after Backs and Forwards over the router’s own entries', async () => {
    render(<Frame />);
    openList();
    act(() => nav.go({ page: 'other' }));
    const other = entryOf();
    act(() => nav.go({ page: 'task' }));
    for (const delta of [-1, -1, 1, 1]) await traverse(delta);
    // The browser announces the fragment link, so `close` returns to the
    // opener. Without the Navigation API, the entry has no position, and
    // `close` shows the fallback in place.
    await after('hashchange', () => (location.hash = 'notes'));
    await closing({ page: '' });
    expect([address(), shown()]).toEqual(api ? ['/other', 'other'] : ['/', '']);
    if (api) expect(entryOf()).toEqual(other);
  });

  it('counts a fragment link from the shown entry another script emptied', async () => {
    render(<Frame />);
    openList();
    act(() => nav.go({ page: 'task' }));
    const task = state().position!;
    await act(async () => history.replaceState(null, '', '/task'));
    // The browser keeps the entry's key, so the router knows its position;
    // where the router keeps the key itself, it is gone with the state.
    await after('hashchange', () => (location.hash = 'notes'));
    expect(state().position).toBe(keyed ? task + 1 : null);
  });

  it('closes past two entries another script added, by the history’s growth', async () => {
    render(<Frame />);
    openList();
    act(() => nav.go({ page: 'task' }));
    const task = entryOf();
    await act(async () => {
      history.pushState(null, '', '/list');
      history.pushState(null, '', '/list');
    });
    act(() => nav.go({ page: 'other' }));
    await closing({ page: '' });
    expect([address(), shown(), entryOf()]).toEqual(['/task', 'task', task]);
  });

  it('counts a fragment link on the entry the document began on', async () => {
    history.pushState(null, '', '/list');
    await reload('navigate');
    render(<Frame />);
    expect(state().position).toBe(0);
    await after('hashchange', () => (location.hash = 'section'));
    expect(state().position).toBe(api ? 1 : null);
    act(() => nav.go({ page: 'task' }));
    // Without a position, `close` shows the fallback in place.
    await closing({ page: '' });
    expect([address() + location.hash, shown()]).toEqual(
      api ? ['/list#section', 'list'] : ['/', ''],
    );
  });

  it.each([
    ['nothing', null],
    ['a string', 'filters-open'],
  ])(
    'never undoes towards the start after a reload on an entry where another script wrote %s',
    async (_, data) => {
      render(<Frame />);
      openList();
      const list = entryOf();
      act(() => nav.go({ page: 'other' }));
      const other = entryOf();
      act(() => nav.go({ page: 'task' }));
      await act(async () => history.pushState(data, '', '/task'));
      // The entries before that entry are the reloaded document's too: its
      // position stays unknown.
      await reload();
      render(<Frame />);
      expect(raw().position ?? null).toBeNull();
      const foreign = entryOf();
      asking = true;
      navigate.mockClear();
      await traverse(-2);
      await decline();
      // By the list back on that entry; by positions, which do not lead back,
      // the task again in place on the entry the Back reached.
      expect([address(), shown(), entryOf().key, ask]).toEqual([
        '/task',
        'task',
        listed ? foreign.key : other.key,
        null,
      ]);
      // The list keeps its entry.
      asking = false;
      await traverse(listed ? -3 : -1);
      expect([address(), shown(), entryOf()]).toEqual(['/list', 'list', list]);
    },
  );

  it.each([
    ['leaving', true],
    ['staying', false],
  ])(
    'asks about an entry at the shown address that cannot hold the shown value: %s',
    async (_, left) => {
      render(<Frame />);
      openList();
      act(() => nav.go({ page: 'task' }, { state: { edition: 7 } }));
      const task = entryOf();
      await act(async () => history.pushState('filters-open', '', '/task'));
      await traverse(-1);
      asking = true;
      navigate.mockClear();
      await traverse(1);
      expect(navigate).toHaveBeenCalledTimes(1);
      if (left) await act(async () => ask!(true));
      else await decline();
      // Leaving shows that entry as a reload there would: without an app
      // value. Staying keeps the screen, back on its entry by the list.
      expect([address(), shown(), nav.state, ask]).toEqual([
        '/task',
        'task',
        left ? undefined : { edition: 7 },
        null,
      ]);
      if (left) expect(history.state).toBe('filters-open');
      else if (listed) expect(entryOf()).toEqual(task);
    },
  );

  it.each([
    ['leaving', true],
    ['staying', false],
  ])(
    'asks about the shown entry with a value another script wrote there: %s',
    async (_, left) => {
      render(<Frame />);
      openList();
      act(() => nav.go({ page: 'task' }, { state: { edition: 1 } }));
      await act(async () => {
        history.replaceState({ ...raw(), app: { edition: 2 } }, '', '/task');
        history.pushState(null, '', '/overlay');
      });
      asking = true;
      navigate.mockClear();
      await traverse(-1);
      expect(navigate).toHaveBeenCalledTimes(1);
      if (left) await act(async () => ask!(true));
      else await decline();
      // Leaving shows the written value; staying writes the shown one back.
      const shownValue = { edition: left ? 2 : 1 };
      expect([address(), nav.state, app(), ask]).toEqual([
        '/task',
        shownValue,
        shownValue,
        null,
      ]);
    },
  );

  it('writes the shown value back where an undo returns to the shown entry another script wrote', async () => {
    render(<Frame />);
    openList();
    act(() => nav.go({ page: 'task' }, { state: { edition: 1 } }));
    const task = entryOf();
    await act(async () =>
      history.replaceState({ ...raw(), app: { edition: 2 } }, '', '/task'),
    );
    asking = true;
    navigate.mockClear();
    await traverse(-1);
    await decline();
    expect([address(), nav.state, app(), ask]).toEqual([
      '/task',
      { edition: 1 },
      { edition: 1 },
      null,
    ]);
    expect(navigate).toHaveBeenCalledTimes(1);
    if (keyed) expect(entryOf().key).toBe(task.key);
  });

  it('keeps a fragment link’s position, known or not, across a reload', async () => {
    render(<Frame />);
    openList();
    const list = entryOf();
    act(() => nav.go({ page: 'other' }));
    const other = entryOf().key;
    act(() => nav.go({ page: 'task' }));
    act(() => nav.go({ page: 'list?sort=due' }));
    await traverse(-1);
    // A fragment link from an entry that is not the last: the entry after
    // the task, where the browser announces it; else of no known position.
    await after('hashchange', () => (location.hash = 'notes'));
    const notes = entryOf();
    expect(notes.state.position).toBe(
      api ? (list.state.position as number) + 3 : null,
    );
    // Reload: the entry keeps its state.
    await reload();
    render(<Frame />);
    expect(entryOf()).toEqual(notes);
    // Back onto the entry before the task, and staying: back on the
    // fragment's entry; without a position, the task again in place.
    asking = true;
    navigate.mockClear();
    await traverse(-2);
    await decline();
    expect([
      address() + location.hash,
      shown(),
      entryOf().key,
      navigate.mock.calls.length,
      ask,
    ]).toEqual([
      api ? '/task#notes' : '/task',
      'task',
      api ? notes.key : other,
      1,
      null,
    ]);
    // The list keeps its entry.
    asking = false;
    await traverse(api ? -3 : -1);
    expect([address(), shown(), entryOf()]).toEqual(['/list', 'list', list]);
  });

  it('goes on to the shown entry where an undo falls short', async () => {
    render(<Frame />);
    openList();
    act(() => nav.go({ page: 'task' }));
    await traverse(-1);
    // Another script's entry in the task's place keeps the history's length:
    // without the Navigation API, read as the list written over.
    await act(async () => history.pushState(null, '', '/other'));
    act(() => nav.go({ page: 'task' }, { state: { edition: 1 } }));
    const task = entryOf();
    asking = true;
    navigate.mockClear();
    await traverse(-2);
    await decline();
    expect([address(), nav.state, entryOf()]).toEqual([
      '/task',
      { edition: 1 },
      task,
    ]);
    expect([navigate.mock.calls.length, ask]).toEqual([1, null]);
  });

  it('counts a fragment link the browser announces after a Back past another script’s entry', async () => {
    render(<Frame />);
    openList();
    act(() => nav.go({ page: 'task' }));
    // Another script's entry, which the browser goes back past.
    await act(async () => history.pushState(null, '', '/task'));
    await traverse(-1);
    await traverse(-1);
    // A push from the list drops it.
    act(() => nav.go({ page: 'other' }));
    const other = state();
    await after('hashchange', () => (location.hash = 'notes'));
    expect(state()).toEqual({
      ...other,
      position: api ? other.position! + 1 : null,
    });
  });

  it('shows and closes an entry an earlier version wrote', async () => {
    render(<Frame />);
    openList();
    const list = entryOf();
    const { position } = state();
    // 0.9.x stamped a position and its opener's, but no key and no opener.
    await act(async () =>
      history.pushState(
        { position: position! + 1, from: position },
        '',
        '/task',
      ),
    );
    await traverse(-1);
    await traverse(1);
    expect([shown(), state()]).toEqual([
      'task',
      { position: position! + 1, from: position, app: undefined },
    ]);
    // Without the Navigation API, it gets a key once shown.
    expect(raw().key).toEqual(keyed ? undefined : expect.any(String));
    await after('popstate', () => nav.close({ page: '' }));
    expect([address(), shown(), entryOf()]).toEqual(['/list', 'list', list]);
  });

  it('counts a fragment link after another script’s entry followed while no frame was mounted', async () => {
    render(<Frame />);
    act(() => nav.go({ page: 'task' }));
    const task = state().position!;
    cleanup();
    history.pushState(null, '', '/other');
    render(<Frame />);
    expect([shown(), state().position]).toEqual(['other', task + 1]);
    await after('hashchange', () => (location.hash = 'notes'));
    expect(state().position).toBe(api ? task + 2 : null);
  });

  it('counts a fragment link after the shown entry another script emptied and the app renamed', async () => {
    render(<Frame />);
    act(() => nav.go({ page: 'task' }));
    const task = state().position!;
    await act(async () => history.replaceState(null, '', '/task'));
    act(() => replaceUrl('/task?tab=2'));
    expect(state().position).toBe(task);
    await after('hashchange', () => (location.hash = 'notes'));
    expect(state().position).toBe(api ? task + 1 : null);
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
      { ...task, position: api ? task.position! + 1 : null },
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
    // The fragment link dropped the one entry ahead: the entry after the
    // first, where the browser announces it.
    expect([nav.state, state()]).toEqual([
      { edition: 1 },
      { ...first, position: api ? first.position! + 1 : null },
    ]);
  });
});

it.each([
  ['names a key twice', 'repeated'],
  ['gives the current entry another index', 'misplaced'],
] as const)(
  'goes by positions where the browser’s list %s',
  async (_, quirk) => {
    Object.defineProperty(globalThis, 'navigation', {
      configurable: true,
      value: navigationOver(quirk),
    });
    try {
      render(<Frame />);
      openList();
      act(() => nav.go({ page: 'task' }));
      const task = entryOf();
      // Another script's entry over the screen: by the list, `close` would
      // go to the list's entry; by positions, it reaches the screen's own.
      await act(async () => history.pushState({ dialog: true }, ''));
      await after('popstate', () => nav.close({ page: '' }));
      expect([address(), entryOf()]).toEqual(['/task', task]);
    } finally {
      delete (globalThis as { navigation?: unknown }).navigation;
    }
  },
);

it('gives an entry another script added in the shown entry’s place a key of its own when renamed', async () => {
  render(<Frame />);
  openList();
  act(() => nav.go({ page: 'task' }, { state: { edition: 1 } }));
  const task = entryOf();
  act(() => nav.go({ page: 'other' }));
  await traverse(-1);
  // Drops the entry ahead and keeps the history's length: read as taking
  // the task's place.
  await act(async () => history.pushState(null, '', '/list?pushed'));
  act(() => replaceUrl('/task?renamed'));
  expect([address(), nav.state]).toEqual(['/task?renamed', { edition: 1 }]);
  expect(entryOf().key).not.toBe(task.key);
  await traverse(-1);
  expect([address(), shown(), entryOf()]).toEqual(['/task', 'task', task]);
});

it('decides again when the browser moves on while a decision applies', async () => {
  render(<Frame />);
  openList();
  act(() => nav.go({ page: 'task' }));
  act(() => nav.go({ page: 'other' }));
  cleanup();
  // A navigate that applies the move and then still works on it.
  const finishing: (() => void)[] = [];
  frameNavigate = vi.fn(
    (action: () => void) =>
      new Promise<boolean>((resolve) => {
        action();
        finishing.push(() => resolve(true));
      }),
  );
  render(<Frame />);
  await traverse(-1);
  expect(shown()).toBe('task');
  await traverse(-1);
  await act(async () => finishing.shift()!());
  expect([address(), shown()]).toEqual(['/list', 'list']);
  await act(async () => finishing.shift()!());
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

it.each([
  ['at the shown address', '/task', 'task'],
  ['at another address', '/other', 'other'],
])(
  'keeps another script’s string on an entry it added %s while no frame was mounted',
  async (_, at, page) => {
    render(<Frame />);
    act(() => nav.go({ page: 'task' }));
    cleanup();
    history.pushState('filters-open', '', at);
    render(<Frame />);
    expect([address(), shown(), history.state]).toEqual([
      at,
      page,
      'filters-open',
    ]);
    // Without the Navigation API, the router cannot tell a fragment link
    // from a Back to another script's entry.
    await after('hashchange', () => (location.hash = 'notes'));
    expect(state().position).toBeNull();
  },
);

it('moves from a stored array with holes to an empty one', () => {
  render(<Frame />);
  act(() => nav.go({ page: 'task' }));
  cleanup();
  act(() => history.replaceState({ ...raw(), app: new Array(3) }, ''));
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
  act(() => history.replaceState({ ...raw(), app: looped }, ''));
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

it.each([
  ['without a value: the screen’s own, back to the opener', undefined, '/list'],
  ['with a value: another one, the fallback', { edition: 7 }, '/'],
])(
  'closes from another script’s string entry at the shown address added while no frame was mounted %s',
  async (_, value, at) => {
    render(<Frame />);
    openList();
    act(() => nav.go({ page: 'task' }, { state: value }));
    cleanup();
    history.pushState('filters-open', '', '/task');
    render(<Frame />);
    expect([shown(), nav.state]).toEqual(['task', undefined]);
    await closing({ page: '' });
    expect(address()).toBe(at);
  },
);

it.each([
  ['the first position in a history of one entry', 1, 0],
  ['no known position in a longer history', undefined, null],
])(
  'gives the entry a reload starts on without router state %s',
  async (_, length, position) => {
    history.pushState(null, '', '/task');
    const one =
      length === undefined
        ? undefined
        : vi.spyOn(history, 'length', 'get').mockReturnValue(length);
    try {
      await reload();
      render(<Frame />);
    } finally {
      one?.mockRestore();
    }
    expect([shown(), state().position ?? null]).toEqual(['task', position]);
  },
);

it('reads the value again after a reload, and none on a direct entry', async () => {
  // A direct entry: a document that began at an address without history
  // state.
  history.pushState(null, '', '/task');
  await reload('navigate');
  render(<Frame />);
  expect([shown(), nav.state, state()]).toEqual([
    'task',
    undefined,
    { position: 0 },
  ]);
  act(() => nav.go({ page: 'task' }, { replace: true, state: { edition: 2 } }));
  expect(state()).toEqual({ position: 0, app: { edition: 2 } });
  // Reload: a new document on the same entry.
  await reload();
  render(<Frame />);
  expect([shown(), nav.state, state()]).toEqual([
    'task',
    { edition: 2 },
    { position: 0, app: { edition: 2 } },
  ]);
});
