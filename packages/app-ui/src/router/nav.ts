import {
  useCallback,
  useEffect,
  useMemo,
  useSyncExternalStore,
  type MouseEvent,
} from 'react';
import { useApp } from '@sempods/app-sdk/react';

/**
 * How an app maps its places to addresses and back. The app owns it, so its
 * addresses, legacy forms and error pages stay its own; the router only
 * moves through the browser history.
 */
export interface AddressModel<P> {
  /**
   * The place of an address (`search` is empty or starts with `?`) and the
   * address's canonical form. A known address in another form, such as a
   * legacy link, names its canonical form, which replaces it in place; an
   * unknown or invalid address names itself, so its explicit page keeps the
   * address the person followed.
   */
  parse(
    pathname: string,
    search: string,
  ): { readonly place: P; readonly canonical: string };
  /** The address of a place: path and query, starting with the app's path. */
  format(place: P): string;
}

/** Props for an `<a>` that switches to a place. */
export interface NavLinkProps {
  /** The place's real address, so a modified click opens a new tab. */
  readonly href: string;
  /** A plain left click switches in place through `go`. */
  readonly onClick: (event: MouseEvent<HTMLAnchorElement>) => void;
  /**
   * `page` when the place's address is the one the app shows, compared in
   * canonical form (path and query); absent otherwise.
   */
  readonly 'aria-current'?: 'page';
}

/** How `go` switches to a place. */
export interface NavGoOptions {
  /** Replaces the shown history entry instead of adding one. */
  readonly replace?: boolean;
  /**
   * The app's value for the entry `go` writes, such as which of several
   * contexts of a shared address the person chose. It belongs to that entry
   * only, so Back, Forward and reload bring it back while the address stays
   * independent of it. It must be JSON-like data: plain objects, arrays,
   * strings, finite numbers, booleans and `null`, without `undefined` or
   * cycles. The browser keeps a copy with the session history, and the
   * router compares values by their content; `go` throws a `TypeError` for
   * any other value, such as a `Date`, before it asks or moves. It writes a
   * JSON copy: as in JSON, symbol keys and extra properties of an array are
   * left out.
   * Omitted, the entry has none, also with `replace`.
   */
  readonly state?: unknown;
}

/** What `useNav` returns. */
export interface Nav<P> {
  /** The place of the address the app shows. */
  readonly place: P;
  /**
   * The app's value on the shown history entry (see `NavGoOptions.state`);
   * `undefined` on an entry without one, such as a direct entry from a
   * shared address. The router does not check it: an entry can hold a value
   * from an earlier version of the app, and an entry written outside the
   * router can hold one under the router's `app` key, so validate it before
   * use.
   */
  readonly state: unknown;
  /**
   * Switches to a place under the SDK's leave policy: as a new history entry,
   * or in place with `replace`. Declined, the address, the entry's value and
   * the screen stay. Switching to the shown address does nothing when the
   * value is the same, and is a move like any other when it differs.
   */
  go(place: P, options?: NavGoOptions): void;
  /**
   * Leaves a screen: back to the in-app place that opened it, else, after a
   * direct entry, to `fallback` in place, without a new history entry.
   */
  close(fallback: P): void;
  /**
   * Props for an `<a>` to a place: a real `href`, an in-place switch, and
   * `aria-current="page"` on a link to the shown place.
   */
  link(place: P): NavLinkProps;
}

