/**
 * Named access (#517): an app asks the Pod for exactly the Contexts and
 * permissions it needs, beside the grants it has. The request is never turned
 * into an ordinary sign-in, whose choice would replace those grants; the
 * session and its client ID stay; the answer's grant report is kept in memory
 * only; and a session whose consent answer was lost is proven before it is
 * reported as kept.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import { grantsCover, type ContextAccess } from '@sempods/client-sdk/oauth';
import type { PodFetch } from '@sempods/client-sdk';
import { createBrowserRuntime } from './runtime.js';
import { openSessionStore } from '../sessions/store.js';
import type {
  AuthorizationRequest,
  BrowserRuntime,
  BrowserRuntimeOptions,
} from './types.js';
import {
  catalogue,
  contextAccessType,
  fixture,
  heldDiscovery,
  jwt,
  memoryChannels,
  memoryLocks,
  personal,
  pod,
  renewal,
  restart,
  restored,
  savedRecords,
  settleLease,
  signInAgain,
  unauthorized,
  work,
} from './fixture.test.js';

const runtimes: BrowserRuntime[] = [];
afterEach(() => {
  runtimes.splice(0).forEach((r) => r.dispose());
  vi.restoreAllMocks();
});
const keep = (runtime: BrowserRuntime) => {
  runtimes.push(runtime);
  return runtime;
};
const tasks = pod + '/_system/contexts/tasks';
const wanted: readonly ContextAccess[] = [
  { identifier: tasks, actions: ['read', 'write'] },
];
const notes: ContextAccess = { identifier: work, actions: ['read', 'write'] };
type Fixture = ReturnType<typeof fixture>;
const asked = (f: Fixture) => new URL(f.navigate.mock.calls.at(-1)![0]);
const details = (f: Fixture): unknown =>
  JSON.parse(asked(f).searchParams.get('authorization_details')!);
const only = (runtime: BrowserRuntime) => runtime.getSnapshot()[0]!;

let issued = 0;
/** Token answers with a report of `grants()`; without one if it is `null`. */
const reporting =
  (grants: () => readonly ContextAccess[] | null): PodFetch =>
  async (url, init) => {
    const report = grants();
    return Response.json({
      access_token: jwt({
        iss: url.split('/_system')[0],
        client_id: new URLSearchParams(String(init?.body)).get('client_id'),
        jti: String(++issued),
      }),
      token_type: 'Bearer',
      refresh_token: 'refresh-' + issued,
      ...(report
        ? {
            authorization_details: report.map((grant) => ({
              type: contextAccessType,
              ...grant,
            })),
          }
        : {}),
    });
  };
/** Signed in to a Pod that takes named requests; the app has `notes`. */
async function signedIn(overrides: Partial<BrowserRuntimeOptions> = {}) {
  const f = fixture({ preferences: null, ...overrides });
  keep(f.runtime);
  f.setNamedAccess(true);
  let grants: readonly ContextAccess[] | null = [notes];
  f.setToken(reporting(() => grants));
  const { runtime, id } = await f.login();
  keep(runtime);
  return {
    f,
    runtime,
    id,
    grant: (next: readonly ContextAccess[] | null) => {
      grants = next;
    },
  };
}
/** Asks for `access`, then opens the callback with `answer`. */
async function answered(
  f: Fixture,
  runtime: BrowserRuntime,
  id: string,
  request: AuthorizationRequest = { access: wanted },
  answer?: string,
) {
  await runtime.beginAuthorization(id, request);
  runtime.dispose();
  await settleLease();
  const back = keep(f.returned(asked(f), answer));
  return { back, report: await back.initialize() };
}

