import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  exchangeAuthorization,
  grantsCover,
  prepareAuthorization,
  refreshAuthorization,
  type ContextAccess,
  type ContextPermission,
  type OAuthBinding,
  type PodDiscovery,
} from './index.js';
import {
  accessList,
  parseStoredCredentials,
  validateAuthorizationCallback,
  validateOAuthBinding,
} from './host.js';

interface Detail {
  readonly type: string;
  readonly identifier: string;
  readonly actions: readonly ContextPermission[];
}
/** The specification's own cases (examples/grants/requests.yaml). */
const spec = JSON.parse(
  readFileSync(
    new URL('../fixtures/grant-requests.json', import.meta.url),
    'utf8',
  ),
) as {
  readonly accepted: readonly { name: string; details: readonly Detail[] }[];
  readonly refused: readonly { name: string; details: readonly Detail[] }[];
  readonly consents: readonly {
    name: string;
    answer: string;
    after: readonly string[];
  }[];
  readonly returning: readonly {
    name: string;
    client: string;
    prompt: string;
    holds: readonly string[];
    names: readonly string[];
    answer: string;
  }[];
};

const TYPE = 'https://schema.sempods.org/authorization/context-access';
const POD = 'https://example.org/alice';
const ALL = `${POD}/_system/contexts`;
/** Facts stored by 0.11.0, which knows no named access. */
const olderFacts: PodDiscovery = {
  podUrl: POD,
  issuer: POD,
  endpoints: {
    authorization: `${POD}/authorize`,
    token: `${POD}/token`,
    registration: `${POD}/register`,
    jwks: `${POD}/jwks`,
  },
  scopes: { resource: null, authorizationServer: null },
  supportsRefreshToken: true,
  authorizationResponseIssSupported: false,
};
const pod: PodDiscovery = { ...olderFacts, supportsNamedAccess: true };
const client = {
  kind: 'dynamic' as const,
  podUrl: POD,
  issuer: POD,
  clientId: 'dyn:test',
  redirectUri: 'https://app.example/callback',
};
const binding: OAuthBinding = { pod, client, scopes: [] };

const at = (path: string) => (path === '/' ? ALL : `${ALL}/${path}`);
/** Grants in the specification's short form, one entry per anchor. */
function grants(...short: readonly string[]): ContextAccess[] {
  const byAnchor = new Map<string, ContextPermission[]>();
  for (const grant of short) {
    const [path, action] = grant.split('#') as [string, ContextPermission];
    byAnchor.set(at(path), [...(byAnchor.get(at(path)) ?? []), action]);
  }
  return [...byAnchor].map(([identifier, actions]) => ({
    identifier,
    actions,
  }));
}
const wire = (access: readonly ContextAccess[]) =>
  access.map((entry) => ({ type: TYPE, ...entry }));
const pairs = (access: readonly ContextAccess[]) =>
  [
    ...new Set(
      access.flatMap((entry) =>
        entry.actions.map((action) => `${entry.identifier}#${action}`),
      ),
    ),
  ].sort();

const sentAccess = (url: string) =>
  new URL(url).searchParams
    .getAll('authorization_details')
    .map((value) => JSON.parse(value) as unknown);