/** What the router keeps about the session history of this document. */
interface Session {
  /** The address the app shows; it changes only through the router. */
  shown: string;
  /** The app's value on the shown entry, as `show` read it. */
  state: unknown;
  /** What `useNav` renders: changes with the address or the value. */
  view: { readonly address: string; readonly state: unknown };
  /** The shown entry's key (see `keyOf`), unique in the history. */
  key: string;
  /**
   * The position of the shown entry, kept in its `history.state`, where the
   * router knows it: the hint for `history.go` where it cannot go by the
   * browser's list of entries (see `stepsTo`). Positions keep the order of
   * the entries and never put two of them further apart than they are, so
   * going by positions may fall short of an entry, never past it.
   */
  position?: number;
  /**
   * The position of the in-app entry that opened the shown entry, kept in its
   * `history.state` too: the hint for `close` where the router goes by
   * positions, also on entries an earlier version of the router wrote.
   */
  from?: number;
  /**
   * The key of the in-app entry that opened the shown entry, kept in its
   * `history.state`; `close` goes back to it.
   */
  opener?: string;
  /**
   * `history.length` when the router last settled on the shown entry: an
   * entry another script added since then changed it, unless it dropped as
   * many entries ahead of the shown one.
   */
  settled: number;
  /**
   * The entry of a fragment the browser announced last, where it has the
   * Navigation API (see `onNavigate`): added right after the entry at
   * `position`, or put in its place with `replace`. Any other move the
   * browser announces clears it.
   */
  fragment?: { readonly position?: number; readonly replace: boolean };
  /**
   * Whether the browser's list of entries matches its history (see
   * `listOf`). Once it does not, the router goes by positions for the rest
   * of the document.
   */
  listed: boolean;
  /**
   * Set while the router undoes a declined move, with the position of the
   * entry the undo started from: the entry the browser arrives at is checked
   * by its key, and `replaceUrl` meanwhile keeps the state of the entry the
   * browser is on.
   */
  returning?: { readonly from?: number };
  /**
   * Set while the SDK decides about a Back or Forward. Further moves the
   * browser makes meanwhile start no second decision: the outcome applies to
   * where the browser is when it ends, never to an earlier target.
   */
  deciding: boolean;
  /**
   * The SDK's `navigate` of each mounted `useNav` call, the latest last; the
   * history listener exists while any is mounted.
   */
  frames: ((action: () => void) => Promise<boolean>)[];
}

// Created on first use, so importing the package touches no browser global.
let session: Session | undefined;
const listeners = new Set<() => void>();

const here = () => location.pathname + location.search;
/**
 * An address of this document's origin as the browser keeps it, so it
 * compares with `here()`; a path that starts with `//` stays a path.
 */
const normal = (address: string) => {
  const url = new URL(location.origin + address);
  return url.pathname + url.search;
};
/** The address as a URL of this origin, for the history. */
const own = (address: string) => location.origin + normal(address);
/** An entry as the Navigation API lists it. */
interface Listed {
  readonly key: string;
  readonly index: number;
}
/** The browser's Navigation API, where it has one for this document. */
const browser = () => {
  const api = (
    globalThis as {
      readonly navigation?: {
        readonly currentEntry: Listed | null;
        entries(): readonly Listed[];
      };
    }
  ).navigation;
  if (!api?.currentEntry) return undefined;
  return { now: api.currentEntry, entries: () => api.entries() };
};
/**
 * The browser's list of entries and the current one, while the list matches
 * the history: each key once, no more entries than the history has, and the
 * current entry at its index. After a document loads again at its own
 * address, WebKit lists its entry twice, and Firefox keeps listing the entry
 * it replaced, then drops others; from the first mismatch on, the router no
 * longer uses the list in this document.
 */
function listOf(s: Session) {
  const api = browser();
  if (!api || !s.listed) return undefined;
  const all = api.entries();
  if (
    all.length <= history.length &&
    all[api.now.index]?.key === api.now.key &&
    new Set(all.map((listed) => listed.key)).size === all.length
  )
    return { now: api.now, all };
  s.listed = false;
  return undefined;
}
/**
 * The steps from the current entry to the entry with `key`, by the browser's
 * list of entries: `undefined` where the list lacks that entry, `null` where
 * the router goes by positions instead (see `listOf`).
 */
function stepsTo(s: Session, key: string): number | null | undefined {
  const list = listOf(s);
  if (!list) return null;
  const at = list.all.find((listed) => listed.key === key);
  return at && at.index - list.now.index;
}
const entry = (): Readonly<Record<string, unknown>> =>
  history.state !== null && typeof history.state === 'object'
    ? (history.state as Record<string, unknown>)
    : {};