describe('asking', () => {
  it('asks the Pod for exactly the named access and reports it with the answer', async () => {
    const { f, runtime, id, grant } = await signedIn();
    grant([notes, ...wanted]);
    const { back, report } = await answered(f, runtime, id, {
      // Two entries for one Context ask once for both.
      access: [
        { identifier: tasks, actions: ['read'] },
        { identifier: tasks, actions: ['write'] },
      ],
    });
    expect(details(f)).toEqual([
      {
        type: contextAccessType,
        identifier: tasks,
        actions: ['read', 'write'],
      },
    ]);
    // The person decides about this request: no consent page is asked for,
    // which would let them choose everything anew.
    expect(asked(f).searchParams.has('prompt')).toBe(false);
    expect(report).toMatchObject({
      interaction: 'completed',
      connectionId: id,
      requestedAccess: wanted,
    });
    expect(only(back)).toMatchObject({
      supportsNamedAccess: true,
      reportedGrants: [notes, ...wanted],
    });
    // Asked for once: a later sign-in is an ordinary one again.
    await back.beginAuthorization(id);
    expect(asked(f).searchParams.has('authorization_details')).toBe(false);
  });

  it('leaves the choice to the person: a partial approval completes and asks no second time', async () => {
    const { f, runtime, id, grant } = await signedIn();
    const partly: ContextAccess = { identifier: tasks, actions: ['write'] };
    grant([notes, partly]);
    // Everybody may read the Context: what the app can use there and what the
    // person granted it are two facts.
    f.setCatalogue(async () => catalogue([work, tasks], [work, tasks]));
    const navigations = f.navigate.mock.calls.length;
    const { back, report } = await answered(f, runtime, id);
    await back.loadContexts(id);
    expect(report.interaction).toBe('completed');
    expect(only(back).reportedGrants).toEqual([notes, partly]);
    expect(grantsCover(only(back).reportedGrants, wanted)).toBe(false);
    expect(only(back).catalogue).toMatchObject({
      contexts: [{ iri: work }, { iri: tasks, readable: true, writable: true }],
    });
    expect(f.navigate).toHaveBeenCalledTimes(navigations + 1);
  });

  it('keeps independent rights apart after the answer', async () => {
    const { f, runtime, id } = await signedIn();
    const inbox = pod + '/_system/contexts/inbox';
    const team = pod + '/_system/contexts/team';
    f.setCatalogue(async () => catalogue([work], [inbox], pod, [team]));
    const { back } = await answered(f, runtime, id, {
      access: [
        { identifier: inbox, actions: ['write'] },
        { identifier: team, actions: ['manage**'] },
      ],
    });
    await back.loadContexts(id);
    const { catalogue: known } = only(back);
    expect(known.kind === 'ready' ? known.contexts : []).toEqual([
      expect.objectContaining({
        iri: work,
        readable: true,
        writable: false,
        manageable: false,
      }),
      expect.objectContaining({
        iri: inbox,
        readable: false,
        writable: true,
        manageable: false,
      }),
      expect.objectContaining({
        iri: team,
        readable: false,
        writable: false,
        manageable: true,
      }),
    ]);
  });

  it.each<[string, unknown, string | undefined]>([
    ['nothing', { access: [] }, 'access'],
    [
      'an unknown permission',
      { access: [{ identifier: tasks, actions: ['delete'] }] },
      'access',
    ],
    [
      'a Context of another Pod',
      {
        access: [
          {
            identifier: 'https://pod.example/bob/_system/contexts/tasks',
            actions: ['read'],
          },
        ],
      },
      'access',
    ],
    [
      'named access and the person’s own choice at once',
      { access: wanted, intent: 'change-sharing' },
      undefined,
    ],
  ])('refuses to ask for %s before any request', async (_, request, field) => {
    const { f, runtime, id } = await signedIn();
    const requests = f.fetch.mock.calls.length;
    const navigations = f.navigate.mock.calls.length;
    const error: unknown = await runtime
      .beginAuthorization(id, request as AuthorizationRequest)
      .catch((cause: unknown) => cause);
    expect(error).toMatchObject({ problem: 'configuration' });
    expect((error as { reason?: { field?: string } }).reason?.field).toBe(
      field,
    );
    expect(f.fetch).toHaveBeenCalledTimes(requests);
    expect(f.navigate).toHaveBeenCalledTimes(navigations);
    expect(only(runtime).session.kind).toBe('active');
  });

  it('never signs in ordinarily instead at a Pod without named requests', async () => {
    const f = fixture({ preferences: null });
    keep(f.runtime);
    await f.runtime.initialize();
    const { id } = await f.runtime.connect(pod);
    f.setNamedAccess(false);
    const registrations = f.count('/register');
    await expect(
      f.runtime.beginAuthorization(id, { access: wanted }),
    ).rejects.toMatchObject({
      problem: 'configuration',
      reason: { field: 'authorization_details_types_supported' },
    });
    expect(f.navigate).not.toHaveBeenCalled();
    expect(f.count('/register')).toBe(registrations);
    expect(only(f.runtime).supportsNamedAccess).toBe(false);
    expect(await savedRecords(f.factory)).toEqual([]);
  });

  it('shows that a Pod stopped taking named requests once asking finds out', async () => {
    const { f, runtime, id } = await signedIn();
    expect(only(runtime).supportsNamedAccess).toBe(true);
    f.setNamedAccess(false);
    const listener = vi.fn();
    runtime.subscribe(listener);
    await expect(
      runtime.beginAuthorization(id, { access: wanted }),
    ).rejects.toMatchObject({ problem: 'configuration' });
    expect(listener).toHaveBeenCalled();
    expect(only(runtime)).toMatchObject({
      supportsNamedAccess: false,
      session: { kind: 'active' },
    });
  });

  it('does not know before a discovery whether the Pod takes named requests', async () => {
    const f = fixture({
      preferences: null,
      signIn: 'optional',
      preset: { podUrl: pod },
    });
    keep(f.runtime);
    f.setNamedAccess(true);
    await f.runtime.initialize();
    expect(only(f.runtime)).not.toHaveProperty('supportsNamedAccess');
    await f.runtime.beginAuthorization(only(f.runtime).id, { access: wanted });
    expect(only(f.runtime).supportsNamedAccess).toBe(true);
    expect(details(f)).toMatchObject([{ identifier: tasks }]);
  });
});

