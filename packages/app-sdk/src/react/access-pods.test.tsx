// @vitest-environment jsdom
import { useState } from 'react';
import { webcrypto } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { fields, text } from '@sempods/client-sdk/edit';
import {
  AppAccess,
  SempodsProvider,
  TargetScreen,
  useContexts,
  useCreation,
  useDraftGuard,
} from './index.js';
import {
  catalogue,
  deferred,
  fixture,
  pod,
  restart,
  returnedSession,
  storeWith,
  twoPods,
  work,
} from '../runtime/fixture.test.js';
import {
  actionsName,
  podAction,
  podActionNames,
  podActions,
  podToggle,
} from './pod-actions.helpers.test.js';
import { englishMessages, germanMessages } from '../locale.js';
import { contextLabeler } from './access-pods.js';

// Pods & access management grouped by Pod (#386): one row per Pod, its
// actions behind its own button, and connecting another Pod as a step.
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
const club = bob + '/_system/contexts/club';
/** Alice and Bob signed in, Bob active, each Pod with its own catalogue. */
async function alicesAndBobs() {
  const pods = await twoPods((r) => cleanups.push(() => r.dispose()));
  pods.f.setCatalogue(async (url) =>
    url.startsWith(bob) ? catalogue([club], [], bob) : catalogue(),
  );
  return pods;
}
const catalogueReads = (
  f: { fetch: { mock: { calls: [string, ...unknown[]][] } } },
  base: string,
) =>
  f.fetch.mock.calls.filter(([url]) => url === base + '/_system/contexts')
    .length;
const row = (name: string) => screen.getByRole('group', { name });

it('finds the Pod actions by the label of each shipped locale', () => {
  for (const messages of [englishMessages, germanMessages]) {
    const label = messages.podActions!('pod.example/alice');
    expect(label.replace(actionsName, '')).toBe('pod.example/alice');
  }
});

it('marks the selected Pod, loads another Pod’s access when its row opens and switches only through the guarded action', async () => {
  const { f, runtime } = await alicesAndBobs();
  function Draft() {
    useDraftGuard(true, () => {});
    return null;
  }
  render(
    <SempodsProvider runtime={runtime}>
      <Draft />
      <AppAccess appName="Tasks" open onClose={() => {}} />
    </SempodsProvider>,
  );
  const dialog = await screen.findByRole('dialog', { name: 'Pods & access' });
  // Bob is selected: his row is marked and open, Alice's names only her Pod.
  await waitFor(() =>
    expect(within(row('pod.example/bob')).getByText('Selected')).toBeTruthy(),
  );
  expect(podToggle(row('pod.example/bob')).getAttribute('aria-expanded')).toBe(
    'true',
  );
  const alice = row('pod.example/alice');
  expect(podToggle(alice).getAttribute('aria-expanded')).toBe('false');
  expect(within(alice).queryByText('Selected')).toBeNull();
  expect(within(dialog).queryByRole('combobox', { name: /pod/i })).toBeNull();
  // Opening Alice's row asks her Pod what this app may do there, once.
  const before = catalogueReads(f, pod);
  fireEvent.click(podToggle(alice));
  const rights = await within(alice).findByRole('list', {
    name: 'Available to this app',
  });
  expect(
    within(rights)
      .getAllByRole('listitem')
      .map((item) => item.textContent),
  ).toEqual(['workCan edit', 'personalRead only']);
  expect(catalogueReads(f, pod)).toBe(before + 1);
  // Inspecting is not switching.
  expect(within(row('pod.example/bob')).getByText('Selected')).toBeTruthy();
  expect(await podActionNames('pod.example/alice')).toEqual([
    'Change access …',
    'Use this Pod',
    'Remove from this device',
  ]);
  expect(await podActionNames('pod.example/bob')).toEqual([
    'Change access …',
    'Remove from this device',
  ]);
  // Switching asks before leaving the draft.
  const use = await podAction('Use this Pod', 'pod.example/alice');
  fireEvent.click(use);
  await screen.findByRole('alertdialog');
  fireEvent.click(screen.getByRole('button', { name: 'Keep editing' }));
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  expect(within(row('pod.example/bob')).getByText('Selected')).toBeTruthy();
  const again = await podAction('Use this Pod', 'pod.example/alice');
  await waitFor(() =>
    expect((again as HTMLButtonElement).disabled).toBe(false),
  );
  fireEvent.click(again);
  fireEvent.click(
    await screen.findByRole('button', { name: 'Discard and continue' }),
  );
  await waitFor(() =>
    expect(within(row('pod.example/alice')).getByText('Selected')).toBeTruthy(),
  );
});

