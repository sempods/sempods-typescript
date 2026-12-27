/**
 * The last explicitly chosen context survives a reload as a convenience: it is
 * reselected only while the fresh catalogue lists it as readable, never
 * replaced by another context, kept for a remembered Pod after sign-out,
 * forgotten with the Pod (`forget`, `rememberPods: false`), and storage
 * failures only disable the convenience.
 */
import { afterEach, expect, it } from 'vitest';
import type { BrowserRuntime, PreferenceStorage } from './types.js';
import { createBrowserRuntime } from './runtime.js';
import { createContextMemory } from './context-memory.js';
import {
  fixture,
  settleLease,
  restored,
  catalogue,
  work,
  personal,
  memoryStorage,
  signInAgain,
} from './fixture.test.js';

const runtimes: BrowserRuntime[] = [];
afterEach(() => {
  runtimes.splice(0).forEach((r) => r.dispose());
});
async function loggedIn(
  preferences: PreferenceStorage | null,
  rememberPods?: boolean,
) {
  const f = fixture({
    preferences,
    ...(rememberPods === undefined ? {} : { rememberPods }),
  });
  runtimes.push(f.runtime);
  const result = await f.login();
  runtimes.push(result.runtime);
  return { ...f, ...result };
}
async function reload(
  f: Awaited<ReturnType<typeof loggedIn>>,
  current: BrowserRuntime,
) {
  current.dispose();
  await settleLease();
  const next = createBrowserRuntime({
    ...f.options,
    location: () => 'https://app.example/',
  });
  runtimes.push(next);
  await next.initialize();
  await restored(next);
  return next;
}
const selected = (runtime: BrowserRuntime, id: string) =>
  runtime.getSnapshot().find((c) => c.id === id)?.selectedContext;

it('reselects the last chosen context after a reload once the catalogue confirms it', async () => {
  const storage = memoryStorage();
  const f = await loggedIn(storage);
  f.runtime.selectContext(f.id, personal);
  const next = await reload(f, f.runtime);
  expect(selected(next, f.id)).toBeNull();
  await next.loadContexts(f.id);
  expect(selected(next, f.id)).toBe(personal);
  expect(next.bind(f.id).contextIri).toBe(personal);
});

it('keeps the selection empty when the remembered context is no longer readable', async () => {
  const storage = memoryStorage();
  const f = await loggedIn(storage);
  f.setCatalogue(async () => catalogue([personal], []));
  const next = await reload(f, f.runtime);
  await next.loadContexts(f.id);
  expect(selected(next, f.id)).toBeNull();
  // Access returns: the remembered choice applies again, nothing else did.
  f.setCatalogue(async () => catalogue());
  await next.loadContexts(f.id);
  expect(selected(next, f.id)).toBe(work);
});

it('never overrides a choice made in this session', async () => {
  const storage = memoryStorage();
  const f = await loggedIn(storage);
  const next = await reload(f, f.runtime);
  // The catalogue is not loaded yet; the person cannot choose before it is.
  await next.loadContexts(f.id);
  next.selectContext(f.id, personal);
  await next.loadContexts(f.id);
  expect(selected(next, f.id)).toBe(personal);
});

it('keeps the choice of a remembered Pod after sign-out and forgets it with the Pod', async () => {
  const storage = memoryStorage();
  const f = await loggedIn(storage);
  expect(storage.map.size).toBe(1);
  expect(await f.runtime.disconnect(f.id)).toEqual({ kind: 'disconnected' });
  expect(storage.map.size).toBe(1);
  expect(await f.runtime.forget(f.id)).toEqual({ kind: 'disconnected' });
  expect(storage.map.size).toBe(0);
});

it('signing in again to a remembered Pod reselects its choice', async () => {
  const storage = memoryStorage();
  const f = await loggedIn(storage);
  await f.runtime.disconnect(f.id);
  const next = await reload(f, f.runtime);
  expect(next.getSnapshot()).toMatchObject([
    { id: f.id, session: { kind: 'signed-out' } },
  ]);
  const again = await signInAgain(f, next, f.id, (r) => runtimes.push(r));
  expect(selected(again, f.id)).toBe(work);
});

