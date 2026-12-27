// @vitest-environment jsdom
import { StrictMode, useRef, useState } from 'react';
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
import { fields, text } from '@sempods/client-sdk/edit';
import {
  AccessNotice,
  AccessGate,
  type ConnectionsProps,
  AppAccess,
  SempodsProvider,
  TargetScreen,
  useApp,
  useCreation,
  useAppState,
  useWorkflowAccess,
} from './index.js';
import {
  fixture,
  pod,
  work,
  catalogue,
  deferred,
  jwt,
  settleLease,
} from '../runtime/fixture.test.js';
import {
  podAction,
  podActionNames,
  podActions,
  podToggle,
} from './pod-actions.helpers.test.js';
import { createBrowserRuntime } from '../runtime/runtime.js';
import { openSessionStore } from '../sessions/store.js';
import type { SessionRecord } from '../sessions/records.js';
import type { BrowserRuntime } from '../runtime/types.js';
import type { BoundPod } from '../runtime/view.js';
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

it.each([
  ['access', 'en'],
  ['access', 'de'],
  ['controls', 'en'],
  ['controls', 'de'],
  ['controls-with-notice', 'en'],
  ['controls-with-notice', 'de'],
] as const)(
  'shows a failed sign-out in the gate across a provider remount and retries it (%s, %s)',
  async (surface, language) => {
    const f = fixture();
    const { runtime, id } = await f.login();
    cleanups.push(() => runtime.dispose());
    const text =
      language === 'en'
        ? 'Sign-out was not saved on this device. Try signing out again.'
        : 'Die Abmeldung wurde auf diesem Gerät nicht gespeichert. Versuche erneut, dich abzumelden.';
    const again = language === 'en' ? 'Try again' : 'Erneut versuchen';
    const ui = (
      <StrictMode>
        <SempodsProvider
          runtime={runtime}
          language={language}
          messages={{ controls: { disconnectHint: '' } }}
        >
          {surface === 'access' ? (
            <AppAccess appName="Tasks" open />
          ) : (
            <>
              <AppAccess appName="Tasks" open />
              {surface === 'controls-with-notice' && <AccessNotice />}
            </>
          )}
        </SempodsProvider>
      </StrictMode>
    );
    const first = render(ui);
    await podActions();
    const write = vi
      .spyOn(IDBObjectStore.prototype, 'put')
      .mockImplementation(() => {
        throw new Error('private fixture storage detail');
      });
    // A sign-out from the app's own controls: management offers removal
    // instead, unless an app asks for it (`usePodActions`, #499).
    await act(async () => void (await runtime.disconnect(id)));
    const notice = await screen.findByRole('alert');
    expect(notice.textContent).toBe(text);
    expect(screen.getAllByText(text)).toHaveLength(1);
    if (surface === 'controls-with-notice')
      expect(screen.getByRole('status').textContent).toBe(
        language === 'en'
          ? 'Access is unavailable. Your draft is kept.'
          : 'Der Zugriff ist nicht verfügbar. Dein Entwurf bleibt erhalten.',
      );
    // The gate offers the retry, never a sign-in or an address.
    const gate = document.querySelector('[data-sempods-ui="gate"]')!;
    expect(gate.getAttribute('data-reason')).toBe('sign-out-failed');
    expect(gate.contains(notice)).toBe(true);
    expect(
      within(gate as HTMLElement)
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual([again]);
    expect(document.body.textContent).not.toMatch(
      /reload|neu laden|private fixture/i,
    );
    expect(runtime.getSnapshot()[0]?.session).toEqual({
      kind: 'ended',
      problem: 'disconnected',
      saved: false,
    });

    first.unmount();
    render(ui);
    expect((await screen.findByRole('alert')).textContent).toBe(text);
    expect(screen.getAllByText(text)).toHaveLength(1);
    const retry = screen.getByRole('button', { name: again });
    await waitFor(() =>
      expect((retry as HTMLButtonElement).disabled).toBe(false),
    );
    await act(async () => retry.click());
    await waitFor(() =>
      expect((retry as HTMLButtonElement).disabled).toBe(false),
    );
    expect((await screen.findByRole('alert')).textContent).toBe(text);
    expect(screen.getAllByText(text)).toHaveLength(1);
    expect(runtime.getSnapshot().some((c) => c.id === id)).toBe(true);
    write.mockRestore();
    await act(async () => retry.click());
    await waitFor(() =>
      expect(runtime.getSnapshot()[0]?.session).toEqual({
        kind: 'signed-out',
        problem: 'disconnected',
      }),
    );
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('button', { name: again })).toBeNull();
    // Signed out: the gate offers the remembered Pod's sign-in now.
    expect(
      document
        .querySelector('[data-sempods-ui="gate"]')
        ?.getAttribute('data-reason'),
    ).toBe('signed-out');
  },
);

it('offers the sign-out retry, not a sign-in, in open modal management after a failed sign-out', async () => {
  const f = fixture();
  const { runtime, id } = await f.login();
  cleanups.push(() => runtime.dispose());
  render(
    <SempodsProvider runtime={runtime}>
      <AppAccess appName="Tasks" open onClose={() => {}} />
    </SempodsProvider>,
  );
  const management = () =>
    document.querySelector<HTMLElement>('[data-sempods-ui="management"]')!;
  expect(management().contains(await podActions())).toBe(true);
  const write = vi
    .spyOn(IDBObjectStore.prototype, 'put')
    .mockImplementation(() => {
      throw new Error('private fixture storage detail');
    });
  // A sign-out from the app's own controls (#499).
  await act(async () => void (await runtime.disconnect(id)));
  await waitFor(() =>
    expect(
      document
        .querySelector('[data-sempods-ui="gate"]')
        ?.getAttribute('data-reason'),
    ).toBe('sign-out-failed'),
  );
  // Management above the gate repeats the sign-out; it never signs in to
  // this connection again. The failure shows in the Pod's row.
  await waitFor(async () =>
    expect(await podActionNames()).toEqual(['Try again']),
  );
  expect(within(management()).getByRole('alert').textContent).toBe(
    'Sign-out was not saved on this device. Try signing out again.',
  );
  write.mockRestore();
  const retry = await podAction('Try again');
  await act(async () => retry.click());
  await waitFor(() =>
    expect(runtime.getSnapshot()[0]?.session).toEqual({
      kind: 'signed-out',
      problem: 'disconnected',
    }),
  );
});

it.each(['en', 'de'] as const)(
  'one permitted Pod needs only explicit sign-in, supports an optional icon and retries (%s)',
  async (language) => {
    const f = fixture({ allowedPods: [pod] });
    cleanups.push(() => f.runtime.dispose());
    render(
      <SempodsProvider runtime={f.runtime} language={language}>
        <AppAccess
          appName="Shopping"
          icon={<img src="/app.png" alt="" />}
          podNames={{ [pod]: 'Personal' }}
        />
      </SempodsProvider>,
    );
    const button = await screen.findByRole('button', {
      name: language === 'en' ? 'Sign in' : 'Anmelden',
    });
    expect(
      screen.getByRole('heading', { name: 'Shopping', level: 1 }),
    ).toBeTruthy();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.getByRole<HTMLInputElement>('combobox').value).toBe(pod);
    fireEvent.click(
      screen.getByRole('button', {
        name: language === 'en' ? 'Choose a pod' : 'Pod auswählen',
      }),
    );
    expect(screen.getByRole('option', { name: /Personal/ })).toBeTruthy();
    expect(f.navigate).not.toHaveBeenCalled();
    expect(f.fetch).not.toHaveBeenCalled();
    f.fetch.mockRejectedValueOnce(new Error('offline'));
    await act(async () => button.click());
    expect(await screen.findByRole('alert')).toBeTruthy();
    await act(async () => button.click());
    await waitFor(() => expect(f.navigate).toHaveBeenCalledTimes(1));
  },
);