it('lists the same Contexts for a Pod whether or not it is the selected one (#521)', async () => {
  const pods = await alicesAndBobs();
  const choir = bob + '/_system/contexts/choir';
  pods.f.setCatalogue(async (url) =>
    url.startsWith(bob) ? catalogue([club, choir], [club], bob) : catalogue(),
  );
  // A header switch beside a screen that needs a Context, as in a list app.
  function Switch() {
    useContexts();
    return null;
  }
  render(
    <SempodsProvider runtime={pods.runtime}>
      <Switch />
      <AppAccess appName="Tasks" open onClose={() => {}} />
      <TargetScreen>
        <p>Content</p>
      </TargetScreen>
    </SempodsProvider>,
  );
  await screen.findByRole('dialog', { name: 'Pods & access' });
  const listed = (name: string) =>
    within(row(name))
      .queryAllByRole('listitem')
      .map((item) => item.textContent);
  const alices = ['workCan edit', 'personalRead only'];
  const bobs = ['clubCan edit', 'choirRead only'];
  await waitFor(() => expect(listed('pod.example/bob')).toEqual(bobs));
  fireEvent.click(podToggle(row('pod.example/alice')));
  await waitFor(() => expect(listed('pod.example/alice')).toEqual(alices));
  fireEvent.click(await podAction('Use this Pod', 'pod.example/alice'));
  await waitFor(() =>
    expect(within(row('pod.example/alice')).getByText('Selected')).toBeTruthy(),
  );
  expect(listed('pod.example/alice')).toEqual(alices);
  // Bob's row was open only as the selected one.
  fireEvent.click(podToggle(row('pod.example/bob')));
  await waitFor(() => expect(listed('pod.example/bob')).toEqual(bobs));
  expect(screen.queryByRole('combobox', { name: 'Data context' })).toBeNull();
});

it('shows a combined view without a selected Pod or a switch, with the app’s line', async () => {
  const { runtime } = await alicesAndBobs();
  render(
    <SempodsProvider runtime={runtime}>
      <AppAccess
        appName="Tasks"
        open
        onClose={() => {}}
        podView="combined"
        podViewDescription="Tasks from all signed-in Pods"
      />
    </SempodsProvider>,
  );
  const dialog = await screen.findByRole('dialog', { name: 'Pods & access' });
  expect(
    within(dialog).getByText('Tasks from all signed-in Pods'),
  ).toBeTruthy();
  for (const name of ['pod.example/alice', 'pod.example/bob']) {
    expect(within(row(name)).queryByText('Selected')).toBeNull();
    // Several Pods: each row closed until opened.
    expect(podToggle(row(name)).getAttribute('aria-expanded')).toBe('false');
    expect(await podActionNames(name)).toEqual([
      'Change access …',
      'Remove from this device',
    ]);
  }
});

it('closes a Pod’s actions with Escape, not the dialog, and returns the focus', async () => {
  const f = fixture();
  const { runtime } = await f.login();
  cleanups.push(() => runtime.dispose());
  const onClose = vi.fn();
  render(
    <SempodsProvider runtime={runtime}>
      <AppAccess appName="Tasks" open onClose={onClose} />
    </SempodsProvider>,
  );
  const trigger = await podActions();
  expect(trigger.getAttribute('aria-label')).toBe(
    'Actions for pod.example/alice',
  );
  fireEvent.click(trigger);
  const menu = screen.getByRole('group', {
    name: 'Actions for pod.example/alice',
  });
  expect(document.activeElement).toBe(within(menu).getAllByRole('button')[0]);
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
  expect(
    screen.queryByRole('group', { name: 'Actions for pod.example/alice' }),
  ).toBeNull();
  expect(trigger.getAttribute('aria-expanded')).toBe('false');
  expect(document.activeElement).toBe(trigger);
  // Shift+Tab back to ⋯ keeps them open; Escape there closes only them.
  fireEvent.click(trigger);
  const first = within(
    screen.getByRole('group', { name: 'Actions for pod.example/alice' }),
  ).getAllByRole('button')[0]!;
  fireEvent.blur(first, { relatedTarget: trigger });
  trigger.focus();
  expect(trigger.getAttribute('aria-expanded')).toBe('true');
  expect(fireEvent.keyDown(trigger, { key: 'Escape' })).toBe(false);
  expect(trigger.getAttribute('aria-expanded')).toBe('false');
  expect(document.activeElement).toBe(trigger);
  expect(onClose).not.toHaveBeenCalled();
});