it('rememberPods: false forgets the choice on sign-out', async () => {
  const storage = memoryStorage();
  const f = await loggedIn(storage, false);
  expect(storage.map.size).toBe(1);
  expect(await f.runtime.disconnect(f.id)).toEqual({ kind: 'disconnected' });
  expect(storage.map.size).toBe(0);
});

it('null preferences disable remembering', async () => {
  const f = await loggedIn(null);
  const next = await reload(f, f.runtime);
  await next.loadContexts(f.id);
  expect(selected(next, f.id)).toBeNull();
});

it('storage failures and foreign values only disable the convenience', () => {
  const failing: PreferenceStorage = {
    getItem: () => {
      throw new Error('blocked');
    },
    setItem: () => {
      throw new Error('quota');
    },
    removeItem: () => {
      throw new Error('blocked');
    },
  };
  const memory = createContextMemory('ns', failing);
  expect(() => memory.remember('a', work)).not.toThrow();
  expect(memory.recall('a')).toBeUndefined();
  expect(() => memory.forget('a')).not.toThrow();

  const storage = memoryStorage();
  const other = createContextMemory('ns', storage);
  for (const raw of ['not json', '[]', '"text"', '{"a":5}']) {
    storage.map.set('@sempods/app-sdk:context:ns', raw);
    expect(other.recall('a')).toBeUndefined();
  }
  other.remember('a', work);
  other.remember('b', personal);
  other.forget('a');
  expect(other.recall('a')).toBeUndefined();
  expect(other.recall('b')).toBe(personal);
  // Namespaces stay separate.
  expect(createContextMemory('other', storage).recall('b')).toBeUndefined();
});

it('prefers this tab’s own choice, keeps the last one for new tabs, and forgets both', () => {
  const shared = memoryStorage();
  const tabA = memoryStorage();
  const tabB = memoryStorage();
  const a = createContextMemory('ns', shared, () => tabA);
  const b = createContextMemory('ns', shared, () => tabB);
  a.remember('pod', personal);
  b.remember('pod', work);
  expect(a.recall('pod')).toBe(personal);
  expect(b.recall('pod')).toBe(work);
  // A new tab has no choice of its own yet.
  expect(
    createContextMemory('ns', shared, () => memoryStorage()).recall('pod'),
  ).toBe(work);
  a.forget('pod');
  expect(a.recall('pod')).toBeUndefined();
  // A tab storage that fails leaves the shared memory working.
  const broken = createContextMemory('ns', shared, () => {
    throw new Error('blocked');
  });
  broken.remember('pod', personal);
  expect(broken.recall('pod')).toBe(personal);
});

it('prefers this tab’s last active connection, and the device’s in a new tab', () => {
  const shared = memoryStorage();
  const tabA = memoryStorage();
  const a = createContextMemory('ns', shared, () => tabA);
  const b = createContextMemory('ns', shared, () => memoryStorage());
  a.active.remember('x');
  b.active.remember('y');
  expect(a.active.recall()).toBe('x');
  expect(
    createContextMemory('ns', shared, () => memoryStorage()).active.recall(),
  ).toBe('y');
  a.forget('x');
  expect(a.active.recall()).toBe('y');
});

it('clears a view filter only where it still is the choice that went away', () => {
  const storage = memoryStorage();
  const { filter } = createContextMemory('app', storage);
  const target = { connectionId: 'a', contextIri: work, anonymous: false };
  filter.remember(target);
  filter.forget({ ...target, connectionId: 'b' });
  filter.forget({ ...target, contextIri: personal });
  // Chosen when signed in: a public listing does not settle it.
  filter.forget({ ...target, anonymous: true });
  expect(filter.recall()).toMatchObject({ connectionId: 'a' });
  filter.forget(target);
  expect(filter.recall()).toBeNull();
});