/**
 * The current entry's key: the browser's where it has the Navigation API,
 * which keeps it across replaces and gives every new entry its own, else the
 * one the router keeps in the entry's `history.state`.
 */
const keyOf = () => {
  const api = browser();
  if (api) return api.now.key;
  const { key } = entry();
  return typeof key === 'string' ? key : undefined;
};
/**
 * A new key for an entry without the Navigation API. `randomUUID` needs a
 * secure context; `getRandomValues` does not.
 */
const fresh = () =>
  Array.from(crypto.getRandomValues(new Uint32Array(3)), (part) =>
    part.toString(36),
  ).join('-');
/** The app's value on the current entry, under the router's `app` key. */
const appOf = () => entry().app;
const positionOf = () => {
  const position = entry().position;
  return typeof position === 'number' ? position : undefined;
};
/**
 * Whether the current entry has the router's state: its position, or `null`
 * where the router does not know it.
 */
const ours = () => {
  const position = entry().position;
  return typeof position === 'number' || position === null;
};
const fromOf = () => {
  const from = entry().from;
  return typeof from === 'number' ? from : undefined;
};
const openerOf = () => {
  const opener = entry().opener;
  return typeof opener === 'string' ? opener : undefined;
};
/** What the Navigation API's `navigate` event tells about a move. */
interface Announced {
  readonly navigationType: string;
  readonly hashChange: boolean;
}
/**
 * Hears the browser announce each move before it makes it, where it has the
 * Navigation API, also where it names no current entry. A fragment link, or
 * setting `location.hash`, adds an entry right after the one the browser is
 * on, or puts one in its place: the only move announced as a push or replace
 * that changes the fragment, as `pushState` and `replaceState` announce
 * none. The entry it starts from has the position the router knows for it.
 * Every popstate comes after its own announcement, so the one before it
 * never applies to it.
 */
function onNavigate(event: Event) {
  const s = current();
  const { navigationType, hashChange } = event as unknown as Announced;
  s.fragment =
    hashChange && (navigationType === 'push' || navigationType === 'replace')
      ? {
          position: keyOf() === s.key ? s.position : positionOf(),
          replace: navigationType === 'replace',
        }
      : undefined;
}
/**
 * The router's state for the shown entry with the app's value `app`, over
 * what else the entry holds; without the Navigation API, with the key
 * `s.key`, which the caller sets to the entry's own. The entry's own opener
 * goes: it may be another entry's, as on a declined move the router undoes
 * in place.
 */
const stamp = (s: Session, app: unknown) => {
  const other: Record<string, unknown> = { ...entry() };
  delete other.app;
  delete other.from;
  delete other.opener;
  return {
    ...other,
    ...(browser() ? {} : { key: s.key }),
    position: s.position ?? null,
    ...(s.from === undefined ? {} : { from: s.from }),
    ...(s.opener === undefined ? {} : { opener: s.opener }),
    ...(app === undefined ? {} : { app }),
  };
};
/**
 * Whether the current entry can hold the router's state: it holds nothing or
 * a plain object. Another script's string or array cannot.
 */
const holds = () => {
  const other: unknown = history.state;
  return other == null || (plain(other) && !Array.isArray(other));
};
/**
 * Writes `data`, the router's state for the current entry, where that entry
 * can hold it (see `holds`), and moves it to `url` if given. Another script's
 * string or array stays as it is: that entry has no position, and without
 * the Navigation API no key either.
 */
function put(data: object, url?: string) {
  const writable = holds();
  if (writable || url !== undefined)
    history.replaceState(writable ? data : history.state, '', url);
}
/**
 * Writes `position` and, without the Navigation API, the router's `key` into
 * the current entry, beside what else it holds (see `put`).
 */
const mark = (position: number | undefined, key = keyOf() ?? fresh()) =>
  put({
    ...entry(),
    ...(browser() ? {} : { key }),
    position: position ?? null,
  });