it('closes a Pod’s actions opened by a pointer once the keyboard leaves them', async () => {
  const f = fixture();
  const { runtime } = await f.login();
  cleanups.push(() => runtime.dispose());
  render(
    <SempodsProvider runtime={runtime}>
      <AppAccess appName="Tasks" open onClose={() => {}} />
    </SempodsProvider>,
  );
  const trigger = await podActions();
  // A pointer opens them: its press ends before they open.
  fireEvent.pointerDown(trigger);
  fireEvent.pointerUp(trigger);
  fireEvent.click(trigger);
  const menu = screen.getByRole('group', {
    name: 'Actions for pod.example/alice',
  });
  // Tab from the last action to the next control.
  const last = within(menu).getAllByRole('button').at(-1)!;
  const next = screen.getByRole('button', { name: 'Connect another Pod' });
  fireEvent.blur(last, { relatedTarget: next });
  expect(
    screen.queryByRole('group', { name: 'Actions for pod.example/alice' }),
  ).toBeNull();
  expect(trigger.getAttribute('aria-expanded')).toBe('false');
});

it.each(['en', 'de'] as const)(
  'connects another Pod in a step of the dialog and goes back to the list (%s)',
  async (language) => {
    const de = language === 'de';
    const f = fixture({ allowedPods: [pod, bob] });
    const { runtime } = await f.login();
    cleanups.push(() => runtime.dispose());
    const onClose = vi.fn();
    render(
      <SempodsProvider runtime={runtime} language={language}>
        <AppAccess appName="Tasks" open onClose={onClose} />
      </SempodsProvider>,
    );
    const title = de ? 'Pods & Zugriff' : 'Pods & access';
    const step = de ? 'Weiteren Pod verbinden' : 'Connect another Pod';
    const dialog = await screen.findByRole('dialog', { name: title });
    expect(
      within(dialog).getByText(de ? 'Ausgewählt' : 'Selected'),
    ).toBeTruthy();
    const add = within(dialog).getByRole('button', { name: step });
    fireEvent.click(add);
    // The step names itself, takes the focus and shows the sign-in's chooser
    // on Bob, the permitted Pod not connected yet.
    const heading = within(dialog).getByRole('heading', { name: step });
    expect(document.activeElement).toBe(heading);
    expect(screen.getByRole('dialog', { name: step })).toBe(dialog);
    const chooser = within(dialog).getByRole('combobox', {
      name: de ? 'Pod-Adresse' : 'Pod address',
    }) as HTMLInputElement;
    expect(chooser.value).toBe(bob);
    expect(
      within(dialog).queryByRole('group', { name: 'pod.example/alice' }),
    ).toBeNull();
    // Escape goes back to the list, not out of the dialog.
    fireEvent(dialog, new Event('cancel', { cancelable: true }));
    expect(onClose).not.toHaveBeenCalled();
    expect(
      within(dialog).getByRole('group', { name: 'pod.example/alice' }),
    ).toBeTruthy();
    expect(document.activeElement?.textContent).toBe(step);
    // So does Back.
    fireEvent.click(within(dialog).getByRole('button', { name: step }));
    fireEvent.click(
      within(dialog).getByRole('button', { name: de ? 'Zurück' : 'Back' }),
    );
    expect(screen.getByRole('dialog', { name: title })).toBe(dialog);
    expect(document.activeElement?.textContent).toBe(step);
    expect(onClose).not.toHaveBeenCalled();
  },
);

it.each(['required', 'on-demand'] as const)(
  'shows a preset’s fixed Context with what the app may do there (%s)',
  async (contextSelection) => {
    const f = await returnedSession(
      (r) => cleanups.push(() => r.dispose()),
      fixture({ preferences: null, preset: { podUrl: pod, contextIri: work } }),
    );
    render(
      <SempodsProvider runtime={f.runtime} contextSelection={contextSelection}>
        <AppAccess appName="Tasks" open onClose={() => {}} />
      </SempodsProvider>,
    );
    await screen.findByRole('dialog', { name: 'Pods & access' });
    const alice = await screen.findByRole('group', {
      name: 'pod.example/alice',
    });
    const fixed = await within(alice).findByText(/^Data context: /);
    await waitFor(() =>
      expect(fixed.textContent).toBe('Data context: work · Can edit'),
    );
    expect(screen.queryByRole('combobox', { name: 'Data context' })).toBeNull();
  },
);

