// @vitest-environment jsdom
/** A view-only choice of all Contexts or one (#522). */
import { webcrypto } from 'node:crypto';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  AppAccess,
  SempodsProvider,
  useContextFilter,
  useDraftGuard,
  type ContextFilter,
} from './index.js';
import { createBrowserRuntime } from '../runtime/runtime.js';
import type {
  BrowserRuntime,
  BrowserRuntimeOptions,
} from '../runtime/types.js';
import {
  catalogue,
  deferred,
  fixture,
  jwt,
  memoryStorage,
  personal,
  pod,
  renewal,
  settleLease,
  signInAgain,
  twoPods,
  work,
} from '../runtime/fixture.test.js';

const runtimes: BrowserRuntime[] = [];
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
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const keep = (runtime: BrowserRuntime) => void runtimes.push(runtime);

const bobUrl = 'https://pod.example/bob';
const shop = bobUrl + '/_system/contexts/shop';
const archive = bobUrl + '/_system/contexts/archive';

let filter: ContextFilter;
function View() {
  filter = useContextFilter({ podNames: { [bobUrl]: 'Bob' } });
  // A draft that every guarded change would ask about.
  useDraftGuard(true, () => {});
  return null;
}
const show = (runtime: BrowserRuntime) =>
  render(
    <SempodsProvider runtime={runtime} contextSelection="on-demand">
      <AppAccess appName="Tasks" />
      <View />
    </SempodsProvider>,
  );

/** Alice and Bob signed in, Bob active; `answers.bob` is Bob's catalogue. */
async function setup(overrides: Partial<BrowserRuntimeOptions> = {}) {
  const preferences = memoryStorage();
  const { f, runtime, other } = await twoPods(keep, {
    preferences,
    tabStorage: null,
    ...overrides,
  });
  const answers = {
    bob: async () => catalogue([shop, archive], [shop], bobUrl),
  };
  f.setCatalogue((url) =>
    url.startsWith(bobUrl)
      ? answers.bob()
      : Promise.resolve(catalogue([work, personal], [work])),
  );
  /** A reload: nothing is restored yet when the view mounts. */
  const reload = async (current: BrowserRuntime) => {
    cleanup();
    current.dispose();
    await settleLease();
    const next = createBrowserRuntime({
      ...f.options,
      location: () => 'https://app.example/',
    });
    keep(next);
    show(next);
    return next;
  };
  show(runtime);
  await waitFor(() => expect(filter.sources.choices).toHaveLength(4));
  return { f, runtime, alice: f.id, bob: other.id, answers, reload };
}
const choose = (context: string) =>
  act(() =>
    filter.choose(filter.sources.choices.find((c) => c.iri === context)!),
  );
/** What the view shows: a Context, all, or that it still waits. */
const shown = () =>
  filter.waiting ? 'waiting' : (filter.chosen?.contextIri ?? 'all');

it('starts with all and filters rows without selecting a Context or a Pod or asking about a draft', async () => {
  const { runtime, alice, bob } = await setup();
  const rows = [
    { context: work, connection: alice },
    { context: personal, connection: alice },
    // Without a connection: the active one, Bob's.
    { context: shop },
    { context: bobUrl + '/_system/contexts/unshared', connection: bob },
  ];
  const visible = () =>
    rows.filter((row) => filter.shows(row)).map((row) => row.context);
  const target = () =>
    runtime.getSnapshot().map((c) => [c.id, c.selectedContext ?? null]);
  const before = target();
  expect(shown()).toBe('all');
  expect(visible()).toEqual([work, personal, shop]);
  choose(work);
  expect(shown()).toBe(work);
  expect(visible()).toEqual([work]);
  // The same Context read through another connection is another source.
  expect(filter.shows({ context: work, connection: bob })).toBe(false);
  expect(filter.shows({ context: work })).toBe(false);
  choose(shop);
  expect(visible()).toEqual([shop]);
  act(() => filter.choose(null));
  expect(shown()).toBe('all');
  expect(visible()).toEqual([work, personal, shop]);
  expect(target()).toEqual(before);
  expect(screen.queryByRole('alertdialog')).toBeNull();
  expect(filter.gone).toBe(false);
});

