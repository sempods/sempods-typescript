/**
 * Named access through the app controller (#517): `authorize(id, { access })`
 * and `connect(url, { access })` leave the page like a sign-in, so they ask
 * about drafts first, and a request no Pod accepts discards nothing.
 */
import { afterEach, expect, it, vi } from 'vitest';
import type { ContextAccess } from '@sempods/client-sdk/oauth';
import {
  fixture,
  pod,
  savedRecords,
  settleLease,
} from '../runtime/fixture.test.js';
import type { BrowserRuntimeOptions } from '../runtime/types.js';
import { createAppController } from './app.js';

const cleanups: (() => void)[] = [];
afterEach(() => {
  cleanups.splice(0).forEach((fn) => fn());
  vi.restoreAllMocks();
});
const bob = 'https://pod.example/bob';
const tasksOf = (podUrl: string): readonly ContextAccess[] => [
  { identifier: podUrl + '/_system/contexts/tasks', actions: ['write'] },
];
function started(overrides: Partial<BrowserRuntimeOptions> = {}) {
  const f = fixture({ preferences: null, ...overrides });
  cleanups.push(() => f.runtime.dispose());
  f.setNamedAccess(true);
  const app = createAppController(f.runtime);
  app.start();
  cleanups.push(() => app.stop());
  return { f, app };
}
const details = (f: ReturnType<typeof fixture>): unknown =>
  JSON.parse(
    new URL(f.navigate.mock.calls.at(-1)![0]).searchParams.get(
      'authorization_details',
    )!,
  );
const optional = { signIn: 'optional', preset: { podUrl: pod } } as const;
/** A draft of the active view, which a mere switch of Pods would leave too. */
function draft(connection?: string) {
  const discard = vi.fn();
  return {
    discard,
    guard: {
      dirty: () => true,
      blocked: () => false,
      discard,
      ...(connection ? { connection } : {}),
    },
  };
}

it('asks about every draft of the page before a first sign-in for named access', async () => {
  const { f, app } = started(optional);
  await vi.waitFor(() => expect(app.getSnapshot().activeId).toBe(pod));
  // Bound to the default Pod: adding another Pod alone would keep it.
  const { discard, guard } = draft(pod);
  app.register(guard);
  const connecting = app.connect(bob, { access: tasksOf(bob) });
  await vi.waitFor(() => expect(app.getSnapshot().confirmingLeave).toBe(true));
  expect(f.navigate).not.toHaveBeenCalled();
  await app.confirmLeave();
  expect(await connecting).toBe(true);
  expect(discard).toHaveBeenCalledOnce();
  expect(f.navigate).toHaveBeenCalledOnce();
  expect(details(f)).toMatchObject(tasksOf(bob));
});

it('still only adds the Pod without named access, keeping that draft', async () => {
  const { f, app } = started(optional);
  await vi.waitFor(() => expect(app.getSnapshot().activeId).toBe(pod));
  const { discard, guard } = draft(pod);
  app.register(guard);
  expect(await app.connect(bob)).toBe(true);
  expect(discard).not.toHaveBeenCalled();
  expect(f.navigate).not.toHaveBeenCalled();
});

it.each<[string, readonly ContextAccess[]]>([
  ['nothing', []],
  ['a Context of another Pod', tasksOf(pod)],
])(
  'refuses to ask a new Pod for %s without touching drafts or adding the Pod',
  async (_, access) => {
    const { f, app } = started(optional);
    await vi.waitFor(() => expect(app.getSnapshot().activeId).toBe(pod));
    const { discard, guard } = draft();
    app.register(guard);
    await expect(app.connect(bob, { access })).rejects.toMatchObject({
      problem: 'configuration',
      reason: { field: 'access' },
    });
    expect(app.getSnapshot().confirmingLeave).toBe(false);
    expect(discard).not.toHaveBeenCalled();
    expect(app.getSnapshot().connections).toHaveLength(1);
    expect(await savedRecords(f.factory)).toEqual([]);
  },
);

it('asks for no access where nobody can sign in', async () => {
  const { app } = started({ signIn: 'none', preset: { podUrl: pod } });
  await vi.waitFor(() => expect(app.getSnapshot().activeId).toBe(pod));
  await expect(
    app.connect(pod, { access: tasksOf(pod) }),
  ).rejects.toMatchObject({ problem: 'configuration' });
});

it.each([
  // The app's automatic read serves as the proof. The second one follows every
  // ended request, with or without a proof.
  ['required', 2, 'ready'],
  // Only the proof, which leaves the app without a catalogue as before.
  ['on-demand', 1, 'unknown'],
] as const)(
  'proves a kept session without a read too many (contextSelection: %s)',
  async (contextSelection, sent, kind) => {
    const f = fixture({ preferences: null });
    f.setNamedAccess(true);
    const { runtime, id } = await f.login();
    await runtime.beginAuthorization(id, { access: tasksOf(pod) });
    runtime.dispose();
    await settleLease();
    f.setToken(async () => {
      throw new TypeError('lost response');
    });
    const reads = f.count('/_system/contexts');
    const back = f.returned();
    cleanups.push(() => back.dispose());
    const app = createAppController(back, { contextSelection });
    app.start();
    cleanups.push(() => app.stop());
    await vi.waitFor(() =>
      expect(app.getSnapshot().startup).toMatchObject({ resumed: true }),
    );
    await settleLease();
    expect(f.count('/_system/contexts')).toBe(reads + sent);
    expect(app.getSnapshot().connections[0]!.catalogue.kind).toBe(kind);
  },
);

it('asks for named access on a connection, checked before its drafts are discarded', async () => {
  const f = fixture({ preferences: null });
  f.setNamedAccess(true);
  const { runtime, id } = await f.login();
  cleanups.push(() => runtime.dispose());
  await settleLease();
  const app = createAppController(runtime);
  app.start();
  cleanups.push(() => app.stop());
  await vi.waitFor(() => expect(app.getSnapshot().activeId).toBe(id));
  const { discard, guard } = draft();
  app.register(guard);
  await expect(
    app.authorize(id, { access: tasksOf(bob) }),
  ).rejects.toMatchObject({ reason: { field: 'access' } });
  expect(app.getSnapshot().confirmingLeave).toBe(false);
  const navigations = f.navigate.mock.calls.length;
  const access = tasksOf(pod).map((entry) => ({ ...entry }));
  const asking = app.authorize(id, { access });
  // A list the app changes while the person is asked changes nothing.
  access.length = 0;
  await app.confirmLeave();
  expect(await asking).toBe(true);
  expect(discard).toHaveBeenCalledOnce();
  expect(f.navigate).toHaveBeenCalledTimes(navigations + 1);
  expect(details(f)).toMatchObject(tasksOf(pod));
});