it.each(['required', 'on-demand'] as const)(
  'names a missing preset Context, not an empty Pod (%s)',
  async (contextSelection) => {
    const missing = pod + '/_system/contexts/not-yet-granted';
    const f = await returnedSession(
      (r) => cleanups.push(() => r.dispose()),
      fixture({
        preferences: null,
        preset: { podUrl: pod, contextIri: missing },
      }),
    );
    f.setCatalogue(async () => catalogue([work], []));
    render(
      <SempodsProvider runtime={f.runtime} contextSelection={contextSelection}>
        <AppAccess appName="Tasks" open onClose={() => {}} />
      </SempodsProvider>,
    );
    const alice = await screen.findByRole('group', {
      name: 'pod.example/alice',
    });
    await waitFor(() =>
      expect(
        within(alice).getAllByText(
          'The configured context is not readable on this Pod.',
        ),
      ).toHaveLength(1),
    );
    expect(within(alice).queryByText(/^No readable contexts/)).toBeNull();
  },
);

it('focuses the Pod just opened once no other permitted Pod is left to connect', async () => {
  const f = fixture({ signIn: 'optional', allowedPods: [pod, bob] });
  const { runtime } = await f.login();
  cleanups.push(() => runtime.dispose());
  render(
    <SempodsProvider runtime={runtime}>
      <AppAccess appName="Tasks" open onClose={() => {}} />
    </SempodsProvider>,
  );
  const dialog = await screen.findByRole('dialog', { name: 'Pods & access' });
  fireEvent.click(
    within(dialog).getByRole('button', { name: 'Connect another Pod' }),
  );
  // Bob's Pod opens without a redirect: back in the list, nothing to add.
  await act(async () =>
    within(dialog).getByRole('button', { name: 'Open' }).click(),
  );
  const bobs = await within(dialog).findByRole('group', {
    name: 'pod.example/bob',
  });
  expect(
    within(dialog).queryByRole('button', { name: 'Connect another Pod' }),
  ).toBeNull();
  expect(document.activeElement).toBe(podToggle(bobs));
});

it('focuses the selected Pod when going back while the new one still opens (#509)', async () => {
  const carol = 'https://pod.example/carol';
  const f = fixture({ signIn: 'optional', allowedPods: [pod, bob, carol] });
  const { runtime } = await f.login();
  cleanups.push(() => runtime.dispose());
  render(
    <SempodsProvider runtime={runtime}>
      <AppAccess appName="Tasks" open onClose={() => {}} />
    </SempodsProvider>,
  );
  const dialog = await screen.findByRole('dialog', { name: 'Pods & access' });
  const add = () =>
    within(dialog).getByRole<HTMLButtonElement>('button', {
      name: 'Connect another Pod',
    });
  fireEvent.click(add());
  const reached = deferred<void>();
  const connect = runtime.connect.bind(runtime);
  vi.spyOn(runtime, 'connect').mockImplementation(async (...args) => {
    await reached.promise;
    return connect(...args);
  });
  await act(async () =>
    within(dialog).getByRole('button', { name: 'Open' }).click(),
  );
  fireEvent(dialog, new Event('cancel', { cancelable: true }));
  // Its trigger is held meanwhile and cannot take the focus.
  expect(add().disabled).toBe(true);
  const alices = within(dialog).getByRole('group', {
    name: 'pod.example/alice',
  });
  expect(document.activeElement).toBe(podToggle(alices));
  await act(async () => reached.resolve());
  await waitFor(() => expect(add().disabled).toBe(false));
});

it('removes another Pod keeping the selected Pod’s drafts, also in an explicit Context', async () => {
  const { f, runtime } = await alicesAndBobs();
  f.setCatalogue(async (url) =>
    url.startsWith(bob) ? catalogue([club], [club], bob) : catalogue(),
  );
  const task = fields(
    { title: text('urn:title', { language: null }) },
    { type: 'urn:Task' },
  );
  const discarded = vi.fn();
  function Drafts() {
    useDraftGuard(true, discarded);
    const creation = useCreation(task, {
      initial: { title: '' },
      collection: 'tasks',
      context: club,
    });
    return (
      <input
        aria-label="Title"
        disabled={!creation.canEdit}
        value={creation.draft.title}
        onChange={(e) => creation.change({ title: e.target.value })}
      />
    );
  }
  render(
    <SempodsProvider runtime={runtime}>
      <Drafts />
      <AppAccess appName="Tasks" open onClose={() => {}} />
    </SempodsProvider>,
  );
  await screen.findByRole('dialog', { name: 'Pods & access' });
  const title = screen.getByLabelText('Title') as HTMLInputElement;
  await waitFor(() => expect(title.disabled).toBe(false));
  fireEvent.change(title, { target: { value: 'Club evening' } });
  const remove = await podAction(
    'Remove from this device',
    'pod.example/alice',
  );
  await act(async () => remove.click());
  await waitFor(() =>
    expect(
      runtime.getSnapshot().find((entry) => entry.podUrl === pod),
    ).toBeUndefined(),
  );
  expect(screen.queryByRole('button', { name: 'Discard changes' })).toBeNull();
  expect(title.value).toBe('Club evening');
  expect(discarded).not.toHaveBeenCalled();
});