/**
 * Whether two values of the app are the same data: JSON-like values by
 * content (copies the browser keeps compare equal), anything else, which only
 * an entry written outside the router can hold, by identity; a value that
 * refers to itself is not the same as its copy.
 */
function same(a: unknown, b: unknown, path: readonly object[] = []): boolean {
  if (Object.is(a, b)) return true;
  if (
    !plain(a) ||
    !plain(b) ||
    Array.isArray(a) !== Array.isArray(b) ||
    // Holes have no keys: an array's length counts too.
    (Array.isArray(a) && Array.isArray(b) && a.length !== b.length) ||
    path.includes(a)
  )
    return false;
  const inner = [...path, a];
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => Object.hasOwn(b, key) && same(a[key], b[key], inner))
  );
}
/**
 * A plain object or array, told by its prototype's shape rather than by
 * identity, so plain data from another window, such as a same-origin
 * frame's `JSON.parse`, counts too.
 */
const plain = (value: unknown): value is Record<string, unknown> => {
  if (value === null || typeof value !== 'object') return false;
  const proto = Object.getPrototypeOf(value) as object | null;
  if (!proto) return true;
  return Array.isArray(value)
    ? Array.isArray(proto)
    : !Array.isArray(proto) && Object.getPrototypeOf(proto) === null;
};
/**
 * A copy of the app's value as JSON-like data. Anything else throws a
 * `TypeError` naming where: it would not compare equal to the browser's copy
 * of it, or the browser could not copy it at all.
 */
function json(
  value: unknown,
  at = 'state',
  path: readonly object[] = [],
): unknown {
  if (value === null || typeof value === 'string' || typeof value === 'boolean')
    return value;
  // As in JSON, -0 is 0.
  if (typeof value === 'number' && Number.isFinite(value))
    return value === 0 ? 0 : value;
  if (!plain(value)) throw new TypeError(`${at} is not JSON-like data`);
  if (path.includes(value)) throw new TypeError(`${at} refers to itself`);
  const inner = [...path, value];
  if (Array.isArray(value))
    // By index, not by its iterator; a hole reads as `undefined`, which is
    // not JSON-like.
    return Array.from({ length: value.length }, (_, i) =>
      json((value as unknown[])[i], `${at}[${i}]`, inner),
    );
  return Object.fromEntries(
    Object.keys(value).map((key) => [
      key,
      json(value[key], `${at}.${key}`, inner),
    ]),
  );
}
/** Notes where the router settled: on the shown entry, as it is now. */
function settle(s: Session) {
  s.settled = history.length;
}
/**
 * The position of the entry a Back, Forward or fragment move took the
 * browser to, where the router knows it: its own, the one the browser's list
 * tells, or, for the entry of a fragment the browser announced (see
 * `onNavigate`), the one after the entry it was added from, or that entry's
 * own where it took its place. Any other entry without the router's state,
 * such as another script's that a Back reaches at the shown address, has no
 * known position.
 */
function reach(s: Session): number | undefined {
  // The shown entry, also with its state emptied by a replaced fragment.
  if (keyOf() === s.key) return positionOf() ?? s.position;
  const steps = stepsTo(s, s.key);
  const { fragment } = s;
  const listed =
    typeof steps === 'number' && s.position !== undefined
      ? s.position - steps
      : undefined;
  const announced =
    fragment?.position === undefined
      ? undefined
      : fragment.position + (fragment.replace ? 0 : 1);
  return positionOf() ?? listed ?? announced;
}
/**
 * Counts the entries another script added after the shown entry, which the
 * router did not hear: the browser is on the last of them, as far on as the
 * browser's list tells, else at least as far as the history grew, and at
 * least one entry, so its position puts it no further on than it is. Gives
 * that entry its key and position and returns the position; the ones before
 * it have no router state.
 */