describe('the answer', () => {
  it.each([
    ['cancels', 'error=access_denied', 'cancelled', 'denied'],
    [
      'has nothing to decide, as the Pod can offer none of it',
      'error=consent_required',
      'failed',
      'consent-required',
    ],
  ])(
    'keeps the session and its client when the person %s',
    async (_, answer, interaction, problem) => {
      const { f, runtime, id } = await signedIn();
      const tokens = f.count('/token');
      const catalogues = f.count('/_system/contexts');
      const { back, report } = await answered(
        f,
        runtime,
        id,
        { access: wanted },
        answer,
      );
      expect(report).toMatchObject({
        interaction,
        problem,
        attemptConnectionId: id,
        requestedAccess: wanted,
        resumed: true,
      });
      // Nothing changed at the Pod: neither an exchange nor a check.
      expect(f.count('/token')).toBe(tokens);
      expect(f.count('/_system/contexts')).toBe(catalogues);
      expect(only(back).session.kind).toBe('active');
    },
  );

  it('names no request for an ordinary sign-in or a callback nobody asked for', async () => {
    const { f, runtime, id } = await signedIn();
    const { back, report } = await answered(f, runtime, id, {});
    expect(report.interaction).toBe('completed');
    expect(report).not.toHaveProperty('requestedAccess');
    await back.beginAuthorization(id, { access: wanted });
    back.dispose();
    await settleLease();
    const forged = new URL(asked(f));
    forged.searchParams.set('state', 'x'.repeat(43));
    const other = keep(f.returned(forged));
    const unmatched = await other.initialize();
    expect(unmatched).toMatchObject({ interaction: 'failed' });
    expect(unmatched).not.toHaveProperty('requestedAccess');
  });

  it('keeps the client ID of the saved session, to which its grants belong', async () => {
    const f = fixture({ preferences: null });
    keep(f.runtime);
    f.setNamedAccess(true);
    f.setClientId('dyn:1');
    f.setToken(reporting(() => [notes]));
    const { runtime: first, id } = await f.login();
    // A reload: a dynamic app would register once more.
    const runtime = await restart(f, first, keep);
    f.setClientId('dyn:2');
    const registrations = f.count('/register');
    f.setToken(
      reporting(() => [notes, { identifier: tasks, actions: ['manage**'] }]),
    );
    const { back, report } = await answered(f, runtime, id, {
      access: [{ identifier: tasks, actions: ['manage**'] }],
    });
    expect(report.interaction).toBe('completed');
    expect(f.count('/register')).toBe(registrations);
    expect(asked(f).searchParams.get('client_id')).toBe('dyn:1');
    const exchange = f.fetch.mock.calls
      .filter(([url]) => url.endsWith('/token'))
      .at(-1)![1];
    expect(new URLSearchParams(String(exchange?.body)).get('client_id')).toBe(
      'dyn:1',
    );
    f.setCatalogue(async () => catalogue([work], [work], pod, [tasks]));
    await back.loadContexts(id);
    expect(only(back).catalogue).toMatchObject({
      contexts: [
        { iri: work, readable: true },
        { iri: tasks, readable: false, manageable: true },
      ],
    });
  });

  it('registers a client for a first sign-in with named access', async () => {
    const f = fixture({ preferences: null });
    keep(f.runtime);
    f.setNamedAccess(true);
    f.setClientId('dyn:second-device');
    f.setToken(reporting(() => wanted));
    await f.runtime.initialize();
    const { id, supportsNamedAccess } = await f.runtime.connect(pod);
    expect(supportsNamedAccess).toBe(true);
    const { back, report } = await answered(f, f.runtime, id);
    expect(asked(f).searchParams.get('client_id')).toBe('dyn:second-device');
    expect(report).toMatchObject({
      interaction: 'completed',
      requestedAccess: wanted,
    });
    expect(only(back).reportedGrants).toEqual(wanted);
  });

  it('ends a first sign-in the Pod has nothing to offer for, naming the request', async () => {
    const f = fixture({ preferences: null });
    keep(f.runtime);
    f.setNamedAccess(true);
    await f.runtime.initialize();
    const { id } = await f.runtime.connect(pod);
    const { back, report } = await answered(
      f,
      f.runtime,
      id,
      { access: wanted },
      'error=consent_required',
    );
    expect(report).toMatchObject({
      interaction: 'failed',
      attemptConnectionId: id,
      requestedAccess: wanted,
    });
    expect(report).not.toHaveProperty('resumed');
    expect(only(back).session).toMatchObject({
      kind: 'ended',
      problem: 'consent-required',
    });
  });

  it('claims no request it cannot read: the session stays, the callback fails', async () => {
    const { f, runtime, id } = await signedIn();
    await runtime.beginAuthorization(id, { access: wanted });
    runtime.dispose();
    await settleLease();
    const store = await openSessionStore(
      JSON.stringify(['dynamic', f.options.identity!.redirectUri]),
      f.factory,
    );
    const [saved] = (await store.list()).records;
    const value = structuredClone(saved!.value) as {
      pending: { attempt: { access: unknown } };
    };
    value.pending.attempt.access = [{ identifier: tasks, actions: ['all'] }];
    await store.commit(id, saved!.revision, value);
    store.close();
    const back = keep(f.returned(asked(f)));
    const report = await back.initialize();
    expect(report).toMatchObject({ interaction: 'failed', problem: 'attempt' });
    expect(report).not.toHaveProperty('requestedAccess');
    await restored(back);
    expect(only(back).session.kind).toBe('active');
  });
});