it('moves a focus lost with a removed Pod’s row to the list', async () => {
  const { runtime } = await alicesAndBobs();
  render(
    <SempodsProvider runtime={runtime}>
      <AppAccess appName="Tasks" open onClose={() => {}} />
    </SempodsProvider>,
  );
  await screen.findByRole('dialog', { name: 'Pods & access' });
  // Removing a signed-in Pod signs out and forgets it in one step (#499).
  const remove = await podAction(
    'Remove from this device',
    'pod.example/alice',
  );
  await act(async () => remove.click());
  await waitFor(() =>
    expect(
      screen.queryByRole('group', { name: 'pod.example/alice' }),
    ).toBeNull(),
  );
  await waitFor(() =>
    expect(document.activeElement).toBe(podToggle(row('pod.example/bob'))),
  );
});

it('tells Pods with the same name apart and names each one’s actions', async () => {
  const { runtime } = await alicesAndBobs();
  render(
    <SempodsProvider runtime={runtime}>
      <AppAccess
        appName="Tasks"
        open
        onClose={() => {}}
        podNames={{ [pod]: 'Home', [bob]: 'Home' }}
      />
    </SempodsProvider>,
  );
  await screen.findByRole('dialog', { name: 'Pods & access' });
  expect(row(`Home · ${pod}`)).toBeTruthy();
  expect(row(`Home · ${bob}`)).toBeTruthy();
  expect(await podActions(`Home · ${pod}`)).toBeTruthy();
  expect(await podActions(`Home · ${bob}`)).toBeTruthy();
});

it('marks an unreachable Pod and offers its retry while the other Pod stays usable', async () => {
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
  render(
    <SempodsProvider runtime={next}>
      <AppAccess appName="Tasks" open onClose={() => {}} />
    </SempodsProvider>,
  );
  await screen.findByRole('dialog', { name: 'Pods & access' });
  const unreachable = row('pod.example/bob');
  expect(within(unreachable).getByText('Unavailable')).toBeTruthy();
  expect(await podActionNames('pod.example/bob')).toEqual([
    'Try again',
    'Use this Pod',
    'Remove from this device',
  ]);
  fireEvent.click(podToggle(unreachable));
  expect(
    within(unreachable).getByText(
      'The Pod cannot be reached right now. You stay signed in; this app reconnects when the network is back.',
    ),
  ).toBeTruthy();
  expect(await podActionNames('pod.example/alice')).toContain(
    'Remove from this device',
  );
  // While Bob's Pod is asked again, only Bob's actions wait.
  let answer = () => {};
  const reached = new Promise<void>((resolve) => (answer = resolve));
  f.fetch.mockImplementation(async (url, init) => {
    if (url.startsWith(bob + '/.well-known')) await reached;
    return original(url, init);
  });
  const retry = await podAction('Try again', 'pod.example/bob');
  await act(async () => retry.click());
  expect(
    (
      await podAction('Remove from this device', 'pod.example/bob')
    ).hasAttribute('disabled'),
  ).toBe(true);
  expect(
    (await podAction('Change access …', 'pod.example/alice')).hasAttribute(
      'disabled',
    ),
  ).toBe(false);
  await act(async () => answer());
  await waitFor(() =>
    expect(
      next.getSnapshot().find((entry) => entry.podUrl === bob)?.session.kind,
    ).toBe('active'),
  );
});

