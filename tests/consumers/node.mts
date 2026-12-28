import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';

// Importing a package must not start discovery or open browser facilities.
const originalFetch = globalThis.fetch;
let requests = 0;
globalThis.fetch = (...args) => {
  requests += 1;
  return originalFetch(...args);
};
const { bearer, createPod, decodeCatalogue } =
  await import('@sempods/client-sdk');
const {
  discoverPod,
  exchangeAuthorization,
  grantsCover,
  prepareAuthorization,
} = await import('@sempods/client-sdk/oauth');
const { accessList } = await import('@sempods/client-sdk/oauth/host');
const {
  classifyDate,
  createResourceEditor,
  dateTime,
  fields,
  listSubjects,
  newSubjectIri,
  prepareCreation,
  text,
} = await import('@sempods/client-sdk/edit');
const { createLocale } = await import('@sempods/app-sdk');
assert.equal(requests, 0);
assert.equal(
  createLocale({ locale: 'de-DE' }).format.number(1234.5),
  '1.234,5',
);
// The memory Pod of the testing entry answers from the app's own store and
// never reaches the network.
const { createMemoryPod } = await import('@sempods/app-sdk/testing');
const memory = createMemoryPod({
  query: ({ accept }) =>
    accept === 'application/ld+json'
      ? JSON.stringify([{ '@id': 'urn:memory' }])
      : JSON.stringify({ head: { vars: [] }, results: { bindings: [] } }),
});
assert.deepEqual(await memory.sparql.construct('CONSTRUCT {} WHERE {}'), {
  kind: 'ok',
  body: [{ '@id': 'urn:memory' }],
});
memory.changeGrants();
assert.equal(memory.getSnapshot().revision, 1);
assert.equal(requests, 0);
// One classification of stored dates; the formatters return undefined for
// what they cannot show.
assert.deepEqual(classifyDate('2026-10-05+02:00'), {
  kind: 'day',
  year: 2026,
  month: 10,
  day: 5,
  timeZone: '+02:00',
});
const endOfDay = classifyDate('2026-10-05T24:00:00Z');
assert.equal(
  endOfDay.kind === 'instant' ? endOfDay.epochMilliseconds : undefined,
  Date.UTC(2026, 9, 6),
);
assert.equal(classifyDate('2026-02-30').kind, 'unsupported');
const shownDay: string | undefined = createLocale({
  locale: 'de-DE',
}).format.dateOnly('2026-02-30');
assert.equal(shownDay, undefined);
assert.equal(
  decodeCatalogue(
    {
      '@id': 'https://pod.example/alice/_system/contexts',
      '@type': [
        'http://www.w3.org/ns/sparql-service-description#GraphCollection',
      ],
    },
    'https://pod.example/alice',
  ).length,
  0,
);