describe('a consent whose answer is lost', () => {
  const lost: PodFetch = async () => {
    throw new TypeError('lost response');
  };
  /** Back from the Pod, whose code could not be exchanged. */
  async function back(
    request: AuthorizationRequest,
    contexts: PodFetch,
    refresh: PodFetch = async () => Response.json({}, { status: 400 }),
  ) {
    const { f, runtime, id } = await signedIn();
    await runtime.beginAuthorization(id, request);
    runtime.dispose();
    await settleLease();
    f.setToken((url, init) =>
      new URLSearchParams(String(init?.body)).get('grant_type') ===
      'refresh_token'
        ? refresh(url, init)
        : lost(url, init),
    );
    f.setCatalogue(contexts);
    const reads = f.count('/_system/contexts');
    const next = keep(f.returned(asked(f)));
    return { f, next, reads: () => f.count('/_system/contexts') - reads };
  }
  const requests: [string, AuthorizationRequest][] = [
    ['named access', { access: wanted }],
    ['changed sharing', { intent: 'change-sharing' }],
  ];

  it.each(requests)(
    'reports the session kept only once the Pod accepted it again (%s)',
    async (_, request) => {
      const t = await back(request, async () => catalogue());
      expect(await t.next.initialize()).toMatchObject({
        interaction: 'failed',
        resumed: true,
      });
      expect(t.reads()).toBe(1);
      expect(only(t.next).session.kind).toBe('active');
    },
  );

  it.each(requests)(
    'reports no kept session when the approval ended it at the Pod (%s)',
    async (_, request) => {
      const t = await back(request, async () => unauthorized());
      const report = await t.next.initialize();
      expect(report).toMatchObject({ interaction: 'failed' });
      expect(report).not.toHaveProperty('resumed');
      expect(t.reads()).toBe(1);
      expect(only(t.next).session).toMatchObject({ kind: 'ended' });
    },
  );

  it.each([403, 503])(
    'reports no kept session when the check fails with %i, and leaves the session alone',
    async (status) => {
      const t = await back(
        { access: wanted },
        async () => new Response(null, { status }),
      );
      const report = await t.next.initialize();
      expect(report).toMatchObject({ requestedAccess: wanted });
      expect(report).not.toHaveProperty('resumed');
      expect(only(t.next).session.kind).toBe('active');
    },
  );

  it('waits at most 15 seconds for the check, which then holds nothing back', async () => {
    let late!: (response: Response) => void;
    const t = await back(
      { access: wanted },
      () => new Promise<Response>((resolve) => (late = resolve)),
    );
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      let report: unknown;
      void t.next.initialize().then((r) => (report = r));
      await vi.waitFor(() => expect(t.reads()).toBe(1));
      // `vi.waitFor` moves the clock a little itself.
      await vi.advanceTimersByTimeAsync(14_000);
      expect(report).toBeUndefined();
      await vi.advanceTimersByTimeAsync(1_000);
      expect(report).toMatchObject({ interaction: 'failed' });
      expect(report).not.toHaveProperty('resumed');
    } finally {
      vi.useRealTimers();
    }
    // The app's own read does not wait for that one, nor does its late answer
    // replace what the app has read since.
    expect(only(t.next).catalogue).toEqual({ kind: 'unknown' });
    t.f.setCatalogue(async () => catalogue([work]));
    await expect(t.next.loadContexts(only(t.next).id)).resolves.toMatchObject({
      kind: 'ok',
    });
    late(catalogue([personal]));
    await settleLease();
    expect(only(t.next).catalogue).toMatchObject({
      kind: 'ready',
      contexts: [{ iri: work }],
    });
  });
});