function count(s: Session): number | undefined {
  const steps = stepsTo(s, s.key);
  const grown = history.length - s.settled;
  const position =
    positionOf() ??
    (s.position === undefined
      ? undefined
      : typeof steps === 'number'
        ? s.position - steps
        : s.position + Math.max(grown, 1));
  if (!ours() || keyOf() === undefined) mark(position);
  settle(s);
  return position;
}
/**
 * Whether an entry the router did not write took the shown entry's place, as
 * `replaceState` or a replaced fragment does, rather than adding one: the
 * browser keeps a replaced entry's key. Without the Navigation API, a
 * replacement keeps the history's length, so the router misreads an added
 * entry that dropped exactly as many entries ahead of the shown one; the
 * shown entry's position puts that entry no further on than it is.
 */
const inPlace = (s: Session) => {
  const api = browser();
  return api ? api.now.key === s.key : history.length === s.settled;
};
/**
 * Gives an entry in the shown entry's place (see `inPlace`) the shown
 * entry's router state and app value (see `put`). Without the Navigation
 * API, that entry gets a new key: where the history's length misread an
 * added entry, the shown entry keeps its own, and no two entries share one.
 */
function retake(s: Session) {
  if (!browser()) s.key = fresh();
  put(stamp(s, s.state));
  settle(s);
}
/**
 * Follows the entry a Back, Forward or fragment move took the browser to,
 * with its own opener (see `reach`); without the Navigation API, one without
 * the router's key, such as one an earlier version wrote, gets a key too.
 */
function sync(s: Session) {
  const stored = keyOf();
  const key = stored ?? fresh();
  const known = positionOf();
  const position = reach(s);
  s.position = position;
  s.from = fromOf();
  s.opener = openerOf();
  s.key = key;
  if (
    stored === undefined ||
    !ours() ||
    (known === undefined && position !== undefined)
  )
    mark(position, key);
  settle(s);
}
/**
 * Whether the current entry at the shown address shows the shown screen
 * once the router writes its state there: it has none, and it can take the
 * shown value, as a fragment link's entry does (see `holds`).
 */
const takes = (s: Session) =>
  here() === s.shown && !ours() && (holds() || s.state === undefined);
/**
 * Follows history writes the router does not hear, such as another script's
 * `pushState`, and shows the entry, as `onPop` would have: an entry that
 * takes the shown screen (see `takes`) gets the shown entry's router state
 * and app value.
 */
function follow(s: Session) {
  if (keyOf() !== s.key || !ours()) {
    const adopted = takes(s);
    s.position = inPlace(s) ? (positionOf() ?? s.position) : count(s);
    if (adopted) {
      s.key = keyOf() ?? fresh();
      put(stamp(s, s.state));
    } else {
      if (!ours() || keyOf() === undefined) mark(s.position);
      s.key = keyOf() ?? fresh();
      s.from = fromOf();
      s.opener = openerOf();
    }
    settle(s);
  }
  show();
}

/**
 * Whether no entry before the one the browser is on can hold a position of
 * this document: the document began with a navigation, not a reload or a
 * Back or Forward to its entry, so the entries before it are other
 * documents', or the history has no other entry.
 */
const begun = () => {
  if (history.length === 1) return true;
  const [timing] = performance.getEntriesByType?.('navigation') ?? [];
  const type = (timing as { readonly type?: string } | undefined)?.type;
  return type === 'navigate' || type === 'prerender';
};

