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
  /** The position of the shown entry, kept in its `history.state`. */
  position: number;
  /**
   * The position of the in-app entry that opened the shown entry, kept in its
   * `history.state` too; `close` goes back to it.
   */
  from?: number;
  /**
   * The router's position minus the browser's history index, where the
   * browser tells the index (the Navigation API); it measures entries
   * without the router's state.
   */
  offset?: number;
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
/** The browser's index of the current entry, where it tells it. */
const index = () =>
  (
    globalThis as {
      readonly navigation?: {
        readonly currentEntry?: { index: number } | null;
      };
    }
  ).navigation?.currentEntry?.index;
/** The position of the current entry as measured by its index, if known. */
const measured = (s: Session) => {
  const at = index();
  return at === undefined || s.offset === undefined ? undefined : at + s.offset;
};
const entry = (): Readonly<Record<string, unknown>> =>
  history.state !== null && typeof history.state === 'object'
    ? (history.state as Record<string, unknown>)
    : {};
/** The app's value on the current entry, under the router's `app` key. */
const appOf = () => entry().app;
const positionOf = () => {
  const position = entry().position;
  return typeof position === 'number' ? position : undefined;
};
const fromOf = () => {
  const from = entry().from;
  return typeof from === 'number' ? from : undefined;
};
/**
 * The router's state for the shown entry with the app's value `app`, over
 * what else the entry holds. The entry's own opener goes: it may be another
 * entry's, as on a declined move the router undoes in place.
 */
const stamp = (s: Session, app: unknown) => {
  const other: Record<string, unknown> = { ...entry() };
  delete other.app;
  delete other.from;
  return {
    ...other,
    position: s.position,
    ...(s.from === undefined ? {} : { from: s.from }),
    ...(app === undefined ? {} : { app }),
  };
};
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
/** Follows the entry the browser is on. */
function sync(s: Session) {
  s.position = positionOf() ?? measured(s) ?? s.position;
  s.from = fromOf();
}
/**
 * Follows history writes the router does not hear, such as another script's
 * `pushState`, and shows the entry, as `onPop` would have: an entry without
 * the router's state at the shown address takes the shown entry's router
 * state and app value.
 */
function follow(s: Session) {
  if (here() === s.shown && positionOf() === undefined) adopt(s);
  else sync(s);
  show();
}

function current(): Session {
  if (!session) {
    const position = positionOf();
    // The document's entry gets the router's position.
    if (position === undefined)
      history.replaceState({ ...entry(), position: 0 }, '');
    const at = index();
    const shown = here();
    const state = appOf();
    session = {
      shown,
      state,
      view: { address: shown, state },
      position: position ?? 0,
      from: fromOf(),
      ...(at === undefined ? {} : { offset: (position ?? 0) - at }),
      deciding: false,
      frames: [],
    };
    // From its first use on, the router hears every Back, Forward and
    // fragment move, also while no frame is mounted: a later frame and
    // `replaceUrl` then find the entry the browser is on.
    addEventListener('popstate', onPop);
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
 * address with an equal value. Positions do not tell entries apart here: a
 * foreign entry or a replaced fragment can repeat one.
 */
const showing = (s: Session) => here() === s.shown && same(appOf(), s.state);

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/**
 * Replaces the address in place, keeping the entry's router state and the
 * app's value.
 * Pass it to `createBrowserRuntime({ replaceUrl })`, so the address the
 * runtime returns to after sign-in is the one the app shows.
 */
export function replaceUrl(url: string): void {
  const s = current();
  // Without a mounted frame, another script may have written an entry.
  if (s.frames.length === 0) follow(s);
  history.replaceState(stamp(s, s.state), '', url);
  show();
}

/**
 * An entry at the shown address: nothing to decide. It is an entry with the
 * shown app value, such as the shown entry again after a declined move was
 * undone, or a fragment link's entry. That one has no router state: a link
 * adds it right after the shown entry, a replaced fragment takes the shown
 * entry's place. It gets its measured position, else the next one, keeping
 * the router's offsets in step with the history, and the shown entry's
 * opener position and app value, so `close` still returns to the opener and
 * the screen keeps its value.
 */
function adopt(s: Session) {
  if (positionOf() !== undefined) sync(s);
  else {
    s.position = measured(s) ?? s.position + 1;
    history.replaceState(stamp(s, s.state), '');
  }
}

// Fragment navigations fire popstate too.
function onPop() {
  const s = current();
  // A fragment link's entry is counted even while the SDK asks.
  if (here() === s.shown && positionOf() === undefined) return adopt(s);
  if (s.deciding) return;
  // An entry at the shown address with another app value is a move too.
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
    if (moved && !showing(s)) onPop();
    return;
  }
  // Staying: back to the shown entry, keeping the history intact; its
  // popstate is at the shown address and asks nothing. An entry the router
  // cannot tell apart from the shown one shows the shown entry again in
  // place: one without the router's position that the browser does not
  // measure, or one that repeats the shown position, as an adopted entry
  // can when the browser does not tell its index.
  const target = positionOf() ?? measured(s);
  if (target === undefined || (target === s.position && !showing(s)))
    history.replaceState(stamp(s, s.state), '', own(s.shown));
  else if (target !== s.position) history.go(s.position - target);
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
        if (options?.replace) history.replaceState(stamp(s, app), '', own(url));
        else {
          const position = s.position + 1;
          // Counted only once the browser has the entry.
          history.pushState(
            {
              position,
              from: s.position,
              ...(app === undefined ? {} : { app }),
            },
            '',
            own(url),
          );
          s.from = s.position;
          s.position = position;
        }
        show();
      });
    },
    [navigate, model],
  );
  const close = useCallback(
    (fallback: P) => {
      // Back to the opener, past any fragment entries of this screen.
      const { from, position } = current();
      if (from !== undefined && from < position) history.go(from - position);
      else go(fallback, { replace: true });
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
