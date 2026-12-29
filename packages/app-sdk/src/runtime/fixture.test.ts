import { IDBFactory } from 'fake-indexeddb';
import { expect, it, vi } from 'vitest';
import type { PodFetch } from '@sempods/client-sdk';
import { createBrowserRuntime } from './runtime.js';
import type {
  BrowserRuntime,
  BrowserRuntimeOptions,
  PreferenceStorage,
} from './types.js';
import { openSessionStore, type SessionChannel } from '../sessions/store.js';
import type { SessionLocks, SessionStore } from '../sessions/types.js';

export const pod = 'https://pod.example/alice';
export const callback = 'https://app.example/oauth/callback';
export const work = pod + '/_system/contexts/work';
export const personal = pod + '/_system/contexts/personal';
/** The authorization details type for named access (SPS-AUTH-074). */
export const contextAccessType =
  'https://schema.sempods.org/authorization/context-access';
/** The session-store namespace of the fixture's dynamic identity. */
export const fixtureNamespace = JSON.stringify(['dynamic', callback]);
/** The saved session records on `factory`, as the next start lists them. */
export async function savedRecords(factory: IDBFactory) {
  const store = await openSessionStore(fixtureNamespace, factory);
  try {
    return (await store.list()).records;
  } finally {
    store.close();
  }
}
/**
 * An `openStore` on `factory` with some methods replaced, for storage
 * failures; the replacements receive the real store. With `channel`, the
 * store announces its changes to other tabs.
 */
export function storeWith(
  factory: IDBFactory,
  overrides: (store: SessionStore) => Partial<SessionStore>,
  channel?: Parameters<typeof openSessionStore>[2],
): NonNullable<BrowserRuntimeOptions['openStore']> {
  return async (namespace) => {
    const store = await openSessionStore(namespace, factory, channel);
    return { ...store, ...overrides(store) };
  };
}
/** A request's `authorization` header: `null` when it carried no token. */
export const authorization = (init?: RequestInit) =>
  new Headers(init?.headers).get('authorization');
/**
 * A `fetch` around `inner` whose discovery of the Pod at `base` waits until
 * `release()`; `discovering()` tells whether it has started.
 */
export function heldDiscovery(inner: PodFetch, base: string) {
  const released = deferred<void>();
  let started = false;
  const fetch: PodFetch = async (url, init) => {
    if (url.startsWith(base + '/.well-known/')) {
      started = true;
      await released.promise;
    }
    return inner(url, init);
  };
  return {
    fetch,
    discovering: () => started,
    release: () => released.resolve(),
  };
}
/** Startup no longer waits for restoration; tests wait for each saved Pod to settle. */
export async function restored(runtime: BrowserRuntime) {
  await vi.waitFor(() => {
    if (runtime.getSnapshot().some((c) => c.session.kind === 'restoring'))
      throw new Error('still restoring');
  });
}
export async function settleLease() {
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
}
export function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((r, f) => {
    resolve = r;
    reject = f;
  });
  return { promise, resolve, reject };
}
export function jwt(changes: Record<string, unknown> = {}) {
  const now = Math.floor(Date.now() / 1000);
  const value = {
    iss: pod,
    client_id: 'dyn:test',
    sub: 'https://person.example/#me',
    exp: now + 3600,
    iat: now,
    scope: '',
    ...changes,
  };
  const encode = (v: unknown) =>
    Buffer.from(JSON.stringify(v)).toString('base64url');
  return encode({ alg: 'RS256' }) + '.' + encode(value) + '.c2lnbmF0dXJl';
}
export function catalogue(
  readable = [work, personal],
  writable = [work],
  base = pod,
  manageable: readonly string[] = [],
) {
  return Response.json({
    '@id': base + '/_system/contexts',
    '@type': [
      'http://www.w3.org/ns/sparql-service-description#GraphCollection',
    ],
    ['http://www.w3.org/ns/sparql-service-description#namedGraph']: [
      ...new Set([...readable, ...writable, ...manageable]),
    ].map((iri) => ({ '@id': iri })),
    ['https://schema.sempods.org/readableContext']: readable.map((iri) => ({
      '@id': iri,
    })),
    ['https://schema.sempods.org/writableContext']: writable.map((iri) => ({
      '@id': iri,
    })),
    ['https://schema.sempods.org/manageableContext']: manageable.map((iri) => ({
      '@id': iri,
    })),
  });
}
/**
 * Clears options the fixture sets (`exactOptionalPropertyTypes` rejects an
 * explicit `undefined`), as an app that leaves them out.
 */