function current(): Session {
  if (!session) {
    // The document's entry keeps the router's state, also a position the
    // router did not know. One without gets the first position where no
    // entry before it can hold a position of this document (see `begun`);
    // after a reload or a return to the entry, entries before it are the
    // document's too, so its position stays unknown. Without the Navigation
    // API, it gets a key too, where the router can write it (see `put`).
    const known = ours();
    const position = known ? positionOf() : begun() ? 0 : undefined;
    const key = keyOf() ?? fresh();
    const shown = here();
    const state = appOf();
    session = {
      shown,
      state,
      view: { address: shown, state },
      key,
      position,
      // Without the router's state, its opener's tells nothing.
      from: known ? fromOf() : undefined,
      opener: openerOf(),
      settled: history.length,
      listed: true,
      deciding: false,
      frames: [],
    };
    if (!known || keyOf() === undefined) {
      const other: Record<string, unknown> = { ...entry() };
      if (!known) delete other.from;
      put({
        ...other,
        position: position ?? null,
        ...(browser() ? {} : { key }),
      });
    }
    // A list that does not match the history from the start is never used.
    listOf(session);
    // From its first use on, the router hears every Back, Forward and
    // fragment move, also while no frame is mounted: a later frame and
    // `replaceUrl` then find the entry the browser is on.
    addEventListener('popstate', onPop);
    (
      globalThis as { readonly navigation?: EventTarget }
    ).navigation?.addEventListener('navigate', onNavigate);
  }
  return session;
}

/**
 * Shows the entry the browser is on: its address and the app's value. An
 * equal value at the same address, such as the browser's copy after a
 * replace, keeps the view, so `nav` keeps its identity.
 */
function show() {
  const s = current();
  const address = here();
  const state = appOf();
  if (address === s.shown && same(state, s.state)) return;
  s.shown = address;
  s.state = state;
  s.view = { address, state };
  for (const listener of listeners) listener();
}
/**
 * Whether the browser is on an entry the app shows as it is: at the shown
 * address with an equal value, such as a fragment link's entry.
 */
const showing = (s: Session) => here() === s.shown && same(appOf(), s.state);
/**
 * Whether the browser is on the shown entry at the shown address: nothing to
 * decide or undo. The shown entry at another address, which another script
 * renamed it to, is a move; staying finds it at the shown position and shows
 * the shown address again in place (see `rewrite`).
 */
const onShown = (s: Session) => keyOf() === s.key && here() === s.shown;

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/**
 * Replaces the address in place, keeping the entry's router state and the
 * app's value, where the entry can hold them (see `put`).
 * Pass it to `createBrowserRuntime({ replaceUrl })`, so the address the
 * runtime returns to after sign-in is the one the app shows.
 */
export function replaceUrl(url: string): void {
  const s = current();
  const elsewhere = keyOf() !== s.key;
  // The browser is on another entry than the shown one, or on the shown one
  // at another address (see `onShown`): one the SDK decides about, or one a
  // declined move is undone from, keeps its state; the decision shows it, or
  // the undo leaves it.
  if (!onShown(s) && (s.deciding || s.returning)) {
    history.replaceState(history.state, '', url);
    return;
  }
  // Another script's writes: followed without a mounted frame, and an entry
  // it added, such as by `pushState`, also with one. An entry in the shown
  // entry's place is the shown entry.
  if (s.frames.length === 0 || (elsewhere && !inPlace(s))) follow(s);
  else if (elsewhere) retake(s);
  put(stamp(s, s.state), url);
  settle(s);
  show();
}

/**
 * An entry at the shown address: nothing to decide. It is the shown entry,
 * such as after a declined move was undone, an entry with the shown app
 * value, or an entry that takes the shown screen (see `takes`), such as a
 * fragment link's entry. That one gets the shown entry's opener and app
 * value, so `close` still returns to the opener and the screen keeps its
 * value, and its position where the router knows it (see `reach`).
 */
function adopt(s: Session) {
  if (ours()) return sync(s);
  const key = keyOf() ?? fresh();
  s.position = reach(s);
  s.key = key;
  put(stamp(s, s.state));
  settle(s);
}

