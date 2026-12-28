// @vitest-environment jsdom
import { webcrypto } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { IDBObjectStore } from 'fake-indexeddb';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import {
  AppAccess,
  SempodsProvider,
  useAppState,
  usePodActions,
  type PodActionKey,
  type PodActions,
  type PodActionsOptions,
} from './index.js';
import {
  catalogue,
  deferred,
  fixture,
  pod,
  restart,
  settleLease,
  twoPods,
} from '../runtime/fixture.test.js';
import { podAction, podActionNames } from './pod-actions.helpers.test.js';
import { createBrowserRuntime } from '../runtime/runtime.js';
import type { BrowserRuntime } from '../runtime/types.js';

// An app's own Pod panel gets the same per-Pod actions as `AppAccess` (#499).
const cleanups: (() => void)[] = [];
beforeEach(async () => {
  vi.stubGlobal('crypto', webcrypto);
  vi.stubGlobal(
    'ArrayBuffer',
    (await webcrypto.subtle.digest('SHA-256', new Uint8Array())).constructor,
  );
});
afterEach(() => {
  cleanup();
  cleanups.splice(0).forEach((fn) => fn());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const bob = 'https://pod.example/bob';
let pods: PodActions | undefined;

/**
 * An app's own panel: one group per Pod, named by its address, and a control
 * of its own for the whole list.
 */
function Panel(options: PodActionsOptions) {
  const actions = usePodActions(options);
  pods = actions;
  const { connections } = useAppState();
  return (
    <section aria-label="Areas">
      {connections.map((entry) => {
        const { actions: list, held, failure } = actions.of(entry.id);
        return (
          <div key={entry.id} role="group" aria-label={entry.podUrl}>
            {list.map((action) => (
              <button
                key={action.key}
                data-key={action.key}
                disabled={held}
                onClick={() => void actions.run(entry.id, action.key)}
              >
                {action.label}
              </button>
            ))}
            {failure && <p role="alert">{failure}</p>}
          </div>
        );
      })}
      <button disabled={actions.held}>Add a Pod</button>
    </section>
  );
}

const panel = () => screen.getByRole('region', { name: 'Areas' });
const panelRow = (podUrl: string) =>
  within(panel()).getByRole('group', { name: podUrl });
const names = (podUrl: string) =>
  within(panelRow(podUrl))
    .getAllByRole('button')
    .map((button) => button.textContent);
const keys = (podUrl: string) =>
  within(panelRow(podUrl))
    .queryAllByRole('button')
    .map((button) => button.getAttribute('data-key') as PodActionKey);
/** Whether the panel's own add control and management's are disabled. */
const addsDisabled = () =>
  ['Add a Pod', 'Connect another Pod'].map(
    (name) => screen.getByRole<HTMLButtonElement>('button', { name }).disabled,
  );
const idOf = (runtime: BrowserRuntime, podUrl: string) =>
  runtime.getSnapshot().find((entry) => entry.podUrl === podUrl)!.id;

function show(
  runtime: BrowserRuntime,
  options: PodActionsOptions = {},
  language: 'en' | 'de' = 'en',
) {
  return render(
    <SempodsProvider runtime={runtime} language={language}>
      <Panel {...options} />
      <AppAccess appName="Tasks" open podView={options.podView ?? 'selected'} />
    </SempodsProvider>,
  );
}

async function alicesAndBobs() {
  const pods = await twoPods((r) => cleanups.push(() => r.dispose()));
  pods.f.setCatalogue(async (url) =>
    url.startsWith(bob) ? catalogue([], [], bob) : catalogue(),
  );
  return pods;
}

it('offers a signed-in Pod the same actions as AppAccess, in the single-Pod and the combined view', async () => {
  const { runtime } = await alicesAndBobs();
  const view = show(runtime);
  // Bob is selected; Alice can become the selected one.
  await waitFor(() =>
    expect(names('https://pod.example/alice')).toEqual([
      'Change access …',
      'Use this Pod',
      'Remove from this device',
    ]),
  );
  expect(names(bob)).toEqual(['Change access …', 'Remove from this device']);
  expect(await podActionNames('pod.example/alice')).toEqual(
    names('https://pod.example/alice'),
  );
  expect(await podActionNames('pod.example/bob')).toEqual(names(bob));
  view.unmount();
  show(runtime, { podView: 'combined' });
  await waitFor(() =>
    expect(keys('https://pod.example/alice')).toEqual(['share', 'remove']),
  );
  expect(keys(bob)).toEqual(['share', 'remove']);
  expect(await podActionNames('pod.example/alice')).toEqual(
    names('https://pod.example/alice'),
  );
});

it.each([
  ['en', 'Sign out on this device', 'Change access …'],
  ['de', 'Auf diesem Gerät abmelden', 'Zugriff ändern …'],
] as const)(
  'offers signing out on this device only where the app asks for it (%s)',
  async (language, signOut, share) => {
    const { runtime } = await alicesAndBobs();
    render(
      <SempodsProvider runtime={runtime} language={language}>
        <Panel signOut />
      </SempodsProvider>,
    );
    await waitFor(() =>
      expect(keys('https://pod.example/alice')).toEqual([
        'share',
        'use',
        'sign-out',
        'remove',
      ]),
    );
    expect(names(bob)[0]).toBe(share);
    const button = within(panelRow(bob)).getByRole('button', {
      name: signOut,
    });
    await act(async () => button.click());
    // Signed out, the address kept: it is signed in to again, not used.
    await waitFor(() => expect(keys(bob)).toEqual(['sign-in', 'remove']));
    expect(
      runtime.getSnapshot().find((entry) => entry.podUrl === bob)?.session,
    ).toEqual({ kind: 'signed-out', problem: 'disconnected' });
  },
);

it.each([
  ['en', 'Sign out on this device', 'Remove from this device'],
  ['de', 'Auf diesem Gerät abmelden', 'Von diesem Gerät entfernen'],
] as const)(
  'lets AppAccess offer signing out on this device where the app asks for it (%s)',
  async (language, signOut, remove) => {
    const f = fixture();
    const { runtime, id } = await f.login();
    cleanups.push(() => runtime.dispose());
    const view = render(
      <SempodsProvider runtime={runtime} language={language}>
        <AppAccess appName="Chat" open signOut />
      </SempodsProvider>,
    );
    const names = await waitFor(async () => {
      const list = await podActionNames();
      expect(list).toContain(signOut);
      return list;
    });
    expect(names.slice(-2)).toEqual([signOut, remove]);
    await act(async () => (await podAction(signOut)).click());
    // Signed out, the address kept: the next visit waits for a sign-in.
    await waitFor(() =>
      expect(runtime.getSnapshot()[0]).toMatchObject({
        id,
        session: { kind: 'signed-out', problem: 'disconnected' },
      }),
    );
    view.unmount();
    // Without the option, management offers only the removal (#499).
    const other = fixture();
    const signed = await other.login();
    cleanups.push(() => signed.runtime.dispose());
    render(
      <SempodsProvider runtime={signed.runtime} language={language}>
        <AppAccess appName="Chat" open />
      </SempodsProvider>,
    );
    await waitFor(async () =>
      expect((await podActionNames()).at(-1)).toBe(remove),
    );
    expect(await podActionNames()).not.toContain(signOut);
  },
);

it('always asks the Pod’s consent page to change sharing, never reuses the grant', async () => {
  const f = fixture();
  const { runtime, id } = await f.login();
  cleanups.push(() => runtime.dispose());
  render(
    <SempodsProvider runtime={runtime}>
      <Panel />
    </SempodsProvider>,
  );
  await waitFor(() => expect(keys(pod)).toEqual(['share', 'remove']));
  const authorize = vi.spyOn(runtime, 'beginAuthorization');
  const navigations = f.navigate.mock.calls.length;
  await act(async () => pods!.run(id, 'share'));
  await waitFor(() =>
    expect(f.navigate).toHaveBeenCalledTimes(navigations + 1),
  );
  expect(authorize).toHaveBeenCalledWith(
    id,
    expect.objectContaining({ intent: 'change-sharing' }),
  );
  expect(
    new URL(f.navigate.mock.calls.at(-1)![0]).searchParams.get('prompt'),
  ).toBe('consent');
});

it('removes a signed-in Pod in one step', async () => {
  const { runtime } = await alicesAndBobs();
  show(runtime);
  const alice = await waitFor(() => idOf(runtime, pod));
  await waitFor(() => expect(keys(pod)).toContain('remove'));
  fireEvent.click(
    within(panelRow(pod)).getByRole('button', {
      name: 'Remove from this device',
    }),
  );
  await waitFor(() =>
    expect(runtime.getSnapshot().some((entry) => entry.id === alice)).toBe(
      false,
    ),
  );
});

it.each([
  [
    'remove',
    'delete',
    'This Pod was not forgotten on this device. Try forgetting it again.',
  ],
  [
    'sign-out',
    'put',
    'Sign-out was not saved on this device. Try signing out again.',
  ],
] as const)(
  'reports a %s that could not be saved in the Pod’s row until a retry saves it',
  async (key, method, message) => {
    const f = fixture();
    const { runtime, id } = await f.login();
    cleanups.push(() => runtime.dispose());
    const view = render(
      <SempodsProvider runtime={runtime}>
        <Panel signOut />
      </SempodsProvider>,
    );
    await waitFor(() => expect(keys(pod)).toContain(key));
    const write = vi
      .spyOn(IDBObjectStore.prototype, method)
      .mockImplementation(() => {
        throw new Error('private fixture storage detail');
      });
    // The runtime resolves without saving (`blocked-locally`): no rejection.
    await act(async () => pods!.run(id, key));
    await waitFor(() => expect(keys(pod)).toEqual(['retry']));
    expect(pods!.of(id).failure).toBe(message);
    expect(within(panelRow(pod)).getByRole('alert').textContent).toBe(message);
    // It follows the session, so a panel mounted later shows it too.
    view.unmount();
    render(
      <SempodsProvider runtime={runtime}>
        <Panel signOut />
      </SempodsProvider>,
    );
    expect(pods!.of(id).failure).toBe(message);
    write.mockRestore();
    await waitFor(() => expect(pods!.of(id).held).toBe(false));
    await act(async () => pods!.run(id, 'retry'));
    await waitFor(() => expect(pods!.of(id).failure).toBeNull());
  },
);

it.each([
  ['sign-out', 'disconnect'],
  ['remove', 'forget'],
] as const)(
  'holds the panel’s add control as management’s own while a %s runs (#509)',
  async (key, method) => {
    const { runtime } = await alicesAndBobs();
    show(runtime, { signOut: true });
    await waitFor(() => expect(keys(pod)).toContain(key));
    expect(addsDisabled()).toEqual([false, false]);
    const saved = deferred<void>();
    const original = runtime[method].bind(runtime);
    vi.spyOn(runtime, method).mockImplementation(async (id: string) => {
      await saved.promise;
      return original(id);
    });
    let ran = Promise.resolve();
    await act(async () => {
      ran = pods!.run(idOf(runtime, pod), key);
    });
    expect(addsDisabled()).toEqual([true, true]);
    await act(async () => {
      saved.resolve();
      await ran;
    });
    expect(addsDisabled()).toEqual([false, false]);
  },
);

it('holds the panel’s add control without durable storage (#509)', async () => {
  const f = fixture();
  const { runtime } = await f.login();
  cleanups.push(() => runtime.dispose());
  vi.spyOn(runtime, 'initialize').mockResolvedValue({
    storage: 'unavailable',
    interaction: 'none',
    unreadable: [],
  });
  // `AppAccess` shows its gate then, without management to compare with.
  render(
    <SempodsProvider runtime={runtime}>
      <Panel />
    </SempodsProvider>,
  );
  await act(async () => {});
  expect(keys(pod)).toEqual(['share', 'remove']);
  expect(pods!.held).toBe(true);
});

it('checks the Pod’s current actions when a kept `run` is called', async () => {
  const f = fixture();
  const { runtime, id } = await f.login();
  cleanups.push(() => runtime.dispose());
  render(
    <SempodsProvider runtime={runtime}>
      <Panel />
    </SempodsProvider>,
  );
  await waitFor(() => expect(keys(pod)).toEqual(['share', 'remove']));
  // An app's menu keeps the command from this render.
  const { run } = pods!;
  await act(async () => void (await runtime.disconnect(id)));
  await waitFor(() => expect(keys(pod)).toEqual(['sign-in', 'remove']));
  const authorize = vi.spyOn(runtime, 'beginAuthorization');
  const navigations = f.navigate.mock.calls.length;
  await act(async () => run(id, 'share'));
  expect(authorize).not.toHaveBeenCalled();
  expect(f.navigate).toHaveBeenCalledTimes(navigations);
  expect(runtime.getSnapshot()[0]?.session).toEqual({
    kind: 'signed-out',
    problem: 'disconnected',
  });
});

it('offers a signed-out Pod its sign-in and removal, and shows a failed sign-in in its row', async () => {
  const { f, runtime } = await alicesAndBobs();
  await runtime.disconnect(idOf(runtime, pod));
  show(runtime);
  await waitFor(() =>
    expect(names(pod)).toEqual(['Sign in', 'Remove from this device']),
  );
  expect(await podActionNames('pod.example/alice')).toEqual(names(pod));
  f.fetch.mockRejectedValueOnce(new Error('offline'));
  await act(async () => pods!.run(idOf(runtime, pod), 'sign-in'));
  const failure = await within(panelRow(pod)).findByRole('alert');
  expect(failure.textContent).toBeTruthy();
  expect(failure.textContent).not.toMatch(/offline/);
  expect(pods!.of(idOf(runtime, pod)).failure).toBe(failure.textContent);
  expect(pods!.of(idOf(runtime, bob)).failure).toBeNull();
});

it('offers an unreachable Pod its retry, holding only that Pod meanwhile', async () => {
  const { f, runtime } = await alicesAndBobs();
  const original = f.fetch.getMockImplementation()!;
  f.fetch.mockImplementation((url, init) =>
    url.startsWith(bob + '/.well-known')
      ? Promise.reject(new TypeError('offline'))
      : original(url, init),
  );
  const next = await restart(f, runtime, (r) =>
    cleanups.push(() => r.dispose()),
  );
  await waitFor(() =>
    expect(
      next.getSnapshot().find((entry) => entry.podUrl === bob)?.session,
    ).toMatchObject({ kind: 'ended', restorable: true }),
  );
  show(next);
  await waitFor(() => expect(keys(bob)).toEqual(['retry', 'use', 'remove']));
  expect(await podActionNames('pod.example/bob')).toEqual(names(bob));
  let answer = () => {};
  const reached = new Promise<void>((resolve) => (answer = resolve));
  f.fetch.mockImplementation(async (url, init) => {
    if (url.startsWith(bob + '/.well-known')) await reached;
    return original(url, init);
  });
  const retried = pods!.run(idOf(next, bob), 'retry');
  await waitFor(() => expect(pods!.of(idOf(next, bob)).held).toBe(true));
  expect(pods!.of(idOf(next, pod)).held).toBe(false);
  // Another Pod can still be added meanwhile (#509).
  expect(addsDisabled()).toEqual([false, false]);
  // The hold also binds a panel that calls `run` without its disabled state.
  const forget = vi.spyOn(next, 'forget');
  await act(async () => pods!.run(idOf(next, bob), 'remove'));
  expect(forget).not.toHaveBeenCalled();
  await act(async () => answer());
  await act(async () => retried);
  await waitFor(() =>
    expect(
      next.getSnapshot().find((entry) => entry.podUrl === bob)?.session.kind,
    ).toBe('active'),
  );
});

it('offers a restoring Pod its removal', async () => {
  const f = fixture({ allowedPods: [pod], preferences: null });
  const signed = await f.login();
  signed.runtime.dispose();
  await settleLease();
  const discovery = deferred<void>();
  const runtime = createBrowserRuntime({
    ...f.options,
    fetch: async (url, init) => {
      if (url.endsWith('/.well-known/oauth-protected-resource'))
        await discovery.promise;
      return f.fetch(url, init);
    },
  });
  cleanups.push(() => runtime.dispose());
  await runtime.initialize();
  render(
    <SempodsProvider runtime={runtime}>
      <Panel />
    </SempodsProvider>,
  );
  expect(runtime.getSnapshot()[0]?.session.kind).toBe('restoring');
  await waitFor(() => expect(keys(pod)).toEqual(['remove']));
  await act(async () => discovery.resolve());
});

it('offers only a retry while a sign-out could not be saved, and nothing it does not offer', async () => {
  const f = fixture();
  const { runtime, id } = await f.login();
  cleanups.push(() => runtime.dispose());
  render(
    <SempodsProvider runtime={runtime}>
      <Panel />
    </SempodsProvider>,
  );
  await waitFor(() => expect(keys(pod)).toEqual(['share', 'remove']));
  const write = vi
    .spyOn(IDBObjectStore.prototype, 'put')
    .mockImplementation(() => {
      throw new Error('private fixture storage detail');
    });
  await act(async () => void (await runtime.disconnect(id)));
  await waitFor(() => expect(names(pod)).toEqual(['Try again']));
  // An action no longer offered does nothing.
  const navigations = f.navigate.mock.calls.length;
  await act(async () => pods!.run(id, 'share'));
  expect(f.navigate).toHaveBeenCalledTimes(navigations);
  write.mockRestore();
  await act(async () => pods!.run(id, 'retry'));
  await waitFor(() =>
    expect(runtime.getSnapshot()[0]?.session).toEqual({
      kind: 'signed-out',
      problem: 'disconnected',
    }),
  );
  // An unknown connection has no actions.
  expect(pods!.of('unknown')).toEqual({
    actions: [],
    held: false,
    failure: null,
  });
});