it('starts no second redirect from the app once management closed', async () => {
  const { f, runtime } = await alicesAndBobs();
  function Page() {
    const [open, setOpen] = useState(true);
    const { share } = useContexts();
    return (
      <>
        <AppAccess appName="Tasks" open={open} onClose={() => setOpen(false)} />
        <button type="button" onClick={() => void share()}>
          Share more
        </button>
      </>
    );
  }
  render(
    <SempodsProvider runtime={runtime}>
      <Page />
    </SempodsProvider>,
  );
  await screen.findByRole('dialog', { name: 'Pods & access' });
  const navigations = f.navigate.mock.calls.length;
  const sharing = await podAction('Change access …', 'pod.example/alice');
  await act(async () => sharing.click());
  await waitFor(() =>
    expect(f.navigate).toHaveBeenCalledTimes(navigations + 1),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Close', hidden: true }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  // Bob stays selected, but the page is on its way to Alice's Pod.
  const shareMore = screen.getByRole('button', {
    name: 'Share more',
    hidden: true,
  });
  expect(shareMore.closest('[inert]')).not.toBeNull();
  await act(async () => shareMore.click());
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
  });
  expect(f.navigate).toHaveBeenCalledTimes(navigations + 1);
});

it('stays on the page when another Pod’s redirect did not leave', async () => {
  const { f, runtime } = await alicesAndBobs();
  function Page() {
    const [open, setOpen] = useState(true);
    return (
      <>
        <AppAccess appName="Tasks" open={open} onClose={() => setOpen(false)} />
        <button type="button">Host</button>
      </>
    );
  }
  render(
    <SempodsProvider runtime={runtime}>
      <Page />
    </SempodsProvider>,
  );
  await screen.findByRole('dialog', { name: 'Pods & access' });
  vi.useFakeTimers({ shouldAdvanceTime: true });
  cleanups.push(() => vi.useRealTimers());
  const sharing = await podAction('Change access …', 'pod.example/alice');
  await act(async () => sharing.click());
  await waitFor(() => expect(f.navigate).toHaveBeenCalled());
  await waitFor(() =>
    expect(
      runtime.getSnapshot().find((entry) => entry.podUrl === pod)?.session.kind,
    ).toBe('leaving'),
  );
  // The browser stopped the navigation: after a while the page offers to stay.
  expect(screen.queryByRole('alertdialog')).toBeNull();
  await act(async () => {
    vi.advanceTimersByTime(3000);
  });
  const waiting = await screen.findByRole('alertdialog', {
    name: 'Opening your Pod’s sign-in…',
  });
  // Keeping on waiting asks again after another while.
  await act(async () =>
    within(waiting).getByRole('button', { name: 'Keep waiting' }).click(),
  );
  expect(screen.queryByRole('alertdialog')).toBeNull();
  expect(
    runtime.getSnapshot().find((entry) => entry.podUrl === pod)?.session.kind,
  ).toBe('leaving');
  await act(async () => {
    vi.advanceTimersByTime(3000);
  });
  const slow = await screen.findByRole('alertdialog', {
    name: 'Opening your Pod’s sign-in…',
  });
  await act(async () =>
    within(slow).getByRole('button', { name: 'Stay on this page' }).click(),
  );
  await waitFor(() =>
    expect(
      runtime.getSnapshot().find((entry) => entry.podUrl === pod)?.session.kind,
    ).toBe('active'),
  );
  expect(screen.queryByRole('alertdialog')).toBeNull();
  expect(
    screen.getByRole('button', { name: 'Host' }).closest('[inert]'),
  ).toBeNull();
  expect(await podActionNames('pod.example/alice')).toContain(
    'Change access …',
  );
});

it('asks about each Pod redirect after its own while', async () => {
  const { f, runtime } = await alicesAndBobs();
  render(
    <SempodsProvider runtime={runtime}>
      <AppAccess appName="Tasks" open onClose={() => {}} />
    </SempodsProvider>,
  );
  await screen.findByRole('dialog', { name: 'Pods & access' });
  vi.useFakeTimers({ shouldAdvanceTime: true });
  cleanups.push(() => vi.useRealTimers());
  const alice = () =>
    runtime.getSnapshot().find((entry) => entry.podUrl === pod)!;
  const navigations = f.navigate.mock.calls.length;
  const share = async () => {
    const sharing = await podAction('Change access …', 'pod.example/alice');
    await act(async () => sharing.click());
    await waitFor(() => expect(alice().session.kind).toBe('leaving'));
  };
  await share();
  await act(async () => {
    vi.advanceTimersByTime(3000);
  });
  await screen.findByRole('alertdialog', {
    name: 'Opening your Pod’s sign-in…',
  });
  // The redirect ends while the question is open (here: the page stays
  // through the app's own control), and the session comes back.
  act(() => {
    runtime.cancelAuthorization(alice().id);
  });
  await waitFor(() => expect(alice().session.kind).toBe('active'));
  expect(screen.queryByRole('alertdialog')).toBeNull();
  // A new redirect of the same Pod waits its own while before asking.
  await share();
  expect(screen.queryByRole('alertdialog')).toBeNull();
  await act(async () => {
    vi.advanceTimersByTime(3000);
  });
  expect(
    await screen.findByRole('alertdialog', {
      name: 'Opening your Pod’s sign-in…',
    }),
  ).toBeTruthy();
  expect(f.navigate).toHaveBeenCalledTimes(navigations + 2);
});