describe('the grant report', () => {
  /** Makes the Pod refuse one read, so the runtime renews once. */
  async function renews(t: Awaited<ReturnType<typeof signedIn>>) {
    let calls = 0;
    t.f.setQuery(async () =>
      ++calls === 1 ? unauthorized() : Response.json([]),
    );
    await t.runtime.bindPod(t.id).sparql.construct('CONSTRUCT {} WHERE {}');
  }

  it('reads Context access again when a renewal reports other grants', async () => {
    const t = await signedIn();
    // Read access goes on one Context; the other one keeps its handle.
    const kept = t.runtime.bindContext(t.id, work);
    const gone = t.runtime.bindContext(t.id, personal);
    const revisions = [kept, gone].map((v) => v.getSnapshot().revision);
    const reads = t.f.count('/_system/contexts');
    t.f.setCatalogue(async () => catalogue([work]));
    t.grant([{ identifier: work, actions: ['write', 'read'] }, ...wanted]);
    await renews(t);
    await vi.waitFor(() => expect(gone.getSnapshot().read).toBe(false));
    expect(t.f.count('/_system/contexts')).toBe(reads + 1);
    expect(kept.getSnapshot()).toMatchObject({
      read: true,
      write: true,
      revision: revisions[0],
    });
    expect(gone.getSnapshot().revision).not.toBe(revisions[1]);
    expect(only(t.runtime).reportedGrants).toHaveLength(2);
  });

  it('reads nothing again when the grants are the same in another order', async () => {
    const t = await signedIn();
    const reads = t.f.count('/_system/contexts');
    t.grant([{ identifier: work, actions: ['write', 'read'] }]);
    await renews(t);
    await settleLease();
    expect(t.f.count('/_system/contexts')).toBe(reads);
    expect(only(t.runtime).reportedGrants).toEqual([
      { identifier: work, actions: ['write', 'read'] },
    ]);
  });

  it('is unknown after a reload, and the first report then reads Context access again', async () => {
    const t = await signedIn();
    expect(JSON.stringify(await savedRecords(t.f.factory))).not.toContain(
      'reportedGrants',
    );
    const runtime = await restart(t.f, t.runtime, keep);
    expect(only(runtime)).toMatchObject({ supportsNamedAccess: true });
    expect(only(runtime)).not.toHaveProperty('reportedGrants');
    await runtime.loadContexts(t.id);
    const reads = t.f.count('/_system/contexts');
    await renews({ ...t, runtime });
    await vi.waitFor(() =>
      expect(t.f.count('/_system/contexts')).toBe(reads + 1),
    );
    expect(only(runtime).reportedGrants).toEqual([notes]);
  });

  it('reads no catalogue for an app that uses none', async () => {
    const t = await signedIn();
    const runtime = await restart(t.f, t.runtime, keep);
    const reads = t.f.count('/_system/contexts');
    await renews({ ...t, runtime });
    await settleLease();
    expect(only(runtime).reportedGrants).toEqual([notes]);
    expect(t.f.count('/_system/contexts')).toBe(reads);
  });

  it('comes with what the renewal’s discovery says about named requests', async () => {
    const t = await signedIn();
    t.f.setNamedAccess(false);
    await renews(t);
    expect(only(t.runtime).supportsNamedAccess).toBe(false);
  });

  it('goes with an answer that has none, and with the session', async () => {
    const t = await signedIn();
    expect(only(t.runtime).reportedGrants).toEqual([notes]);
    t.grant(null);
    await renews(t);
    expect(only(t.runtime)).not.toHaveProperty('reportedGrants');
    t.grant([]);
    await renews(t);
    expect(only(t.runtime).reportedGrants).toEqual([]);
    await renewal(t.f, t.runtime, t.id, 'refused');
    expect(only(t.runtime).session.kind).toBe('ended');
    expect(only(t.runtime)).not.toHaveProperty('reportedGrants');
  });

  it.each(['required', 'optional'] as const)(
    'goes with a sign-out at once, also one that cannot be saved (%s)',
    async (signIn) => {
      const factory = new IDBFactory();
      let failing = false;
      const t = await signedIn({
        signIn,
        ...(signIn === 'optional' ? { preset: { podUrl: pod } } : {}),
        openStore: async (namespace) => {
          const store = await openSessionStore(namespace, factory);
          return {
            ...store,
            commit: (...args) =>
              failing
                ? Promise.reject(new Error('quota'))
                : store.commit(...args),
          };
        },
      });
      expect(only(t.runtime).reportedGrants).toEqual([notes]);
      const seen: unknown[] = [];
      const stop = t.runtime.subscribe(() =>
        seen.push(only(t.runtime).reportedGrants),
      );
      failing = true;
      expect(await t.runtime.disconnect(t.id)).toEqual({
        kind: 'blocked-locally',
      });
      failing = false;
      await t.runtime.disconnect(t.id);
      stop();
      expect(only(t.runtime).session.kind).toBe('signed-out');
      expect(seen.length).toBeGreaterThan(0);
      expect(seen.every((report) => report === undefined)).toBe(true);
    },
  );
});