export const without = (...keys: (keyof BrowserRuntimeOptions)[]) =>
  Object.fromEntries(
    keys.map((key) => [key, undefined]),
  ) as unknown as Partial<BrowserRuntimeOptions>;
/** In-memory `preferences`, as `localStorage` would keep them. */
export function memoryStorage(): PreferenceStorage & {
  map: Map<string, string>;
} {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => void map.set(key, value),
    removeItem: (key) => void map.delete(key),
  };
}
/** A tab's history: its current entry's state, as a router keeps it. */
export function memoryHistory(state: unknown = null) {
  return {
    state,
    replaceState(data: unknown) {
      this.state = structuredClone(data);
    },
  };
}
/**
 * Web Locks of one browser profile, as the runtime uses them: `shared` or
 * `exclusive`, `ifAvailable` or waiting in order until `signal` aborts.
 */
export function memoryLocks(): SessionLocks {
  type Held = { mode: 'exclusive' | 'shared'; count: number };
  type Waiting = {
    mode: 'exclusive' | 'shared';
    grant: () => void;
  };
  const held = new Map<string, Held>();
  const queues = new Map<string, Waiting[]>();
  const free = (name: string, mode: 'exclusive' | 'shared') => {
    const h = held.get(name);
    return !h || (h.mode === 'shared' && mode === 'shared');
  };
  const take = (name: string, mode: 'exclusive' | 'shared') => {
    const h = held.get(name);
    if (h) h.count++;
    else held.set(name, { mode, count: 1 });
  };
  const release = (name: string) => {
    const h = held.get(name)!;
    if (--h.count === 0) held.delete(name);
    const queue = queues.get(name) ?? [];
    while (queue.length && free(name, queue[0]!.mode)) queue.shift()!.grant();
  };
  const locks = {
    async request(
      name: string,
      options: {
        readonly ifAvailable?: true;
        readonly mode?: 'exclusive' | 'shared';
        readonly signal?: AbortSignal;
      },
      fn: (lock: { readonly name: string } | null) => Promise<void>,
    ) {
      const mode = options.mode ?? 'exclusive';
      if (options.signal?.aborted) throw new DOMException('', 'AbortError');
      const queue = queues.get(name) ?? [];
      queues.set(name, queue);
      if (!free(name, mode) || queue.length) {
        if (options.ifAvailable) return fn(null);
        await new Promise<void>((resolve, reject) => {
          const waiting: Waiting = {
            mode,
            grant: () => {
              options.signal?.removeEventListener('abort', abort);
              take(name, mode);
              resolve();
            },
          };
          const abort = () => {
            queue.splice(queue.indexOf(waiting), 1);
            reject(new DOMException('', 'AbortError'));
          };
          options.signal?.addEventListener('abort', abort, { once: true });
          queue.push(waiting);
        });
      } else take(name, mode);
      try {
        await fn({ name });
      } finally {
        release(name);
      }
    },
  };
  return locks;
}
/**
 * `BroadcastChannel`s of one browser profile: a message reaches the others
 * later, by default after a timer; `deliver` can make it arrive sooner.
 */
export function memoryChannels(
  deliver: (send: () => void) => void = (send) => void setTimeout(send),
) {
  const members = new Map<string, Set<Member>>();
  type Member = SessionChannel & {
    listeners: Set<(event: { readonly data: unknown }) => void>;
  };
  return (name: string): SessionChannel => {
    const group = members.get(name) ?? new Set<Member>();
    members.set(name, group);
    const self: Member = {
      listeners: new Set(),
      postMessage(message) {
        const data = structuredClone(message);
        for (const other of group)
          if (other !== self)
            deliver(() =>
              other.listeners.forEach((listener) => listener({ data })),
            );
      },
      addEventListener(_type, listener) {
        self.listeners.add(listener);
      },
      close() {
        group.delete(self);
      },
    };
    group.add(self);
    return self;
  };
}