// Fragment navigations fire popstate too.
function onPop() {
  const s = current();
  const { returning } = s;
  if (returning) {
    // A declined move's undo arrived: on the shown entry (see `onShown`), or
    // on an entry the router cannot tell from it, which shows the shown entry
    // again in place. Positions never put entries further apart than they
    // are: an entry short of the shown one, on the way from where the undo
    // started, goes on from there. Any other is a move like any other: the
    // undo went elsewhere.
    s.returning = undefined;
    if (onShown(s)) return stay(s);
    const position = positionOf();
    if (position === undefined || position === s.position) return rewrite(s);
    const { from } = returning;
    if (
      from !== undefined &&
      s.position !== undefined &&
      Math.sign(s.position - position) === Math.sign(s.position - from) &&
      Math.abs(s.position - position) <= Math.abs(s.position - from)
    )
      return toShown(s, s.position - position, from);
  }
  // A fragment link's entry is counted even while the SDK asks.
  if (takes(s)) return adopt(s);
  if (s.deciding) return;
  // An entry at the shown address with another app value is a move: also
  // the shown entry with a value another script wrote there, and an entry
  // that cannot take the shown value (see `takes`).
  if (showing(s)) adopt(s);
  else void decide(s);
}

async function decide(s: Session) {
  s.deciding = true;
  // Without a mounted frame there is no leave policy to ask.
  const navigate =
    s.frames.at(-1) ??
    (async (action: () => void) => {
      action();
      return true;
    });
  let moved = false;
  // A refused or failed decision stays.
  const left = await navigate(() => {
    // Leaving: show the entry the browser is on now.
    moved = true;
    sync(s);
    show();
  }).catch(() => false);
  s.deciding = false;
  if (left) {
    // The browser moved on after the decision applied: decide again.
    if (moved && keyOf() !== s.key) onPop();
    return;
  }
  undo(s);
}

/**
 * Staying: back to the shown entry, keeping the history intact; its popstate
 * asks nothing. The browser finds it by its key; where the router goes by
 * positions, it checks the key of the entry it arrives at. An entry it cannot
 * find from here shows the shown entry again in place.
 */
function undo(s: Session) {
  // The browser came back to it while the SDK asked (see `onShown`), or is
  // on it with a value another script wrote there: staying writes the shown
  // value back.
  if (onShown(s)) return stay(s);
  const steps = stepsTo(s, s.key);
  const from = positionOf();
  if (steps) return toShown(s, steps, from);
  if (
    steps === null &&
    from !== undefined &&
    s.position !== undefined &&
    from !== s.position
  )
    return toShown(s, s.position - from, from);
  rewrite(s);
}
/**
 * Staying on the shown entry (see `onShown`): an app value another script
 * wrote there gives way to the shown one, which the screen still shows.
 */
function stay(s: Session) {
  if (!showing(s)) put(stamp(s, s.state));
  sync(s);
}
/**
 * Goes `steps` to the shown entry from the entry at position `from`;
 * `onPop` checks where the browser arrives.
 */
function toShown(s: Session, steps: number, from: number | undefined) {
  s.returning = { from };
  history.go(steps);
}

/**
 * Shows the shown entry again in place, on the entry the browser is on: its
 * address and, where the entry holds nothing or a plain object (see `put`),
 * app value and opener. That entry keeps its own key and position, so no two
 * entries share a key and no position puts entries further apart than they
 * are; it loses its own history. Where it has no position, the shown entry
 * has none from now on.
 */
function rewrite(s: Session) {
  s.position = positionOf();
  s.key = keyOf() ?? fresh();
  put(stamp(s, s.state), own(s.shown));
  settle(s);
}

const plainClick = (event: MouseEvent<HTMLAnchorElement>) =>
  !event.defaultPrevented &&
  event.button === 0 &&
  !event.metaKey &&
  !event.ctrlKey &&
  !event.shiftKey &&
  !event.altKey &&
  (!event.currentTarget.target || event.currentTarget.target === '_self');

/**
 * The place of the shown address and the navigation to other places, over
 * the app's address model. Every `go`, Back and Forward runs through the
 * SDK's `navigate`, so an unsaved edit asks first, and staying keeps the
 * address, the screen and the history; Back and Forward between two entries
 * at the same address ask too when their app values differ. A known address
 * in another form is replaced by its canonical form. Call it once, in the
 * app's frame inside `SempodsProvider`, with a model that keeps its identity
 * (a module-level constant), and pass `nav` down; it changes only with the
 * place or the shown entry's app value.
 */