it.each([true, false])(
  'one permitted Pod may omit its address from the first sign-in (podNames=%s)',
  async (named) => {
    const f = fixture({ allowedPods: [pod] });
    cleanups.push(() => f.runtime.dispose());
    render(
      <SempodsProvider runtime={f.runtime}>
        <AppAccess
          appName="Shopping"
          podAddress="hidden"
          {...(named ? { podNames: { [pod]: 'Personal' } } : {})}
        />
      </SempodsProvider>,
    );
    const button = await screen.findByRole('button', { name: 'Sign in' });
    const region = screen.getByRole('region', { name: 'Pods & sharing' });
    expect(region.textContent).not.toContain(pod.replace(/^https?:\/\//, ''));
    expect(screen.queryByText('Personal')).toEqual(
      named ? expect.anything() : null,
    );
    await act(async () => button.click());
    await waitFor(() => expect(f.navigate).toHaveBeenCalledTimes(1));
  },
);

it.each([
  ['several permitted Pods', { allowedPods: [pod, 'https://pod.example/bob'] }],
  ['an unrestricted preset', { preset: { podUrl: pod } }],
] as const)('keeps the Pod address with %s', async (_, options) => {
  const f = fixture(options);
  cleanups.push(() => f.runtime.dispose());
  render(
    <SempodsProvider runtime={f.runtime}>
      <AppAccess
        appName="Shopping"
        podAddress="hidden"
        podNames={{ [pod]: 'Personal' }}
      />
    </SempodsProvider>,
  );
  await screen.findByRole('button', { name: 'Sign in' });
  expect(screen.getByRole<HTMLInputElement>('combobox').value).toBe(pod);
});

it('keeps the Pod address in management with one permitted Pod', async () => {
  const f = fixture({ allowedPods: [pod] });
  cleanups.push(() => f.runtime.dispose());
  render(
    <SempodsProvider runtime={f.runtime}>
      <AppAccess
        appName="Shopping"
        podAddress="hidden"
        podNames={{ [pod]: 'Personal' }}
        open
        onClose={() => {}}
      />
    </SempodsProvider>,
  );
  const dialog = await waitFor(() => {
    const found = document.querySelector<HTMLElement>(
      '[data-sempods-ui="management"]',
    );
    expect(found).toBeTruthy();
    return found!;
  });
  await within(dialog).findByRole('button', { name: 'Sign in' });
  expect(within(dialog).getByRole<HTMLInputElement>('combobox').value).toBe(
    pod,
  );
  // The gate behind it may omit the address.
  const gate = await waitFor(() => {
    const found = document.querySelector<HTMLElement>(
      '[data-sempods-ui="gate"]',
    );
    expect(found).toBeTruthy();
    return found!;
  });
  expect(within(gate).getByText('Personal')).toBeTruthy();
  expect(within(gate).queryByText(pod)).toBeNull();
});

it('offers only the permitted finite choices, disambiguates names and does not sign in on selection', async () => {
  const other = 'https://pod.example/bob';
  const f = fixture({ allowedPods: [pod, other] });
  cleanups.push(() => f.runtime.dispose());
  render(
    <SempodsProvider runtime={f.runtime}>
      <AppAccess
        appName="Shopping"
        podNames={{ [pod]: 'My Pod', [other]: 'My Pod' }}
      />
    </SempodsProvider>,
  );
  fireEvent.click(await screen.findByRole('button', { name: 'Choose a pod' }));
  const picker = await screen.findByRole('option', {
    name: `My Pod · ${other}`,
  });
  expect(screen.queryByRole('textbox')).toBeNull();
  expect(screen.getAllByRole('option')).toHaveLength(2);
  fireEvent.click(picker);
  expect(f.fetch).not.toHaveBeenCalled();
  expect(f.navigate).not.toHaveBeenCalled();
  await act(async () =>
    screen.getByRole('button', { name: 'Sign in' }).click(),
  );
  await waitFor(() => expect(f.navigate).toHaveBeenCalledTimes(1));
  expect(f.runtime.getSnapshot()[0]!.podUrl).toBe(other);
});

it('keeps an unrestricted preset a default and offers another Pod in the management dialog', async () => {
  const f = fixture({ preset: { podUrl: pod } });
  cleanups.push(() => f.runtime.dispose());
  function Managed() {
    const [open, setOpen] = useState(false);
    return (
      <>
        <button onClick={() => setOpen(true)}>Manage</button>
        <AppAccess
          appName="Shopping"
          open={open}
          onClose={() => setOpen(false)}
        />
      </>
    );
  }
  render(
    <SempodsProvider runtime={f.runtime}>
      <Managed />
    </SempodsProvider>,
  );
  // The preset fixes the gate's address: one sign-in, no address field.
  const gate = await waitFor(() => {
    const found = document.querySelector<HTMLElement>(
      '[data-sempods-ui="gate"]',
    );
    expect(found).toBeTruthy();
    return found!;
  });
  expect(within(gate).getByRole('button', { name: 'Sign in' })).toBeTruthy();
  expect(within(gate).queryByRole('textbox')).toBeNull();
  // The management dialog opens above the gate and reaches another Pod.
  fireEvent.click(screen.getByRole('button', { name: 'Manage' }));
  const dialog = document.querySelector<HTMLElement>(
    '[data-sempods-ui="management"]',
  )!;
  const input = within(dialog).getByRole('combobox', { name: 'Pod address' });
  fireEvent.change(input, { target: { value: 'https://pod.example/bob' } });
  await act(async () => fireEvent.submit(input.closest('form')!));
  await waitFor(() => expect(f.navigate).toHaveBeenCalledTimes(1));
  expect(f.runtime.getSnapshot()[0]!.podUrl).toBe('https://pod.example/bob');
});

it.each([
  'pod.example/alice',
  'pod.example/alice/',
  '  https://pod.example/alice/ \n',
])('cleans up pasted Pod input in presentation: %s', async (value) => {
  const f = fixture();
  cleanups.push(() => f.runtime.dispose());
  render(
    <SempodsProvider runtime={f.runtime}>
      <AppAccess appName="Shopping" />
    </SempodsProvider>,
  );
  const input = await screen.findByLabelText('Pod address');
  fireEvent.change(input, { target: { value } });
  await act(async () => fireEvent.submit(input.closest('form')!));
  await waitFor(() => expect(f.navigate).toHaveBeenCalledTimes(1));
  expect(f.runtime.getSnapshot()[0]!.podUrl).toBe(pod);
});

// #433: opened on another origin than the app is set up for.
it.each([
  ['en', 'This app is not set up for this address.', 'Reload'],
  ['de', 'Diese App ist nicht für diese Adresse eingerichtet.', 'Neu laden'],
] as const)(
  'names a wrong address instead of storage and offers no reload (%s)',
  async (language, text, reload) => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const f = fixture();
    f.runtime.dispose();
    const runtime = createBrowserRuntime({
      ...f.options,
      location: () => 'https://elsewhere.example/',
    });
    cleanups.push(() => runtime.dispose());
    render(
      <SempodsProvider runtime={runtime} language={language}>
        <AppAccess appName="Shopping" />
      </SempodsProvider>,
    );
    expect(await screen.findByText(text)).toBeTruthy();
    const gate = document.querySelector<HTMLElement>(
      '[data-sempods-ui="gate"]',
    )!;
    expect(gate.dataset.reason).toBe('startup-failed');
    expect(within(gate).queryByRole('button', { name: reload })).toBeNull();
    expect(gate.textContent).not.toMatch(/storage|Sitzungsspeicher/i);
  },
);

// #432: a host with a port is no URI scheme; explicit local HTTP stays.
it.each([
  ['pod.example:8443/alice/', 'https://pod.example:8443/alice'],
  ['localhost:8090/demo', 'https://localhost:8090/demo'],
  ['http://127.0.0.1:8080/alice/', 'http://127.0.0.1:8080/alice'],
])('adds https:// only without a scheme: %s', async (value, expected) => {
  const f = fixture({ development: 'loopback-http' });
  cleanups.push(() => f.runtime.dispose());
  render(
    <SempodsProvider runtime={f.runtime}>
      <AppAccess appName="Shopping" />
    </SempodsProvider>,
  );
  const input = await screen.findByLabelText<HTMLInputElement>('Pod address');
  fireEvent.change(input, { target: { value } });
  await act(async () => fireEvent.submit(input.closest('form')!));
  await waitFor(() => expect(f.navigate).toHaveBeenCalledTimes(1));
  expect(f.runtime.getSnapshot()[0]!.podUrl).toBe(expected);
  // The field keeps what the person typed.
  expect(input.value).toBe(value);
});

it.each([
  'pod.example/alice?/',
  'pod.example/alice#/',
  'pod.example/alice//',
  'pod.example/al ice/',
  'https://user@pod.example/alice/',
  'pod.example/notes/../alice/',
  // #432: a scheme typo is no host with a port.
  'http:8080/alice',
  'https:8443/alice/',
])('keeps ambiguous Pod input rejected before requests: %s', async (value) => {
  const f = fixture();
  cleanups.push(() => f.runtime.dispose());
  render(
    <SempodsProvider runtime={f.runtime}>
      <AppAccess appName="Shopping" />
    </SempodsProvider>,
  );
  const input = await screen.findByLabelText('Pod address');
  fireEvent.change(input, { target: { value } });
  await act(async () => fireEvent.submit(input.closest('form')!));
  expect(await screen.findByRole('alert')).toBeTruthy();
  expect(f.fetch).not.toHaveBeenCalled();
  expect(f.navigate).not.toHaveBeenCalled();
});

it.each([
  ['en', 'Pod address', 'Sign in'],
  ['de', 'Pod-Adresse', 'Anmelden'],
] as const)(
  'labels and explains the Pod input and the sign-in destination (%s)',
  async (language, label, signIn) => {
    const f = fixture();
    cleanups.push(() => f.runtime.dispose());
    render(
      <SempodsProvider runtime={f.runtime} language={language}>
        <AppAccess appName="Shopping" />
      </SempodsProvider>,
    );
    const input = await screen.findByRole('combobox', { name: label });
    const region = input.closest('[data-sempods-access]')!;
    expect(region.querySelectorAll('.sp-access-hint')).toHaveLength(0);
    fireEvent.click(
      screen.getByRole('button', {
        name: language === 'en' ? 'What is a Pod?' : 'Was ist ein Pod?',
      }),
    );
    expect(region.querySelector('.sp-access-hint')?.textContent).toBe(
      language === 'en'
        ? 'A Pod is where your data lives. You sign in at your Pod.'
        : 'Ein Pod ist der Ort, an dem deine Daten liegen. Die Anmeldung erfolgt bei deinem Pod.',
    );
    // No empty paragraph keeps spacing between the field and the button.
    for (const paragraph of region.querySelectorAll('p'))
      expect(paragraph.textContent).not.toBe('');
    expect(screen.getByRole('button', { name: signIn })).toBeTruthy();
  },
);

it('still shows app-supplied sign-in hints and describes the input with one', async () => {
  const f = fixture();
  cleanups.push(() => f.runtime.dispose());
  render(
    <SempodsProvider
      runtime={f.runtime}
      messages={{
        controls: { podHint: 'Paste a link.', loginHint: 'Then sign in.' },
      }}
    >
      <AppAccess appName="Shopping" />
    </SempodsProvider>,
  );
  const input = await screen.findByRole('combobox', { name: 'Pod address' });
  expect(input).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'What is a Pod?' }));
  expect(screen.getByText('Paste a link. Then sign in.')).toBeTruthy();
});

it.each([
  [
    'en',
    {
      heading: 'Pods & sharing',
      actions: 'Actions for pod.example/alice',
      change: 'Change sharing …',
      remove: 'Remove from this device',
    },
  ],
  [
    'de',
    {
      heading: 'Pods & Freigaben',
      actions: 'Aktionen für pod.example/alice',
      change: 'Freigaben ändern …',
      remove: 'Von diesem Gerät entfernen',
    },
  ],
] as const)(
  'names a Pod’s actions once and removes a signed-in Pod in one step (%s)',
  async (language, text) => {
    const f = fixture();
    const logged = await f.login();
    cleanups.push(() => logged.runtime.dispose());
    render(
      <SempodsProvider runtime={logged.runtime} language={language}>
        <AppAccess appName="Shopping" open />
      </SempodsProvider>,
    );
    const trigger = await screen.findByRole('button', { name: text.actions });
    expect(
      screen.getByRole('heading', { level: 2, name: text.heading }),
    ).toBeTruthy();
    expect(screen.getByRole('region', { name: text.heading })).toBeTruthy();
    expect(await podActionNames()).toEqual([text.change, text.remove]);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    // The actions are a group named for their Pod, and take the focus.
    const menu = screen.getByRole('group', { name: text.actions });
    expect(menu.contains(document.activeElement)).toBe(true);
    const remove = within(menu).getByRole('button', { name: text.remove });
    await act(async () => remove.click());
    // Signed out and forgotten (#499).
    await waitFor(() =>
      expect(
        logged.runtime.getSnapshot().some((entry) => entry.id === logged.id),
      ).toBe(false),
    );
  },
);