it('names Contexts apart in one pass over a large catalogue', () => {
  const iris = Array.from(
    { length: 1000 },
    (_, index) => `${bob}/_system/contexts/c${index}`,
  );
  const names: Record<string, string> = Object.fromEntries(
    iris.map((iri, index) => [iri, `Context ${index}`]),
  );
  names[iris[1]!] = 'Context 0';
  let lookups = 0;
  const labels = new Proxy(names, {
    get: (target, key) => {
      lookups += 1;
      return target[key as string];
    },
  });
  const label = contextLabeler(
    iris.map((iri) => ({
      iri,
      readable: true,
      writable: false,
      manageable: false,
    })),
    { kind: 'ready', labels } as never,
  );
  expect(label(iris[2]!)).toBe('Context 2');
  expect(label(iris[0]!)).toBe(`Context 0 · ${iris[0]}`);
  expect(label(iris[1]!)).toBe(`Context 0 · ${iris[1]}`);
  // A preset Context the catalogue does not list is named on its own.
  expect(label(club)).toBe('club');
  expect(label(`${pod}/_system/contexts/Context 2`)).toBe(
    `Context 2 · ${pod}/_system/contexts/Context 2`,
  );
  expect(lookups).toBeLessThan(2 * iris.length);
});

it('offers no other action once another Pod leaves for its sign-in', async () => {
  const { f, runtime } = await alicesAndBobs();
  render(
    <SempodsProvider runtime={runtime}>
      <AppAccess appName="Tasks" open onClose={() => {}} />
    </SempodsProvider>,
  );
  await screen.findByRole('dialog', { name: 'Pods & access' });
  const navigations = f.navigate.mock.calls.length;
  const sharing = await podAction('Change access …', 'pod.example/alice');
  await act(async () => sharing.click());
  await waitFor(() =>
    expect(f.navigate).toHaveBeenCalledTimes(navigations + 1),
  );
  // Bob stays selected, but the page is on its way to Alice's Pod: no
  // action of Bob's may send it elsewhere.
  expect(
    runtime.getSnapshot().find((entry) => entry.podUrl === bob)?.session.kind,
  ).toBe('active');
  expect(
    await within(screen.getByRole('dialog')).findAllByText(
      'Opening your Pod’s sign-in…',
    ),
  ).toHaveLength(1);
  expect(screen.queryAllByRole('button', { name: actionsName })).toEqual([]);
});

it('shows a failed retry in its Pod’s row, apart from the other Pod', async () => {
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
  vi.spyOn(next, 'retryRestore').mockRejectedValue(new Error('offline'));
  render(
    <SempodsProvider runtime={next}>
      <AppAccess appName="Tasks" open onClose={() => {}} />
    </SempodsProvider>,
  );
  const dialog = await screen.findByRole('dialog', { name: 'Pods & access' });
  const retry = await podAction('Try again', 'pod.example/bob');
  await act(async () => retry.click());
  await waitFor(() =>
    expect(within(row('pod.example/bob')).getByRole('alert')).toBeTruthy(),
  );
  expect(within(row('pod.example/alice')).queryByRole('alert')).toBeNull();
  // Not repeated at the end of the list, where it would name no Pod.
  expect(within(dialog).getAllByRole('alert')).toHaveLength(1);
});

it('shows a failed Change access in its Pod’s row', async () => {
  const { f, runtime } = await alicesAndBobs();
  render(
    <SempodsProvider runtime={runtime}>
      <AppAccess appName="Tasks" open onClose={() => {}} />
    </SempodsProvider>,
  );
  const dialog = await screen.findByRole('dialog', { name: 'Pods & access' });
  // Bob is selected; Alice's Pod cannot be reached to change her sharing.
  const original = f.fetch.getMockImplementation()!;
  f.fetch.mockImplementation((url, init) =>
    url.startsWith(pod + '/.well-known')
      ? Promise.reject(new TypeError('offline'))
      : original(url, init),
  );
  const navigations = f.navigate.mock.calls.length;
  const sharing = await podAction('Change access …', 'pod.example/alice');
  await act(async () => sharing.click());
  await waitFor(() =>
    expect(within(row('pod.example/alice')).getByRole('alert')).toBeTruthy(),
  );
  expect(within(row('pod.example/bob')).queryByRole('alert')).toBeNull();
  expect(within(dialog).getAllByRole('alert')).toHaveLength(1);
  expect(f.navigate).toHaveBeenCalledTimes(navigations);
});