it('comes back to the remembered Context after a reload, waiting while its Pod restores and loads', async () => {
  const { f, runtime, reload, answers } = await setup();
  choose(shop);
  const pod = deferred<void>();
  const original = f.fetch.getMockImplementation()!;
  f.fetch.mockImplementation(async (url, init) => {
    if (url.startsWith(bobUrl + '/.well-known')) await pod.promise;
    return original(url, init);
  });
  const contexts = deferred<Response>();
  answers.bob = () => contexts.promise;
  await reload(runtime);
  expect(shown()).toBe('waiting');
  // Alice's Pod works already; the view shows neither her rows nor all.
  await waitFor(() => expect(filter.sources.choices).toHaveLength(2));
  expect(shown()).toBe('waiting');
  expect(filter.shows({ context: work })).toBe(false);
  await act(async () => pod.resolve());
  await waitFor(() =>
    expect(filter.sources.pods.map((p) => p.status)).toContain('loading'),
  );
  expect(shown()).toBe('waiting');
  await act(async () =>
    contexts.resolve(catalogue([shop, archive], [shop], bobUrl)),
  );
  await waitFor(() => expect(shown()).toBe(shop));
  expect(filter.gone).toBe(false);
});

it('remembers all as well', async () => {
  const { runtime, reload } = await setup();
  choose(shop);
  act(() => filter.choose(null));
  await reload(runtime);
  expect(shown()).toBe('all');
});

it('starts with all when nothing may be remembered', async () => {
  const { runtime, reload } = await setup({ preferences: null });
  choose(shop);
  await reload(runtime);
  expect(shown()).toBe('all');
});

it('returns to all, says so and stays there when the Pod stops sharing the Context', async () => {
  const { runtime, bob, answers, reload } = await setup();
  choose(archive);
  answers.bob = async () => catalogue([shop], [shop], bobUrl);
  await act(() => runtime.loadContexts(bob).then(() => {}));
  await waitFor(() => expect(shown()).toBe('all'));
  expect(filter.gone).toBe(true);
  // Back again: the view does not move by itself.
  answers.bob = async () => catalogue([shop, archive], [shop], bobUrl);
  await act(() => runtime.loadContexts(bob).then(() => {}));
  await waitFor(() => expect(filter.sources.choices).toHaveLength(4));
  expect(shown()).toBe('all');
  // A choice, also of all again, ends the notice.
  act(() => filter.choose(null));
  expect(filter.gone).toBe(false);
  // Forgotten: the next start does not report it again.
  choose(archive);
  answers.bob = async () => catalogue([shop], [shop], bobUrl);
  await act(() => runtime.loadContexts(bob).then(() => {}));
  await waitFor(() => expect(filter.gone).toBe(true));
  await reload(runtime);
  await waitFor(() => expect(filter.sources.choices).toHaveLength(3));
  expect(shown()).toBe('all');
  expect(filter.gone).toBe(false);
});

it('keeps the Context while its catalogue reloads and after that failed', async () => {
  const { runtime, bob, answers } = await setup();
  choose(shop);
  const held = deferred<Response>();
  answers.bob = () => held.promise;
  act(() => void runtime.loadContexts(bob).catch(() => {}));
  await waitFor(() =>
    expect(filter.sources.pods.map((p) => p.status)).toContain('loading'),
  );
  expect(shown()).toBe(shop);
  await act(async () => held.resolve(new Response(null, { status: 500 })));
  await waitFor(() =>
    expect(filter.sources.pods.map((p) => p.status)).toContain('failed'),
  );
  expect(shown()).toBe(shop);
});