/** A token answer with `extra` fields, for an app with the given scopes. */
function tokens(extra: Record<string, unknown> = {}, scope = '') {
  const encode = (value: unknown) =>
    Buffer.from(JSON.stringify(value)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const claims = {
    iss: POD,
    client_id: client.clientId,
    sub: 'urn:person:me',
    iat: now,
    exp: now + 3600,
    scope,
  };
  return {
    access_token: `${encode({ alg: 'RS256' })}.${encode(claims)}.c2ln`,
    token_type: 'Bearer',
    refresh_token: 'replacement',
    ...extra,
  };
}
const OPERATIONS = ['code', 'refresh'] as const;
/** Runs one exchange of a named request and also returns the body it sent. */
async function exchange(
  operation: (typeof OPERATIONS)[number],
  answer: Record<string, unknown>,
  from: OAuthBinding = binding,
) {
  let body = '';
  const options = {
    fetch: async (_url: unknown, init?: { readonly body?: unknown }) => {
      body = String(init?.body);
      return Response.json(answer);
    },
    signal: new AbortController().signal,
  };
  if (operation === 'refresh')
    return {
      result: await refreshAuthorization(
        from,
        'original',
        'urn:person:me',
        options,
      ),
      body: new URLSearchParams(body),
    };
  const { attempt } = await prepareAuthorization(from, {
    access: grants('notes#read'),
  });
  const callback = new URL(
    `${client.redirectUri}?code=fixture&state=${attempt.state}`,
  );
  return {
    result: await exchangeAuthorization(attempt, callback, options),
    body: new URLSearchParams(body),
  };
}
const reported = async (details: unknown) =>
  (await exchange('refresh', tokens({ authorization_details: details }))).result
    .reportedGrants;

describe('asking for named access', () => {
  it.each(spec.accepted)('sends "$name"', async ({ details }) => {
    const access = details.map(({ identifier, actions }) => ({
      identifier,
      actions,
    }));
    const { attempt, url } = await prepareAuthorization(binding, { access });
    // Entries for one identifier add up; nothing else changes.
    expect(pairs(attempt.access!)).toEqual(pairs(access));
    expect(new Set(attempt.access!.map((a) => a.identifier)).size).toBe(
      attempt.access!.length,
    );
    expect(sentAccess(url)).toEqual([wire(attempt.access!)]);
    expect(new URL(url).searchParams.has('scope')).toBe(false);
  });

  // The type is the SDK's own, so an unknown one cannot be asked for.
  it.each(spec.refused.filter((c) => c.details.every((d) => d.type === TYPE)))(
    'refuses "$name" before there is a URL',
    async ({ details }) => {
      const access = details.map(
        (detail) =>
          Object.fromEntries(
            Object.entries(detail).filter(([field]) => field !== 'type'),
          ) as unknown as ContextAccess,
      );
      const error: unknown = await prepareAuthorization(binding, {
        access,
      }).then(
        () => undefined,
        (thrown: unknown) => thrown,
      );
      expect(error).toMatchObject({
        reason: { code: 'oauth', problem: 'configuration', field: 'access' },
      });
      // Context names are private: the diagnostics never repeat one.
      expect(`${String(error)}${JSON.stringify(error)}`).not.toContain(
        '_system',
      );
    },
  );

  it('refuses a Pod that does not list the type instead of asking without it', async () => {
    for (const facts of [{ ...pod, supportsNamedAccess: false }, olderFacts]) {
      const from = { ...binding, pod: facts };
      await expect(
        prepareAuthorization(from, { access: grants('notes#read') }),
      ).rejects.toMatchObject({
        reason: {
          problem: 'configuration',
          field: 'authorization_details_types_supported',
        },
      });
      const ordinary = await prepareAuthorization(from);
      expect(sentAccess(ordinary.url)).toEqual([]);
    }
  });

  it('replaces a parameter that the endpoint already carries', async () => {
    const announced: OAuthBinding = {
      ...binding,
      pod: {
        ...pod,
        endpoints: {
          ...pod.endpoints,
          authorization: `${pod.endpoints.authorization}?tenant=a&authorization_details=%5B%5D`,
        },
      },
    };
    const ordinary = await prepareAuthorization(announced);
    expect(sentAccess(ordinary.url)).toEqual([]);
    expect(new URL(ordinary.url).searchParams.get('tenant')).toBe('a');
    expect(ordinary.attempt).not.toHaveProperty('access');
    const access = grants('notes#read');
    const named = await prepareAuthorization(announced, { access });
    expect(sentAccess(named.url)).toEqual([wire(access)]);
  });

  it('keeps what was asked when the caller changes its list meanwhile', async () => {
    const actions: ContextPermission[] = ['read'];
    const pending = prepareAuthorization(binding, {
      access: [{ identifier: at('notes'), actions }],
    });
    actions.push('write');
    const { attempt, url } = await pending;
    expect(attempt.access).toEqual(grants('notes#read'));
    expect(sentAccess(url)).toEqual([wire(attempt.access!)]);
    expect(Object.isFrozen(attempt.access)).toBe(true);
    expect(Object.isFrozen(attempt.access![0]!.actions)).toBe(true);
  });

  it('never repeats a request when its attempt is the next binding', async () => {
    const { attempt } = await prepareAuthorization(binding, {
      access: grants('/#manage**'),
    });
    const next = await prepareAuthorization(attempt);
    expect(sentAccess(next.url)).toEqual([]);
    expect(next.attempt).not.toHaveProperty('access');
  });

  it('takes exactly the characters an IRI path may have (RFC 3987 §2.2)', () => {
    const named = (name: string) => [
      { identifier: at(name), actions: ['read'] },
    ];
    for (const name of [
      "a-b.c_~!$&'()*+,;=:@9",
      'grüße',
      '日本語',
      '\u{1F33B}',
    ])
      expect(accessList(named(name), POD), name).toEqual(named(name));
    for (const name of [
      ...'<>"{}|^`[]\\',
      '\u0085', // a control character
      '\uE000', // private use
      '\uFDD0', // a noncharacter
      '\uFFFD', // a replacement character
      '\u{E0041}', // a tag
      '\uD800', // a lone surrogate
    ])
      expect(
        () => accessList(named(`notes/${name}draft`), POD),
        `U+${name.codePointAt(0)?.toString(16)}`,
      ).toThrow(expect.objectContaining({ problem: 'configuration' }));
  });

  it('validates stored access again for its Pod', () => {
    const stored: unknown = JSON.parse(
      JSON.stringify(grants('notes#read', 'notes#write', '/#manage**')),
    );
    expect(accessList(stored, POD)).toEqual(stored);
    for (const [value, podUrl] of [
      [stored, 'https://example.org/bob'],
      [undefined, POD],
      [{ 0: grants('notes#read')[0], length: 1 }, POD],
      [[null], POD],
    ] as const)
      expect(() => accessList(value, podUrl)).toThrow(
        expect.objectContaining({ problem: 'configuration' }),
      );
  });

  it('keeps discovered support in a binding and accepts facts without it', () => {
    expect(validateOAuthBinding(binding).pod.supportsNamedAccess).toBe(true);
    expect(
      validateOAuthBinding({ ...binding, pod: olderFacts }).pod,
    ).not.toHaveProperty('supportsNamedAccess');
    expect(() =>
      validateOAuthBinding({
        ...binding,
        pod: { ...pod, supportsNamedAccess: 'yes' },
      }),
    ).toThrow(expect.objectContaining({ problem: 'attempt' }));
  });

  it.each([
    ...spec.consents.filter((c) => c.answer !== 'code'),
    { name: 'Refused access', answer: 'invalid_authorization_details' },
  ])('reports the answer to "$name"', async ({ answer }) => {
    const { attempt } = await prepareAuthorization(binding, {
      access: grants('notes#read'),
    });
    const callback = new URL(
      `${client.redirectUri}?error=${answer}&state=${attempt.state}`,
    );
    const reasons: Record<string, object> = {
      access_denied: { problem: 'denied' },
      consent_required: { problem: 'consent-required' },
      invalid_authorization_details: {
        problem: 'rejected',
        field: 'authorization_details',
      },
    };
    expect(() => validateAuthorizationCallback(attempt, callback)).toThrow(
      expect.objectContaining({
        reason: { code: 'oauth', stage: 'authorization', ...reasons[answer] },
      }),
    );
  });
});

describe('reported grants', () => {
  it.each(
    spec.consents
      .filter((c) => c.answer === 'code')
      .flatMap((c) => OPERATIONS.map((operation) => ({ ...c, operation }))),
  )('reads them after "$name" ($operation)', async ({ operation, after }) => {
    const now = grants(...after);
    const { result, body } = await exchange(
      operation,
      tokens({ authorization_details: wire(now) }),
    );
    expect(result.reportedGrants).toEqual(now);
    // SPS-AUTH-084: a token request asks for no grants of its own.
    expect(body.get('grant_type')).toBeTruthy();
    expect(body.has('authorization_details')).toBe(false);
  });

  const notes = wire(grants('notes#read'));
  const other = { type: 'https://example.com/other', anything: 1 };
  it.each<[string, unknown, readonly ContextAccess[] | undefined]>([
    ['no report', undefined, undefined],
    ['none', [], []],
    ['another type beside them', [other, ...notes], grants('notes#read')],
    // Not "no grants": the Pod said nothing about them.
    ['only another type', [other], undefined],
    ['no list', { ...notes[0] }, undefined],
    ['null', null, undefined],
    ['an entry that is no object', [...notes, null], undefined],
    ['an entry without a type', [...notes, {}], undefined],
    ['a type that is no string', [{ type: null }, ...notes], undefined],
    ['the same anchor twice', [...notes, ...notes], undefined],
    [
      'one broken entry beside a valid one',
      [...notes, { ...notes[0], identifier: at('family'), actions: [] }],
      undefined,
    ],
    [
      'a name no IRI can have beside a valid grant',
      wire([
        ...grants('/#manage**'),
        { identifier: at('notes/<draft>'), actions: ['read'] },
      ]),
      undefined,
    ],
  ])('reads %s as a whole or not at all', async (_name, details, expected) => {
    const { result } = await exchange(
      'refresh',
      tokens({ authorization_details: details }),
    );
    expect(result.reportedGrants).toEqual(expected);
    expect('reportedGrants' in result).toBe(expected !== undefined);
    // The refresh token is spent, so the session has to go on in every case.
    expect(result.refreshToken).toBe('replacement');
  });

  it.each(spec.refused.filter((c) => c.details.length > 0))(
    'does not trust a report with "$name"',
    async ({ details }) => {
      expect(await reported(details)).toBeUndefined();
    },
  );

  it('reads a report although the stored facts predate the support', async () => {
    for (const facts of [{ ...pod, supportsNamedAccess: false }, olderFacts]) {
      const { result } = await exchange(
        'refresh',
        tokens({ authorization_details: notes }),
        { ...binding, pod: facts },
      );
      expect(result.reportedGrants).toEqual(grants('notes#read'));
    }
  });

  it('leaves the report out of stored credentials', async () => {
    const { result } = await exchange(
      'refresh',
      tokens({ authorization_details: notes }),
    );
    const { reportedGrants, ...credentials } = result;
    expect(reportedGrants).toBeDefined();
    expect(
      parseStoredCredentials(JSON.parse(JSON.stringify(result)), binding),
    ).toEqual(credentials);
  });

  it('holds a refresh to the scopes passed in, also after a named request', async () => {
    // Asked for public-read beside the access, granted no scope at all.
    const asked: OAuthBinding = { ...binding, scopes: ['public-read'] };
    const { result } = await exchange('code', tokens({ scope: '' }), asked);
    expect(result.scopes).toEqual([]);
    const widened = tokens({}, 'public-read');
    await expect(
      exchange('refresh', widened, { ...asked, scopes: result.scopes }),
    ).rejects.toMatchObject({
      reason: { problem: 'claims', field: 'continuity' },
    });
  });
});

describe('grantsCover', () => {
  it.each(
    spec.returning.filter((c) => c.client === 'did:web' && c.prompt === 'none'),
  )('agrees with a silent answer: $name', ({ holds, names, answer }) => {
    expect(grantsCover(grants(...holds), grants(...names))).toBe(
      answer === 'code',
    );
  });

  it.each<[readonly string[], readonly string[], boolean]>([
    [['family#read**'], ['family#read'], true],
    [['family#read**'], ['family/trip#read**'], true],
    [['family#write**'], ['family/trip#write'], true],
    [['family#read'], ['family#read**'], false],
    [['family#read'], ['family/trip#read'], false],
    [['family/trip#read**'], ['family#read'], false],
    [['family#read**'], ['family-archive#read'], false],
    // Each right stands on its own.
    [['family#manage**'], ['family#read'], false],
    [['family#write**'], ['family#read'], false],
    [['family#read**'], ['family#read', 'family#write'], false],
    [['family#read', 'family#write'], ['family#read', 'family#write'], true],
    // The whole Pod, which no list of its Contexts replaces.
    [['/#read**'], ['family/trip#read**'], true],
    [['/#manage**'], ['/#manage**'], true],
    [['family#manage**', 'notes#manage**'], ['/#manage**'], false],
    [[], ['family#read'], false],
  ])('%j for %j is %s', (held, wanted, covered) => {
    expect(grantsCover(grants(...held), grants(...wanted))).toBe(covered);
  });

  it('is false without a report, a request or a valid identifier', () => {
    const all = grants('/#read**', '/#manage**');
    expect(grantsCover(undefined, grants('notes#read'))).toBe(false);
    expect(grantsCover(all, [])).toBe(false);
    expect(grantsCover(all, [{ identifier: at('notes'), actions: [] }])).toBe(
      false,
    );
    for (const identifier of [
      at('family/../private'),
      at('family/'),
      at('caf%C3%A9'),
      `${POD}/notes`,
      '/_system/contexts',
      '',
    ])
      expect(
        grantsCover(
          [...all, { identifier, actions: ['read**'] }],
          [{ identifier, actions: ['read**'] }],
        ),
        identifier,
      ).toBe(false);
  });

  it('is false when an entry is missing from the request', () => {
    const [notes] = grants('notes#read');
    const partly = new Array<ContextAccess>(2);
    partly[0] = notes!;
    for (const access of [
      new Array<ContextAccess>(1),
      partly,
      [notes, undefined] as ContextAccess[],
      [{}] as ContextAccess[],
    ])
      for (const report of [undefined, [], grants('/#read**')])
        expect(grantsCover(report, access)).toBe(false);
  });

  it('keeps Pods apart, also one whose address looks like a Context', () => {
    const bob = 'https://example.org/bob/_system/contexts/notes';
    expect(
      grantsCover(grants('/#read**'), [{ identifier: bob, actions: ['read'] }]),
    ).toBe(false);
    const nested = `${at('family/app')}/_system/contexts/notes`;
    expect(
      grantsCover(grants('family#read**', '/#read**'), [
        { identifier: nested, actions: ['read'] },
      ]),
    ).toBe(false);
    expect(
      grantsCover(
        [{ identifier: nested, actions: ['read'] }],
        [{ identifier: nested, actions: ['read'] }],
      ),
    ).toBe(true);
  });
});