it('leaves the focus alone when another Pod’s row goes', async () => {
  const { f, runtime } = await alicesAndBobs();
  render(
    <SempodsProvider runtime={runtime}>
      <AppAccess appName="Tasks" open onClose={() => {}} />
      <button type="button">Outside</button>
    </SempodsProvider>,
  );
  await screen.findByRole('dialog', { name: 'Pods & access' });
  // The person was last in Bob's row, then the focus was lost elsewhere.
  podToggle(row('pod.example/bob')).focus();
  (document.activeElement as HTMLElement).blur();
  expect(document.activeElement).toBe(document.body);
  // Alice's saved address is removed elsewhere.
  await act(async () => {
    await runtime.forget(f.id);
  });
  await waitFor(() =>
    expect(
      screen.queryByRole('group', { name: 'pod.example/alice' }),
    ).toBeNull(),
  );
  expect(document.activeElement).toBe(document.body);
});

it('leaves a focus that moved out of the list when its row goes', async () => {
  const { f, runtime } = await alicesAndBobs();
  render(
    <SempodsProvider runtime={runtime}>
      <AppAccess appName="Tasks" open onClose={() => {}} />
      <button type="button">Outside</button>
    </SempodsProvider>,
  );
  await screen.findByRole('dialog', { name: 'Pods & access' });
  // The person was in Alice's row, moved on to the page, then lost the focus.
  podToggle(row('pod.example/alice')).focus();
  screen.getByRole('button', { name: 'Outside', hidden: true }).focus();
  (document.activeElement as HTMLElement).blur();
  expect(document.activeElement).toBe(document.body);
  // Alice's saved address is removed elsewhere.
  await act(async () => {
    await runtime.forget(f.id);
  });
  await waitFor(() =>
    expect(
      screen.queryByRole('group', { name: 'pod.example/alice' }),
    ).toBeNull(),
  );
  expect(document.activeElement).toBe(document.body);
});

it('closes a Pod’s actions when its details open', async () => {
  const { runtime } = await alicesAndBobs();
  render(
    <SempodsProvider runtime={runtime}>
      <AppAccess appName="Tasks" open onClose={() => {}} />
    </SempodsProvider>,
  );
  await screen.findByRole('dialog', { name: 'Pods & access' });
  fireEvent.click(await podActions('pod.example/alice'));
  expect(document.querySelector('.sp-pod-menu')).not.toBeNull();
  const toggle = podToggle(row('pod.example/alice'));
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  fireEvent.pointerDown(toggle);
  fireEvent.click(toggle);
  expect(toggle.getAttribute('aria-expanded')).toBe('true');
  expect(document.querySelector('.sp-pod-menu')).toBeNull();
});

it('closes a Pod’s actions once it has none left', async () => {
  const { f, runtime } = await alicesAndBobs();
  // Removing Alice's saved address waits until the test lets it finish.
  const held = deferred<void>();
  const next = await restart(
    f,
    runtime,
    (r) => cleanups.push(() => r.dispose()),
    {
      openStore: storeWith(f.factory, (store) => ({
        remove: async (...args) => {
          await held.promise;
          return store.remove(...args);
        },
      })),
    },
  );
  render(
    <SempodsProvider runtime={next}>
      <AppAccess appName="Tasks" open onClose={() => {}} />
    </SempodsProvider>,
  );
  await screen.findByRole('dialog', { name: 'Pods & access' });
  fireEvent.click(await podActions('pod.example/alice'));
  expect(document.querySelector('.sp-pod-menu')).not.toBeNull();
  // Removed elsewhere while its actions are open: until that is saved, the
  // Pod has no action left.
  let removal: Promise<unknown> | undefined;
  act(() => {
    removal = next.forget(f.id);
  });
  await waitFor(() =>
    expect(
      next.getSnapshot().find((entry) => entry.id === f.id)?.session,
    ).toMatchObject({ kind: 'ended', forget: true }),
  );
  expect(row('pod.example/alice')).toBeTruthy();
  await waitFor(() =>
    expect(document.querySelector('.sp-pod-menu')).toBeNull(),
  );
  await act(async () => {
    held.resolve();
    await removal;
  });
});