export function fixture(overrides: Partial<BrowserRuntimeOptions> = {}) {
  const factory = new IDBFactory();
  const locks = memoryLocks();
  let token: PodFetch = async () =>
    Response.json({
      access_token: jwt(),
      token_type: 'Bearer',
      refresh_token: 'refresh-private',
    });
  let query: PodFetch = async () => Response.json([{ '@id': 'urn:item' }]);
  let find: PodFetch = async () => Response.json([]);
  let resource: PodFetch = async () =>
    Response.json({ '@id': 'urn:item' }, { headers: { etag: '"v1"' } });
  let contexts: PodFetch = async () => catalogue();
  // Context descriptions (SPS-CTX-032): none by default, so no labels appear.
  let descriptions: PodFetch = async () => new Response(null, { status: 404 });
  // As a Pod before named requests; `setNamedAccess` makes it take them.
  let namedAccess = false;
  // The ID the next registration returns.
  let clientId = 'dyn:test';
  const fetch = vi.fn<PodFetch>(async (url, init) => {
    const base = url.split('/.well-known')[0]!.split('/_system')[0]!;
    if (url.endsWith('/.well-known/oauth-protected-resource'))
      return Response.json({
        resource: base,
        authorization_servers: [base],
        bearer_methods_supported: ['header'],
      });
    if (url.endsWith('/.well-known/oauth-authorization-server'))
      return Response.json({
        issuer: base,
        authorization_endpoint: base + '/_system/auth/authorize',
        token_endpoint: base + '/_system/auth/token',
        registration_endpoint: base + '/_system/auth/register',
        jwks_uri: base + '/_system/auth/jwks.json',
        response_types_supported: ['code'],
        grant_types_supported: ['authorization_code', 'refresh_token'],
        token_endpoint_auth_methods_supported: ['none'],
        code_challenge_methods_supported: ['S256'],
        ...(namedAccess
          ? { authorization_details_types_supported: [contextAccessType] }
          : {}),
      });
    if (url.endsWith('/register'))
      return Response.json(
        {
          client_id: clientId,
          redirect_uris: [callback],
          response_types: ['code'],
          grant_types: ['authorization_code', 'refresh_token'],
          token_endpoint_auth_method: 'none',
        },
        { status: 201 },
      );
    if (url.endsWith('/token')) return token(url, init);
    if (url.endsWith('/_system/contexts')) return contexts(url, init);
    if (url.includes('/_system/contexts/')) return descriptions(url, init);
    if (url.includes('/_system/sparql/query')) return query(url, init);
    if (url.endsWith('/_system/find')) return find(url, init);
    if (url.includes('/_system/resources/')) return resource(url, init);
    throw new Error('Unexpected fixture route.');
  });
  const navigate =
    vi.fn<
      (
        url: string,
        options?: { readonly signal: AbortSignal },
      ) => void | 'signal'
    >();
  const replaceUrl = vi.fn<(url: string) => void>();
  const options: BrowserRuntimeOptions = {
    identity: { kind: 'dynamic', name: 'Test', redirectUri: callback },
    fetch,
    navigate,
    replaceUrl,
    locks,
    openStore: (namespace) => openSessionStore(namespace, factory),
    location: () => 'https://app.example/',
    ...overrides,
  };
  const runtime = createBrowserRuntime(options);
  async function begin() {
    await runtime.initialize();
    const connection = await runtime.connect(pod);
    await runtime.beginAuthorization(connection.id);
    return {
      connection,
      authorization: new URL(navigate.mock.calls.at(-1)![0]),
    };
  }
  async function login() {
    const { connection, authorization } = await begin();
    runtime.dispose();
    await settleLease();
    const next = returned(authorization);
    expect(await next.initialize()).toMatchObject({ interaction: 'completed' });
    await next.loadContexts(connection.id);
    next.selectContext(connection.id, work);
    return { runtime: next, id: connection.id, view: next.bind(connection.id) };
  }
  /** A runtime opened on the callback for an attempt; `answer` precedes its state. */
  function returned(auth?: URL, answer = 'code=fixture-code') {
    const authorization = auth ?? new URL(navigate.mock.calls.at(-1)![0]);
    return createBrowserRuntime({
      ...options,
      location: () =>
        `${callback}?${answer}&state=` +
        authorization.searchParams.get('state'),
    });
  }
  return {
    runtime,
    factory,
    options,
    fetch,
    navigate,
    replaceUrl,
    begin,
    login,
    returned,
    setToken: (fn: PodFetch) => {
      token = fn;
    },
    setQuery: (fn: PodFetch) => {
      query = fn;
    },
    setFind: (fn: PodFetch) => {
      find = fn;
    },
    setResource: (fn: PodFetch) => {
      resource = fn;
    },
    setCatalogue: (fn: PodFetch) => {
      contexts = fn;
    },
    setDescriptions: (fn: PodFetch) => {
      descriptions = fn;
    },
    setNamedAccess: (supported: boolean) => {
      namedAccess = supported;
    },
    setClientId: (id: string) => {
      clientId = id;
    },
    count: (suffix: string) =>
      fetch.mock.calls.filter(([url]) => new URL(url).pathname.endsWith(suffix))
        .length,
  };
}
/**
 * A fresh start without a callback, as after a reload: disposes `current`,
 * then initializes and restores a new runtime, which `keep` receives.
 */