function noDomTypes() {
  // @ts-expect-error This consumer has Node types only, no DOM library.
  return window.document;
}
void noDomTypes;
const routes: string[] = [];
const server = createServer((req, res) => {
  assert.equal(req.headers.cookie, undefined);
  routes.push(`${req.method} ${(req.url ?? '').split('?')[0]}`);
  const pod = `http://${req.headers.host}/alice`;
  const task = `${pod}/tasks/1`;
  const resourcePath = `/alice/_system/resources/${Buffer.from(task, 'utf8').toString('base64url')}`;
  if ((req.url ?? '').startsWith(resourcePath)) {
    // Data requests carry the bearer; discovery requests never do.
    assert.equal(req.headers.authorization, 'Bearer node-token');
    assert.equal(
      new URL(req.url ?? '', pod).searchParams.get('context'),
      `${pod}/_system/contexts/tasks`,
    );
    if (req.method === 'GET') {
      res.writeHead(200, {
        'content-type': 'application/ld+json',
        etag: '"v1"',
      });
      res.end(JSON.stringify({ '@id': task }));
    } else {
      res.writeHead(req.headers['if-match'] === '"v1"' ? 204 : 412);
      res.end();
    }
    return;
  }
  if (req.url === '/alice/_system/sparql/query') {
    assert.equal(req.method, 'POST');
    assert.equal(req.headers.authorization, 'Bearer node-token');
    assert.equal(req.headers['content-type'], 'application/sparql-query');
    const select = req.headers.accept === 'application/sparql-results+json';
    assert.ok(select || req.headers.accept === 'application/ld+json');
    res.writeHead(200, {
      'content-type': select
        ? 'application/sparql-results+json'
        : 'application/ld+json',
    });
    res.end(
      JSON.stringify(
        select
          ? {
              head: { vars: ['title', 'unbound'] },
              results: {
                bindings: [{ title: { type: 'literal', value: 'Overview' } }],
              },
            }
          : [{ '@id': task }],
      ),
    );
    return;
  }
  if (req.url === '/alice/_system/contexts/tasks') {
    // A Context description (SPS-CTX-032) is read with the caller's bearer.
    assert.equal(req.headers.authorization, 'Bearer node-token');
    const context = `${pod}/_system/contexts/tasks`;
    res.writeHead(200, { 'content-type': 'application/ld+json' });
    res.end(
      JSON.stringify({
        '@id': context,
        '@type': ['http://www.w3.org/ns/sparql-service-description#NamedGraph'],
        'http://www.w3.org/ns/sparql-service-description#name': [
          { '@id': context },
        ],
        'https://schema.sempods.org/public': [{ '@value': false }],
        'http://www.w3.org/2000/01/rdf-schema#label': [
          { '@value': 'Aufgaben' },
        ],
      }),
    );
    return;
  }
  assert.equal(req.headers.authorization, undefined);
  const resource = {
    resource: pod,
    authorization_servers: [pod],
    bearer_methods_supported: ['header'],
  };
  const authorization = {
    issuer: pod,
    authorization_endpoint: `${pod}/authorize`,
    token_endpoint: `${pod}/token`,
    registration_endpoint: `${pod}/register`,
    jwks_uri: `${pod}/jwks`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code'],
    token_endpoint_auth_methods_supported: ['none'],
    code_challenge_methods_supported: ['S256'],
    authorization_details_types_supported: [
      'https://schema.sempods.org/authorization/context-access',
    ],
  };
  const body =
    req.url === '/alice/.well-known/oauth-protected-resource'
      ? resource
      : req.url === '/alice/.well-known/oauth-authorization-server'
        ? authorization
        : null;
  res.writeHead(body ? 200 : 404, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
try {
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const pod = `http://127.0.0.1:${address.port}/alice`;
  const discovery = await discoverPod(pod, { development: 'loopback-http' });
  assert.equal(discovery.issuer, pod);
  assert.equal(discovery.endpoints.token, `${pod}/token`);
  assert.equal(discovery.scopes.resource, null);
  assert.equal(discovery.supportsRefreshToken, false);
  assert.equal(requests, 2);
  const binding = {
    pod: discovery,
    client: {
      kind: 'did-web',
      clientId: 'did:web:app.example',
      podUrl: pod,
      issuer: pod,
      redirectUri: 'https://app.example/callback',
    },
    scopes: ['tasks'],
  } as const;
  const authorization = await prepareAuthorization(binding, {
    development: 'loopback-http',
  });
  assert.equal(new URL(authorization.url).searchParams.get('scope'), 'tasks');
  assert.equal('connectionId' in authorization.attempt, false);
  assert.equal('expiresAt' in authorization.attempt, false);
  assert.equal('access' in authorization.attempt, false);
  // Named access through the packed entries.
  const access = [
    { identifier: `${pod}/_system/contexts/tasks`, actions: ['read'] },
  ] as const;
  const named = await prepareAuthorization(
    { ...binding, scopes: [] },
    { access, development: 'loopback-http' },
  );
  assert.equal(new URL(named.url).searchParams.has('scope'), false);
  assert.deepEqual(named.attempt.access, access);
  assert.deepEqual(accessList(named.attempt.access, pod), access);
  assert.equal(requests, 2); // Preparation is portable computation, without browser/storage/I/O.
  for (const [attempt, details, reported] of [
    [authorization.attempt, undefined, undefined],
    [
      named.attempt,
      [
        {
          type: 'https://schema.sempods.org/authorization/context-access',
          identifier: `${pod}/_system/contexts`,
          actions: ['read**'],
        },
      ],
      [{ identifier: `${pod}/_system/contexts`, actions: ['read**'] }],
    ],
  ] as const) {
    const part = (value: unknown) =>
      Buffer.from(JSON.stringify(value)).toString('base64url');
    const now = Math.floor(Date.now() / 1000);
    const token = [
      part({ alg: 'RS256' }),
      part({
        iss: pod,
        client_id: binding.client.clientId,
        sub: 'urn:person:me',
        iat: now,
        exp: now + 60,
        scope: '',
      }),
      'c2ln',
    ].join('.');
    const result = await exchangeAuthorization(
      attempt,
      new URL(
        `${binding.client.redirectUri}?code=fixture&state=${attempt.state}`,
      ),
      {
        development: 'loopback-http',
        fetch: async () =>
          Response.json({
            access_token: token,
            token_type: 'Bearer',
            ...(details ? { authorization_details: details } : {}),
          }),
      },
    );
    assert.deepEqual(result.reportedGrants, reported);
    assert.equal(
      grantsCover(result.reportedGrants, access),
      reported !== undefined,
    );
  }

  const tasksPod = createPod(pod, {
    auth: bearer('node-token'),
    development: 'loopback-http',
  });
  const overview = await tasksPod.sparql.select(
    'SELECT ?title ?unbound WHERE { ?s ?p ?title }',
  );
  assert.ok(overview.kind === 'ok');
  assert.deepEqual(overview.body.variables, ['title', 'unbound']);
  assert.deepEqual(overview.body.rows[0]?.['title'], {
    type: 'literal',
    value: 'Overview',
  });
  assert.equal(overview.body.rows[0]?.['unbound'], undefined);
  const graph = await tasksPod.sparql.construct('CONSTRUCT WHERE { ?s ?p ?o }');
  assert.ok(graph.kind === 'ok');
  assert.deepEqual(graph.body, [{ '@id': `${pod}/tasks/1` }]);
  assert.equal(routes.length, 4); // Discovery + two queries; no Context enumeration.
  const described = await tasksPod.contextDescription(
    `${pod}/_system/contexts/tasks`,
  );
  assert.ok(described.kind === 'ok');
  assert.equal(described.body.label, 'Aufgaben');
  assert.equal(described.body.public, false);
  const tasks = tasksPod.context(`${pod}/_system/contexts/tasks`);
  // Invalid input is rejected before dispatch; installed edit outcomes keep
  // the structured failure without requiring browser types or React.
  const invalidCreation = await prepareCreation(tasks, 'relative', {}).run();
  assert.equal(invalidCreation.kind, 'not-created');
  assert.ok(invalidCreation.kind === 'not-created');
  assert.equal(invalidCreation.reason, invalidCreation.problem.kind);
  assert.deepEqual(invalidCreation.problem, {
    kind: 'failure',
    failure: { code: 'invalid-argument', argument: 'iri' },
  });
  const read = await tasks.subjects.get(`${pod}/tasks/1`);
  assert.ok(read.kind === 'ok');
  assert.equal(read.etag, '"v1"');
  assert.deepEqual(
    await tasks.subjects.patch(
      `${pod}/tasks/1`,
      { 'https://schema.org/name': [{ '@value': 'Done' }] },
      { ifMatch: read.etag },
    ),
    { kind: 'applied', status: 204 },
  );
  assert.deepEqual(
    await tasks.subjects.patch(`${pod}/tasks/1`, {}, { ifMatch: '"old"' }),
    { kind: 'precondition-failed' },
  );
  // The packed edit entry opens the same resource through the client view.
  const editor = createResourceEditor(
    tasks,
    `${pod}/tasks/1`,
    fields({ title: text('https://schema.org/name', { language: null }) }),
  );
  await editor.loaded;
  assert.equal(editor.state.phase, 'ready');
  assert.equal(typeof listSubjects, 'function');
  assert.match(
    newSubjectIri(tasks, 'tasks'),
    /^http:\/\/127\.0\.0\.1:\d+\/alice\/tasks\//,
  );
  assert.deepEqual(editor.state.draft, { title: '' });
  editor.dispose();
  // Typed literals through the packed declarations: optional reads as null.
  const timed = fields({
    end: dateTime('https://schema.org/endTime', { optional: true }),
  });
  const end: string | null = timed.read({}).end;
  assert.equal(end, null);
  assert.equal(timed.valid?.({ end: '2026-10-05T09:30' }), false);
  assert.deepEqual(timed.patch({}, { end: '2026-10-05T09:30:00+02:00' }), {
    'https://schema.org/endTime': [
      {
        '@value': '2026-10-05T09:30:00+02:00',
        '@type': 'http://www.w3.org/2001/XMLSchema#dateTime',
      },
    ],
  });
  assert.equal(routes.length, 9);
  assert.deepEqual(routes.slice(0, 2), [
    'GET /alice/.well-known/oauth-protected-resource',
    'GET /alice/.well-known/oauth-authorization-server',
  ]);
} finally {
  globalThis.fetch = originalFetch;
  server.closeAllConnections();
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
}
console.log(
  'Packed Node ESM, Node-only declarations, loopback discovery, a context description, a conditional read/write and the edit entry passed.',
);