export function useNav<P>(model: AddressModel<P>): Nav<P> {
  const { address, state } = useSyncExternalStore(
    subscribe,
    () => current().view,
  );
  const { navigate } = useApp();
  const { place, canonical } = useMemo(() => {
    const query = address.indexOf('?');
    return query < 0
      ? model.parse(address, '')
      : model.parse(address.slice(0, query), address.slice(query));
  }, [address, model]);
  useEffect(() => {
    const s = current();
    // Writes while no frame was mounted: follow the entry the browser is on.
    if (s.frames.push(navigate) === 1) follow(s);
    return () => void s.frames.splice(s.frames.lastIndexOf(navigate), 1);
  }, [navigate]);
  useEffect(() => {
    if (address !== normal(canonical)) replaceUrl(own(canonical));
  }, [address, canonical]);
  const go = useCallback(
    (next: P, options?: NavGoOptions) => {
      const url = normal(model.format(next));
      const s = current();
      // The SDK's navigate is asynchronous: a value that is not JSON-like
      // fails here, before anyone is asked about leaving, and the entry gets
      // the value as it is now.
      const app =
        options?.state === undefined ? undefined : json(options.state);
      if (url === s.shown && same(app, s.state)) return;
      void navigate(() => {
        const from = s.position;
        // The position of the entry the browser is on.
        let position = from;
        if (s.returning) {
          // While a declined move is undone, the browser is still on the
          // declined entry, which keeps its state; the undo's arrival is a
          // move like any other now.
          s.returning = undefined;
          position = positionOf();
        } else if (keyOf() !== s.key || !ours()) {
          // An entry the router did not hear another script write, or the
          // shown entry another script wrote over. One in the shown entry's
          // place gets the router's state back (see `retake`); one added
          // after it counts, keeps its own key and gets its position and,
          // without the Navigation API, the router's key (see `count`).
          if (inPlace(s)) retake(s);
          else position = count(s);
        }
        const opener = s.key;
        if (options?.replace) {
          s.position = position;
          s.key = keyOf() ?? fresh();
          history.replaceState(stamp(s, app), '', own(url));
        } else {
          const key = fresh();
          const next = position === undefined ? undefined : position + 1;
          // Counted only once the browser has the entry. The shown entry
          // stays its opener, also past another script's entry; an entry
          // opened from one without a position has none either.
          history.pushState(
            {
              ...(browser() ? {} : { key }),
              position: next ?? null,
              ...(from === undefined ? {} : { from }),
              opener,
              ...(app === undefined ? {} : { app }),
            },
            '',
            own(url),
          );
          s.key = keyOf() ?? key;
          s.position = next;
          s.from = from;
          s.opener = opener;
        }
        settle(s);
        show();
      });
    },
    [navigate, model],
  );
  const close = useCallback(
    (fallback: P) => {
      // Back to the opener, past any fragment entries of this screen and
      // other scripts' entries.
      const s = current();
      const { opener, from, position } = s;
      const steps = opener === undefined ? null : stepsTo(s, opener);
      if (steps === null) {
        // By positions, also on an entry an earlier version of the router
        // wrote, where the router knows them.
        if (from !== undefined && position !== undefined && from < position)
          return history.go(from - position);
      } else if (steps !== undefined && steps < 0) return history.go(steps);
      go(fallback, { replace: true });
    },
    [go],
  );
  // The shown place's canonical address: a legacy form about to be
  // replaced already marks the links to its place.
  const shown = normal(canonical);
  const link = useCallback(
    (next: P): NavLinkProps => {
      const href = model.format(next);
      return {
        href,
        onClick: (event) => {
          if (!plainClick(event)) return;
          event.preventDefault();
          // A link to the shown address keeps the entry and its value.
          if (normal(href) !== current().shown) go(next);
        },
        ...(normal(href) === shown ? { 'aria-current': 'page' as const } : {}),
      };
    },
    [go, model, shown],
  );
  return useMemo(
    () => ({ place, state, go, close, link }),
    [place, state, go, close, link],
  );
}