describe('several tabs', () => {
  /** Two tabs of one app; `b` is open beside `a`, which signs in. */
  async function tabs(supported: boolean) {
    const factory = new IDBFactory();
    const channels = memoryChannels();
    const f = fixture({
      preferences: null,
      locks: memoryLocks(),
      openStore: (namespace) => openSessionStore(namespace, factory, channels),
    });
    keep(f.runtime);
    f.setNamedAccess(supported);
    f.setToken(reporting(() => (supported ? [notes] : null)));
    const { runtime: a, id } = await f.login();
    keep(a);
    const b = keep(createBrowserRuntime(f.options));
    await b.initialize();
    await restored(b);
    await b.loadContexts(id);
    return { f, a, b, id };
  }
  /** Tab `runtime` renews; resolves once `other` uses the result too. */
  async function renewed(
    f: Fixture,
    runtime: BrowserRuntime,
    other: BrowserRuntime,
    id: string,
  ) {
    let sent = '';
    let calls = 0;
    f.setQuery(async (_url, init) => {
      sent = new Headers(init?.headers).get('authorization')!;
      return ++calls === 1 ? unauthorized() : Response.json([]);
    });
    await runtime.bindPod(id).sparql.construct('CONSTRUCT {} WHERE {}');
    const latest = sent;
    await vi.waitFor(async () => {
      await other.bindPod(id).sparql.construct('CONSTRUCT {} WHERE {}');
      expect(sent).toBe(latest);
    });
  }

  it('drops the report another tab’s renewal made old, and reads Context access again', async () => {
    const { f, a, b, id } = await tabs(true);
    // Tab b has a report of its own first.
    await renewed(f, b, a, id);
    expect(only(b).reportedGrants).toEqual([notes]);
    await vi.waitFor(() =>
      expect(only(a)).not.toHaveProperty('reportedGrants'),
    );
    f.setCatalogue(async () => catalogue([personal], []));
    await renewed(f, a, b, id);
    await vi.waitFor(() =>
      expect(only(b).catalogue).toMatchObject({
        kind: 'ready',
        contexts: [{ iri: personal }],
      }),
    );
    expect(only(b)).not.toHaveProperty('reportedGrants');
    expect(only(a).reportedGrants).toEqual([notes]);
  });

  it('stops asking when the Pod keeps refusing the catalogue', async () => {
    const { f, a, b, id } = await tabs(true);
    const count = () => ({
      reads: f.count('/_system/contexts'),
      renewals: f.count('/token'),
    });
    const before = count();
    let refusals = 0;
    // An end, so that a loop fails the test instead of hanging it.
    f.setCatalogue(async () =>
      ++refusals > 40 ? catalogue() : unauthorized(),
    );
    expect(await a.loadContexts(id)).toMatchObject({
      kind: 'refused',
      status: 401,
    });
    for (let i = 0; i < 20; i++) await settleLease();
    const after = count();
    // Tab a asks, renews once and asks again; tab b checks the new
    // credential once and leaves a refusal to the next request.
    expect(after.renewals - before.renewals).toBe(1);
    expect(after.reads - before.reads).toBe(3);
    expect(only(b)).toMatchObject({
      session: { kind: 'active' },
      catalogue: { kind: 'failed' },
    });
    // That next request renews as ever. Then each tab checks once: b got its
    // first report, and a lost its own.
    expect(await b.loadContexts(id)).toMatchObject({ kind: 'refused' });
    for (let i = 0; i < 20; i++) await settleLease();
    expect(count()).toEqual({
      reads: after.reads + 4,
      renewals: after.renewals + 1,
    });
  });

  it('checks once more, without renewing, for a renewal that arrives during a check', async () => {
    const { f, a, b, id } = await tabs(true);
    const answers: ((response: Response) => void)[] = [];
    f.setCatalogue(() => new Promise((resolve) => answers.push(resolve)));
    await renewed(f, a, b, id);
    await vi.waitFor(() => expect(answers).toHaveLength(1));
    await renewed(f, a, b, id);
    const reads = f.count('/_system/contexts');
    const renewals = f.count('/token');
    f.setCatalogue(async () => unauthorized());
    answers[0]!(catalogue());
    for (let i = 0; i < 20; i++) await settleLease();
    expect(f.count('/_system/contexts')).toBe(reads + 1);
    expect(f.count('/token')).toBe(renewals);
    expect(only(b).catalogue.kind).toBe('failed');
  });

  it('still finds out that a consent ended the session, also during a check', async () => {
    const { f, a, b, id } = await tabs(true);
    const answers: ((response: Response) => void)[] = [];
    f.setCatalogue(() => new Promise((resolve) => answers.push(resolve)));
    await renewed(f, a, b, id);
    await vi.waitFor(() => expect(answers).toHaveLength(1));
    // Tab a asks for more and comes back without a new grant.
    await answered(f, a, id, { access: wanted }, 'error=access_denied');
    await settleLease();
    f.setToken(async () =>
      Response.json({ error: 'invalid_grant' }, { status: 400 }),
    );
    f.setCatalogue(async () => unauthorized());
    answers[0]!(catalogue());
    await vi.waitFor(() => expect(only(b).session.kind).not.toBe('active'));
  });

  it('renews for a read of the app that joined such a check', async () => {
    const { f, a, b, id } = await tabs(true);
    const answers: ((response: Response) => void)[] = [];
    f.setCatalogue(() => new Promise((resolve) => answers.push(resolve)));
    await renewed(f, a, b, id);
    await vi.waitFor(() => expect(answers).toHaveLength(1));
    const reading = b.loadContexts(id);
    const renewals = f.count('/token');
    f.setCatalogue(async () =>
      f.count('/token') > renewals ? catalogue([personal], []) : unauthorized(),
    );
    answers[0]!(unauthorized());
    expect(await reading).toMatchObject({ kind: 'ok' });
    expect(f.count('/token')).toBe(renewals + 1);
  });

  it('reads nothing again for another tab’s renewal at a Pod that reports no grants', async () => {
    const { f, a, b, id } = await tabs(false);
    const reads = f.count('/_system/contexts');
    await renewed(f, a, b, id);
    await settleLease();
    expect(f.count('/_system/contexts')).toBe(reads);
  });

  it('asks for the same access on the connection another tab lists for the Pod meanwhile', async () => {
    const factory = new IDBFactory();
    const channels = memoryChannels();
    const f = fixture({
      preferences: null,
      signIn: 'optional',
      preset: { podUrl: pod },
      locks: memoryLocks(),
      openStore: (namespace) => openSessionStore(namespace, factory, channels),
    });
    keep(f.runtime);
    f.setNamedAccess(true);
    const bob = 'https://pod.example/bob';
    const access: readonly ContextAccess[] = [
      { identifier: bob + '/_system/contexts/tasks', actions: ['read'] },
    ];
    const b = keep(createBrowserRuntime({ ...f.options, rememberPods: false }));
    await f.runtime.initialize();
    await b.initialize();
    const local = await b.connect(bob);
    const saved = await f.runtime.connect(bob);
    expect(saved.id).not.toBe(local.id);
    await b.beginAuthorization(local.id, { access });
    expect(details(f)).toMatchObject(access);
    expect(await savedRecords(factory)).toMatchObject([
      { id: saved.id, value: { kind: 'authorizing', attempt: { access } } },
    ]);
  });

  it('asks for the same access on the connection another tab signed out of meanwhile', async () => {
    const factory = new IDBFactory();
    // Announcements wait while `queued` is set.
    let queued: (() => void)[] | null = null;
    const channels = memoryChannels((send) =>
      queued ? void queued.push(send) : void setTimeout(send),
    );
    const f = fixture({
      preferences: null,
      signIn: 'optional',
      preset: { podUrl: pod },
      locks: memoryLocks(),
      openStore: (namespace) => openSessionStore(namespace, factory, channels),
    });
    keep(f.runtime);
    f.setNamedAccess(true);
    f.setToken(reporting(() => []));
    const bob = 'https://pod.example/bob';
    f.setCatalogue(async () => catalogue([], [], bob));
    const access: readonly ContextAccess[] = [
      { identifier: bob + '/_system/contexts/tasks', actions: ['read'] },
    ];
    const held = heldDiscovery(f.fetch, bob);
    const b = keep(createBrowserRuntime({ ...f.options, fetch: held.fetch }));
    await f.runtime.initialize();
    await b.initialize();
    const { id } = await f.runtime.connect(bob);
    const listed = () => b.getSnapshot().find((c) => c.id === id);
    await vi.waitFor(() => expect(listed()).toBeDefined());
    const signingIn = b.beginAuthorization(id, { access });
    // The other tab signs in and out while this one discovers the Pod, and
    // this one hears of it only then.
    queued = [];
    const other = await signInAgain(f, f.runtime, id, keep);
    await other.disconnect(id);
    const navigations = f.navigate.mock.calls.length;
    const sends: (() => void)[] = queued;
    queued = null;
    sends.forEach((send) => send());
    held.release();
    await signingIn;
    expect(f.navigate).toHaveBeenCalledTimes(navigations + 1);
    expect(details(f)).toMatchObject(access);
  });

  it('asks for the same access when another tab’s open sign-in is replaced', async () => {
    const factory = new IDBFactory();
    const channels = memoryChannels();
    const f = fixture({
      preferences: null,
      locks: memoryLocks(),
      openStore: (namespace) => openSessionStore(namespace, factory, channels),
    });
    keep(f.runtime);
    f.setNamedAccess(true);
    let gate: Promise<void> | undefined;
    let open = () => {};
    const b = keep(
      createBrowserRuntime({
        ...f.options,
        fetch: async (url, init) => {
          if (gate && url.endsWith('/.well-known/oauth-protected-resource'))
            await gate;
          return f.fetch(url, init);
        },
      }),
    );
    await b.initialize();
    const own = await b.connect(pod);
    gate = new Promise((resolve) => (open = resolve));
    const signingIn = b.beginAuthorization(own.id, { access: wanted });
    // The other tab leaves for an ordinary sign-in first.
    const { connection } = await f.begin();
    expect(asked(f).searchParams.has('authorization_details')).toBe(false);
    gate = undefined;
    open();
    await signingIn;
    expect(only(b).id).toBe(connection.id);
    expect(details(f)).toMatchObject(wanted);
  });
});