export async function restart(
  f: Pick<ReturnType<typeof fixture>, 'options'>,
  current: BrowserRuntime,
  keep: (runtime: BrowserRuntime) => void,
  overrides: Partial<BrowserRuntimeOptions> = {},
) {
  current.dispose();
  await settleLease();
  const next = createBrowserRuntime({
    ...f.options,
    location: () => 'https://app.example/',
    ...overrides,
  });
  keep(next);
  await next.initialize();
  await restored(next);
  return next;
}
/** A Pod's refusal of the current credential. */
export const unauthorized = () =>
  new Response(null, {
    status: 401,
    headers: { 'www-authenticate': 'Bearer' },
  });
/**
 * Makes `runtime` renew the credential of connection `id` after one refused
 * Pod read. The token endpoint `answer`s with a rotated token, a refusal, or a
 * token for another person, which refresh continuity rejects.
 */
export async function renewal(
  f: Pick<ReturnType<typeof fixture>, 'setQuery' | 'setToken'>,
  runtime: BrowserRuntime,
  id: string,
  answer: 'rotated' | 'refused' | 'subject-change',
) {
  let calls = 0;
  f.setQuery(async () => (++calls === 1 ? unauthorized() : Response.json([])));
  f.setToken(async () =>
    answer === 'refused'
      ? new Response(null, { status: 400 })
      : Response.json({
          access_token: jwt(
            answer === 'subject-change' ? { sub: 'urn:another-person' } : {},
          ),
          token_type: 'Bearer',
          refresh_token: answer,
        }),
  );
  await runtime
    .bindPod(id)
    .sparql.construct('CONSTRUCT {} WHERE {}')
    .catch(() => {});
}
/**
 * Signs connection `id` in again: a new authorization, then a new runtime on
 * its callback, as after the page load, with the catalogue loaded.
 */
export async function signInAgain(
  f: ReturnType<typeof fixture>,
  runtime: BrowserRuntime,
  id: string,
  keep: (runtime: BrowserRuntime) => void,
) {
  await runtime.beginAuthorization(id);
  runtime.dispose();
  await settleLease();
  const next = f.returned();
  keep(next);
  expect(await next.initialize()).toMatchObject({ interaction: 'completed' });
  await next.loadContexts(id);
  return next;
}
/** The subject IRI a `/_system/resources/` URL addresses. */
export const resourceIri = (url: string) =>
  Buffer.from(new URL(url).pathname.split('/').at(-1)!, 'base64url').toString();
/**
 * A runtime returning from its sign-in callback, with no Context selected.
 * `keep` receives every runtime created, for disposal after the test.
 */
export async function returnedSession(
  keep: (runtime: BrowserRuntime) => void,
  f = fixture({ preferences: null }),
) {
  keep(f.runtime);
  const { connection } = await f.begin();
  f.runtime.dispose();
  await settleLease();
  const runtime = f.returned();
  keep(runtime);
  return { ...f, runtime, id: connection.id };
}
/**
 * Alice (`f.id`) and Bob (`other`) signed in, with Bob active after his
 * completed callback. `scope` is what both sessions are granted.
 */
export async function twoPods(
  keep: (runtime: BrowserRuntime) => void,
  overrides: Partial<BrowserRuntimeOptions> = {},
  scope = '',
) {
  const f = await returnedSession(
    keep,
    fixture({ preferences: null, preset: { podUrl: pod }, ...overrides }),
  );
  if (scope)
    f.setToken(async () =>
      Response.json({
        access_token: jwt({ scope }),
        token_type: 'Bearer',
        refresh_token: 'initial',
      }),
    );
  await f.runtime.initialize();
  const otherUrl = 'https://pod.example/bob';
  const other = await f.runtime.connect(otherUrl);
  await f.runtime.beginAuthorization(other.id);
  f.runtime.dispose();
  await settleLease();
  f.setToken(async (url) =>
    Response.json({
      access_token: jwt({ iss: url.split('/_system')[0], scope }),
      token_type: 'Bearer',
      refresh_token: 'fresh',
    }),
  );
  const runtime = f.returned();
  keep(runtime);
  await runtime.initialize();
  await restored(runtime);
  return { f, runtime, other, otherUrl };
}
it('constructs a runtime without opening storage or contacting a Pod', () => {
  const f = fixture();
  expect(f.fetch).not.toHaveBeenCalled();
  f.runtime.dispose();
});