it('returns to all when the Pod is signed out, and forgets the choice with the Pod', async () => {
  const { f, runtime, bob } = await setup();
  const preferences = f.options.preferences as ReturnType<typeof memoryStorage>;
  const remembered = () => JSON.stringify([...preferences.map.values()]);
  choose(shop);
  await act(() => runtime.disconnect(bob).then(() => {}));
  await waitFor(() => expect(shown()).toBe('all'));
  expect(filter.gone).toBe(true);
  // Signing in again comes back to it, as to a selected Context.
  expect(remembered()).toContain('contexts/shop');
  await act(() => runtime.forget(bob).then(() => {}));
  expect(remembered()).not.toContain('contexts/shop');
});

it('shows all while the remembered Context’s Pod is unreachable, and tries it again at the next start', async () => {
  const { f, runtime, reload } = await setup();
  choose(shop);
  const net = { down: true };
  const original = f.fetch.getMockImplementation()!;
  f.fetch.mockImplementation((url, init) =>
    net.down && url.startsWith(bobUrl + '/.well-known')
      ? Promise.reject(new TypeError('offline'))
      : original(url, init),
  );
  const offline = await reload(runtime);
  await waitFor(() => expect(shown()).toBe('all'));
  expect(filter.gone).toBe(true);
  net.down = false;
  await reload(offline);
  await waitFor(() => expect(shown()).toBe(shop));
  expect(filter.gone).toBe(false);
});

it('returns to all without a session store, and starts with the remembered Context there', async () => {
  // `signIn: 'none'` reports the storage as unavailable; that is no failure.
  const f = fixture({
    preferences: memoryStorage(),
    tabStorage: null,
    signIn: 'none',
    preset: { podUrl: pod },
  });
  keep(f.runtime);
  let shared = [work, personal];
  f.setCatalogue(async () => catalogue(shared, []));
  show(f.runtime);
  await waitFor(() => expect(filter.sources.choices).toHaveLength(2));
  choose(personal);
  cleanup();
  f.runtime.dispose();
  const next = createBrowserRuntime(f.options);
  keep(next);
  show(next);
  await waitFor(() => expect(shown()).toBe(personal));
  shared = [work];
  await act(() => next.loadContexts(next.getSnapshot()[0]!.id).then(() => {}));
  await waitFor(() => expect(shown()).toBe('all'));
  expect(filter.gone).toBe(true);
  // Without signing in, what is public is all there is: said once.
  cleanup();
  next.dispose();
  const last = createBrowserRuntime(f.options);
  keep(last);
  show(last);
  await waitFor(() => expect(filter.sources.choices).toHaveLength(1));
  expect(filter.gone).toBe(false);
});

it('shows all but keeps the choice when the saved sessions cannot be opened', async () => {
  const { f, runtime, reload } = await setup();
  choose(shop);
  const locks = f.options.locks;
  Object.assign(f.options, { locks: null });
  const locked = await reload(runtime);
  await waitFor(() => expect(shown()).toBe('all'));
  Object.assign(f.options, { locks });
  await reload(locked);
  await waitFor(() => expect(shown()).toBe(shop));
});

it('comes back to a private Context after signing in again, not only a public one', async () => {
  const { f, runtime, bob, answers, reload } = await setup({
    signIn: 'optional',
  });
  choose(shop);
  // The session ends; without a token the Pod lists only its public Context.
  answers.bob = async () => catalogue([archive], [], bobUrl);
  await act(() => renewal(f, runtime, bob, 'refused'));
  await waitFor(() => expect(shown()).toBe('all'));
  expect(filter.gone).toBe(true);
  // Still signed out at the next start.
  const signedOut = await reload(runtime);
  await waitFor(() => expect(filter.gone).toBe(true));
  cleanup();
  answers.bob = async () => catalogue([shop, archive], [shop], bobUrl);
  f.setToken(async () =>
    Response.json({
      access_token: jwt({ iss: bobUrl }),
      token_type: 'Bearer',
      refresh_token: 'again',
    }),
  );
  show(await signInAgain(f, signedOut, bob, keep));
  await waitFor(() => expect(shown()).toBe(shop));
  expect(filter.gone).toBe(false);
});

