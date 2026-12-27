import type { PreferenceStorage } from './types.js';

/**
 * Remembers the person's last explicit context choice per connection, so a
 * reload can offer the same target again. With a tab storage, a tab's own
 * choice comes first, so a reload keeps it beside another tab's choice; the
 * shared one serves a new tab and the next start. A convenience, never an access grant:
 * the runtime reselects it only when the fresh catalogue still lists it as
 * readable. Storage failures (private mode, quota, blocked site data) only
 * disable the convenience.
 */
export interface ContextMemory {
  recall(id: string): string | undefined;
  remember(id: string, iri: string): void;
  /**
   * Forgets the connection's Context, and the connection as the last active
   * one and as the one a view filter showed.
   */
  forget(id: string): void;
  /**
   * The connection the app last worked with (#305), so the next start prefers
   * it. A convenience like the Context, never a grant.
   */
  readonly active: ActiveMemory;
  /** What a view-only filter last showed (#522). A convenience, never a grant. */
  readonly filter: FilterMemory<StoredFilter>;
}
/** The last active connection of one app identity. */
export interface ActiveMemory {
  recall(): string | undefined;
  remember(id: string): void;
}
/** The Context a view-only filter shows; `null` for all of them. */
export interface FilterMemory<T extends FilterTarget = FilterTarget> {
  recall(): FilterTarget | null;
  remember(target: T | null): void;
  /**
   * `target` is no longer listed: all are remembered in its place, but only
   * where it still is the choice; another tab may have chosen since.
   */
  forget(target: T): void;
}
interface FilterTarget {
  readonly connectionId: string;
  readonly contextIri: string;
}
interface StoredFilter extends FilterTarget {
  /**
   * Chosen, or in `forget` missing, while its Pod was read without a token.
   * A public listing says nothing about a Context chosen when signed in.
   */
  readonly anonymous: boolean;
}

const prefix = '@sempods/app-sdk:context:';
const activePrefix = '@sempods/app-sdk:active:';
const filterPrefix = '@sempods/app-sdk:filter:';

export function createContextMemory(
  namespace: string,
  storage: PreferenceStorage | null | undefined,
  /** This tab's storage (`sessionStorage`), read lazily; none by default. */
  tab: () => PreferenceStorage | null | undefined = () => undefined,
): ContextMemory {
  const key = prefix + namespace;
  const activeKey = activePrefix + namespace;
  const filterKey = filterPrefix + namespace;
  /** This tab's storage first, then the device's. */
  const stores = (): PreferenceStorage[] => {
    let own: PreferenceStorage | null | undefined;
    try {
      own = tab();
    } catch {
      own = undefined;
    }
    return [own, storage].filter((s): s is PreferenceStorage => !!s);
  };
  // Like a Context choice: this tab's own first, the device's for a new tab.
  const active: ActiveMemory = {
    recall() {
      for (const from of stores())
        try {
          const id = from.getItem(activeKey);
          if (id !== null) return id;
        } catch {
          // Not remembered there.
        }
      return undefined;
    },
    remember(id) {
      for (const to of stores())
        try {
          if (to.getItem(activeKey) !== id) to.setItem(activeKey, id);
        } catch {
          // The connection simply is not remembered there.
        }
    },
  };
  /** `undefined`: nothing (usable) is stored there; `null`: all, as chosen. */
  const readFilter = (
    from: PreferenceStorage,
  ): StoredFilter | null | undefined => {
    try {
      const value: unknown = JSON.parse(from.getItem(filterKey) ?? '0');
      if (value === null) return null;
      const { connectionId, contextIri, anonymous } =
        value as Partial<StoredFilter>;
      return typeof connectionId === 'string' && typeof contextIri === 'string'
        ? { connectionId, contextIri, anonymous: anonymous === true }
        : undefined;
    } catch {
      return undefined;
    }
  };
  const writeFilter = (to: PreferenceStorage, target: StoredFilter | null) => {
    try {
      to.setItem(filterKey, JSON.stringify(target));
    } catch {
      // The choice simply is not remembered there.
    }
  };
  /** Back to all where the stored choice matches; the view stays there. */
  const clearFilter = (gone: (stored: StoredFilter) => boolean) => {
    for (const from of stores()) {
      const stored = readFilter(from);
      if (stored && gone(stored)) writeFilter(from, null);
    }
  };
  const filter: FilterMemory<StoredFilter> = {
    recall() {
      for (const from of stores()) {
        const target = readFilter(from);
        if (target !== undefined) return target;
      }
      return null;
    },
    remember(target) {
      for (const to of stores()) writeFilter(to, target);
    },
    forget(target) {
      clearFilter(
        (stored) =>
          stored.connectionId === target.connectionId &&
          stored.contextIri === target.contextIri &&
          (stored.anonymous || !target.anonymous),
      );
    },
  };
  const read = (from: PreferenceStorage): Record<string, string> => {
    try {
      const value: unknown = JSON.parse(from.getItem(key) ?? '{}');
      if (!value || typeof value !== 'object' || Array.isArray(value))
        return {};
      return Object.fromEntries(
        Object.entries(value).filter(
          (entry): entry is [string, string] => typeof entry[1] === 'string',
        ),
      );
    } catch {
      return {};
    }
  };
  const write = (to: PreferenceStorage, choices: Record<string, string>) => {
    try {
      if (Object.keys(choices).length === 0) to.removeItem(key);
      else to.setItem(key, JSON.stringify(choices));
    } catch {
      // The choice simply is not remembered.
    }
  };
  return {
    recall(id) {
      for (const from of stores()) {
        const iri = read(from)[id];
        if (iri !== undefined) return iri;
      }
      return undefined;
    },
    remember(id, iri) {
      for (const to of stores()) {
        const choices = read(to);
        if (choices[id] !== iri) write(to, { ...choices, [id]: iri });
      }
    },
    active,
    filter,
    forget(id) {
      for (const from of stores())
        try {
          if (from.getItem(activeKey) === id) from.removeItem(activeKey);
        } catch {
          // Left behind, it names a connection that no longer exists.
        }
      clearFilter((stored) => stored.connectionId === id);
      for (const from of stores()) {
        const choices = read(from);
        if (!(id in choices)) continue;
        delete choices[id];
        write(from, choices);
      }
    },
  };
}

/** The browser's localStorage when present and accessible. */
export function browserPreferences(): PreferenceStorage | undefined {
  try {
    return globalThis.localStorage ?? undefined;
  } catch {
    return undefined;
  }
}

/**
 * Internal: the runtime's memory of its last active connection, for the
 * controller's startup choice (#305). Absent for a runtime not created by
 * `createBrowserRuntime`, which keeps the store order.
 */
export const activeMemories = new WeakMap<object, ActiveMemory>();

/** Internal: the same runtime's memory of the view filter, for `useContextFilter`. */
export const filterMemories = new WeakMap<object, FilterMemory>();