const fieldsForDraft = fields({ title: text('urn:title', { language: null }) });
function Draft() {
  const creation = useCreation(fieldsForDraft, {
    initial: { title: '' },
    collection: 'tasks',
  });
  const access = useWorkflowAccess();
  return (
    <input
      aria-label="Draft"
      value={creation.draft.title}
      disabled={!access.write || !creation.canEdit}
      onChange={(e) => creation.change({ title: e.target.value })}
    />
  );
}
function Host() {
  const { view } = useAppState();
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  return (
    <>
      {view && <h1>My tasks</h1>}
      <button ref={button} onClick={() => setOpen(!open)}>
        Manage
      </button>
      <AppAccess
        appName="Shopping"
        open={open}
        focusTarget={button}
        style={{ display: 'grid' }}
      />
      <TargetScreen>
        <Draft />
      </TargetScreen>
    </>
  );
}
it('hides usable/read-only access, keeps drafts through read loss, and guards explicit management', async () => {
  const f = fixture();
  const logged = await f.login();
  cleanups.push(() => logged.runtime.dispose());
  render(
    <SempodsProvider runtime={logged.runtime}>
      <Host />
    </SempodsProvider>,
  );
  const draft = await screen.findByLabelText('Draft');
  fireEvent.change(draft, { target: { value: 'Keep this' } });
  expect(screen.queryByRole('region', { name: 'Pods & sharing' })).toBeNull();
  const surface = document.querySelector('[data-sempods-access]')!;
  expect(getComputedStyle(surface).display).toBe('none');
  f.setCatalogue(async () => new Response(null, { status: 503 }));
  await act(async () => {
    await expect(logged.runtime.loadContexts(logged.id)).rejects.toThrow();
  });
  expect(screen.getByRole('region', { name: 'Pods & sharing' })).toBeTruthy();
  expect(getComputedStyle(surface).display).toBe('grid');
  expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
  expect(
    screen.getByRole('heading', { level: 2, name: 'Pods & sharing' }),
  ).toBeTruthy();
  expect(
    screen.getByText('Context catalogue unavailable. Access is unknown.'),
  ).toBeTruthy();
  expect(screen.getByLabelText('Draft')).toBe(draft);
  f.setCatalogue(async () => catalogue([work], []));
  await act(async () => {
    await logged.runtime.loadContexts(logged.id);
  });
  expect((draft as HTMLInputElement).disabled).toBe(true);
  expect(screen.queryByRole('region', { name: 'Pods & sharing' })).toBeNull();
  f.setCatalogue(async () => catalogue([], []));
  await act(async () => {
    await logged.runtime.loadContexts(logged.id);
  });
  expect(screen.getByRole('region', { name: 'Pods & sharing' })).toBeTruthy();
  expect(screen.getByLabelText('Draft')).toBe(draft);
  expect((draft as HTMLInputElement).value).toBe('Keep this');
  f.setCatalogue(async () => catalogue());
  await act(async () =>
    screen.getByRole('button', { name: 'Check access' }).click(),
  );
  expect(screen.queryByRole('region', { name: 'Pods & sharing' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Manage' }));
  expect(
    screen.getByRole('heading', { level: 2, name: 'Pods & sharing' }),
  ).toBeTruthy();
  const navigations = f.navigate.mock.calls.length;
  fireEvent.click(await podAction('Change sharing …'));
  expect(await screen.findByRole('alertdialog')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Keep editing' }));
  expect((draft as HTMLInputElement).value).toBe('Keep this');
  expect(f.navigate).toHaveBeenCalledTimes(navigations);
  // Leaving opens the Pod's consent page, even with a reusable grant (#362).
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  fireEvent.click(
    await waitFor(async () => {
      const button = (await podAction('Change sharing …')) as HTMLButtonElement;
      expect(button.disabled).toBe(false);
      return button;
    }),
  );
  await screen.findByRole('alertdialog');
  fireEvent.click(screen.getByRole('button', { name: 'Discard and continue' }));
  await waitFor(() =>
    expect(f.navigate).toHaveBeenCalledTimes(navigations + 1),
  );
  expect(
    new URL(f.navigate.mock.calls.at(-1)![0]).searchParams.get('prompt'),
  ).toBe('consent');
});

it('keeps the current target and draft when sign-in preparation for a known other Pod fails', async () => {
  const other = 'https://pod.example/bob';
  const f = fixture({ allowedPods: [pod, other] });
  const logged = await f.login();
  cleanups.push(() => logged.runtime.dispose());
  await logged.runtime.connect(other);
  render(
    <SempodsProvider runtime={logged.runtime}>
      <Host />
    </SempodsProvider>,
  );
  const draft = await screen.findByLabelText('Draft');
  fireEvent.change(draft, { target: { value: 'Keep this on Alice' } });
  fireEvent.click(screen.getByRole('button', { name: 'Manage' }));
  const navigations = f.navigate.mock.calls.length;
  // Bob's connection, never signed in, is a row with its own sign-in.
  const bob = screen.getByRole('group', { name: 'pod.example/bob' });
  expect(within(bob).getByText('Signed out')).toBeTruthy();
  f.fetch.mockRejectedValueOnce(new Error('offline'));
  fireEvent.click(await podAction('Sign in', 'pod.example/bob'));
  await screen.findByRole('alertdialog');
  fireEvent.click(screen.getByRole('button', { name: 'Discard and continue' }));
  await screen.findByRole('alert');
  expect(screen.getByLabelText('Draft')).toBe(draft);
  expect((draft as HTMLInputElement).value).toBe('Keep this on Alice');
  // Alice stays selected, Bob stays listed.
  const alice = screen.getByRole('group', { name: 'pod.example/alice' });
  expect(within(alice).getByText('Selected')).toBeTruthy();
  expect(await podActionNames('pod.example/alice')).toEqual([
    'Change sharing …',
    'Remove from this device',
  ]);
  expect(screen.getByRole('group', { name: 'pod.example/bob' })).toBe(bob);
  expect(f.navigate).toHaveBeenCalledTimes(navigations);
  expect(logged.runtime.getSnapshot()).toHaveLength(2);
});

it('distinguishes failed catalogue, empty catalogue and exact unavailable target', async () => {
  const missing = pod + '/_system/contexts/missing';
  const f = fixture({ preset: { podUrl: pod, contextIri: missing } });
  await f.begin();
  f.runtime.dispose();
  await settleLease();
  const runtime = f.returned();
  cleanups.push(() => runtime.dispose());
  render(
    <SempodsProvider runtime={runtime}>
      <AppAccess appName="Shopping" />
    </SempodsProvider>,
  );
  await screen.findByText(
    'The configured context is not readable on this Pod.',
  );
  expect(screen.queryByLabelText('Data context')).toBeNull();
  f.setCatalogue(async () => new Response(null, { status: 503 }));
  await act(async () =>
    screen.getByRole('button', { name: 'Check access' }).click(),
  );
  await screen.findByText('Context catalogue unavailable. Access is unknown.');
  expect(
    screen.queryByText('No readable contexts. Review access on this pod.'),
  ).toBeNull();
});

it('shows readable context names and full identities without selecting one automatically', async () => {
  const f = fixture();
  await f.begin();
  f.runtime.dispose();
  await settleLease();
  const runtime = f.returned();
  cleanups.push(() => runtime.dispose());
  render(
    <SempodsProvider runtime={runtime}>
      <AppAccess appName="Shopping" />
    </SempodsProvider>,
  );
  const option = await screen.findByRole('option', { name: 'work' });
  expect((option as HTMLOptionElement).value).toBe(work);
  expect(
    (screen.getByLabelText('Data context') as HTMLSelectElement).value,
  ).toBe('');
  expect(screen.getByText(pod)).toBeTruthy();
});

it.each(['busy', 'unavailable'] as const)(
  'shows startup %s without a misleading sign-in action',
  async (storage) => {
    const f = fixture(
      storage === 'busy'
        ? {
            locks: {
              request: async (_n, _o, fn) => {
                await fn(null);
              },
            },
          }
        : {
            openStore: async () => {
              throw Error('unavailable');
            },
          },
    );
    cleanups.push(() => f.runtime.dispose());
    render(
      <SempodsProvider runtime={f.runtime}>
        <AppAccess appName="Shopping" />
      </SempodsProvider>,
    );
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Sign in' })).toBeNull();
  },
);

it.each(['select', 'disconnect'] as const)(
  'a login_required callback names its cause on its own connection and clears after %s',
  async (action) => {
    const other = 'https://pod.example/bob';
    const f = fixture();
    const session = await f.login();
    const bob = await session.runtime.connect(other);
    await session.runtime.beginAuthorization(bob.id);
    session.runtime.dispose();
    await settleLease();
    const runtime = f.returned(
      undefined,
      'error=login_required&error_description=Visit+evil.example',
    );
    cleanups.push(() => runtime.dispose());
    render(
      <SempodsProvider runtime={runtime}>
        <AppAccess appName="Shopping" />
      </SempodsProvider>,
    );
    const message =
      'The pod asked you to sign in at its provider first. Sign in there, then try again.';
    expect((await screen.findByRole('alert')).textContent).toBe(message);
    // Shown once, on the failed connection, which never claims access or a draft.
    expect(screen.getAllByText(message)).toHaveLength(1);
    expect(screen.queryByText(/draft/)).toBeNull();
    expect(screen.queryByText(/evil/)).toBeNull();
    expect(
      runtime.getSnapshot().find((c) => c.id === bob.id)?.session,
    ).toMatchObject({ kind: 'ended', problem: 'login-required' });
    fireEvent.click(screen.getByRole('button', { name: 'Choose a pod' }));
    const picker = screen.getByRole('option', {
      name: 'pod.example/bob',
    });
    expect(picker.getAttribute('aria-selected')).toBe('true');
    expect(f.count('/token')).toBe(1);
    if (action === 'select') {
      fireEvent.click(
        screen.getByRole('option', { name: 'pod.example/alice' }),
      );
      await act(async () =>
        screen.getByRole('button', { name: 'Open' }).click(),
      );
    } else
      await act(async () =>
        within(screen.getByText(other, { selector: 'p' }).closest('li')!)
          .getByRole('button', { name: 'Sign out' })
          .click(),
      );
    // Signed out, Bob's Pod stays remembered; the gate closes as it starts.
    await waitFor(() =>
      expect(
        runtime.getSnapshot().find((c) => c.id === bob.id)?.session,
      ).toMatchObject(
        action === 'select'
          ? { kind: 'ended', problem: 'login-required' }
          : { kind: 'signed-out', problem: 'disconnected' },
      ),
    );
    await waitFor(() =>
      expect(document.querySelector('[data-sempods-ui="gate"]')).toBeNull(),
    );
    const prompts = [
      ...document.querySelectorAll<HTMLElement>('[data-sempods-ui="prompt"]'),
    ];
    if (action === 'select') {
      // Bob's ended session is now a dismissible prompt beside Alice.
      expect(prompts.map((p) => p.dataset.reason)).toEqual(['signed-out']);
      expect(prompts[0]!.dataset.severity).toBe('action');
      expect(prompts[0]!.textContent).toContain('pod.example/bob');
      expect(screen.getAllByText(message)).toHaveLength(1);
    } else expect(prompts).toEqual([]);
  },
);

it.each([
  ['en', 'interrupted', 'Sign in to use this pod.'],
  ['de', 'interrupted', 'Melde dich an, um diesen Pod zu nutzen.'],
  ['en', 'expired', 'Sign in to use this pod.'],
] as const)(
  'an abandoned first sign-in asks to sign in without claiming a kept draft (%s, %s)',
  async (language, problem, text) => {
    const f = fixture();
    await f.begin();
    f.runtime.dispose();
    await settleLease();
    // Reopened later than the attempt's ten-minute lifetime.
    if (problem === 'expired')
      vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 600_001);
    const runtime = createBrowserRuntime(f.options);
    cleanups.push(() => runtime.dispose());
    render(
      <SempodsProvider runtime={runtime} language={language}>
        <AppAccess appName="Shopping" />
      </SempodsProvider>,
    );
    expect(await screen.findByText(text)).toBeTruthy();
    expect(runtime.getSnapshot()[0]!.session).toMatchObject({
      kind: 'ended',
      problem,
    });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText(/draft|Entwurf/)).toBeNull();
  },
);

it('keeps the address of the one permitted Pod hidden when signing in again', async () => {
  const f = fixture({ allowedPods: [pod] });
  await f.begin();
  f.runtime.dispose();
  await settleLease();
  const runtime = createBrowserRuntime(f.options);
  cleanups.push(() => runtime.dispose());
  render(
    <SempodsProvider runtime={runtime}>
      <AppAccess appName="Shopping" podAddress="hidden" />
    </SempodsProvider>,
  );
  expect(await screen.findByText('Sign in to use this pod.')).toBeTruthy();
  expect(runtime.getSnapshot()[0]!.session.kind).toBe('ended');
  // Nor does saved-Pod management bring the address back (#438).
  expect(screen.queryByText('Manage saved Pods')).toBeNull();
  expect(document.body.textContent).not.toContain(
    pod.replace(/^https?:\/\//, ''),
  );
});

// #438: a saved record of the one permitted Pod adds no management, which
// would show its address; the main action covers that Pod.
it.each([
  ['signed out', 'disconnect'],
  ['ended without restore', 'rejected'],
] as const)(
  'shows no saved-Pod management with a hidden address (%s)',
  async (_, trigger) => {
    const f = fixture({ allowedPods: [pod] });
    const signed = await f.login();
    if (trigger === 'disconnect') await signed.runtime.disconnect(signed.id);
    signed.runtime.dispose();
    await settleLease();
    // Reopened after the token expired, its refresh is refused: the session
    // cannot be restored.
    if (trigger === 'rejected') {
      vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 86_400_000);
      f.setToken(async () =>
        Response.json({ error: 'invalid_grant' }, { status: 400 }),
      );
    }
    const runtime = createBrowserRuntime(f.options);
    cleanups.push(() => runtime.dispose());
    render(
      <SempodsProvider runtime={runtime}>
        <AppAccess
          appName="Shopping"
          podAddress="hidden"
          podNames={{ [pod]: 'Personal' }}
        />
      </SempodsProvider>,
    );
    const button = await screen.findByRole('button', { name: 'Sign in' });
    const session = runtime.getSnapshot()[0]!.session;
    expect(session.kind).toBe(
      trigger === 'disconnect' ? 'signed-out' : 'ended',
    );
    expect(session).not.toHaveProperty('restorable');
    expect(screen.getByText('Personal')).toBeTruthy();
    expect(screen.queryByText('Manage saved Pods')).toBeNull();
    expect(
      screen.queryByRole('button', { name: 'Remove from this device' }),
    ).toBeNull();
    expect(document.body.textContent).not.toContain(
      pod.replace(/^https?:\/\//, ''),
    );
    await act(async () => button.click());
    await waitFor(() => expect(f.navigate).toHaveBeenCalledTimes(2));
  },
);

it('keeps an address-free sign-out for a session with a hidden address', async () => {
  const f = fixture({ allowedPods: [pod], scopes: { required: ['tasks'] } });
  const logged = await f.login();
  cleanups.push(() => logged.runtime.dispose());
  render(
    <SempodsProvider runtime={logged.runtime}>
      <AppAccess
        appName="Shopping"
        podAddress="hidden"
        podNames={{ [pod]: 'Personal' }}
      />
    </SempodsProvider>,
  );
  // Missing required scopes block: the person may decline to share more.
  await screen.findByRole('button', { name: 'Change sharing …' });
  expect(screen.queryByText('Manage saved Pods')).toBeNull();
  expect(document.body.textContent).not.toContain(
    pod.replace(/^https?:\/\//, ''),
  );
  await act(async () =>
    screen.getByRole('button', { name: 'Sign out' }).click(),
  );
  await waitFor(() =>
    expect(logged.runtime.getSnapshot()[0]!.session.kind).toBe('signed-out'),
  );
});

it.each([false, true])(
  'numbers saved duplicates with a hidden address (named: %s)',
  async (named) => {
    const f = fixture();
    await f.runtime.initialize();
    await f.runtime.beginAuthorization((await f.runtime.connect(pod)).id);
    // An older SDK could save another independent attempt for the same Pod.
    const store = await openSessionStore(
      JSON.stringify(['dynamic', 'https://app.example/oauth/callback']),
      f.factory,
    );
    const value = (await store.list()).records[0]!.value as SessionRecord;
    if (value.kind !== 'authorizing') throw new Error('expected attempt');
    await store.commit('legacy-attempt', null, {
      ...value,
      attempt: {
        ...value.attempt,
        connectionId: 'legacy-attempt',
      },
    });
    store.close();
    f.runtime.dispose();
    await settleLease();
    const runtime = createBrowserRuntime({ ...f.options, allowedPods: [pod] });
    cleanups.push(() => runtime.dispose());
    render(
      <SempodsProvider runtime={runtime}>
        <AppAccess
          appName="Shopping"
          podAddress="hidden"
          {...(named ? { podNames: { [pod]: 'Home' } } : {})}
        />
      </SempodsProvider>,
    );
    fireEvent.click(
      await screen.findByRole('button', { name: 'Choose a pod' }),
    );
    const choices = await screen.findAllByRole('option');
    expect(choices.map((choice) => choice.textContent)).toEqual(
      named ? ['Home · 1', 'Home · 2'] : ['1', '2'],
    );
    expect(screen.queryByText(pod.replace(/^https?:\/\//, ''))).toBeNull();
  },
);

it('preserves cancelled callback feedback and supports custom connection replacement', async () => {
  const f = fixture();
  const { authorization } = await f.begin();
  f.runtime.dispose();
  await settleLease();
  const runtime = createBrowserRuntime({
    ...f.options,
    location: () =>
      'https://app.example/oauth/callback?error=access_denied&state=' +
      authorization.searchParams.get('state'),
  });
  cleanups.push(() => runtime.dispose());
  function Replacement() {
    const state = useAppState();
    return <p>Custom {state.connections.length}</p>;
  }
  render(
    <SempodsProvider runtime={runtime}>
      <AppAccess appName="Shopping" components={{ Connections: Replacement }} />
    </SempodsProvider>,
  );
  const alert = await screen.findByText(
    'No access was granted: the sign-in was cancelled or declined at the Pod. Sign in again to choose what to share.',
  );
  expect(screen.getByText('Custom 1')).toBeTruthy();
  // jsdom's cascade skips rules inside `@layer` blocks. Every SDK rule sits in
  // the one `sempods` layer, so the same rules unlayered keep their cascade.
  const unlayered = document.createElement('style');
  unlayered.textContent = [
    ...document.head.querySelectorAll<HTMLStyleElement>(
      'style[data-precedence="sempods"]',
    ),
  ]
    .flatMap((sheet) => [...(sheet.sheet?.cssRules ?? [])])
    .flatMap((rule) =>
      'cssRules' in rule ? [...(rule as CSSGroupingRule).cssRules] : [],
    )
    .map((rule) => rule.cssText)
    .join('\n');
  document.head.append(unlayered);
  cleanups.push(() => unlayered.remove());
  // Centred access text gets a full outline, not a lone start border.
  const style = getComputedStyle(alert);
  expect(style.borderTopStyle).toBe('solid');
  expect(style.borderBottomStyle).toBe('solid');
  expect(style.borderLeftWidth).toBe('1px');
  expect(style.borderRightWidth).toBe('1px');
});

it.each([
  { restricted: false, manage: false },
  { restricted: false, manage: true },
  { restricted: true, manage: false },
  { restricted: true, manage: true },
])(
  'single mode hides another preset Pod (restricted=$restricted, management=$manage)',
  async ({ restricted, manage }) => {
    const other = 'https://pod.example/bob';
    const f = fixture({
      preset: { podUrl: other },
      ...(restricted ? { allowedPods: [pod, other] } : {}),
    });
    const session = await f.login();
    cleanups.push(() => session.runtime.dispose());
    if (!manage) {
      f.setCatalogue(async () => new Response(null, { status: 503 }));
      await expect(session.runtime.loadContexts(session.id)).rejects.toThrow();
    }
    const ui = (mode: 'single' | 'multiple') => (
      <SempodsProvider runtime={session.runtime}>
        <AppAccess appName="Shopping" mode={mode} open={manage} />
      </SempodsProvider>
    );
    const mounted = render(ui('single'));
    if (manage)
      expect(await podActionNames()).toEqual([
        'Change sharing …',
        'Remove from this device',
      ]);
    else {
      await screen.findByRole('button', { name: 'Check access' });
      expect(
        screen.getByRole('button', { name: 'Change sharing …' }),
      ).toBeTruthy();
    }
    expect(screen.queryByRole('button', { name: 'Sign in' })).toBeNull();
    expect(screen.queryByLabelText('Pod address')).toBeNull();
    expect(
      screen.queryByRole('button', { name: 'Connect another Pod' }),
    ).toBeNull();
    mounted.rerender(ui('multiple'));
    // Management connects the preset Pod as another one, in its own step.
    expect(
      await screen.findByRole('button', {
        name: manage ? 'Connect another Pod' : 'Sign in',
      }),
    ).toBeTruthy();
    if (manage) {
      mounted.rerender(ui('single'));
      const remove = await podAction('Remove from this device');
      await act(async () => remove.click());
      // Without a connection, single mode still permits the configured first sign-in.
      expect(
        await screen.findByRole('button', { name: 'Sign in' }),
      ).toBeTruthy();
    }
  },
);

it.each([false, true])(
  'single-mode sign-in only offers existing Pods until sign-out (restricted: %s)',
  async (restricted) => {
    const other = 'https://pod.example/bob';
    const f = fixture({
      scopes: { required: ['tasks'] },
      ...(restricted ? { allowedPods: [pod, other] } : {}),
    });
    const logged = await f.login();
    cleanups.push(() => logged.runtime.dispose());
    const ui = (mode: 'single' | 'multiple') => (
      <SempodsProvider runtime={logged.runtime}>
        <AppAccess appName="Shopping" mode={mode} />
      </SempodsProvider>
    );
    const view = render(ui('single'));
    await screen.findByRole('button', { name: 'Change sharing …' });
    const input = screen.getByRole<HTMLInputElement>('combobox', {
      name: 'Pod address',
    });
    expect(input.readOnly).toBe(true);
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(
      screen.getAllByRole('option').map((option) => option.textContent),
    ).toEqual(['pod.example/alice']);
    expect(logged.runtime.getSnapshot()).toHaveLength(1);
    view.rerender(ui('multiple'));
    if (restricted)
      expect(
        screen.getAllByRole('option').map((option) => option.textContent),
      ).toContain('pod.example/bob');
    else expect(input.readOnly).toBe(false);
    view.rerender(ui('single'));
    await act(async () => {
      await logged.runtime.disconnect(logged.id);
    });
    await screen.findByRole('button', { name: 'Sign in' });
    const signedOutInput = screen.getByRole<HTMLInputElement>('combobox', {
      name: 'Pod address',
    });
    if (restricted) {
      fireEvent.keyDown(signedOutInput, { key: 'ArrowDown' });
      expect(
        screen.getAllByRole('option').map((option) => option.textContent),
      ).toContain('pod.example/bob');
    } else expect(signedOutInput.readOnly).toBe(false);
  },
);

function Started() {
  const { startup } = useAppState();
  return <output data-testid="startup">{startup ? 'started' : ''}</output>;
}
function Validating({ mode }: { readonly mode: 'on-demand' | 'required' }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button onClick={() => setOpen(!open)}>Manage</button>
      <AppAccess appName="Shopping" open={open} />
      <Started />
      {mode === 'required' && (
        <TargetScreen>
          <p>Context screen</p>
        </TargetScreen>
      )}
    </>
  );
}
/** A pending restore shows no access surface: no sign-in screen, no prompt. */
function expectNoSurface() {
  expect(screen.queryByRole('region', { name: 'Pods & sharing' })).toBeNull();
  expect(document.querySelector('[data-sempods-ui="gate"]')).toBeNull();
  expect(document.querySelector('[data-sempods-ui="prompt"]')).toBeNull();
}
/**
 * The startup screen covers the first catalogue load (#304): the app's name,
 * no controls, and no access surface beside it.
 */
function expectStartupOnly() {
  const layer = document.querySelector<HTMLElement>('[data-sempods-startup]');
  expect(layer).not.toBeNull();
  expect(within(layer!).getByRole('heading').textContent).toBe('Shopping');
  expect(within(layer!).queryAllByRole('button')).toHaveLength(0);
  expect(screen.queryByRole('region', { name: 'Pods & sharing' })).toBeNull();
  expect(document.querySelector('[data-sempods-ui="gate"]')).toBeNull();
}
/** While a connection validates, the surface shows its heading and loading status only. */
function expectLoadingOnly() {
  const region = screen.getByRole('region', { name: 'Pods & sharing' });
  expect(within(region).getByRole('status').textContent).toBe('Loading…');
  expect(within(region).queryByText('Full addresses')).toBeNull();
  expect(within(region).queryAllByRole('button')).toHaveLength(0);
  expect(within(region).queryAllByRole('combobox')).toHaveLength(0);
}

it.each(['on-demand', 'required'] as const)(
  'shows no access surface while a saved connection restores (%s)',
  async (mode) => {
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
    render(
      <SempodsProvider runtime={runtime} contextSelection={mode}>
        <Validating mode={mode} />
      </SempodsProvider>,
    );
    await screen.findByText('started');
    expect(runtime.getSnapshot()[0]?.session.kind).toBe('restoring');
    expectNoSurface();
    // Explicit management still shows the connection and its actions.
    fireEvent.click(screen.getByRole('button', { name: 'Manage' }));
    expect(await podActionNames()).toEqual(['Remove from this device']);
    fireEvent.click(screen.getByRole('button', { name: 'Manage' }));
    expectNoSurface();
    await act(async () => discovery.resolve());
    if (mode === 'on-demand')
      await waitFor(() =>
        expect(
          screen.queryByRole('region', { name: 'Pods & sharing' }),
        ).toBeNull(),
      );
    // A Context still awaiting a choice is a decision: the chooser appears.
    else await screen.findByRole('combobox', { name: 'Data context' });
    expect(screen.queryByText('Loading…')).toBeNull();
  },
);

it('shows only the loading status between the callback and a readable Pod reader', async () => {
  const f = fixture({ allowedPods: [pod], preferences: null });
  await f.begin();
  f.runtime.dispose();
  await settleLease();
  const runtime = f.returned();
  cleanups.push(() => runtime.dispose());
  // A signed-in reader that becomes readable only after a delay.
  let readable = false;
  const listeners = new Set<() => void>();
  const readers = new WeakMap<BoundPod, BoundPod>();
  const held = new WeakMap<object, ReturnType<BoundPod['getSnapshot']>>();
  const bindPod = runtime.bindPod;
  vi.spyOn(runtime, 'bindPod').mockImplementation((id) => {
    const inner = bindPod(id);
    let reader = readers.get(inner);
    if (!reader) {
      reader = {
        ...inner,
        getSnapshot() {
          const snapshot = inner.getSnapshot();
          if (readable) return snapshot;
          let pending = held.get(snapshot);
          if (!pending) {
            pending = Object.freeze({ ...snapshot, read: false });
            held.set(snapshot, pending);
          }
          return pending;
        },
        subscribe(listener) {
          listeners.add(listener);
          const stop = inner.subscribe(listener);
          return () => {
            listeners.delete(listener);
            stop();
          };
        },
      };
      readers.set(inner, reader);
    }
    return reader;
  });
  render(
    <SempodsProvider runtime={runtime} contextSelection="on-demand">
      <Validating mode="on-demand" />
    </SempodsProvider>,
  );
  await screen.findByText('started');
  expect(runtime.getSnapshot()[0]?.session.kind).toBe('active');
  expectLoadingOnly();
  act(() => {
    readable = true;
    listeners.forEach((listener) => listener());
  });
  expect(screen.queryByRole('region', { name: 'Pods & sharing' })).toBeNull();
});

/** Every state the access surface passes through, recorded from its first render. */
function traceAccess() {
  const states: string[] = [];
  const observer = new MutationObserver(() => {
    const section = document.querySelector('[data-sempods-access]');
    if (!section) return;
    const state = section.hasAttribute('hidden')
      ? 'hidden'
      : section.textContent?.includes('Full addresses')
        ? 'connection'
        : section.querySelector('[role="status"]')?.textContent === 'Loading…'
          ? 'loading'
          : 'other';
    if (states.at(-1) !== state) states.push(state);
  });
  observer.observe(document.body, {
    subtree: true,
    childList: true,
    attributes: true,
    characterData: true,
  });
  cleanups.push(() => observer.disconnect());
  return states;
}

it.each([
  ['required', 'callback'],
  ['required', 'restore'],
  ['on-demand', 'callback'],
  ['on-demand', 'restore'],
] as const)(
  'shows the startup screen while the first demanded catalogue loads (%s, %s)',
  async (mode, phase) => {
    const f = fixture({ preset: { podUrl: pod, contextIri: work } });
    let runtime: BrowserRuntime;
    if (phase === 'callback') {
      await f.begin();
      f.runtime.dispose();
      await settleLease();
      runtime = f.returned();
    } else {
      const signed = await f.login();
      signed.runtime.dispose();
      await settleLease();
      runtime = createBrowserRuntime(f.options);
    }
    cleanups.push(() => runtime.dispose());
    const answer = deferred<void>();
    f.setCatalogue(async () => {
      await answer.promise;
      return catalogue();
    });
    const states = traceAccess();
    render(
      <StrictMode>
        <SempodsProvider runtime={runtime} contextSelection={mode}>
          <AppAccess appName="Shopping" />
          <Started />
          <TargetScreen>
            <p>Context screen</p>
          </TargetScreen>
        </SempodsProvider>
      </StrictMode>,
    );
    await screen.findByText('started');
    await waitFor(() =>
      expect(runtime.getSnapshot()[0]?.catalogue.kind).toBe('loading'),
    );
    expect(runtime.getSnapshot()[0]?.session.kind).toBe('active');
    expectStartupOnly();
    await act(async () => answer.resolve());
    await screen.findByText('Context screen');
    expect(screen.queryByRole('region', { name: 'Pods & sharing' })).toBeNull();
    expect(document.querySelector('[data-sempods-startup]')).toBeNull();
    // The preset Context settles the target: nothing for the person to decide.
    // The access surface never shows, not even a loading card.
    expect(states).toEqual(['hidden']);
  },
);

it.each(['required', 'on-demand'] as const)(
  'ends the startup screen at the chooser or the failure view (%s)',
  async (mode) => {
    for (const outcome of ['choice', 'failure'] as const) {
      const f = fixture({ preferences: null });
      await f.begin();
      f.runtime.dispose();
      await settleLease();
      const runtime = f.returned();
      const answer = deferred<void>();
      f.setCatalogue(async () => {
        await answer.promise;
        return outcome === 'choice'
          ? catalogue()
          : new Response(null, { status: 503 });
      });
      const states = traceAccess();
      const view = render(
        <StrictMode>
          <SempodsProvider runtime={runtime} contextSelection={mode}>
            <AppAccess appName="Shopping" />
            <Started />
            <TargetScreen>
              <p>Context screen</p>
            </TargetScreen>
          </SempodsProvider>
        </StrictMode>,
      );
      await screen.findByText('started');
      await waitFor(() =>
        expect(runtime.getSnapshot()[0]?.catalogue.kind).toBe('loading'),
      );
      expectStartupOnly();
      await act(async () => answer.resolve());
      if (outcome === 'choice')
        await screen.findByRole('combobox', { name: 'Data context' });
      else
        await screen.findByText(
          'Context catalogue unavailable. Access is unknown.',
        );
      expect(states, outcome).toEqual(['hidden', 'connection']);
      expect(document.querySelector('[data-sempods-startup]')).toBeNull();
      // A reload the person starts keeps the connection view and its focus.
      const check = screen.getByRole('button', { name: 'Check access' });
      check.focus();
      const again = deferred<void>();
      f.setCatalogue(async () => {
        await again.promise;
        return catalogue();
      });
      fireEvent.click(check);
      await waitFor(() =>
        expect(runtime.getSnapshot()[0]?.catalogue.kind).toBe('loading'),
      );
      expect(screen.getByRole('button', { name: 'Check access' })).toBe(check);
      // The reload disables the button. After the next rendering update the
      // focus fixup has moved its focus to the body, as WebKit does (#332).
      await new Promise((resolve) => requestAnimationFrame(resolve));
      await act(async () => again.resolve());
      await screen.findByRole('combobox', { name: 'Data context' });
      expect(screen.getByRole('button', { name: 'Check access' })).toBe(check);
      await waitFor(() => expect(document.activeElement).toBe(check));
      expect(states, outcome).toEqual(['hidden', 'connection']);
      view.unmount();
      runtime.dispose();
      await settleLease();
    }
  },
);

it('loads the first catalogue again after the host replaces the runtime', async () => {
  const f = fixture({ preset: { podUrl: pod, contextIri: work } });
  const signed = await f.login();
  signed.runtime.dispose();
  await settleLease();
  const first = createBrowserRuntime(f.options);
  const ui = (runtime: BrowserRuntime) => (
    <SempodsProvider runtime={runtime}>
      <AppAccess appName="Shopping" />
      <TargetScreen>
        <p>Context screen</p>
      </TargetScreen>
    </SempodsProvider>
  );
  const view = render(ui(first));
  await screen.findByText('Context screen');
  first.dispose();
  await settleLease();
  const answer = deferred<void>();
  f.setCatalogue(async () => {
    await answer.promise;
    return catalogue();
  });
  const second = createBrowserRuntime(f.options);
  cleanups.push(() => second.dispose());
  const states = traceAccess();
  view.rerender(ui(second));
  await waitFor(() =>
    expect(second.getSnapshot()[0]?.catalogue.kind).toBe('loading'),
  );
  // The same connection ID restored by another runtime has not settled here.
  expect(second.getSnapshot()[0]?.id).toBe(signed.id);
  expect(second.getSnapshot()[0]?.session.kind).toBe('active');
  // A new runtime starts the app again: its startup screen covers the load.
  expectStartupOnly();
  await act(async () => answer.resolve());
  await screen.findByText('Context screen');
  expect(states).not.toContain('connection');
  expect(states).not.toContain('loading');
});

/** Restarts [f]'s saved sessions with Pod discovery held (for [held] URLs) until the gate settles. */
async function restoring(
  f: ReturnType<typeof fixture>,
  runtime: BrowserRuntime,
  held: (url: string) => boolean = () => true,
) {
  runtime.dispose();
  await settleLease();
  const discovery = deferred<void>();
  const next = createBrowserRuntime({
    ...f.options,
    fetch: async (url, init) => {
      if (url.endsWith('/.well-known/oauth-protected-resource') && held(url))
        await discovery.promise;
      return f.fetch(url, init);
    },
  });
  cleanups.push(() => next.dispose());
  return { runtime: next, discovery };
}

/** Signs in to [pod] and then to [other]; both sessions are saved, [other] is active. */
async function bothSignedIn(f: ReturnType<typeof fixture>, other: string) {
  const signed = await f.login();
  const second = await signed.runtime.connect(other);
  await signed.runtime.beginAuthorization(second.id);
  signed.runtime.dispose();
  await settleLease();
  f.setToken(async () =>
    Response.json({
      access_token: jwt({ iss: other }),
      token_type: 'Bearer',
      refresh_token: 'other',
    }),
  );
  const runtime = f.returned();
  expect(await runtime.initialize()).toMatchObject({
    interaction: 'completed',
  });
  return { runtime, first: signed.id, second: second.id };
}

it('keeps switching Pods usable in management while a saved connection restores', async () => {
  const other = 'https://pod.example/bob';
  const f = fixture({ allowedPods: [pod, other], preferences: null });
  const both = await bothSignedIn(f, other);
  both.runtime.dispose();
  await settleLease();
  // Each Pod's restore waits for its own gate.
  const gates = new Map([pod, other].map((url) => [url, deferred<void>()]));
  const runtime = createBrowserRuntime({
    ...f.options,
    fetch: async (url, init) => {
      if (url.endsWith('/.well-known/oauth-protected-resource'))
        await gates.get(url.split('/.well-known')[0]!)!.promise;
      return f.fetch(url, init);
    },
  });
  cleanups.push(() => runtime.dispose());
  let activeId: string | null = null;
  function Active() {
    activeId = useAppState().activeId;
    return null;
  }
  render(
    <SempodsProvider runtime={runtime} contextSelection="on-demand">
      <Active />
      <Validating mode="on-demand" />
    </SempodsProvider>,
  );
  await screen.findByText('started');
  // A restore that never settles shows no sign-in screen; management reaches the rest.
  expectNoSurface();
  fireEvent.click(screen.getByRole('button', { name: 'Manage' }));
  const region = screen.getByRole('region', { name: 'Pods & sharing' });
  // Both Pods are rows; the active Pod's restore keeps hanging, the other
  // one restores.
  const target = runtime.getSnapshot().find((entry) => entry.id !== activeId)!;
  const name = target.podUrl.replace('https://', '');
  expect(within(region).getByRole('group', { name })).toBeTruthy();
  await act(async () => gates.get(target.podUrl)!.resolve());
  await waitFor(() =>
    expect(
      runtime.getSnapshot().find((entry) => entry.id === target.id)?.session
        .kind,
    ).toBe('active'),
  );
  const use = (await podAction('Use this Pod', name)) as HTMLButtonElement;
  expect(use.disabled).toBe(false);
  await act(async () => use.click());
  expect(activeId).toBe(target.id);
  await waitFor(() =>
    expect(
      within(within(region).getByRole('group', { name })).getByText('Selected'),
    ).toBeTruthy(),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Manage' }));
  expectNoSurface();
});

it('keeps switching Pods and the restoring Pod’s sign-out available to a custom layout while one saved Pod restores (#253)', async () => {
  const other = 'https://pod.example/bob';
  const f = fixture({ allowedPods: [pod, other], preferences: null });
  const both = await bothSignedIn(f, other);
  // Only [pod]'s restore hangs; [other] restores.
  const { runtime, discovery } = await restoring(f, both.runtime, (url) =>
    url.startsWith(pod),
  );
  let app!: ReturnType<typeof useApp>;
  let state!: ReturnType<typeof useAppState>;
  function Custom() {
    app = useApp();
    state = useAppState();
    return null;
  }
  render(
    <SempodsProvider runtime={runtime} contextSelection="on-demand">
      <Custom />
      <Started />
    </SempodsProvider>,
  );
  await screen.findByText('started');
  const kind = (id: string) =>
    runtime.getSnapshot().find((entry) => entry.id === id)?.session.kind;
  await waitFor(() => expect(kind(both.second)).toBe('active'));
  expect(kind(both.first)).toBe('restoring');
  // Startup may make either Pod active. From the usable one, choosing the
  // restoring Pod runs through the guard; access is then pending. Choosing the
  // usable Pod again runs although the other one still restores.
  expect(await act(() => app.selectConnection(both.second))).toBe(true);
  expect(state.activeId).toBe(both.second);
  expect(await act(() => app.selectConnection(both.first))).toBe(true);
  expect(state.activeId).toBe(both.first);
  expect(state.access.pending).toBe(true);
  expect(state.changing).toBe(false);
  expect(await act(() => app.selectConnection(both.second))).toBe(true);
  // Nothing a custom layout disables its controls on is set by the other
  // Pod's restoration, and it raises no prompt.
  expect(state.activeId).toBe(both.second);
  expect(state.startup?.storage).toBe('durable');
  expect(state.changing).toBe(false);
  expect(state.confirmingLeave).toBe(false);
  expect(state.access.pending).toBe(false);
  expect(state.access.blocking).toBeNull();
  expect(state.access.prompts).toEqual([]);
  expectNoSurface();
  // The restoring Pod's own sign-out runs as well and wins over its pending
  // restoration; the usable Pod stays active.
  expect(await act(() => app.disconnect(both.first))).toBe(true);
  const signedOut = kind(both.first);
  expect(signedOut).not.toBe('restoring');
  expect(state.activeId).toBe(both.second);
  // The late discovery answer publishes nothing.
  await act(async () => discovery.resolve());
  await settleLease();
  expect(kind(both.first)).toBe(signedOut);
  expect(state.activeId).toBe(both.second);
  expect(kind(both.second)).toBe('active');
});

it('keeps signing in to the preset Pod and its failures in management while another saved Pod restores', async () => {
  const other = 'https://pod.example/bob';
  const f = fixture({ preset: { podUrl: other }, preferences: null });
  const signed = await f.login();
  // Only the saved Pod's restore hangs; signing in to the preset Pod proceeds.
  const { runtime } = await restoring(f, signed.runtime, (url) =>
    url.startsWith(pod),
  );
  function SelectSaved() {
    const app = useApp();
    return (
      <button onClick={() => void app.selectConnection(signed.id)}>
        Select saved
      </button>
    );
  }
  render(
    <SempodsProvider runtime={runtime} contextSelection="on-demand">
      <SelectSaved />
      <Validating mode="on-demand" />
    </SempodsProvider>,
  );
  await screen.findByText('started');
  // Startup prefers the preset Pod; the saved connection is active only on request.
  await act(async () =>
    screen.getByRole('button', { name: 'Select saved' }).click(),
  );
  expect(runtime.getSnapshot()[0]?.session.kind).toBe('restoring');
  expectNoSurface();
  fireEvent.click(screen.getByRole('button', { name: 'Manage' }));
  const region = screen.getByRole('region', { name: 'Pods & sharing' });
  // Management offers the preset Pod (unrestricted) through the chooser of
  // its Connect another Pod step.
  fireEvent.click(
    within(region).getByRole('button', { name: 'Connect another Pod' }),
  );
  const input = within(region).getByRole('combobox', { name: 'Pod address' });
  fireEvent.change(input, { target: { value: other } });
  f.fetch.mockRejectedValueOnce(new Error('offline'));
  await act(async () => fireEvent.submit(input.closest('form')!));
  expect(await within(region).findByRole('alert')).toBeTruthy();
  expect(runtime.getSnapshot()[0]?.session.kind).toBe('restoring');
});

it('shows no custom Connections while a saved connection restores', async () => {
  const f = fixture({ allowedPods: [pod], preferences: null });
  const signed = await f.login();
  const { runtime, discovery } = await restoring(f, signed.runtime);
  function Replacement() {
    return <p>Custom connections</p>;
  }
  render(
    <SempodsProvider runtime={runtime} contextSelection="on-demand">
      <AppAccess appName="Shopping" components={{ Connections: Replacement }} />
      <Started />
    </SempodsProvider>,
  );
  await screen.findByText('started');
  expectNoSurface();
  expect(screen.queryByText('Custom connections')).toBeNull();
  await act(async () => discovery.resolve());
  await waitFor(() =>
    expect(runtime.getSnapshot()[0]?.session.kind).toBe('active'),
  );
  expectNoSurface();
  expect(screen.queryByText('Custom connections')).toBeNull();
});

it.each(['missing scopes', 'ended session'] as const)(
  'shows the %s recovery view as soon as startup completes',
  async (kind) => {
    const f = fixture({
      allowedPods: [pod],
      preferences: null,
      scopes: { required: ['tasks'] },
    });
    await f.begin();
    f.runtime.dispose();
    await settleLease();
    let runtime: BrowserRuntime;
    // The fixture's default token grants no scopes, so `tasks` stays missing.
    if (kind === 'missing scopes') runtime = f.returned();
    else {
      f.setToken(async () =>
        Response.json({
          access_token: jwt({ scope: 'tasks' }),
          token_type: 'Bearer',
          refresh_token: 'refresh-private',
        }),
      );
      const callback = f.returned();
      await callback.initialize();
      callback.dispose();
      await settleLease();
      // Restoring the saved session cannot reach the Pod, which ends it as restorable.
      runtime = createBrowserRuntime({
        ...f.options,
        fetch: async (url, init) => {
          if (url.endsWith('/.well-known/oauth-protected-resource'))
            throw new Error('offline');
          return f.fetch(url, init);
        },
      });
    }
    cleanups.push(() => runtime.dispose());
    render(
      <SempodsProvider runtime={runtime} contextSelection="on-demand">
        <Validating mode="on-demand" />
      </SempodsProvider>,
    );
    await screen.findByText('started');
    if (kind === 'missing scopes') {
      // Rendered in the same commit as the completed startup.
      expect(
        screen.getByText('Review required feature access: tasks.'),
      ).toBeTruthy();
      expect(
        screen.getByRole('button', { name: 'Change sharing …' }),
      ).toBeTruthy();
    } else {
      await waitFor(() =>
        expect(runtime.getSnapshot()[0]?.session.kind).toBe('ended'),
      );
      // An unreachable Pod keeps the saved session: retry, not a new sign-in.
      expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Sign in' })).toBeNull();
    }
    expect(screen.queryByText('Loading…')).toBeNull();
  },
);

it.each(['en', 'de'] as const)(
  'manages the connected Pod in its row, with a choice and every Context’s access, and connects another Pod in a step (%s)',
  async (language) => {
    const de = language === 'de';
    const f = fixture();
    const logged = await f.login();
    cleanups.push(() => logged.runtime.dispose());
    render(
      <SempodsProvider runtime={logged.runtime} language={language}>
        <AppAccess appName="Shopping" open />
      </SempodsProvider>,
    );
    const region = await screen.findByRole('region', {
      name: de ? 'Pods & Freigaben' : 'Pods & sharing',
    });
    // The Context flow's choice, and below it what the app may do in each
    // readable Context, chosen or not. No technical addresses.
    const select = (await within(region).findByRole('combobox', {
      name: de ? 'Datenkontext' : 'Data context',
    })) as HTMLSelectElement;
    expect(
      within(select)
        .getAllByRole('option')
        .slice(1)
        .map((option) => option.textContent),
    ).toEqual(['work', 'personal']);
    const listed = () =>
      within(
        within(region).getByRole('list', {
          name: de ? 'Für diese App verfügbar' : 'Available to this app',
        }),
      )
        .getAllByRole('listitem')
        .map((item) => item.textContent);
    const access = de
      ? ['workKann bearbeiten', 'personalNur lesen']
      : ['workCan edit', 'personalRead only'];
    expect(listed()).toEqual(access);
    expect(
      within(region).queryByText(
        de ? 'Vollständige Adressen' : 'Full addresses',
      ),
    ).toBeNull();
    // The Pod's row names it and marks it as the selected one; its actions
    // are behind its own button.
    const row = within(region).getByRole('group', {
      name: 'pod.example/alice',
    });
    expect(within(row).getByText(de ? 'Ausgewählt' : 'Selected')).toBeTruthy();
    expect(row.contains(select)).toBe(true);
    expect(await podActionNames()).toEqual(
      de
        ? ['Freigaben ändern …', 'Von diesem Gerät entfernen']
        : ['Change sharing …', 'Remove from this device'],
    );
    const another = within(region).getByRole('button', {
      name: de ? 'Weiteren Pod verbinden' : 'Connect another Pod',
    });
    // Another Pod is an action of the whole list, after it.
    expect(row.contains(another)).toBe(false);
    expect(
      row.compareDocumentPosition(another) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    // It opens a step of its own with the sign-in's chooser; back returns
    // to the list and to the action.
    fireEvent.click(another);
    const step = within(region).getByRole('heading', {
      name: de ? 'Weiteren Pod verbinden' : 'Connect another Pod',
    });
    expect(document.activeElement).toBe(step);
    expect(
      within(region).getByRole('combobox', {
        name: de ? 'Pod-Adresse' : 'Pod address',
      }),
    ).toBeTruthy();
    expect(
      within(region).queryByRole('group', { name: 'pod.example/alice' }),
    ).toBeNull();
    fireEvent.click(
      within(region).getByRole('button', { name: de ? 'Zurück' : 'Back' }),
    );
    expect(document.activeElement?.textContent).toBe(
      de ? 'Weiteren Pod verbinden' : 'Connect another Pod',
    );
    const again = (await within(region).findByRole('combobox', {
      name: de ? 'Datenkontext' : 'Data context',
    })) as HTMLSelectElement;
    await act(async () => {
      fireEvent.change(again, { target: { value: work } });
    });
    await waitFor(() => expect(again.value).toBe(work));
    expect(listed()).toEqual(access);
    // Only the first catalogue, and no request for any Context but the
    // selected one's label.
    expect(f.count('/_system/contexts')).toBe(1);
    expect(
      f.fetch.mock.calls
        .map(([url]) => url)
        .filter((url) => url.includes('/_system/contexts/'))
        .every((url) => url.startsWith(work)),
    ).toBe(true);
  },
);

it('keeps sign-in to a new Pod first and open without a connection, and omits it for one Pod', async () => {
  const f = fixture();
  cleanups.push(() => f.runtime.dispose());
  const view = render(
    <SempodsProvider runtime={f.runtime}>
      <AppAccess appName="Shopping" open />
    </SempodsProvider>,
  );
  const input = await screen.findByLabelText('Pod address');
  expect(input.closest('details')).toBeNull();
  expect(screen.queryByText('Connect another Pod')).toBeNull();
  view.unmount();
  const logged = await f.login();
  cleanups.push(() => logged.runtime.dispose());
  render(
    <SempodsProvider runtime={logged.runtime}>
      <AppAccess appName="Shopping" mode="single" open />
    </SempodsProvider>,
  );
  expect(await podActionNames()).toEqual([
    'Change sharing …',
    'Remove from this device',
  ]);
  expect(screen.queryByText('Connect another Pod')).toBeNull();
  expect(screen.queryByLabelText('Pod address')).toBeNull();
});

it.each(['empty', 'loading'] as const)(
  'says so when management finds %s Context access',
  async (mode) => {
    const f = fixture({ preferences: null });
    cleanups.push(() => f.runtime.dispose());
    const { authorization } = await f.begin();
    f.runtime.dispose();
    await settleLease();
    const returned = f.returned(authorization);
    cleanups.push(() => returned.dispose());
    if (mode === 'empty') f.setCatalogue(async () => catalogue([], []));
    else f.setCatalogue(() => new Promise<Response>(() => {}));
    render(
      <SempodsProvider runtime={returned} contextSelection="on-demand">
        <AppAccess appName="Shopping" open />
      </SempodsProvider>,
    );
    if (mode === 'empty')
      expect(
        await screen.findByText(
          'No readable contexts. Review access on this pod.',
        ),
      ).toBeTruthy();
    else
      expect(
        await screen.findByText(
          'Loading context catalogue… Access is unknown.',
        ),
      ).toBeTruthy();
    expect(
      screen.queryByRole('region', { name: 'Available to this app' }),
    ).toBeNull();
  },
);

it('shows a display-only description under the app name, not in management', async () => {
  const f = fixture({ allowedPods: [pod] });
  cleanups.push(() => f.runtime.dispose());
  const view = render(
    <SempodsProvider runtime={f.runtime}>
      <AppAccess appName="Shopping" description="Shopping made easy" />
    </SempodsProvider>,
  );
  await screen.findByRole('button', { name: 'Sign in' });
  const heading = screen.getByRole('heading', { name: 'Shopping', level: 1 });
  expect(heading.nextElementSibling?.textContent).toBe('Shopping made easy');
  view.rerender(
    <SempodsProvider runtime={f.runtime}>
      <AppAccess
        appName="Shopping"
        description="Shopping made easy"
        open
        onClose={() => {}}
      />
    </SempodsProvider>,
  );
  const dialog = document.querySelector<HTMLElement>(
    '[data-sempods-ui="management"]',
  )!;
  expect(
    within(dialog).getByRole('heading', { name: 'Pods & sharing', level: 2 }),
  ).toBeTruthy();
  expect(within(dialog).queryByText('Shopping made easy')).toBeNull();
  expect(f.fetch).not.toHaveBeenCalled();
});

it('asks to leave in a native modal dialog that a close request cancels', async () => {
  const f = fixture();
  const logged = await f.login();
  cleanups.push(() => logged.runtime.dispose());
  function Share() {
    const app = useApp();
    const { activeId } = useAppState();
    return <button onClick={() => void app.authorize(activeId!)}>Share</button>;
  }
  render(
    <SempodsProvider runtime={logged.runtime}>
      <Host />
      <Share />
    </SempodsProvider>,
  );
  const draft = await screen.findByLabelText('Draft');
  fireEvent.change(draft, { target: { value: 'Keep this' } });
  const share = screen.getByRole('button', { name: 'Share' });
  share.focus();
  for (const close of ['escape', 'cancel'] as const) {
    fireEvent.click(share);
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog.tagName).toBe('DIALOG');
    expect(dialog.hasAttribute('open')).toBe(true);
    expect(document.activeElement).toBe(
      screen.getByRole('button', { name: 'Keep editing' }),
    );
    if (close === 'escape') fireEvent.keyDown(dialog, { key: 'Escape' });
    else fireEvent(dialog, new Event('cancel', { cancelable: true }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(document.activeElement).toBe(share);
    expect((draft as HTMLInputElement).value).toBe('Keep this');
  }
  expect(logged.runtime.getSnapshot()[0]?.session.kind).toBe('active');
});

it.each(['app', 'management'] as const)(
  'shows no signed-out state while the page leaves for a re-authorization (%s)',
  async (from) => {
    const f = fixture();
    const logged = await f.login();
    cleanups.push(() => logged.runtime.dispose());
    function Share() {
      const app = useApp();
      const { activeId } = useAppState();
      return (
        <button onClick={() => void app.authorize(activeId!)}>Share</button>
      );
    }
    render(
      <SempodsProvider runtime={logged.runtime}>
        <Host />
        <Share />
      </SempodsProvider>,
    );
    await screen.findByLabelText('Draft');
    const signIns: number[] = [];
    logged.runtime.subscribe(() =>
      queueMicrotask(() =>
        signIns.push(
          screen.queryAllByRole('button', { name: 'Sign in' }).length,
        ),
      ),
    );
    const navigations = f.navigate.mock.calls.length;
    if (from === 'management') {
      fireEvent.click(screen.getByRole('button', { name: 'Manage' }));
      fireEvent.click(await podAction('Change sharing …'));
    } else fireEvent.click(screen.getByRole('button', { name: 'Share' }));
    await waitFor(() =>
      expect(f.navigate).toHaveBeenCalledTimes(navigations + 1),
    );
    // Management changes sharing; the app's own `authorize(id)` signs in.
    expect(
      new URL(f.navigate.mock.calls.at(-1)![0]).searchParams.get('prompt'),
    ).toBe(from === 'management' ? 'consent' : null);
    await act(async () => {});
    expect(logged.runtime.getSnapshot()[0]?.session.kind).toBe('leaving');
    expect(signIns.every((count) => count === 0)).toBe(true);
    expect(screen.queryByRole('button', { name: 'Sign in' })).toBeNull();
    // The content stays as it was, but takes no input.
    expect(screen.getByRole('heading', { name: 'My tasks' })).toBeTruthy();
    expect(screen.getByLabelText('Draft').closest('[inert]')).toBeTruthy();
    if (from === 'management')
      expect(
        within(
          screen.getByRole('region', { name: 'Pods & sharing' }),
        ).getByRole('status').textContent,
      ).toBe('Opening your Pod’s sign-in…');
    else
      expect(
        screen.queryByRole('region', { name: 'Pods & sharing' }),
      ).toBeNull();
  },
);

it.each(['en', 'de'] as const)(
  "keeps a custom layout's access notice quiet while the page leaves for a re-authorization (%s)",
  async (language) => {
    const f = fixture();
    const logged = await f.login();
    cleanups.push(() => logged.runtime.dispose());
    function Share() {
      const app = useApp();
      const { activeId } = useAppState();
      return (
        <button onClick={() => void app.authorize(activeId!)}>Share</button>
      );
    }
    render(
      <SempodsProvider runtime={logged.runtime} language={language}>
        <AccessNotice />
        <Share />
      </SempodsProvider>,
    );
    await waitFor(() =>
      expect(logged.runtime.getSnapshot()[0]?.session.kind).toBe('active'),
    );
    const navigations = f.navigate.mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: 'Share' }));
    await waitFor(() =>
      expect(f.navigate).toHaveBeenCalledTimes(navigations + 1),
    );
    await act(async () => {});
    expect(logged.runtime.getSnapshot()[0]?.session.kind).toBe('leaving');
    // Nothing was lost: no access-loss notice while the page leaves.
    expect(document.body.textContent).not.toMatch(
      /Access is unavailable|Der Zugriff ist nicht verfügbar/,
    );
    expect(screen.queryByRole('status')).toBeNull();
  },
);

it('shows management as a modal dialog that closes and checks access on opening', async () => {
  const f = fixture();
  const logged = await f.login();
  cleanups.push(() => logged.runtime.dispose());
  const onClose = vi.fn();
  render(
    <SempodsProvider runtime={logged.runtime}>
      <AppAccess
        appName="Shopping"
        icon={<span>icon</span>}
        open
        onClose={onClose}
      />
    </SempodsProvider>,
  );
  const dialog = await screen.findByRole('dialog', { name: 'Pods & sharing' });
  // The dialog title names it; no app icon or second heading inside.
  expect(within(dialog).queryByText('icon')).toBeNull();
  expect(within(dialog).getAllByRole('heading')).toHaveLength(1);
  expect(within(dialog).getByText('pod.example/alice')).toBeTruthy();
  // Opening it reads the catalogue again; Check access is not needed.
  await waitFor(() => expect(f.count('/_system/contexts')).toBe(2));
  expect(
    within(dialog).queryByRole('button', { name: 'Check access' }),
  ).toBeNull();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
  expect(onClose).toHaveBeenCalledTimes(1);
  fireEvent(dialog, new Event('cancel', { cancelable: true }));
  expect(onClose).toHaveBeenCalledTimes(2);
});

it('lists one readable, selected Context with its access instead of a choice', async () => {
  const f = fixture();
  f.setCatalogue(async () => catalogue([work], []));
  const logged = await f.login();
  cleanups.push(() => logged.runtime.dispose());
  render(
    <SempodsProvider runtime={logged.runtime}>
      <AppAccess appName="Shopping" open />
    </SempodsProvider>,
  );
  await act(async () => logged.runtime.selectContext(logged.id, work));
  await waitFor(() =>
    expect(screen.queryByRole('combobox', { name: 'Data context' })).toBeNull(),
  );
  expect(
    screen.getAllByRole('listitem').map((item) => item.textContent),
  ).toEqual(['workRead only']);
});

it('keeps the Pod address under a display name in management', async () => {
  const f = fixture();
  const logged = await f.login();
  cleanups.push(() => logged.runtime.dispose());
  render(
    <SempodsProvider runtime={logged.runtime}>
      <AppAccess appName="Shopping" open podNames={{ [pod]: 'Personal' }} />
    </SempodsProvider>,
  );
  expect(await screen.findByText('Personal')).toBeTruthy();
  expect(screen.getByText(pod)).toBeTruthy();
});

it('returns focus to the focus target when the management dialog closes', async () => {
  const f = fixture();
  const logged = await f.login();
  cleanups.push(() => logged.runtime.dispose());
  // React sees the focus arrive: a React Aria trigger tracks its focus, and
  // so its keyboard ring, through onFocus (#232).
  let seen = 0;
  function Shell() {
    const [open, setOpen] = useState(false);
    const target = useRef<HTMLButtonElement>(null);
    return (
      <>
        <button
          ref={target}
          onClick={() => setOpen(true)}
          onFocus={() => seen++}
        >
          Menu
        </button>
        <AppAccess
          appName="Shopping"
          open={open}
          onClose={() => setOpen(false)}
          focusTarget={target}
        />
      </>
    );
  }
  render(
    <SempodsProvider runtime={logged.runtime}>
      <Shell />
    </SempodsProvider>,
  );
  fireEvent.click(await screen.findByRole('button', { name: 'Menu' }));
  const dialog = await screen.findByRole('dialog', { name: 'Pods & sharing' });
  within(dialog).getByRole('button', { name: 'Close' }).focus();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
  await waitFor(() =>
    expect(screen.queryByRole('dialog', { name: 'Pods & sharing' })).toBeNull(),
  );
  await waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole('button', { name: 'Menu' }),
    ),
  );
  expect(seen).toBe(1);
});

it('keeps the known Context while the management dialog checks access again', async () => {
  const f = fixture();
  f.setCatalogue(async () => catalogue([work], []));
  const logged = await f.login();
  cleanups.push(() => logged.runtime.dispose());
  await act(async () => {
    await logged.runtime.loadContexts(logged.id);
    logged.runtime.selectContext(logged.id, work);
  });
  const held = deferred<Response>();
  f.setCatalogue(() => held.promise);
  render(
    <SempodsProvider runtime={logged.runtime}>
      <AppAccess appName="Shopping" open onClose={() => {}} />
    </SempodsProvider>,
  );
  await waitFor(() => expect(f.count('/_system/contexts')).toBe(3));
  // The reload is pending: the same line stays, and neither a chooser nor
  // an "access unknown" notice appears meanwhile.
  expect(screen.getByText('Read only')).toBeTruthy();
  expect(screen.queryByRole('combobox')).toBeNull();
  expect(screen.queryByText(/Access is unknown/)).toBeNull();
  await act(async () => held.resolve(catalogue([work], [])));
  expect(screen.getByText('Read only')).toBeTruthy();
  expect(screen.queryByRole('combobox')).toBeNull();
});

it('names several Pods by their names and keeps the selected Pod’s address in its open row', async () => {
  const other = 'https://pod.example/bob';
  const f = fixture({ allowedPods: [pod, other], preferences: null });
  const both = await bothSignedIn(f, other);
  cleanups.push(() => both.runtime.dispose());
  render(
    <SempodsProvider runtime={both.runtime}>
      <AppAccess
        appName="Shopping"
        open
        onClose={() => {}}
        podNames={{ [pod]: 'Personal', [other]: 'Work' }}
      />
    </SempodsProvider>,
  );
  const dialog = await screen.findByRole('dialog', { name: 'Pods & sharing' });
  const personal = within(dialog).getByRole('group', { name: 'Personal' });
  const workRow = within(dialog).getByRole('group', { name: 'Work' });
  // The selected Pod's row is open: its name shows, its address beside it.
  const selected = [personal, workRow].find((row) =>
    within(row).queryByText('Selected'),
  )!;
  const unselected = selected === personal ? workRow : personal;
  expect(podToggle(selected).getAttribute('aria-expanded')).toBe('true');
  expect(podToggle(unselected).getAttribute('aria-expanded')).toBe('false');
  const url = selected === personal ? pod : other;
  expect(within(selected).getByText(url)).toBeTruthy();
  // The other row names only its Pod until it opens.
  expect(within(unselected).queryByText(/^https:/)).toBeNull();
});

it('passes presentation context to replacements, including a standalone AccessGate', async () => {
  const f = fixture({ allowedPods: [pod] });
  cleanups.push(() => f.runtime.dispose());
  function Replacement(props: ConnectionsProps) {
    return (
      <p>
        {props.surface}:{props.podAddress}:{props.podNames?.[pod]}
      </p>
    );
  }
  render(
    <SempodsProvider runtime={f.runtime}>
      <AccessGate
        appName="Shopping"
        podAddress="hidden"
        podNames={{ [pod]: 'Home' }}
        components={{ Connections: Replacement }}
      />
      <AppAccess
        appName="Shopping"
        only="management"
        open
        podNames={{ [pod]: 'Home' }}
        components={{ Connections: Replacement }}
      />
    </SempodsProvider>,
  );
  expect(await screen.findByText('sign-in:hidden:Home')).toBeTruthy();
  // Management without a dialog is hidden behind a blocking gate.
  expect(screen.queryByText('management:visible:Home')).toBeNull();
});

it.each([undefined, '', 'https://pods.example/'])(
  'offers a clearable address prefix without submitting it (%s)',
  async (prefix) => {
    const f = fixture();
    cleanups.push(() => f.runtime.dispose());
    render(
      <SempodsProvider runtime={f.runtime}>
        <AppAccess
          appName="Tasks"
          {...(prefix === undefined ? {} : { podAddressPrefix: prefix })}
        />
      </SempodsProvider>,
    );
    const input = await screen.findByRole<HTMLInputElement>('combobox');
    expect(input.value).toBe(prefix ?? 'https://sempods.org/');
    for (const key of ['ArrowDown', 'ArrowUp'])
      fireEvent.keyDown(input, { key });
    expect(input.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('listbox')).toBeNull();
    for (const variant of new Set([
      input.value,
      input.value.replace(/\/$/, ''),
      input.value.replace(/^https:\/\//, ''),
      `  ${input.value}  `,
    ])) {
      fireEvent.change(input, { target: { value: variant } });
      await act(async () => fireEvent.submit(input.closest('form')!));
      expect(f.fetch).not.toHaveBeenCalled();
      expect(
        screen.getByRole<HTMLButtonElement>('button', { name: 'Sign in' })
          .disabled,
      ).toBe(true);
    }
    await act(async () => fireEvent.submit(input.closest('form')!));
    expect(f.fetch).not.toHaveBeenCalled();
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: 'Sign in' })
        .disabled,
    ).toBe(true);
    if (input.value)
      fireEvent.click(
        screen.getByRole('button', { name: 'Clear Pod address' }),
      );
    expect(input.value).toBe('');
    fireEvent.change(input, { target: { value: pod } });
    await act(async () => fireEvent.submit(input.closest('form')!));
    await waitFor(() => expect(f.navigate).toHaveBeenCalledTimes(1));
  },
);

it.each([true, false])(
  'keeps the chosen or typed address when language changes (restricted: %s)',
  async (restricted) => {
    const f = fixture(
      restricted ? { allowedPods: [pod, 'https://pod.example/bob'] } : {},
    );
    cleanups.push(() => f.runtime.dispose());
    function Host() {
      const [language, setLanguage] = useState<'en' | 'de'>('en');
      return (
        <SempodsProvider runtime={f.runtime} language={language}>
          <button onClick={() => setLanguage('de')}>German</button>
          <AppAccess appName="Tasks" />
        </SempodsProvider>
      );
    }
    render(<Host />);
    const input = await screen.findByRole<HTMLInputElement>('combobox', {
      name: 'Pod address',
    });
    expect(input.readOnly).toBe(restricted);
    if (restricted) {
      fireEvent.keyDown(input, { key: 'ArrowDown' });
      fireEvent.keyDown(input, { key: 'ArrowDown' });
      fireEvent.keyDown(input, { key: 'Enter' });
    } else
      fireEvent.change(input, { target: { value: 'https://pod.example/bob' } });
    expect(input.value).toBe('https://pod.example/bob');
    expect(input.getAttribute('aria-expanded')).toBe('false');
    expect(f.fetch).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'German' }));
    expect(screen.getByRole('combobox', { name: 'Pod-Adresse' })).toBe(input);
    expect(input.value).toBe('https://pod.example/bob');
    expect(screen.getByRole('button', { name: 'Anmelden' })).toBeTruthy();
    expect(
      screen.getByRole('button', { name: 'Was ist ein Pod?' }),
    ).toBeTruthy();
  },
);