it('does not remember a Context of a Pod listed in this page only', async () => {
  const preferences = memoryStorage();
  const f = fixture({
    preferences,
    tabStorage: null,
    signIn: 'optional',
    preset: { podUrl: pod },
    rememberPods: false,
  });
  keep(f.runtime);
  f.setCatalogue(async (url) =>
    url.startsWith(bobUrl)
      ? catalogue([shop], [], bobUrl)
      : catalogue([work], []),
  );
  show(f.runtime);
  await waitFor(() => expect(filter.sources.choices).toHaveLength(1));
  choose(work);
  await act(() => f.runtime.connect(bobUrl).then(() => {}));
  await waitFor(() => expect(filter.sources.choices).toHaveLength(2));
  choose(shop);
  expect(shown()).toBe(shop);
  expect(
    [...preferences.map]
      .filter(([key]) => key.includes(':filter:'))
      .map(([, value]) => value),
  ).toEqual(['null']);
  cleanup();
  f.runtime.dispose();
  await settleLease();
  const next = createBrowserRuntime(f.options);
  keep(next);
  show(next);
  await waitFor(() => expect(filter.sources.choices).toHaveLength(1));
  // Neither a missing Pod's notice nor the choice before it.
  expect(shown()).toBe('all');
  expect(filter.gone).toBe(false);
});

it.each(['no longer shared', 'removed'] as const)(
  'keeps what another tab chose since when this one’s Context is %s',
  async (how) => {
    const { f, runtime, alice, bob, answers, reload } = await setup({
      tabStorage: memoryStorage(),
    });
    choose(shop);
    // Another tab chooses Alice's Context: the device's newest choice.
    const device = f.options.preferences as ReturnType<typeof memoryStorage>;
    const key = [...device.map.keys()].find((k) => k.includes(':filter:'))!;
    const newer = JSON.stringify({ connectionId: alice, contextIri: work });
    device.map.set(key, newer);
    if (how === 'removed') await act(() => runtime.forget(bob).then(() => {}));
    else {
      answers.bob = async () => catalogue([archive], [], bobUrl);
      await act(() => runtime.loadContexts(bob).then(() => {}));
    }
    await waitFor(() => expect(filter.gone).toBe(true));
    expect(device.map.get(key)).toBe(newer);
    // This tab stays on all; a new one starts with the device's choice.
    const again = await reload(runtime);
    await waitFor(() => expect(filter.sources.choices).not.toHaveLength(0));
    expect(shown()).toBe('all');
    expect(filter.gone).toBe(false);
    Object.assign(f.options, { tabStorage: memoryStorage() });
    await reload(again);
    await waitFor(() => expect(shown()).toBe(work));
  },
);

it('says once that the Pod of a remembered Context was removed in another tab', async () => {
  const { f, runtime, reload } = await setup();
  const { map } = f.options.preferences as ReturnType<typeof memoryStorage>;
  choose(shop);
  for (const [key, value] of map)
    if (key.includes(':filter:'))
      map.set(
        key,
        value.replace(/"connectionId":"[^"]*"/, '"connectionId":"removed"'),
      );
  const next = await reload(runtime);
  await waitFor(() => expect(filter.gone).toBe(true));
  expect(shown()).toBe('all');
  await reload(next);
  await waitFor(() => expect(filter.sources.choices).toHaveLength(4));
  expect(filter.gone).toBe(false);
});

it.each(['nonsense', '[]', '{"connectionId":1}'])(
  'starts with all for an unusable stored choice: %s',
  async (value) => {
    const { f, runtime, reload } = await setup();
    const preferences = f.options.preferences as ReturnType<
      typeof memoryStorage
    >;
    choose(shop);
    for (const key of preferences.map.keys())
      if (key.includes(':filter:')) preferences.map.set(key, value);
    await reload(runtime);
    expect(shown()).toBe('all');
  },
);
