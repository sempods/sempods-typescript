/* global document, window, navigator, URLSearchParams, sessionStorage, indexedDB, IDBObjectStore, DOMException */
import assert from 'node:assert/strict';
import { podActions, podActionsButton } from './pod-actions.mjs';
import { execFileSync } from 'node:child_process';
import {
  cp,
  lstat,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from 'node:fs/promises';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import {
  prepareWidgets,
  widgetData,
  checkWidgets,
} from './widget-consumer.mjs';

const root = process.cwd();
/**
 * The published app-sdk beside the packed one (#393): 0.8.0 is the last release
 * that stores a re-authorization as `authorizing` with its session as
 * `previous`; 0.9.0 already stores it as `pending` beside the session.
 */
const released = '0.8.0';
const temp = await mkdtemp(join(tmpdir(), 'sempods-runtime-'));
let browser;
let server;
try {
  // The copied recipes are built from the UI kit.
  for (const name of ['client-sdk', 'app-sdk', 'app-ui'])
    execFileSync('pnpm', ['pack', '--pack-destination', temp], {
      cwd: join(root, 'packages', name),
      stdio: 'pipe',
    });
  const dependencies = {};
  for (const name of await readdir(temp)) {
    if (!name.endsWith('.tgz')) continue;
    const manifest = JSON.parse(
      execFileSync('tar', ['-xOf', join(temp, name), 'package/package.json'], {
        encoding: 'utf8',
      }),
    );
    dependencies[manifest.name] = 'file:' + join(temp, name);
  }
  const tools = JSON.parse(
    await readFile(join(root, 'package.json'), 'utf8'),
  ).devDependencies;
  dependencies.react = tools.react;
  dependencies['react-dom'] = tools['react-dom'];
  dependencies['released-app-sdk'] = `npm:@sempods/app-sdk@${released}`;
  await writeFile(
    join(temp, 'package.json'),
    JSON.stringify({
      private: true,
      type: 'module',
      dependencies,
      devDependencies: {
        typescript: tools.typescript,
        '@types/react': tools['@types/react'],
        '@types/react-dom': tools['@types/react-dom'],
      },
    }),
  );
  execFileSync(
    'npm',
    ['install', '--ignore-scripts', '--no-audit', '--no-fund'],
    { cwd: temp, stdio: 'pipe' },
  );
  // This React app compiles and runs the SDK without the optional public reader.
  await assert.rejects(lstat(join(temp, 'node_modules/@sempods/web-mcp')), {
    code: 'ENOENT',
  });
  await cp(
    join(root, 'tests/runtime-browser/consumer.ts'),
    join(temp, 'consumer.ts'),
  );
  await cp(
    join(root, 'tests/runtime-browser/preset.tsx'),
    join(temp, 'preset.tsx'),
  );
  await cp(
    join(
      temp,
      'node_modules/@sempods/app-sdk/examples/todo/recipes/feedback.tsx',
    ),
    join(temp, 'feedback.tsx'),
  );
  await cp(
    join(root, 'tests/runtime-browser/legacy.ts'),
    join(temp, 'legacy.ts'),
  );
  await cp(
    join(root, 'tests/runtime-browser/overview.tsx'),
    join(temp, 'overview.tsx'),
  );
  await cp(
    join(root, 'examples/todo/recipes/pod-overview.tsx'),
    join(temp, 'pod-overview.tsx'),
  );
  await cp(
    join(root, 'examples/todo/recipes/overview-toggle.tsx'),
    join(temp, 'overview-toggle.tsx'),
  );
  await cp(
    join(root, 'examples/todo/recipes/task-with-note.tsx'),
    join(temp, 'task-with-note.tsx'),
  );
  await writeFile(
    join(temp, 'tsconfig.json'),
    JSON.stringify({
      compilerOptions: {
        module: 'ESNext',
        moduleResolution: 'Bundler',
        target: 'ES2022',
        lib: ['ES2022', 'DOM'],
        types: [],
        strict: true,
        skipLibCheck: false,
        noEmit: true,
        jsx: 'react-jsx',
      },
      files: ['consumer.ts', 'legacy.ts', 'preset.tsx', 'overview.tsx'],
    }),
  );
  execFileSync(
    process.execPath,
    ['node_modules/typescript/bin/tsc', '-p', 'tsconfig.json'],
    { cwd: temp, stdio: 'inherit' },
  );
  const bundle = await build({
    absWorkingDir: temp,
    entryPoints: ['consumer.ts'],
    bundle: true,
    platform: 'browser',
    format: 'esm',
    write: false,
    metafile: true,
  });
  assert.ok(
    Object.keys(bundle.metafile.inputs).every((path) => !path.includes(root)),
  );
  // The released SDK's page, bundled against that SDK and its own client-sdk
  // dependency, none of them packed here.
  const legacyBundle = await build({
    absWorkingDir: temp,
    entryPoints: ['legacy.ts'],
    alias: { '@sempods/app-sdk': 'released-app-sdk' },
    bundle: true,
    platform: 'browser',
    format: 'esm',
    write: false,
    metafile: true,
  });
  const legacyInputs = Object.keys(legacyBundle.metafile.inputs);
  assert.ok(legacyInputs.every((path) => !path.includes(root)));
  assert.ok(
    legacyInputs.some((path) =>
      path.startsWith('node_modules/released-app-sdk/dist/runtime/'),
    ),
  );
  assert.ok(
    legacyInputs.every((path) => !path.startsWith('node_modules/@sempods/')),
  );
  assert.equal(
    JSON.parse(
      await readFile(
        join(temp, 'node_modules/released-app-sdk/package.json'),
        'utf8',
      ),
    ).version,
    released,
  );
  const presetBundle = await build({
    absWorkingDir: temp,
    entryPoints: ['preset.tsx'],
    bundle: true,
    platform: 'browser',
    format: 'esm',
    write: false,
    metafile: true,
  });
  assert.ok(
    Object.keys(presetBundle.metafile.inputs).every(
      (path) => !path.includes(root),
    ),
  );
  const widgets = await prepareWidgets(root, temp);
  const overviewBundle = await build({
    absWorkingDir: temp,
    entryPoints: ['overview.tsx'],
    bundle: true,
    platform: 'browser',
    format: 'esm',
    write: false,
    metafile: true,
  });
  assert.ok(
    Object.keys(overviewBundle.metafile.inputs).every(
      (path) => !path.includes(root),
    ),
  );
  const widgetFixture = widgetData();
  const clients = new Map();
  const codes = new Map();
  const grants = new Map();
  const traffic = [];
  const serverErrors = [];
  let registrations = 0;
  let exchanges = 0;
  /**
   * The next consent answer: denied, left open (no redirect back), or never
   * answered (`hang`, a navigation that keeps loading).
   */
  let consent;
  const hanging = [];
  let refreshes = 0;
  let overviewRefuse = false;
  /** Refuses the next Pod read with an expired token, so the SDK renews. */
  let refuseNext = false;
  /** Which SDK the `mixed` app's pages load: the packed one or the released one. */
  let mixedSdk = 'packed';
  /** A failing discovery status for the delayed Pod: 503 is transient, 404 is not. */
  let delayedOffline = 0;
  let delayedScope = 'tasks';
  let slowCatalogueFailing = false;
  // The expiring Pod issues short-lived tokens and refuses them after expiry,
  // without a challenge ('none') or with `Bearer error="invalid_token"`.
  const expiringLifetime = 4;
  const accessExpiry = new Map();
  let expiringChallenge = 'none';
  let expiringRefusal = false;
  let expiredRejections = 0;
  // The overview recipe's editable note, read and written only inside its Context.
  let overviewNote = {
    '@id': 'urn:overview-note',
    '@type': ['urn:Note'],
    'urn:note:title': [{ '@value': 'First note' }],
  };
  let overviewNoteVersion = 1;
  let overviewNoteWrites = 0;
  // Notes created in the overview Pod's second Context, by IRI.
  const overviewCreated = new Map();
  let settingsBody;
  const settingsWrites = [];
  const feedbackWrites = [];
  // The one-click recipe's task, ticked in its own Context (#134, #136).
  let toggleTask = {
    status: 'https://schema.org/PotentialActionStatus',
    version: 1,
  };
  const toggleWrites = [];
  // The task-with-note recipe's creations, and whether notes are refused.
  const splitCreated = [];
  let splitRefuseNotes = false;
  let toggleConflict = false;
  const toggleBody = () => ({
    '@id': 'urn:toggle-task',
    '@type': ['https://schema.org/Action'],
    'https://schema.org/name': [{ '@value': 'Buy milk' }],
    'https://schema.org/actionStatus': [{ '@id': toggleTask.status }],
  });
  /** The subject IRI a `/_system/resources/` URL addresses. */
  const resourceIri = (url) =>
    Buffer.from(url.pathname.split('/').at(-1), 'base64url').toString();
  let writeMode = 'normal';
  let writes = 0;
  let version = 1;
  let task = {
    '@id': 'urn:fixture-task',
    'https://schema.org/name': [
      { '@value': 'Original', '@language': 'en' },
      { '@value': 'Original DE', '@language': 'de' },
    ],
  };
  const encode = (value) =>
    Buffer.from(JSON.stringify(value)).toString('base64url');
  function token(base, client, scope = 'tasks', lifetime = 3600) {
    const now = Math.floor(Date.now() / 1000);
    const issued =
      encode({ alg: 'RS256' }) +
      '.' +
      encode({
        iss: base,
        client_id: client,
        sub: base + '/person',
        iat: now,
        exp: now + lifetime,
        scope,
      }) +
      '.c2lnbmF0dXJl';
    accessExpiry.set(issued, (now + lifetime) * 1000);
    return issued;
  }
  server = createServer(async (req, res) => {
    try {
      const origin = 'http://' + req.headers.host;
      const url = new URL(req.url, origin);
      const name = url.pathname.split('/')[1];
      const base = origin + '/' + name;
      traffic.push({
        path: url.pathname,
        cookie: req.headers.cookie,
        authorization: req.headers.authorization,
      });
      const json = (body, status = 200, headers = {}) => {
        res.writeHead(status, {
          'content-type': 'application/json',
          ...headers,
        });
        res.end(JSON.stringify(body));
      };
      // A page request that answers late, in flight while the page stays.
      if (url.pathname === '/slow') {
        await new Promise((resolve) => setTimeout(resolve, 1500));
        json({ slow: true });
        return;
      }
      if (url.pathname === '/app' || url.pathname === '/callback') {
        res.writeHead(200, {
          'content-type': 'text/html',
          'set-cookie': 'ambient=owner; Path=/',
        });
        if (
          url.searchParams.get('identity') === 'overview' ||
          url.searchParams.get('identity') === 'expiring' ||
          url.searchParams.get('identity') === 'toggle' ||
          url.searchParams.get('identity') === 'split'
        ) {
          res.end(
            '<html><div id="app"></div><script type="module" src="/overview.js"></script></html>',
          );
          return;
        }
        if (url.searchParams.get('identity') === 'widgets') {
          res.end(
            '<html style="color-scheme: light dark"><meta name="viewport" content="width=device-width,initial-scale=1"><div id="app"></div><script type="module" src="' +
              (url.searchParams.has('duplicate')
                ? '/widgets-duplicate.js'
                : '/widgets.js') +
              '"></script></html>',
          );
          return;
        }
        if (
          url.searchParams.get('identity') === 'preset' ||
          url.searchParams.get('identity')?.startsWith('access-') ||
          url.searchParams.get('identity')?.startsWith('signout-')
        ) {
          res.end(
            '<html style="color-scheme: light dark"><meta name="viewport" content="width=device-width,initial-scale=1"><div id="app"></div><script type="module" src="/preset.js"></script></html>',
          );
          return;
        }
        res.end(
          '<button id="alice">Alice</button><button id="bob">Bob</button><button id="login">Login</button><pre></pre><script type="module" src="' +
            (url.searchParams.get('identity') === 'mixed' &&
            mixedSdk === 'released'
              ? '/legacy.js'
              : '/consumer.js') +
            '"></script>',
        );
        return;
      }
      if (url.pathname === '/legacy.js') {
        res.writeHead(200, { 'content-type': 'text/javascript' });
        res.end(legacyBundle.outputFiles[0].text);
        return;
      }
      if (
        url.pathname === '/widgets.js' ||
        url.pathname === '/widgets-duplicate.js'
      ) {
        res.writeHead(200, { 'content-type': 'text/javascript' });
        res.end(
          url.pathname === '/widgets.js' ? widgets.js : widgets.duplicateJs,
        );
        return;
      }
      if (url.pathname === '/preset.js') {
        res.writeHead(200, { 'content-type': 'text/javascript' });
        res.end(presetBundle.outputFiles[0].text);
        return;
      }
      if (url.pathname === '/overview.js') {
        res.writeHead(200, { 'content-type': 'text/javascript' });
        res.end(overviewBundle.outputFiles[0].text);
        return;
      }
      if (url.pathname === '/consumer.js') {
        res.writeHead(200, { 'content-type': 'text/javascript' });
        res.end(bundle.outputFiles[0].text);
        return;
      }
      // The delayed Pod answers discovery slowly, so its reader becomes
      // readable only after a delay, both after the callback and on restore.
      if (name === 'delayed' && url.pathname.includes('/.well-known/')) {
        if (delayedOffline) {
          res.writeHead(delayedOffline);
          res.end();
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 400));
      }
      if (url.pathname.endsWith('/.well-known/oauth-protected-resource')) {
        json({
          resource: base,
          authorization_servers: [base],
          bearer_methods_supported: ['header'],
        });
        return;
      }
      if (url.pathname.endsWith('/.well-known/oauth-authorization-server')) {
        json({
          issuer: base,
          authorization_response_iss_parameter_supported: true,
          authorization_endpoint: base + '/_system/auth/authorize',
          token_endpoint: base + '/_system/auth/token',
          registration_endpoint: base + '/_system/auth/register',
          jwks_uri: base + '/_system/auth/jwks.json',
          response_types_supported: ['code'],
          grant_types_supported: ['authorization_code', 'refresh_token'],
          token_endpoint_auth_methods_supported: ['none'],
          code_challenge_methods_supported: ['S256'],
        });
        return;
      }
      if (url.pathname.endsWith('/authorize')) {
        const redirect = new URL(url.searchParams.get('redirect_uri'));
        const answer = consent;
        consent = undefined;
        if (answer === 'open') {
          res.writeHead(200, { 'content-type': 'text/html' });
          res.end('<p>Consent</p>');
          return;
        }
        if (answer === 'hang') {
          hanging.push(res);
          return;
        }
        if (answer === 'deny') {
          redirect.searchParams.set('error', 'access_denied');
          redirect.searchParams.set('error_description', 'cancelled');
        } else if (name === 'refusing') {
          // A legitimate, state-bound OAuth error with untrusted free text.
          redirect.searchParams.set('error', 'login_required');
          redirect.searchParams.set(
            'error_description',
            'You are not signed in to the app',
          );
        } else {
          const code = 'code-' + codes.size;
          codes.set(code, {
            base,
            client: url.searchParams.get('client_id'),
            challenge: url.searchParams.get('code_challenge'),
            redirect: url.searchParams.get('redirect_uri'),
          });
          redirect.searchParams.set('code', code);
        }
        redirect.searchParams.set('iss', base);
        redirect.searchParams.set('state', url.searchParams.get('state'));
        res.writeHead(302, { location: redirect.href });
        res.end();
        return;
      }
      let body = '';
      for await (const chunk of req) body += chunk;
      if (url.pathname.endsWith('/register')) {
        const metadata = JSON.parse(body);
        const clientId = 'dyn:' + ++registrations;
        clients.set(clientId, metadata);
        json({ ...metadata, client_id: clientId }, 201);
        return;
      }
      if (url.pathname.endsWith('/token')) {
        const params = new URLSearchParams(body);
        const client = params.get('client_id');
        assert.equal(req.headers.cookie, undefined);
        if (params.get('grant_type') === 'authorization_code') {
          const code = codes.get(params.get('code'));
          codes.delete(params.get('code'));
          assert.ok(code);
          assert.equal(code.base, base);
          assert.equal(code.client, client);
          assert.equal(params.get('redirect_uri'), code.redirect);
          assert.equal(
            createHash('sha256')
              .update(params.get('code_verifier'))
              .digest('base64url'),
            code.challenge,
          );
          exchanges++;
        } else {
          const previous = grants.get(params.get('refresh_token'));
          assert.deepEqual(previous, { base, client });
          grants.delete(params.get('refresh_token'));
          refreshes++;
          if (name === 'expiring-pod' && expiringRefusal) {
            json({ error: 'invalid_grant' }, 400);
            return;
          }
        }
        const rotated = 'refresh-' + (exchanges + refreshes);
        grants.set(rotated, { base, client });
        const expiring = name === 'expiring-pod';
        json({
          access_token: token(
            base,
            client,
            name === 'widgets-pod' ||
              name === 'overview-pod' ||
              name === 'toggle-pod' ||
              name === 'split-pod' ||
              expiring
              ? ''
              : name === 'delayed'
                ? delayedScope
                : 'tasks',
            expiring ? expiringLifetime : 3600,
          ),
          token_type: 'Bearer',
          refresh_token: rotated,
          ...(expiring ? { expires_in: expiringLifetime } : {}),
        });
        return;
      }
      if (widgetFixture.handle(req, url, body, json)) return;
      if (url.pathname.endsWith('/_system/contexts')) {
        assert.equal(req.headers.cookie, undefined);
        assert.ok(req.headers.authorization?.startsWith('Bearer '));
        if (name === 'slowcat') {
          await new Promise((resolve) => setTimeout(resolve, 400));
          if (slowCatalogueFailing) {
            res.writeHead(503);
            res.end();
            return;
          }
        }
        json({
          '@id': base + '/_system/contexts',
          '@type': [
            'http://www.w3.org/ns/sparql-service-description#GraphCollection',
          ],
          ['http://www.w3.org/ns/sparql-service-description#namedGraph']: [
            { '@id': base + '/_system/contexts/work' },
            // The overview Pod's second Context holds a note in another Context.
            ...(name === 'overview-pod' || name === 'split-pod'
              ? [{ '@id': base + '/_system/contexts/notes' }]
              : []),
          ],
          ['https://schema.sempods.org/readableContext']: [
            ...(name === 'inbox-pod'
              ? []
              : [{ '@id': base + '/_system/contexts/work' }]),
            ...(name === 'overview-pod' || name === 'split-pod'
              ? [{ '@id': base + '/_system/contexts/notes' }]
              : []),
          ],
          ['https://schema.sempods.org/writableContext']: [
            { '@id': base + '/_system/contexts/work' },
            ...(name === 'overview-pod' || name === 'split-pod'
              ? [{ '@id': base + '/_system/contexts/notes' }]
              : []),
          ],
        });
        return;
      }
      if (
        name === 'toggle-pod' &&
        url.pathname.includes('/_system/resources/')
      ) {
        assert.equal(req.headers.cookie, undefined);
        assert.ok(req.headers.authorization?.startsWith('Bearer '));
        assert.equal(
          url.searchParams.get('context'),
          base + '/_system/contexts/work',
        );
        assert.equal(resourceIri(url), 'urn:toggle-task');
        if (req.method === 'GET') {
          json(toggleBody(), 200, { etag: `"t${toggleTask.version}"` });
          return;
        }
        assert.equal(req.method, 'PATCH');
        toggleWrites.push(req.headers['if-match']);
        if (toggleConflict) {
          // Another writer changed the task since it was read.
          toggleTask = { ...toggleTask, version: toggleTask.version + 1 };
          json({}, 412);
          return;
        }
        if (req.headers['if-match'] !== `"t${toggleTask.version}"`) {
          json({}, 412);
          return;
        }
        toggleTask = {
          status: body.includes('CompletedActionStatus')
            ? 'https://schema.org/CompletedActionStatus'
            : 'https://schema.org/PotentialActionStatus',
          version: toggleTask.version + 1,
        };
        res.writeHead(204);
        res.end();
        return;
      }
      if (
        name === 'split-pod' &&
        url.pathname.includes('/_system/resources/')
      ) {
        // Only creations, each exactly once; notes may be refused.
        assert.equal(req.headers.cookie, undefined);
        assert.equal(req.method, 'PUT');
        assert.equal(req.headers['if-none-match'], '*');
        const iri = resourceIri(url);
        const context = url.searchParams.get('context');
        assert.equal(
          splitCreated.some((created) => created.iri === iri),
          false,
        );
        if (splitRefuseNotes && context === base + '/_system/contexts/notes') {
          res.writeHead(403);
          res.end();
          return;
        }
        splitCreated.push({ iri, context, body: JSON.parse(body) });
        res.writeHead(201);
        res.end();
        return;
      }
      if (
        name === 'overview-pod' &&
        url.pathname.includes('/_system/resources/') &&
        url.searchParams.get('context') === base + '/_system/contexts/notes'
      ) {
        // Only creations land in the second Context, each exactly once.
        assert.equal(req.headers.cookie, undefined);
        assert.ok(req.headers.authorization?.startsWith('Bearer '));
        assert.equal(req.method, 'PUT');
        assert.equal(req.headers['if-none-match'], '*');
        const iri = resourceIri(url);
        assert.equal(overviewCreated.has(iri), false);
        overviewCreated.set(iri, JSON.parse(body));
        res.writeHead(201);
        res.end();
        return;
      }
      if (
        name === 'overview-pod' &&
        url.pathname.includes('/_system/resources/')
      ) {
        assert.equal(req.headers.cookie, undefined);
        assert.ok(req.headers.authorization?.startsWith('Bearer '));
        assert.equal(
          url.searchParams.get('context'),
          base + '/_system/contexts/work',
        );
        assert.equal(resourceIri(url), 'urn:overview-note');
        if (req.method === 'GET') {
          json(overviewNote, 200, { etag: `"n${overviewNoteVersion}"` });
          return;
        }
        assert.equal(req.method, 'PATCH');
        assert.equal(req.headers['if-match'], `"n${overviewNoteVersion}"`);
        assert.equal(
          req.headers['content-type'],
          'application/merge-patch+json',
        );
        overviewNote = { ...overviewNote, ...JSON.parse(body) };
        overviewNoteVersion++;
        overviewNoteWrites++;
        res.writeHead(204);
        res.end();
        return;
      }
      if (url.pathname.includes('/_system/resources/')) {
        assert.equal(req.headers.cookie, undefined);
        assert.ok(req.headers.authorization?.startsWith('Bearer '));
        assert.equal(
          url.searchParams.get('context'),
          base + '/_system/contexts/work',
        );
        if (name === 'inbox-pod') {
          assert.equal(req.method, 'PUT');
          assert.equal(req.headers['if-none-match'], '*');
          feedbackWrites.push({ iri: resourceIri(url), body });
          // The browser loses the 201. Its address is taken on retry.
          res.writeHead(feedbackWrites.length === 1 ? 201 : 412);
          res.end();
          return;
        }
        if (resourceIri(url) === 'urn:packed-settings') {
          if (req.method === 'GET') {
            json(settingsBody, 200, { etag: '"settings-v1"' });
            return;
          }
          assert.equal(req.method, 'PUT');
          assert.equal(req.headers['if-none-match'], '*');
          const incoming = JSON.parse(body);
          assert.equal(incoming['@id'], 'urn:packed-settings');
          settingsWrites.push(incoming);
          res.writeHead(settingsBody ? 412 : 201);
          settingsBody ??= incoming;
          res.end();
          return;
        }
        assert.equal(resourceIri(url), 'urn:fixture-task');
        if (req.method === 'GET') {
          json(task, 200, { etag: `"v${version}"` });
          return;
        }
        assert.equal(req.method, 'PATCH');
        writes++;
        if (writeMode === 'conflict') {
          task = {
            ...task,
            'https://schema.org/name': [
              { '@value': 'Changed by another writer', '@language': 'en' },
              { '@value': 'Original DE', '@language': 'de' },
            ],
          };
          version++;
          writeMode = 'normal';
        }
        if (req.headers['if-match'] !== `"v${version}"`) {
          json({}, 412);
          return;
        }
        assert.equal(
          req.headers['content-type'],
          'application/merge-patch+json',
        );
        task = { ...task, ...JSON.parse(body) };
        version++;
        res.writeHead(204);
        res.end();
        return;
      }
      if (url.pathname.endsWith('/sparql/query')) {
        assert.equal(req.method, 'POST');
        assert.equal(req.headers.cookie, undefined);
        assert.ok(req.headers.authorization?.startsWith('Bearer '));
        if (name === 'expiring-pod') {
          const presented = req.headers.authorization.slice('Bearer '.length);
          assert.ok(accessExpiry.has(presented));
          if (accessExpiry.get(presented) <= Date.now()) {
            expiredRejections++;
            json(
              {},
              401,
              expiringChallenge === 'bearer'
                ? { 'www-authenticate': 'Bearer error="invalid_token"' }
                : {},
            );
            return;
          }
        }
        if (name === 'toggle-pod') {
          const context = url.searchParams.get('default-graph-uri');
          if (!context) {
            // The overview's discovery of Contexts that hold the type.
            json(
              {
                head: { vars: ['graph'] },
                results: {
                  bindings: [
                    {
                      graph: {
                        type: 'uri',
                        value: base + '/_system/contexts/work',
                      },
                    },
                  ],
                },
              },
              200,
              { 'content-type': 'application/sparql-results+json' },
            );
            return;
          }
          // One Context's list of tasks, as snapshots.
          assert.equal(context, base + '/_system/contexts/work');
          json([toggleBody()]);
          return;
        }
        if (name === 'overview-pod' || name === 'expiring-pod') {
          assert.equal(url.search, '');
          assert.equal(req.headers.accept, 'application/sparql-results+json');
          if (overviewRefuse) {
            overviewRefuse = false;
            json({}, 401, {
              'www-authenticate': 'Bearer error="invalid_token"',
            });
          } else
            json(
              {
                head: { vars: ['item', 'graph'] },
                results: {
                  bindings: [
                    {
                      item: { type: 'uri', value: 'urn:overview-note' },
                      graph: {
                        type: 'uri',
                        value: base + '/_system/contexts/work',
                      },
                    },
                    {
                      item: { type: 'uri', value: 'urn:second-note' },
                      graph: {
                        type: 'uri',
                        value: base + '/_system/contexts/notes',
                      },
                    },
                  ],
                },
              },
              200,
              { 'content-type': 'application/sparql-results+json' },
            );
          return;
        }
        if (url.search) {
          assert.equal(
            url.searchParams.get('default-graph-uri'),
            base + '/_system/contexts/work',
          );
          assert.equal(
            url.searchParams.get('named-graph-uri'),
            base + '/_system/contexts/work',
          );
        } else {
          assert.equal(url.searchParams.size, 0);
          if (req.headers.accept === 'application/sparql-results+json') {
            json(
              {
                head: { vars: ['task', 'unbound'] },
                results: {
                  bindings: [
                    { task: { type: 'uri', value: 'urn:fixture-task' } },
                  ],
                },
              },
              200,
              { 'content-type': 'application/sparql-results+json' },
            );
            return;
          }
        }
        if (refreshes === 0 || refuseNext) {
          refuseNext = false;
          json({}, 401, { 'www-authenticate': 'Bearer error="invalid_token"' });
        } else json([{ '@id': 'urn:fixture-task' }]);
        return;
      }
      res.writeHead(404);
      res.end();
    } catch (error) {
      // The run fails on serverErrors; the body carries no error details.
      serverErrors.push(error);
      res.writeHead(500);
      res.end();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext();
  // Exercise the installed SDK without the newer browser signal combinator.
  await context.addInitScript(() => {
    delete globalThis.AbortSignal.any;
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error));
  await page.route('**/*', (route) =>
    new URL(route.request().url()).origin === origin
      ? route.continue()
      : route.abort(),
  );
  const ready = () =>
    page.waitForFunction(() => document.body.dataset.ready === 'true');
  // Startup no longer waits for saved Pods; wait for their own restoration.
  const restored = () =>
    page.waitForFunction(() =>
      window.fixture.runtime
        .getSnapshot()
        .every((c) => c.session.kind !== 'restoring'),
    );
  await page.goto(origin + '/app?identity=dynamic');
  await ready();
  const login = async (name) => {
    await page.locator('#' + name).click();
    await page.waitForFunction(
      () =>
        window.fixture.runtime.getSnapshot().at(-1)?.session.kind ===
        'signed-out',
    );
    await Promise.all([
      page.waitForURL('**/callback?**'),
      page.locator('#login').click(),
    ]);
    await page.waitForURL('**/app?identity=dynamic');
    await ready();
  };
  await login('alice');
  assert.equal(exchanges, 1);
  const read = await page.evaluate(async () => {
    const r = window.fixture.runtime;
    return r
      .bind(r.getSnapshot()[0].id)
      .sparql.construct('CONSTRUCT {} WHERE {}');
  });
  assert.equal(read.kind, 'ok');
  assert.equal(refreshes, 1);
  const beforePodReads = traffic.length;
  const podReads = await page.evaluate(async () => {
    const runtime = window.fixture.runtime;
    const id = runtime.getSnapshot()[0].id;
    const reader = runtime.bindPod(id);
    return {
      access: reader.getSnapshot(),
      select: await reader.sparql.select(
        'SELECT ?task ?unbound WHERE { ?task ?p ?o }',
      ),
      construct: await reader.sparql.construct('CONSTRUCT {} WHERE {}'),
      cached: runtime.bindPod(id) === reader,
    };
  });
  assert.equal(podReads.cached, true);
  assert.equal(podReads.access.read, true);
  assert.deepEqual(podReads.select, {
    kind: 'ok',
    body: {
      variables: ['task', 'unbound'],
      rows: [{ task: { type: 'iri', value: 'urn:fixture-task' } }],
    },
  });
  assert.equal(podReads.construct.kind, 'ok');
  assert.equal(traffic.slice(beforePodReads).length, 2);
  assert.ok(
    traffic
      .slice(beforePodReads)
      .every((request) => request.path.endsWith('/_system/sparql/query')),
  );
  // An explicit Context binding: its own handle, scoped to that Context, and
  // the selection stays as it was.
  const beforeExplicit = traffic.length;
  const explicit = await page.evaluate(async () => {
    const runtime = window.fixture.runtime;
    const connection = runtime.getSnapshot()[0];
    const view = runtime.bindContext(connection.id, connection.selectedContext);
    return {
      contextIri: connection.selectedContext,
      distinct: view !== runtime.bind(connection.id),
      cached:
        runtime.bindContext(connection.id, connection.selectedContext) === view,
      read: view.getSnapshot().read,
      result: (await view.sparql.construct('CONSTRUCT {} WHERE {}')).kind,
      selection: runtime.getSnapshot()[0].selectedContext,
    };
  });
  assert.equal(explicit.distinct, true);
  assert.equal(explicit.cached, true);
  assert.equal(explicit.read, true);
  assert.equal(explicit.result, 'ok');
  assert.equal(explicit.selection, explicit.contextIri);
  assert.equal(traffic.slice(beforeExplicit).length, 1);

  assert.deepEqual(
    await page.evaluate(() => window.fixture.editTask('Saved')),
    {
      outcome: { kind: 'saved' },
      review: null,
      desiredObserved: null,
    },
  );
  assert.ok(
    task['https://schema.org/name'].some(
      (term) => term['@language'] === 'de' && term['@value'] === 'Original DE',
    ),
  );
  writeMode = 'conflict';
  assert.deepEqual(
    await page.evaluate(() => window.fixture.editTask('Conflicting')),
    {
      outcome: { kind: 'review' },
      review: 'changed-on-pod',
      desiredObserved: null,
    },
  );
  // Apply the real request, then withhold its response from Fetch. A raw socket
  // close can trigger Chromium's own network retry and is not deterministic.
  const loseAnswer = async (route) => {
    const request = route.request();
    if (!['PATCH', 'PUT'].includes(request.method())) return route.continue();
    // Node forwarding retains the original request headers; route.fetch would
    // add the browser context's cookies even to a credentials: 'omit' request.
    const response = await fetch(request.url(), {
      method: request.method(),
      headers: request.headers(),
      body: request.postData(),
      redirect: 'error',
    });
    assert.equal(response.status, request.method() === 'PUT' ? 201 : 204);
    await route.abort('failed');
  };
  await page.route('**/_system/resources/**', loseAnswer);
  assert.deepEqual(
    await page.evaluate(() => window.fixture.editTask('Unconfirmed')),
    {
      outcome: { kind: 'review' },
      review: 'unconfirmed',
      desiredObserved: true,
    },
  );
  await page.unroute('**/_system/resources/**', loseAnswer);
  assert.equal(writes, 3); // A lost answer never triggers an automatic write replay.
  await page.reload();
  await ready();
  assert.equal(exchanges, 1);
  // Hold Alice's restore across Bob's callback. Bob must finish without Alice.
  const aliceMetadata = origin + '/alice/.well-known/oauth-protected-resource';
  let heldRestore;
  await page.route(aliceMetadata, (route) => {
    heldRestore = route;
  });
  await login('bob');
  assert.ok(heldRestore);
  assert.deepEqual(
    await page.evaluate(() =>
      window.fixture.runtime
        .getSnapshot()
        .map((c) => [new URL(c.podUrl).pathname, c.session.kind])
        .sort(),
    ),
    [
      ['/alice', 'restoring'],
      ['/bob', 'active'],
    ],
  );
  assert.equal(
    await page.evaluate(() => window.fixture.report.interaction),
    'completed',
  );
  await page.unroute(aliceMetadata);
  await heldRestore.continue();
  await page.waitForFunction(() =>
    window.fixture.runtime
      .getSnapshot()
      .every((c) => c.session.kind === 'active'),
  );
  assert.equal(
    await page.evaluate(
      () =>
        window.fixture.runtime
          .getSnapshot()
          .filter((c) => c.session.kind === 'active').length,
    ),
    2,
  );
  // A second tab shares the durable sessions (#374): it restores both saved
  // Pods from native IndexedDB while the first tab stays signed in.
  const second = await context.newPage();
  await second.goto(origin + '/app?identity=dynamic');
  await second.waitForFunction(() => document.body.dataset.ready === 'true');
  assert.equal(
    await second.evaluate(() => window.fixture.report.storage),
    'durable',
  );
  await second.waitForFunction(
    () =>
      window.fixture.runtime.getSnapshot().length === 2 &&
      window.fixture.runtime
        .getSnapshot()
        .every((c) => c.session.kind === 'active'),
  );
  await second.close();
  await page.goto('about:blank');
  // A deployment can narrow its allowed Pods without changing the durable namespace.
  await page.goto(origin + '/app?identity=dynamic');
  await ready();
  await restored();
  const bobId = await page.evaluate(
    () =>
      window.fixture.runtime
        .getSnapshot()
        .find((c) => c.podUrl.endsWith('/bob')).id,
  );
  await page.evaluate(() => sessionStorage.setItem('fixture-policy', 'one'));
  const beforeRestricted = traffic.length;
  await page.reload();
  await ready();
  await restored();
  assert.deepEqual(
    await page.evaluate(async (bobId) => {
      const r = window.fixture.runtime;
      const existing = r.getSnapshot()[0];
      let rejected = false;
      let bound = false;
      try {
        await r.connect(window.location.origin + '/bob');
      } catch {
        rejected = true;
      }
      try {
        r.bind(bobId);
        bound = true;
      } catch {
        /* Excluded IDs cannot bind. */
      }
      return {
        count: r.getSnapshot().length,
        pod: new URL(existing.podUrl).pathname,
        reused: (await r.connect()).id === existing.id,
        rejected,
        bound,
      };
    }, bobId),
    { count: 1, pod: '/alice', reused: true, rejected: true, bound: false },
  );
  assert.ok(
    traffic.slice(beforeRestricted).every((t) => !t.path.startsWith('/bob/')),
  );
  await page.evaluate(() => sessionStorage.setItem('fixture-policy', 'set'));
  await page.reload();
  await ready();
  await restored();
  assert.equal(
    await page.evaluate(() => window.fixture.runtime.getSnapshot().length),
    2,
  );
  assert.equal(
    await page.evaluate(async () => {
      try {
        await window.fixture.runtime.connect();
        return false;
      } catch {
        return true;
      }
    }),
    true,
  );
  await page.evaluate(() => sessionStorage.removeItem('fixture-policy'));
  await page.reload();
  await ready();
  await restored();
  assert.equal(
    await page.evaluate(
      () =>
        window.fixture.runtime
          .getSnapshot()
          .filter((c) => c.session.kind === 'active').length,
    ),
    2,
  );
  // Narrow the next page while this runtime still owns a legitimate Bob attempt.
  const beforeForeignCallback = exchanges;
  await Promise.all([
    page.waitForURL('**/callback?**'),
    page.evaluate(async (bobId) => {
      sessionStorage.setItem('fixture-policy', 'one');
      await window.fixture.runtime.beginAuthorization(bobId);
    }, bobId),
  ]);
  await page.waitForURL('**/app?identity=dynamic');
  await ready();
  assert.equal(
    await page.evaluate(() => window.fixture.report.problem),
    'configuration',
  );
  assert.equal(exchanges, beforeForeignCallback);
  assert.equal(
    await page.evaluate(() => window.fixture.runtime.getSnapshot().length),
    1,
  );
  await page.evaluate(() => sessionStorage.removeItem('fixture-policy'));
  console.log(
    'Packed Pod policy: one/set/free configuration, exact default reuse, excluded restore/bind/connect, widening and rejected callback passed.',
  );
  // A cancelled re-authorization (#98) keeps the working session: no
  // signed-out state before the page leaves, no token request, and the same
  // after coming back without a callback.
  await page.reload();
  await ready();
  await restored();
  const beforeCancel = { exchanges, refreshes };
  const reauthorize = async () => {
    await page.evaluate(() => {
      const r = window.fixture.runtime;
      sessionStorage.setItem('fixture-kinds', '[]');
      r.subscribe(() => {
        // The pagehide disposal publishes no connection.
        const kind = r.getSnapshot()[0]?.session.kind;
        if (!kind) return;
        const kinds = JSON.parse(sessionStorage.getItem('fixture-kinds'));
        kinds.push(kind);
        sessionStorage.setItem('fixture-kinds', JSON.stringify(kinds));
      });
      void r.beginAuthorization(r.getSnapshot()[0].id);
    });
  };
  consent = 'deny';
  await Promise.all([page.waitForURL('**/callback?**'), reauthorize()]);
  await page.waitForURL('**/app?identity=dynamic');
  await ready();
  const cancelled = await page.evaluate(() => ({
    report: window.fixture.report,
    session: window.fixture.runtime.getSnapshot()[0].session.kind,
    kinds: JSON.parse(sessionStorage.getItem('fixture-kinds')),
  }));
  assert.equal(cancelled.report.interaction, 'cancelled');
  assert.equal(cancelled.report.resumed, true);
  assert.equal(cancelled.session, 'active');
  assert.deepEqual(cancelled.kinds, ['leaving']);
  consent = 'open';
  await Promise.all([page.waitForURL('**/authorize?**'), reauthorize()]);
  assert.deepEqual(
    await page.evaluate(() =>
      JSON.parse(sessionStorage.getItem('fixture-kinds')),
    ),
    ['leaving'],
  );
  await page.goBack();
  await page.waitForURL('**/app?identity=dynamic');
  await ready();
  await restored();
  assert.equal(
    await page.evaluate(
      () => window.fixture.runtime.getSnapshot()[0].session.kind,
    ),
    'active',
  );
  await page.reload();
  await ready();
  await restored();
  assert.equal(
    await page.evaluate(
      () => window.fixture.runtime.getSnapshot()[0].session.kind,
    ),
    'active',
  );
  assert.deepEqual({ exchanges, refreshes }, beforeCancel);
  // A navigation to the Pod that does not leave (#386): staying on the page
  // stops it and resumes the session, without a token request, with the
  // runtime's navigation and with an app's own `location.assign`.
  const stayWhileLoading = async () => {
    consent = 'hang';
    const stayed = await page.evaluate(async () => {
      const r = window.fixture.runtime;
      const id = r.getSnapshot()[0].id;
      const start = window.location.href;
      await r.beginAuthorization(id);
      const leaving = r.getSnapshot()[0].session.kind;
      // Still loading the Pod's page.
      await new Promise((resolve) => setTimeout(resolve, 300));
      return {
        leaving,
        cancelled: r.cancelAuthorization(id),
        again: r.cancelAuthorization(id),
        same: window.location.href === start,
      };
    });
    assert.deepEqual(stayed, {
      leaving: 'leaving',
      cancelled: true,
      again: false,
      same: true,
    });
    assert.equal(hanging.length, 1);
    await page.waitForFunction(
      () => window.fixture.runtime.getSnapshot()[0].session.kind === 'active',
    );
    // The Pod's page answers late: the stopped navigation does not go there.
    for (const res of hanging.splice(0)) {
      if (res.destroyed) continue;
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end('<p>Consent</p>');
    }
    await page.waitForTimeout(500);
    assert.match(page.url(), /\/app\?identity=dynamic$/);
  };
  await stayWhileLoading();
  await page.evaluate(() =>
    sessionStorage.setItem('fixture-navigate', 'assign'),
  );
  await page.reload();
  await ready();
  await restored();
  await stayWhileLoading();
  // A host-managed sign-in cancels on its signal: staying leaves the page's
  // other requests running.
  await page.evaluate(() => sessionStorage.setItem('fixture-navigate', 'host'));
  await page.reload();
  await ready();
  await restored();
  const hosted = await page.evaluate(async () => {
    const r = window.fixture.runtime;
    const id = r.getSnapshot()[0].id;
    await r.beginAuthorization(id);
    const leaving = r.getSnapshot()[0].session.kind;
    const slow = fetch('/slow').then(
      (response) => response.json(),
      (error) => ({ failed: String(error) }),
    );
    await new Promise((resolve) => setTimeout(resolve, 100));
    const cancelled = r.cancelAuthorization(id);
    return {
      leaving,
      cancelled,
      aborted: window.hostSignIn.aborted,
      slow: await slow,
    };
  });
  assert.deepEqual(hosted, {
    leaving: 'leaving',
    cancelled: true,
    aborted: true,
    slow: { slow: true },
  });
  await page.waitForFunction(
    () => window.fixture.runtime.getSnapshot()[0].session.kind === 'active',
  );
  // A host that cannot open its sign-in stays from within its navigation:
  // the page's other requests keep running there too.
  await page.evaluate(() =>
    sessionStorage.setItem('fixture-navigate', 'host-unavailable'),
  );
  await page.reload();
  await ready();
  await restored();
  const unavailable = await page.evaluate(async () => {
    const r = window.fixture.runtime;
    const slow = fetch('/slow').then(
      (response) => response.json(),
      (error) => ({ failed: String(error) }),
    );
    await new Promise((resolve) => setTimeout(resolve, 100));
    await r.beginAuthorization(r.getSnapshot()[0].id);
    return {
      leaving: r.getSnapshot()[0].session.kind === 'leaving',
      slow: await slow,
    };
  });
  assert.deepEqual(unavailable, { leaving: false, slow: { slow: true } });
  await page.waitForFunction(
    () => window.fixture.runtime.getSnapshot()[0].session.kind === 'active',
  );
  await page.evaluate(() => sessionStorage.removeItem('fixture-navigate'));
  await page.reload();
  await ready();
  await restored();
  assert.deepEqual({ exchanges, refreshes }, beforeCancel);
  // A tab opened from the one at the Pod copies its session storage (#374):
  // it uses the session at once while the attempt stays pending (#393), and
  // the callback completes it.
  const reauthorized = await page.evaluate(
    () => window.fixture.runtime.getSnapshot()[0].id,
  );
  consent = 'open';
  await Promise.all([page.waitForURL('**/authorize?**'), reauthorize()]);
  const [opened] = await Promise.all([
    page.waitForEvent('popup'),
    page.evaluate(
      (url) => void window.open(url),
      origin + '/app?identity=dynamic',
    ),
  ]);
  await opened.waitForFunction(() => document.body.dataset.ready === 'true');
  await opened.waitForFunction(
    (id) =>
      window.fixture.runtime.getSnapshot().find((c) => c.id === id)?.session
        .kind === 'active',
    reauthorized,
  );
  await Promise.all([page.waitForURL('**/callback?**'), page.reload()]);
  await page.waitForURL('**/app?identity=dynamic');
  await ready();
  assert.equal(
    await page.evaluate(() => window.fixture.report.interaction),
    'completed',
  );
  assert.equal(exchanges, beforeCancel.exchanges + 1);
  await opened.waitForFunction(
    (id) =>
      window.fixture.runtime.getSnapshot().find((c) => c.id === id).session
        .kind === 'active',
    reauthorized,
  );
  await opened.close();
  await page.evaluate(() => sessionStorage.removeItem('fixture-kinds'));
  // Back from the Pod restores the page that left from the back/forward
  // cache (#374): the app starts a runtime again, which restores the session
  // its attempt is pending beside (#393), and no history state is written.
  // Playwright disables the cache by default.
  const cachingBrowser = await chromium.launch({
    channel: 'chromium',
    headless: true,
    ignoreDefaultArgs: ['--disable-back-forward-cache'],
  });
  try {
    const cached = await (await cachingBrowser.newContext()).newPage();
    cached.on('pageerror', (error) => errors.push(error));
    await cached.goto(origin + '/app?identity=dynamic');
    await cached.waitForFunction(() => document.body.dataset.ready === 'true');
    await cached.locator('#alice').click();
    await cached.waitForFunction(
      () =>
        window.fixture.runtime.getSnapshot().at(-1)?.session.kind ===
        'signed-out',
    );
    await Promise.all([
      cached.waitForURL('**/app?identity=dynamic'),
      cached.locator('#login').click(),
    ]);
    await cached.waitForFunction(
      () =>
        document.body.dataset.ready === 'true' &&
        window.fixture.runtime.getSnapshot()[0]?.session.kind === 'active',
    );
    const beforeBack = { exchanges, refreshes };
    consent = 'open';
    await Promise.all([
      cached.waitForURL('**/authorize?**'),
      cached.evaluate(() => {
        // A router's own state, which the runtime leaves as it is.
        window.history.replaceState(new Map([['screen', 'tasks']]), '');
        const r = window.fixture.runtime;
        void r.beginAuthorization(r.getSnapshot()[0].id);
      }),
    ]);
    await cached.goBack({ waitUntil: 'commit' });
    await cached.waitForFunction(
      () => document.documentElement.dataset.restores === '1',
    );
    await cached.waitForFunction(
      () => window.fixture.runtime.getSnapshot()[0]?.session.kind === 'active',
    );
    assert.equal(
      await cached.evaluate(() => window.fixture.report.interaction),
      'none',
    );
    assert.deepEqual(
      await cached.evaluate(() => [
        window.history.state instanceof Map,
        window.history.state?.get?.('screen'),
      ]),
      [true, 'tasks'],
    );
    assert.deepEqual({ exchanges, refreshes }, beforeBack);
  } finally {
    await cachingBrowser.close();
  }
  console.log(
    'Packed re-authorization in Chromium: a denied consent, a back navigation, also from the back/forward cache, and staying on the page during a navigation that keeps loading keep the session and the router history state without a signed-out state or token request, and a tab opened from the one at the Pod uses the session while the callback completes the attempt passed.',
  );

  // Mixed versions (#393): the app updates or rolls back between the SDK
  // that stored a re-authorization and the one its callback reaches. The
  // released SDK leases the storage alone, so its pages never run beside the
  // packed one; each step starts after the other page has left.
  const mixedContext = await browser.newContext();
  const mixedApp = origin + '/app?identity=mixed';
  const mixedPage = async () => {
    const tab = await mixedContext.newPage();
    tab.on('pageerror', (error) => errors.push(error));
    return tab;
  };
  /**
   * Waits until `sdk` can take the session lease. Neither SDK waits for it:
   * the released one needs it alone, and a page that just left may still hold
   * it while its cleanup settles. `tab` shows a page of the app's origin.
   */
  const leaseFree = (tab, sdk) =>
    tab.waitForFunction(async (alone) => {
      const { held = [] } = await navigator.locks.query();
      return !held.some(
        (lock) =>
          lock.name.startsWith('sempods:sessions:') &&
          lock.name.includes('identity=mixed') &&
          (alone || lock.mode === 'exclusive'),
      );
    }, sdk === 'released');
  /** Loads the app with the given SDK until its connection is active. */
  const openMixed = async (tab, sdk) => {
    // Leave the app first: a page of its origin without the SDK.
    await tab.goto(origin + '/no-app');
    await leaseFree(tab, sdk);
    mixedSdk = sdk;
    await tab.goto(mixedApp);
    await tab.waitForFunction(() => document.body.dataset.ready === 'true');
    await tab.waitForFunction(
      () =>
        (window.legacy ?? window.fixture).runtime.getSnapshot()[0]?.session
          .kind === 'active',
    );
  };
  /** Starts a re-authorization that stays at the Pod; returns its consent URL. */
  const leaveForPod = async (tab) => {
    consent = 'open';
    await Promise.all([
      tab.waitForURL('**/authorize?**'),
      tab.evaluate(() => {
        const r = (window.legacy ?? window.fixture).runtime;
        void r.beginAuthorization(r.getSnapshot()[0].id);
      }),
    ]);
    return tab.url();
  };
  /** Consent granted: the Pod redirects to the callback, which `sdk` answers. */
  const answer = async (tab, consentUrl, sdk) => {
    await leaseFree(tab, sdk);
    mixedSdk = sdk;
    await tab.goto(consentUrl);
    await tab.waitForURL('**/app?identity=mixed');
    await tab.waitForFunction(() => document.body.dataset.ready === 'true');
    return tab.evaluate(() => (window.legacy ?? window.fixture).report);
  };
  /** The app's one stored record, as the browser holds it. */
  const storedRecord = async (tab) => {
    const values = await tab.evaluate(
      () =>
        new Promise((resolve, reject) => {
          const open = indexedDB.open('sempods:app-sdk:sessions');
          open.onerror = () => reject(open.error);
          open.onsuccess = () => {
            const database = open.result;
            const rows = database
              .transaction('connections')
              .objectStore('connections')
              .getAll();
            rows.onerror = () => reject(rows.error);
            rows.onsuccess = () => {
              database.close();
              resolve(
                rows.result
                  .filter((row) => row.namespace.includes('identity=mixed'))
                  .map((row) => row.value),
              );
            };
          };
        }),
    );
    assert.equal(values.length, 1);
    return values[0];
  };
  /** A Pod read: its outcome and the bearer it was sent with. */
  const podRead = async (tab) => {
    const start = traffic.length;
    const kind = await tab.evaluate(async () => {
      const r = (window.legacy ?? window.fixture).runtime;
      const read = await r
        .bindPod(r.getSnapshot()[0].id)
        .sparql.construct('CONSTRUCT {} WHERE {}');
      return read.kind;
    });
    return {
      kind,
      bearers: traffic
        .slice(start)
        .filter((request) => request.path.endsWith('/_system/sparql/query'))
        .map((request) => request.authorization),
    };
  };
  const atPod = await mixedPage();
  mixedSdk = 'released';
  await atPod.goto(mixedApp);
  await atPod.waitForFunction(() => document.body.dataset.ready === 'true');
  await atPod.locator('#alice').click();
  await atPod.waitForFunction(
    () => window.legacy.runtime.getSnapshot()[0]?.session.kind === 'signed-out',
  );
  await Promise.all([
    atPod.waitForURL('**/callback?**'),
    atPod.locator('#login').click(),
  ]);
  await atPod.waitForURL('**/app?identity=mixed');
  await atPod.waitForFunction(
    () =>
      document.body.dataset.ready === 'true' &&
      window.legacy.runtime.getSnapshot()[0]?.session.kind === 'active',
  );
  // 1. Updated while at the Pod: the released SDK stored its attempt with
  // the session as `previous`. The packed SDK uses that session at once,
  // with its token; its renewal stores the attempt beside the session, and
  // the callback completes it.
  let consentUrl = await leaveForPod(atPod);
  const legacyAttempt = await storedRecord(atPod);
  assert.equal(legacyAttempt.kind, 'authorizing');
  assert.ok(legacyAttempt.previous);
  const beforeUpdate = { exchanges, refreshes };
  const updated = await mixedPage();
  await openMixed(updated, 'packed');
  const updatedRead = await podRead(updated);
  assert.equal(updatedRead.kind, 'ok');
  assert.deepEqual(updatedRead.bearers, [
    'Bearer ' + legacyAttempt.previous.credentials.accessToken,
  ]);
  assert.deepEqual({ exchanges, refreshes }, beforeUpdate);
  refuseNext = true;
  assert.equal((await podRead(updated)).kind, 'ok');
  assert.equal(refreshes, beforeUpdate.refreshes + 1);
  const migrated = await storedRecord(updated);
  assert.equal(migrated.kind, 'ready');
  assert.equal(migrated.previous, undefined);
  assert.equal(migrated.pending?.kind, 'open');
  await updated.close();
  const updatedReport = await answer(atPod, consentUrl, 'packed');
  assert.equal(updatedReport.interaction, 'completed');
  assert.equal(exchanges, beforeUpdate.exchanges + 1);
  const completed = await storedRecord(atPod);
  assert.equal(completed.kind, 'ready');
  assert.equal(completed.previous, undefined);
  assert.equal(completed.pending, undefined);
  // 2. The callback reaches the packed SDK before any of its pages listed
  // the released SDK's record; the released SDK first restores the record
  // the packed one stored.
  await openMixed(atPod, 'released');
  consentUrl = await leaveForPod(atPod);
  const direct = await storedRecord(atPod);
  assert.equal(direct.kind, 'authorizing');
  assert.ok(direct.previous);
  const beforeDirect = exchanges;
  const directReport = await answer(atPod, consentUrl, 'packed');
  assert.equal(directReport.interaction, 'completed');
  assert.equal(exchanges, beforeDirect + 1);
  await atPod.waitForFunction(
    () => window.fixture.runtime.getSnapshot()[0]?.session.kind === 'active',
  );
  // 3. Rolled back while at the Pod: the released SDK restores the session
  // the packed SDK stored its attempt beside, and its renewal drops the
  // attempt it cannot read. The late callback then finds no attempt; the
  // session stays, with the renewed token, and the code is never exchanged.
  consentUrl = await leaveForPod(atPod);
  const beside = await storedRecord(atPod);
  assert.equal(beside.kind, 'ready');
  assert.equal(beside.pending?.kind, 'open');
  const rolledBack = await mixedPage();
  await openMixed(rolledBack, 'released');
  const beforeRollback = { exchanges, refreshes };
  refuseNext = true;
  assert.equal((await podRead(rolledBack)).kind, 'ok');
  assert.equal(refreshes, beforeRollback.refreshes + 1);
  const rolledBackRecord = await storedRecord(rolledBack);
  assert.equal(rolledBackRecord.kind, 'ready');
  assert.equal(rolledBackRecord.pending, undefined);
  await rolledBack.close();
  const lateReport = await answer(atPod, consentUrl, 'packed');
  assert.equal(lateReport.interaction, 'failed');
  assert.equal(lateReport.problem, 'attempt');
  await atPod.waitForFunction(
    () => window.fixture.runtime.getSnapshot()[0]?.session.kind === 'active',
  );
  const afterRollback = await podRead(atPod);
  assert.equal(afterRollback.kind, 'ok');
  assert.deepEqual(afterRollback.bearers, [
    'Bearer ' + rolledBackRecord.credentials.accessToken,
  ]);
  assert.deepEqual(
    { exchanges, refreshes },
    { ...beforeRollback, refreshes: beforeRollback.refreshes + 1 },
  );
  await mixedContext.close();
  console.log(
    `Packed mixed versions in Chromium: with app-sdk ${released} from npm, an update while at the Pod restores the session stored as previous with its token, keeps the attempt through a renewal and completes its callback, also as the first page to read it, and a rollback renews and drops the pending attempt, after which the late callback fails as attempt and the session stays.`,
  );
  const before = registrations;
  await page.goto(origin + '/app?identity=did');
  await ready();
  await page.locator('#alice').click();
  await page.waitForFunction(
    () => window.fixture.runtime.getSnapshot().length === 1,
  );
  await Promise.all([
    page.waitForURL('**/callback?**'),
    page.locator('#login').click(),
  ]);
  await page.waitForURL('**/app?identity=did');
  await ready();
  assert.equal(registrations, before);
  assert.equal(
    await page.evaluate(
      () => window.fixture.runtime.getSnapshot()[0].clientKind,
    ),
    'did-web',
  );
  await page.reload();
  await ready();
  await restored();
  assert.equal(
    await page.evaluate(
      () => window.fixture.runtime.getSnapshot()[0].session.kind,
    ),
    'active',
  );
  // Separate identity namespace: a real packed React app needs no Pod URL field
  // or context picker, while the same guard protects its draft during re-consent.
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto(origin + '/app?identity=preset');
  const presetSignIn = page.getByRole('button', {
    name: 'Sign in',
    exact: true,
  });
  await presetSignIn.waitFor();
  assert.equal(await page.getByLabel('Pod URL').count(), 0);
  const beforePreset = exchanges;
  // In-app navigation to a deep link before signing in: `returnTo` as a
  // function brings the person back there after the callback.
  await page.evaluate(() =>
    window.history.pushState(null, '', '/app?identity=preset&view=add#new'),
  );
  await Promise.all([page.waitForURL('**/callback?**'), presetSignIn.click()]);
  await page.waitForURL(
    (url) =>
      url.pathname === '/app' &&
      url.search === '?identity=preset&view=add' &&
      url.hash === '#new',
  );
  const presetDraft = page.getByLabel('Preset draft');
  await presetDraft.waitFor();
  await page.getByLabel('Settings title').fill('Original settings');
  await page
    .getByRole('button', { name: 'Create settings', exact: true })
    .click();
  await page.waitForFunction(
    () =>
      document.querySelector('[aria-label="Settings outcome"]')?.textContent ===
      'created',
  );
  await page.getByLabel('Settings title').fill('Must not overwrite');
  await page
    .getByRole('button', { name: 'Create settings', exact: true })
    .click();
  await page.waitForFunction(
    () =>
      document.querySelector('[aria-label="Settings outcome"]')?.textContent ===
      'unconfirmed',
  );
  assert.equal(settingsWrites.length, 2);
  assert.deepEqual(settingsBody['https://schema.org/name'], [
    { '@value': 'Original settings' },
  ]);
  await page
    .getByRole('button', { name: 'Check current version', exact: true })
    .click();
  await page
    .getByRole('button', { name: 'I have checked the pod', exact: true })
    .click();
  await page.waitForFunction(
    () =>
      document.querySelector('[aria-label="Settings outcome"]')?.textContent ===
      '',
  );
  console.log(
    'Packed known-IRI creation: create-only write, existing resource preserved and checked recovery passed.',
  );
  // Back to the plain page once startup has settled (it sets the address
  // again when it finishes), so the re-authorization below returns there.
  await page.evaluate(() =>
    window.history.replaceState(null, '', '/app?identity=preset'),
  );
  assert.equal(exchanges, beforePreset + 1);
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  );
  assert.equal(
    await page.getByLabel('Selected context').textContent(),
    origin + '/alice/_system/contexts/work',
  );
  assert.equal(
    await page.getByLabel('Data context', { exact: true }).count(),
    0,
  );
  await page
    .getByRole('button', { name: 'Pods & access', exact: true })
    .click();
  await presetDraft.fill('Keep this draft');
  await podActions(page);
  await page
    .getByRole('button', { name: 'Change access …', exact: true })
    .click();
  await page.getByRole('alertdialog').waitFor();
  await page.getByRole('button', { name: 'Keep editing', exact: true }).click();
  assert.equal(await presetDraft.inputValue(), 'Keep this draft');
  assert.equal(exchanges, beforePreset + 1);
  await presetDraft.fill('');
  await podActions(page);
  await Promise.all([
    page.waitForURL('**/callback?**'),
    page.getByRole('button', { name: 'Change access …', exact: true }).click(),
  ]);
  await page.waitForURL('**/app?identity=preset');
  await presetDraft.waitFor();
  assert.equal(exchanges, beforePreset + 2);
  assert.equal(
    await page.getByLabel('Connections', { exact: true }).textContent(),
    '1',
  );
  await page.reload();
  await presetDraft.waitFor();
  assert.equal(
    await page.getByLabel('Selected context').textContent(),
    origin + '/alice/_system/contexts/work',
  );
  assert.equal(exchanges, beforePreset + 2);
  console.log(
    'Packed preset React app: one-click PKCE returning to an in-app deep link (returnTo function), exact context, guarded reauthorization, connection reuse and durable reload passed.',
  );
  // The packed form has no readable Context and no Context picker (#517).
  const inboxUrl = origin + '/app?identity=access-inbox';
  await page.goto(inboxUrl);
  await Promise.all([page.waitForURL('**/callback?**'), presetSignIn.click()]);
  await page.waitForURL(inboxUrl);
  const feedback = page.getByRole('textbox', { name: 'Feedback', exact: true });
  await feedback.fill('More choices please');
  await page.route('**/inbox-pod/_system/resources/**', loseAnswer, {
    times: 1,
  });
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  const again = page.getByRole('button', { name: 'Send again' });
  await again.waitFor();
  assert.equal(feedbackWrites.length, 1);
  assert.deepEqual(
    JSON.parse(feedbackWrites[0].body)['https://schema.org/text'],
    [{ '@value': 'More choices please' }],
  );
  await again.click();
  await page.getByText(/address was already in use/).waitFor();
  assert.equal(await again.count(), 0);
  assert.equal(await feedback.inputValue(), 'More choices please');
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  assert.equal(await feedback.inputValue(), '');
  assert.deepEqual(feedbackWrites, [feedbackWrites[0], feedbackWrites[0]]);
  console.log(
    'Packed write-only form retained its submission through a lost answer and a 412.',
  );
  for (const surface of ['access']) {
    for (const language of ['en', 'de']) {
      const appUrl =
        origin + '/app?identity=signout-' + surface + '-' + language;
      const signIn = language === 'en' ? 'Sign in' : 'Anmelden';
      // Management removes a Pod; the app's own panel signs out on this
      // device (`usePodActions({ signOut: true })`, #499).
      const signOut =
        language === 'en'
          ? 'Sign out on this device'
          : 'Auf diesem Gerät abmelden';
      const tryAgain = language === 'en' ? 'Try again' : 'Erneut versuchen';
      const message =
        language === 'en'
          ? 'Sign-out was not saved on this device. Try signing out again.'
          : 'Die Abmeldung wurde auf diesem Gerät nicht gespeichert. Versuche erneut, dich abzumelden.';
      await page.goto(appUrl);
      await Promise.all([
        page.waitForURL('**/callback?**'),
        page.getByRole('button', { name: signIn, exact: true }).click(),
      ]);
      await page.waitForURL(appUrl);
      await page.waitForFunction(() =>
        document
          .querySelector('[aria-label="Selected context"]')
          ?.textContent?.endsWith('/work'),
      );
      // Fail the browser storage operation, not the runtime result or UI fact.
      await page.evaluate(() => {
        const put = IDBObjectStore.prototype.put;
        IDBObjectStore.prototype.put = () => {
          throw new DOMException(
            'fixture storage failure',
            'QuotaExceededError',
          );
        };
        Object.assign(window, {
          restoreSignOutStorage: () => {
            IDBObjectStore.prototype.put = put;
          },
        });
      });
      const panel = page.getByRole('region', {
        name: 'Own Pod panel',
        exact: true,
      });
      // The panel's add control is held while the sign-out runs (#509).
      const add = panel.getByRole('button', { name: 'Add a Pod', exact: true });
      assert.equal(await add.isEnabled(), true);
      await add.evaluate((button) => {
        window.addHolds = [];
        new window.MutationObserver(() =>
          window.addHolds.push(button.disabled),
        ).observe(button, { attributeFilter: ['disabled'] });
      });
      await panel.getByRole('button', { name: signOut, exact: true }).click();
      // The gate offers the retry of the sign-out, never a sign-in (#238).
      const gate = page.locator('[data-sempods-ui="gate"]');
      const notice = gate.getByRole('alert');
      await notice.waitFor();
      const retry = gate.getByRole('button', { name: tryAgain, exact: true });
      assert.equal(await notice.textContent(), message);
      assert.equal(await page.getByText(message, { exact: true }).count(), 1);
      await page.waitForFunction(() => window.addHolds.length >= 2);
      assert.deepEqual(await page.evaluate(() => window.addHolds), [
        true,
        false,
      ]);
      assert.equal(
        await page
          .getByLabel('Sign-out failure', { exact: true })
          .textContent(),
        'failed',
      );
      assert.equal(await gate.getByRole('button').count(), 1);
      assert.doesNotMatch(
        await page.locator('body').innerText(),
        /reload|neu laden|fixture storage/i,
      );
      assert.equal(
        await page.getByLabel('Connections', { exact: true }).textContent(),
        '1',
      );
      await page.evaluate(() => window.restoreSignOutStorage());
      await retry.click();
      // Signed out, the Pod stays remembered with its address (#237).
      await page.waitForFunction(
        () =>
          document.querySelector('[aria-label="Session"]')?.textContent ===
          'signed-out',
      );
      assert.equal(await notice.count(), 0);
      await page.reload();
      const remembered = page.getByRole('list', {
        name:
          language === 'en' ? 'Pods on this device' : 'Pods auf diesem Gerät',
        exact: true,
      });
      const mainSignIn = page.getByRole('button', {
        name: signIn,
        exact: true,
      });
      await mainSignIn.waitFor();
      assert.equal(await mainSignIn.count(), 1);
      assert.equal(await page.getByRole('textbox').count(), 0);
      const beforeChoice = exchanges;
      const addressInput = page.getByRole('combobox', {
        name: language === 'en' ? 'Pod address' : 'Pod-Adresse',
      });
      await page
        .getByRole('button', {
          name: language === 'en' ? 'Clear Pod address' : 'Pod-Adresse leeren',
        })
        .click();
      assert.equal(await addressInput.inputValue(), '');
      assert.ok(
        await addressInput.evaluate(
          (input) => input === document.activeElement,
        ),
      );
      await addressInput.press('ArrowDown');
      await addressInput.press('Enter');
      assert.equal(await addressInput.inputValue(), origin + '/alice');
      assert.equal(exchanges, beforeChoice);
      const viewport = page.viewportSize();
      for (const width of [320, 1280])
        for (const colorScheme of ['light', 'dark']) {
          await page.setViewportSize({ width, height: 812 });
          await page.emulateMedia({ colorScheme });
          assert.ok(
            await page
              .locator('[data-sempods-ui="gate"]')
              .evaluate((gate) => gate.scrollWidth <= gate.clientWidth),
          );
          if (process.env.SEMPODS_UI_PREVIEW_DIR)
            await page.screenshot({
              path: join(
                process.env.SEMPODS_UI_PREVIEW_DIR,
                `login-remembered-${language}-${width}-${colorScheme}.png`,
              ),
            });
        }
      if (viewport) await page.setViewportSize(viewport);
      await page.emulateMedia({ colorScheme: 'light' });
      await page
        .getByRole('button', {
          name: language === 'en' ? 'Choose a pod' : 'Pod auswählen',
        })
        .click();
      await page
        .getByText(
          language === 'en'
            ? 'Manage saved Pods'
            : 'Gespeicherte Pods verwalten',
          { exact: true },
        )
        .click();
      assert.equal(
        await page.getByLabel('Connections', { exact: true }).textContent(),
        '1',
      );
      assert.equal(
        await page.getByLabel('Session', { exact: true }).textContent(),
        'signed-out',
      );
      assert.equal(await page.getByRole('alert').count(), 0);
      await remembered
        .getByRole('button', {
          name:
            language === 'en'
              ? 'Remove from this device'
              : 'Von diesem Gerät entfernen',
          exact: true,
        })
        .click();
      await page.waitForFunction(
        () =>
          document.querySelector('[aria-label="Connections"]')?.textContent ===
          '0',
      );
      await page.reload();
      await page.getByRole('button', { name: signIn, exact: true }).waitFor();
      assert.equal(
        await page.getByLabel('Connections', { exact: true }).textContent(),
        '0',
      );
    }
  }
  console.log(
    'Packed sign-out: AppAccess shows failed IndexedDB writes once in EN/DE, allows explicit retry, remembers the signed-out Pod across a reload and forgets it.',
  );
  // The SDK's leave confirmation over an app's own modal dialog (#102): a
  // native top-layer dialog, visible and operable above it, for a dirty editor
  // and for an unconfirmed write; nothing behind it acts.
  await page.goto(origin + '/app?identity=access-modal');
  await page.getByText('Shopping made easy', { exact: true }).waitFor();
  const modalExchanges = exchanges;
  await Promise.all([
    page.waitForURL('**/callback?**'),
    page.getByRole('button', { name: 'Sign in', exact: true }).click(),
  ]);
  await page.waitForURL('**/app?identity=access-modal');
  await page.getByRole('button', { name: 'Manage', exact: true }).click();
  const appDialog = page.getByRole('dialog', { name: 'Manage' });
  const taskTitle = appDialog.getByLabel('Task title');
  await taskTitle.waitFor();
  const modalWrites = writes;
  const confirmation = page.getByRole('alertdialog');
  const keep = confirmation.getByRole('button', { name: 'Keep editing' });
  const discard = confirmation.getByRole('button', {
    name: 'Discard and continue',
  });
  const topmost = (locator) =>
    locator.evaluate((button) => {
      const box = button.getBoundingClientRect();
      return (
        document.elementFromPoint(
          box.left + box.width / 2,
          box.top + box.height / 2,
        ) === button && button.closest('dialog').matches(':modal')
      );
    });
  const changeSharing = appDialog.getByRole('button', {
    name: 'Change access …',
    exact: true,
  });
  await taskTitle.fill('Unsaved title');
  await podActions(appDialog);
  await changeSharing.click();
  await confirmation.waitFor();
  assert.equal(await topmost(keep), true);
  assert.equal(await topmost(discard), true);
  assert.equal(
    await page.evaluate(() => document.activeElement?.textContent),
    'Keep editing',
  );
  await page.keyboard.press('Tab');
  assert.equal(
    await page.evaluate(() => document.activeElement?.textContent),
    'Discard and continue',
  );
  await page.keyboard.press('Shift+Tab');
  assert.equal(
    await page.evaluate(() => document.activeElement?.textContent),
    'Keep editing',
  );
  // A click on the app dialog's Close button behind it does nothing.
  const close = await appDialog
    .getByRole('button', { name: 'Close', exact: true })
    .boundingBox();
  await page.mouse.click(close.x + close.width / 2, close.y + close.height / 2);
  await page.keyboard.press('Escape');
  await confirmation.waitFor({ state: 'detached' });
  assert.equal(await appDialog.evaluate((d) => d.open), true);
  assert.equal(await taskTitle.inputValue(), 'Unsaved title');
  await podActions(appDialog);
  await changeSharing.click();
  await keep.click();
  await confirmation.waitFor({ state: 'detached' });
  assert.equal(await appDialog.evaluate((d) => d.open), true);
  assert.equal(await taskTitle.inputValue(), 'Unsaved title');
  // An unconfirmed write: the answer is lost without reaching the Pod.
  const dropWrite = (route) =>
    route.request().method() === 'PATCH'
      ? route.abort('failed')
      : route.continue();
  await page.route('**/_system/resources/**', dropWrite);
  await appDialog.getByRole('button', { name: 'Save', exact: true }).click();
  await appDialog.getByText(/The result is unconfirmed/).waitFor();
  await page.unroute('**/_system/resources/**', dropWrite);
  await podActions(appDialog);
  await changeSharing.click();
  await confirmation
    .getByText(/A write is still unconfirmed and may already have changed/)
    .waitFor();
  assert.equal(await topmost(discard), true);
  assert.equal(exchanges, modalExchanges + 1);
  assert.equal(writes, modalWrites);
  await Promise.all([page.waitForURL('**/callback?**'), discard.click()]);
  await page.waitForURL('**/app?identity=access-modal');
  await page.getByRole('button', { name: 'Manage', exact: true }).waitFor();
  assert.equal(exchanges, modalExchanges + 2);
  assert.equal(writes, modalWrites);
  console.log(
    'Packed leave confirmation over an app modal dialog: top-layer, focus, Tab/Shift-Tab, Escape, no background action, dirty editor and unconfirmed write at 375px passed.',
  );
  assert.ok(
    traffic
      .filter(
        (t) =>
          t.path.includes('/.well-known/') ||
          t.path.endsWith('/token') ||
          t.path.endsWith('/register') ||
          t.path.endsWith('/_system/contexts') ||
          t.path.endsWith('/_system/sparql/query'),
      )
      .every((t) => t.cookie === undefined),
  );
  await checkWidgets(page, origin, widgetFixture);
  for (const mode of ['one', 'set', 'free']) {
    await page.setViewportSize({ width: 320, height: 720 });
    await page.emulateMedia({ colorScheme: mode === 'set' ? 'dark' : 'light' });
    await page.goto(origin + '/app?identity=access-' + mode);
    await page.getByRole('heading', { name: 'Shopping', level: 1 }).waitFor();
    if (process.env.SEMPODS_UI_PREVIEW_DIR)
      await page.screenshot({
        path: join(
          process.env.SEMPODS_UI_PREVIEW_DIR,
          'login-' + mode + '.png',
        ),
      });
    // podAddress="hidden" applies only to the one permitted Pod.
    if (mode === 'one') {
      assert.equal(await page.getByRole('textbox').count(), 0);
      assert.equal(await page.getByRole('combobox').count(), 0);
      await page.getByText('Personal', { exact: true }).waitFor();
      assert.ok(
        !(
          await page.locator('[data-sempods-ui="gate"]').textContent()
        ).includes(origin.replace(/^https?:\/\//, '') + '/alice'),
      );
    } else if (mode === 'set') {
      await page.getByRole('button', { name: 'Choose a pod' }).click();
      await page.getByRole('option', { name: /Personal/ }).click();
      assert.equal(
        await page.getByRole('combobox').inputValue(),
        origin + '/alice',
      );
    } else
      await page
        .getByLabel('Pod address', { exact: true })
        .fill('  ' + origin + '/alice/  ');
    await page.getByRole('button', { name: 'Sign in', exact: true }).focus();
    await Promise.all([
      page.waitForURL('**/callback?**'),
      page.keyboard.press('Enter'),
    ]);
    await page.waitForURL('**/app?identity=access-' + mode);
    const picker = page.getByLabel('Data context', { exact: true });
    await picker.waitFor();
    assert.equal(await picker.inputValue(), '');
    await picker
      .getByRole('option', { name: 'work', exact: true })
      .waitFor({ state: 'attached' });
    await picker.focus();
    await picker.selectOption(origin + '/alice/_system/contexts/work');
    await page.getByLabel('Preset draft').waitFor();
    await page
      .getByRole('region', { name: 'Pods & access', exact: true })
      .waitFor({ state: 'hidden' });
    assert.equal(
      await page.evaluate(() => document.activeElement?.textContent),
      'Pods & access',
    );
    await page
      .getByRole('button', { name: 'Pods & access', exact: true })
      .click();
    await page
      .getByRole('heading', { name: 'Pods & access', level: 2 })
      .waitFor();
    await page
      .getByRole('button', { name: 'Check access', exact: true })
      .waitFor();
    // Management names the Pod and still shows its address under the name.
    await page
      .getByRole('region', { name: 'Pods & access', exact: true })
      .getByText(origin + '/alice', { exact: true })
      .waitFor();
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    );
    if (process.env.SEMPODS_UI_PREVIEW_DIR)
      await page.screenshot({
        path: join(
          process.env.SEMPODS_UI_PREVIEW_DIR,
          'access-' + mode + '.png',
        ),
      });
  }
  console.log(
    'Packed AppAccess: one/set/free Pod UI, Pod address omitted only for one permitted Pod with podAddress="hidden" and kept in management, readable contexts, explicit keyboard sign-in, hidden usable controls, management, 320px light/dark passed.',
  );
  // A declined re-authorization leaves a usable session and one retry. Native
  // inert removes focus while that retry prepares; a preparation failure must
  // not send focus to the host while the retry and its error remain visible.
  for (const language of ['en', 'de']) {
    const identity = 'access-focus-' + language;
    const de = language === 'de';
    await page.goto(origin + '/app?identity=' + identity);
    await Promise.all([
      page.waitForURL('**/callback?**'),
      page
        .getByRole('button', { name: de ? 'Anmelden' : 'Sign in', exact: true })
        .click(),
    ]);
    await page.waitForURL('**/app?identity=' + identity);
    const picker = page.getByLabel(de ? 'Datenkontext' : 'Data context', {
      exact: true,
    });
    await picker.focus();
    await picker.selectOption(origin + '/alice/_system/contexts/work');
    await page.getByLabel('Preset draft').waitFor();
    const region = page.getByRole('region', {
      name: de ? 'Pods & Zugriff' : 'Pods & access',
      exact: true,
    });
    await region.waitFor({ state: 'hidden' });
    const host = page.getByRole('button', {
      name: 'Pods & access',
      exact: true,
    });
    assert.equal(
      await host.evaluate((el) => el === document.activeElement),
      true,
    );
    await host.click();
    // The Pod's actions hold Change access (#386).
    const more = podActionsButton(region);
    const retry = region.getByRole('button', {
      name: de ? 'Zugriff ändern …' : 'Change access …',
      exact: true,
    });
    consent = 'deny';
    await more.click();
    await Promise.all([page.waitForURL('**/callback?**'), retry.click()]);
    await page.waitForURL('**/app?identity=' + identity);
    // The unchanged sharing is information; Change access stays in management.
    await page
      .locator('[data-sempods-ui="prompt"][data-reason="sharing-unchanged"]')
      .waitFor();
    await page.getByLabel('Preset draft').waitFor();
    await host.click();
    await more.waitFor();
    await host.evaluate((el) => {
      window.hostFocusCount = 0;
      el.addEventListener('focus', () => window.hostFocusCount++);
    });
    let failPreparation;
    const preparing = new Promise((resolve) => {
      failPreparation = resolve;
    });
    await page.route(aliceMetadata, async (route) => {
      await preparing;
      await route.fulfill({ status: 503, body: 'Discovery unavailable' });
    });
    // By keyboard: the actions open on their first, Change access.
    await more.focus();
    await page.keyboard.press('Enter');
    await retry.waitFor();
    await page.keyboard.press('Enter');
    await page.waitForFunction(() =>
      document.querySelector('[data-sempods-access]')?.closest('[inert]'),
    );
    await page.waitForFunction(() => document.activeElement === document.body);
    failPreparation();
    await region.getByRole('alert').waitFor();
    await page.waitForFunction(
      () =>
        !document.querySelector('[data-sempods-access]')?.closest('[inert]'),
    );
    assert.equal(await region.isVisible(), true);
    assert.equal(await more.isEnabled(), true);
    assert.equal(
      await page.evaluate(() => window.hostFocusCount),
      0,
      'A visible retry failure must not focus the host (' + language + ')',
    );
    assert.equal(
      await host.evaluate((el) => el === document.activeElement),
      false,
    );
    await page.unroute(aliceMetadata);
  }
  console.log(
    'Packed AppAccess focus (EN/DE): hidden recovery returns to the host; native inert during a failed re-authorization retry does not focus the host while retry/error stay visible.',
  );
  // A Pod whose provider answers login_required: the specific cause (EN/DE),
  // shown once and without a kept-draft claim, until the person acts.
  await page.goto(origin + '/app?identity=access-refusing');
  await page.getByLabel('Pod address', { exact: true }).fill(origin + '/alice');
  await Promise.all([
    page.waitForURL('**/callback?**'),
    page.getByRole('button', { name: 'Sign in', exact: true }).click(),
  ]);
  await page.waitForURL('**/app?identity=access-refusing');
  await page
    .getByLabel('Data context', { exact: true })
    .selectOption(origin + '/alice/_system/contexts/work');
  await page.getByLabel('Preset draft').waitFor();
  await page
    .getByRole('button', { name: 'Pods & access', exact: true })
    .click();
  // In management, signing in to another Pod is a step of its own (#386).
  await page
    .getByRole('button', { name: 'Connect another Pod', exact: true })
    .click();
  await page
    .getByLabel('Pod address', { exact: true })
    .fill(origin + '/refusing');
  // The chooser's list covers its action until it closes.
  await page.keyboard.press('Escape');
  const beforeLoginRequired = exchanges;
  await Promise.all([
    page.waitForURL('**/callback?**'),
    page.getByRole('button', { name: 'Sign in', exact: true }).click(),
  ]);
  await page.waitForURL('**/app?identity=access-refusing');
  const refusal =
    'The pod asked you to sign in at its provider first. Sign in there, then try again.';
  const access = page.getByRole('region', {
    name: 'Pods & access',
    exact: true,
  });
  assert.equal(await access.getByRole('alert').textContent(), refusal);
  assert.equal(await access.getByText(refusal).count(), 1);
  const accessText = await access.textContent();
  assert.ok(!accessText.includes('draft'), accessText);
  assert.ok(!accessText.includes('not signed in to the app'), accessText);
  assert.equal(exchanges, beforeLoginRequired);
  assert.equal(
    await access.getByRole('combobox').inputValue(),
    origin + '/refusing',
  );
  await access.getByRole('button', { name: 'Choose a pod' }).click();
  await access.getByRole('option', { name: /Personal/ }).click();
  await access.getByRole('button', { name: 'Open', exact: true }).click();
  await access.waitFor({ state: 'hidden' });
  // The refusing Pod is now another Pod whose session ended: one prompt.
  const ended = page.locator(
    '[data-sempods-ui="prompt"][data-reason="signed-out"]',
  );
  await ended.waitFor();
  assert.equal(await ended.count(), 1);
  assert.equal(await page.getByText(refusal).count(), 1);
  await page.goto(origin + '/app?identity=access-refusing-de');
  await page
    .getByLabel('Pod-Adresse', { exact: true })
    .fill(origin + '/refusing');
  await Promise.all([
    page.waitForURL('**/callback?**'),
    page.getByRole('button', { name: 'Anmelden', exact: true }).click(),
  ]);
  await page.waitForURL('**/app?identity=access-refusing-de');
  const zugriff = page.getByRole('region', {
    name: 'Pods & Zugriff',
    exact: true,
  });
  assert.equal(
    await zugriff.getByRole('alert').textContent(),
    'Der Pod verlangt, dass du dich zuerst bei seinem Anbieter anmeldest. Melde dich dort an und versuche es dann erneut.',
  );
  assert.ok(!(await zugriff.textContent()).includes('Entwurf'));
  await zugriff.getByRole('button', { name: 'Pod auswählen' }).click();
  await zugriff
    .getByText('Gespeicherte Pods verwalten', { exact: true })
    .click();
  await zugriff.getByRole('button', { name: 'Abmelden', exact: true }).click();
  await page.getByRole('button', { name: 'Anmelden', exact: true }).waitFor();
  assert.equal(await page.getByRole('alert').count(), 0);
  // The signed-out Pod offers one sign-in; another address is secondary.
  await page.getByRole('combobox', { name: 'Pod-Adresse' }).waitFor();
  assert.equal(
    await page.getByLabel('Connections', { exact: true }).textContent(),
    '1',
  );
  console.log(
    'Packed AppAccess, provider login_required callback: specific EN/DE cause once on its connection, no kept-draft claim or provider text, cleared by selecting another Pod or disconnecting passed.',
  );
  // One permitted Pod, Contexts on demand: while the callback or restore is
  // pending the access surface shows nothing (the startup screen covers the
  // app), never the connection view with "Full addresses".
  // The gate (ended session, missing required scopes) still appears directly.
  const accessTrace = () => page.evaluate(() => window.accessTrace);
  const settled = (state) =>
    page.waitForFunction((last) => window.accessTrace.at(-1) === last, state);
  await page.goto(origin + '/app?identity=access-delayed');
  await Promise.all([
    page.waitForURL('**/callback?**'),
    page.getByRole('button', { name: 'Sign in', exact: true }).click(),
  ]);
  await page.waitForURL('**/app?identity=access-delayed');
  await settled('hidden');
  // A pending callback or restore shows nothing, not a loading panel (#238).
  assert.deepEqual(await accessTrace(), ['hidden']);
  await page.reload();
  await settled('hidden');
  assert.deepEqual(await accessTrace(), ['hidden']);
  // An unreachable Pod keeps the session: Try again restores it, no sign-in.
  delayedOffline = 503;
  await page.reload();
  // A prompt offers the retry; no sign-in screen and no inline surface.
  await page
    .locator('[data-sempods-ui="prompt"][data-reason="unreachable"]')
    .getByRole('button', { name: 'Try again', exact: true })
    .waitFor();
  assert.deepEqual(await accessTrace(), ['hidden']);
  assert.equal(
    await page.getByRole('button', { name: 'Sign in', exact: true }).count(),
    0,
  );
  delayedOffline = 0;
  await page.getByRole('button', { name: 'Try again', exact: true }).click();
  await settled('hidden');
  // A discovery that fails for good ends the session; it asks to sign in.
  delayedOffline = 404;
  await page.reload();
  await page
    .locator('[data-sempods-ui="gate"]')
    .getByRole('button', { name: 'Sign in', exact: true })
    .waitFor();
  assert.deepEqual(await accessTrace(), ['hidden', 'connection']);
  delayedOffline = 0;
  delayedScope = '';
  await Promise.all([
    page.waitForURL('**/callback?**'),
    page.getByRole('button', { name: 'Sign in', exact: true }).click(),
  ]);
  await page.waitForURL('**/app?identity=access-delayed');
  await page.getByText('Review required feature access: tasks.').waitFor();
  assert.deepEqual(await accessTrace(), ['hidden', 'connection']);
  delayedScope = 'tasks';
  console.log(
    'Packed AppAccess, one Pod on demand: nothing while the callback or restore of the delayed Pod is pending; an unreachable Pod offers Try again in a prompt and restores, an ended session and missing required scopes show the gate directly passed.',
  );
  // A demanded Context catalogue that answers after a delay: the startup
  // screen covers the first catalogue (#304), so the access surface never
  // shows a loading card. With a preset Context the target settles by
  // itself; without one the trace ends at the chooser, and a failing
  // catalogue at its failure view.
  const startupSeen = () => page.evaluate(() => window.startupTrace.seen);
  const startupGone = () =>
    page.waitForFunction(
      () => !document.querySelector('[data-sempods-startup]'),
    );
  for (const mode of ['required', 'on-demand']) {
    const app = origin + '/app?identity=access-catalogue-' + mode;
    await page.goto(app);
    await Promise.all([
      page.waitForURL('**/callback?**'),
      page.getByRole('button', { name: 'Sign in', exact: true }).click(),
    ]);
    await page.waitForURL(app);
    await page.getByText('Context screen').waitFor();
    await settled('hidden');
    await startupGone();
    assert.deepEqual(await accessTrace(), ['hidden'], mode);
    assert.ok(await startupSeen(), mode);
    await page.reload();
    await page.getByText('Context screen').waitFor();
    await settled('hidden');
    await startupGone();
    assert.deepEqual(await accessTrace(), ['hidden'], mode);
    assert.ok(await startupSeen(), mode);
  }
  const choice = origin + '/app?identity=access-catalogue-choice';
  await page.goto(choice);
  await Promise.all([
    page.waitForURL('**/callback?**'),
    page.getByRole('button', { name: 'Sign in', exact: true }).click(),
  ]);
  await page.waitForURL(choice);
  await page.getByLabel('Data context', { exact: true }).waitFor();
  assert.deepEqual(await accessTrace(), ['hidden', 'connection']);
  assert.ok(await startupSeen());
  slowCatalogueFailing = true;
  await page.reload();
  await page
    .getByText('Context catalogue unavailable. Access is unknown.')
    .waitFor();
  assert.deepEqual(await accessTrace(), ['hidden', 'connection']);
  assert.ok(await startupSeen());
  slowCatalogueFailing = false;
  console.log(
    'Packed AppAccess, delayed Context catalogue (required and on-demand with TargetScreen): the startup screen covers the first catalogue, no loading card; without a preset the chooser, and a failing catalogue its failure view, follow it directly passed.',
  );
  // The copyable recipe, installed archives and native browser storage: a Pod
  // overview loads/restores/renews without touching Context discovery.
  const beforeOverview = traffic.length;
  const contextTraffic = () =>
    traffic
      .slice(beforeOverview)
      .filter((r) => r.path.startsWith('/overview-pod/_system/contexts'));
  const podQueries = () =>
    traffic
      .slice(beforeOverview)
      .filter((r) => r.path === '/overview-pod/_system/sparql/query').length;
  await page.goto(origin + '/app?identity=overview');
  await Promise.all([
    page.waitForURL('**/callback?**'),
    page.getByRole('button', { name: 'Sign in', exact: true }).click(),
  ]);
  await page.waitForURL(origin + '/app?identity=overview');
  await page.getByText('urn:overview-note', { exact: false }).waitFor();
  assert.deepEqual(contextTraffic(), []);
  await page.reload();
  await page.getByText('urn:overview-note', { exact: false }).waitFor();
  assert.deepEqual(contextTraffic(), []);
  const beforeRenewal = podQueries();
  overviewRefuse = true;
  const renewed = page.waitForResponse(
    (r) => r.url().endsWith('/_system/sparql/query') && r.status() === 200,
  );
  await page.getByRole('button', { name: 'Reload overview' }).click();
  await renewed;
  await page.getByText('urn:overview-note', { exact: false }).waitFor();
  assert.equal(podQueries(), beforeRenewal + 2);
  assert.deepEqual(contextTraffic(), []);
  const beforeScoped = podQueries();
  await page.getByRole('button', { name: 'Create a note' }).click();
  await page
    .getByLabel('Data context')
    .selectOption(origin + '/overview-pod/_system/contexts/work');
  await page.getByLabel('New note').fill('Unfinished');
  assert.equal(
    contextTraffic().filter((r) => r.path.endsWith('/contexts')).length,
    1,
  );
  assert.equal(podQueries(), beforeScoped);
  await page
    .getByRole('button', { name: 'Pods & access', exact: true })
    .click();
  const revalidated = page.waitForResponse((r) =>
    r.url().endsWith('/_system/contexts'),
  );
  await page.getByRole('button', { name: 'Check access', exact: true }).click();
  await revalidated;
  assert.equal(await page.getByLabel('New note').inputValue(), 'Unfinished');
  assert.equal(podQueries(), beforeScoped);
  await page.reload();
  await page.getByText('urn:overview-note', { exact: false }).waitFor();
  const afterRestore = contextTraffic().length;
  assert.equal(
    contextTraffic().filter((r) => r.path.endsWith('/contexts')).length,
    2,
  );
  await page.getByRole('button', { name: 'Create a note' }).click();
  await page.getByLabel('New note').waitFor();
  assert.equal(
    contextTraffic().filter((r) => r.path.endsWith('/contexts')).length,
    3,
  );
  assert.ok(contextTraffic().length >= afterRestore + 1);
  // Editing an overview row: the Context comes from its GRAPH binding, the editor
  // reads the resource fresh in that Context and writes with its version.
  const beforeEdit = podQueries();
  await page.getByRole('button', { name: 'Edit urn:overview-note' }).click();
  const editRegion = page.getByRole('region', { name: 'Edit note' });
  const title = editRegion.getByLabel('Note title');
  await title.waitFor();
  assert.equal(await title.inputValue(), 'First note');
  await title.fill('Edited note');
  const patched = page.waitForResponse(
    (r) =>
      r.url().includes('/overview-pod/_system/resources/') &&
      r.request().method() === 'PATCH',
  );
  await editRegion.getByRole('button', { name: 'Save', exact: true }).click();
  assert.equal((await patched).status(), 204);
  assert.equal(overviewNoteWrites, 1);
  assert.deepEqual(overviewNote['urn:note:title'], [
    { '@value': 'Edited note' },
  ]);
  assert.equal(podQueries(), beforeEdit);
  // Closing the editor with an unsaved draft runs under the leave policy.
  await title.fill('Unsaved draft');
  await editRegion
    .getByRole('button', { name: 'Close editor', exact: true })
    .click();
  await page.getByRole('button', { name: 'Keep editing', exact: true }).click();
  assert.equal(await title.inputValue(), 'Unsaved draft');
  await editRegion
    .getByRole('button', { name: 'Close editor', exact: true })
    .click();
  await page
    .getByRole('button', { name: 'Discard and continue', exact: true })
    .click();
  await editRegion.waitFor({ state: 'detached' });
  assert.equal(overviewNoteWrites, 1);
  // Explicit Context editing (#82): with notes selected and an unsaved creation
  // draft there, the work row is edited and saved without any leave prompt; the
  // selection and the draft stay, and the draft is then created in notes.
  await page
    .getByRole('button', { name: 'Pods & access', exact: true })
    .click();
  await page
    .getByLabel('Data context')
    .selectOption(origin + '/overview-pod/_system/contexts/notes');
  const newNote = page.getByLabel('New note');
  await newNote.fill('Draft in notes');
  await page.getByRole('button', { name: 'Edit urn:overview-note' }).click();
  await title.waitFor();
  assert.equal(await page.getByRole('alertdialog').count(), 0);
  await title.fill('Edited beside a draft');
  const patchedBeside = page.waitForResponse(
    (r) =>
      r.url().includes('/overview-pod/_system/resources/') &&
      r.request().method() === 'PATCH',
  );
  await editRegion.getByRole('button', { name: 'Save', exact: true }).click();
  assert.equal((await patchedBeside).status(), 204);
  assert.equal(overviewNoteWrites, 2);
  assert.equal(await page.getByRole('alertdialog').count(), 0);
  assert.equal(
    await page.getByLabel('Data context').inputValue(),
    origin + '/overview-pod/_system/contexts/notes',
  );
  assert.equal(await newNote.inputValue(), 'Draft in notes');
  const created = page.waitForResponse(
    (r) =>
      r.url().includes('/overview-pod/_system/resources/') &&
      r.request().method() === 'PUT',
  );
  await page
    .getByRole('region', { name: 'Context note' })
    .getByRole('button', { name: 'Save', exact: true })
    .click();
  assert.equal((await created).status(), 201);
  assert.deepEqual(
    [...overviewCreated.values()].map((n) => n['urn:note:title']),
    [[{ '@value': 'Draft in notes' }]],
  );
  // Selecting another Context keeps the explicit editor and its draft open,
  // without a prompt.
  await title.fill('Unsaved across a Context change');
  const picker = page.getByLabel('Data context');
  await picker.selectOption(origin + '/overview-pod/_system/contexts/work');
  // A leave prompt would hold the selection, so the controlled picker would
  // fall back to notes: wait for the new value instead of a fixed time.
  await page.waitForFunction(
    ([select, value]) => select.value === value,
    [
      await picker.elementHandle(),
      origin + '/overview-pod/_system/contexts/work',
    ],
  );
  assert.equal(await page.getByRole('alertdialog').count(), 0);
  assert.equal(
    await page.getByLabel('Data context').inputValue(),
    origin + '/overview-pod/_system/contexts/work',
  );
  assert.equal(await title.inputValue(), 'Unsaved across a Context change');
  await editRegion
    .getByRole('button', { name: 'Close editor', exact: true })
    .click();
  await page
    .getByRole('button', { name: 'Discard and continue', exact: true })
    .click();
  await editRegion.waitFor({ state: 'detached' });
  assert.equal(overviewNoteWrites, 2);
  // Switching Pods retires an editor that belongs to the previous connection.
  // In management, signing in to another Pod is a step of its own (#386).
  await page
    .getByRole('button', { name: 'Connect another Pod', exact: true })
    .click();
  await page
    .getByLabel('Pod address', { exact: true })
    .fill(origin + '/second-pod');
  // The chooser's list covers its action until it closes.
  await page.keyboard.press('Escape');
  await Promise.all([
    page.waitForURL('**/callback?**'),
    page.getByRole('button', { name: 'Sign in', exact: true }).click(),
  ]);
  await page.waitForURL(origin + '/app?identity=overview');
  // Management switches Pods with the Pod's own Use this Pod (#386).
  const choosePod = async (name) => {
    await podActions(page, name);
    await page
      .getByRole('button', { name: 'Use this Pod', exact: true })
      .click();
  };
  // The failed sign-in to the second Pod blocks: the gate offers the other Pod.
  const overviewGate = page.locator('[data-sempods-ui="gate"]');
  await overviewGate.waitFor();
  await overviewGate.getByRole('button', { name: 'Choose a pod' }).click();
  await overviewGate.getByRole('option', { name: /overview-pod/ }).click();
  await overviewGate.getByRole('button', { name: 'Open', exact: true }).click();
  await page.locator('[data-sempods-ui="gate"]').waitFor({ state: 'detached' });
  // The second Pod's failed sign-in is now a prompt beside it: dismiss it.
  await page
    .locator('[data-sempods-ui="prompt"]')
    .getByRole('button', { name: 'OK', exact: true })
    .click();
  await page
    .getByRole('button', { name: 'Pods & access', exact: true })
    .click();
  await page.getByRole('button', { name: 'Edit urn:overview-note' }).click();
  await editRegion.getByLabel('Note title').waitFor();
  await choosePod('second-pod');
  await editRegion.waitFor({ state: 'detached' });
  await page.waitForTimeout(200);
  // The retired editor never demanded discovery from the newly active Pod.
  assert.deepEqual(
    traffic
      .slice(beforeOverview)
      .filter((r) => r.path.startsWith('/second-pod/_system/contexts')),
    [],
  );
  console.log(
    'Packed on-demand recipe: StrictMode login, catalogue-free overview/restore/401 recovery, explicit Context activation, deferred remembered selection, draft-preserving revalidation and explicit Context editing of an overview row (fresh read, If-Match, guarded close, saved beside a creation draft in another Context without a prompt, selection kept, editor kept across a Context change, Pod switch) passed.',
  );
  // Short-lived tokens: the recipe renews an expired token before dispatch, so
  // a Pod refusing it with or without a Bearer challenge never sees it (#51).
  const expiringQueries = () =>
    traffic.filter((r) => r.path === '/expiring-pod/_system/sparql/query');
  const overviewLoaded = () =>
    page.getByText('urn:overview-note', { exact: false }).waitFor();
  await page.goto(origin + '/app?identity=expiring');
  await Promise.all([
    page.waitForURL('**/callback?**'),
    page.getByRole('button', { name: 'Sign in', exact: true }).click(),
  ]);
  await page.waitForURL(origin + '/app?identity=expiring');
  await overviewLoaded();
  let probes = 0;
  for (const mode of ['none', 'bearer']) {
    expiringChallenge = mode;
    const previous = expiringQueries().at(-1).authorization;
    // Every token issued so far, including one renewed early in the background,
    // has expired once this wait ends.
    await page.waitForTimeout(expiringLifetime * 1000 + 1000);
    const before = { refreshes };
    // The fixture really refuses the expired token in this mode.
    const probe = await fetch(origin + '/expiring-pod/_system/sparql/query', {
      method: 'POST',
      headers: { authorization: previous },
    });
    probes++;
    assert.equal(probe.status, 401);
    assert.equal(
      probe.headers.get('www-authenticate'),
      mode === 'bearer' ? 'Bearer error="invalid_token"' : null,
    );
    before.queries = expiringQueries().length;
    const answered = page.waitForResponse((r) =>
      r.url().endsWith('/expiring-pod/_system/sparql/query'),
    );
    await page.getByRole('button', { name: 'Reload overview' }).click();
    assert.equal((await answered).status(), 200);
    await overviewLoaded();
    assert.equal(refreshes, before.refreshes + 1);
    assert.equal(expiringQueries().length, before.queries + 1);
    assert.notEqual(expiringQueries().at(-1).authorization, previous);
    assert.equal(expiredRejections, probes);
  }
  // A second tab shares the session (#374), with native Web Locks and
  // BroadcastChannel: once both credentials expired, a reload in each tab
  // renews once. The fixture refuses a reused refresh token.
  const twin = await context.newPage();
  twin.on('pageerror', (error) => errors.push(error));
  await twin.route('**/*', (route) =>
    new URL(route.request().url()).origin === origin
      ? route.continue()
      : route.abort(),
  );
  await twin.goto(origin + '/app?identity=expiring');
  await twin.getByText('urn:overview-note', { exact: false }).waitFor();
  await page.waitForTimeout(expiringLifetime * 1000 + 1000);
  const beforeTwin = { refreshes, queries: expiringQueries().length };
  const reloaded = [page, twin].map((tab) =>
    tab.waitForResponse((r) =>
      r.url().endsWith('/expiring-pod/_system/sparql/query'),
    ),
  );
  await Promise.all(
    [page, twin].map((tab) =>
      tab.getByRole('button', { name: 'Reload overview' }).click(),
    ),
  );
  for (const answer of await Promise.all(reloaded))
    assert.equal(answer.status(), 200);
  assert.equal(refreshes, beforeTwin.refreshes + 1);
  assert.equal(expiringQueries().length, beforeTwin.queries + 2);
  assert.equal(expiredRejections, probes);
  // A refused renewal ends the session with a visible sign-in, without
  // sending the expired token, in both tabs; signing in again in one tab
  // restores the overview in both.
  expiringRefusal = true;
  await page.waitForTimeout(expiringLifetime * 1000 + 1000);
  const beforeRefusal = expiringQueries().length;
  await page.getByRole('button', { name: 'Reload overview' }).click();
  const signInAgain = page.getByRole('button', {
    name: 'Sign in',
    exact: true,
  });
  await signInAgain.waitFor();
  await twin.getByRole('button', { name: 'Sign in', exact: true }).waitFor();
  assert.equal(expiringQueries().length, beforeRefusal);
  assert.equal(expiredRejections, probes);
  expiringRefusal = false;
  await Promise.all([page.waitForURL('**/callback?**'), signInAgain.click()]);
  await page.waitForURL(origin + '/app?identity=expiring');
  await overviewLoaded();
  await twin.getByText('urn:overview-note', { exact: false }).waitFor();
  assert.equal(expiredRejections, probes);
  await twin.close();
  console.log(
    'Packed short-lived tokens: renewal before dispatch for Pods refusing expired tokens with or without a challenge, no expired token sent, one renewal for two tabs, refused renewal ends in a visible sign-in in both tabs and a new sign-in recovers both passed.',
  );
  // The one-click recipe (#158): a task ticked in its own Context through
  // `usePodList` and `useContextUpdate`, kept in every frame while it reloads.
  const toggleList = (url) =>
    url.pathname === '/toggle-pod/_system/sparql/query' &&
    url.searchParams.has('default-graph-uri');
  await page.goto(origin + '/app?identity=toggle');
  await Promise.all([
    page.waitForURL('**/callback?**'),
    page.getByRole('button', { name: 'Sign in', exact: true }).click(),
  ]);
  await page.waitForURL(origin + '/app?identity=toggle');
  const milk = page
    .locator('ul')
    .getByRole('checkbox', { name: 'Buy milk', exact: true });
  // The page has no stylesheet, so the kit's box has no area to press: the
  // keyboard ticks it, as Space does for a person.
  const tickMilk = () => milk.press('Space');
  const milkState = () =>
    page.evaluate(() => {
      const box = document.querySelector('ul input[type="checkbox"]');
      return box && { checked: box.checked, disabled: box.disabled };
    });
  await page.waitForFunction(
    () =>
      document.querySelector('ul input[type="checkbox"]')?.disabled === false,
  );
  await page.evaluate(() => {
    window.__toggleEmpty = 0;
    window.__toggleObserver = new window.MutationObserver(() => {
      if (!document.querySelector('ul input[type="checkbox"]'))
        window.__toggleEmpty++;
    });
    window.__toggleObserver.observe(document.body, {
      childList: true,
      subtree: true,
    });
  });
  let releaseToggle;
  const heldToggle = new Promise((resolve) => (releaseToggle = resolve));
  await page.route(toggleList, async (route) => {
    await heldToggle;
    await route.continue();
  });
  const toggleReload = page.waitForRequest((request) =>
    toggleList(new URL(request.url())),
  );
  await tickMilk();
  await toggleReload;
  // Saved once with the read version. The confirmed tick shows at once; the
  // snapshot it was made from stays locked until the list reads again.
  assert.deepEqual(toggleWrites, ['"t1"']);
  assert.deepEqual(await milkState(), { checked: true, disabled: true });
  const toggleReloaded = page.waitForResponse((response) =>
    toggleList(new URL(response.url())),
  );
  releaseToggle();
  await toggleReloaded;
  await page.unroute(toggleList);
  await page.waitForFunction(() => {
    const box = document.querySelector('ul input[type="checkbox"]');
    return box?.checked === true && box.disabled === false;
  });
  assert.equal(
    await page.evaluate(() => {
      window.__toggleObserver.disconnect();
      return window.__toggleEmpty;
    }),
    0,
  );
  // A conflict shows the row's notice with its comparison: nothing is resent
  // beyond the single rebase, and the box stays as the Pod last confirmed.
  toggleConflict = true;
  await tickMilk();
  const changed = page
    .locator('ul li')
    .filter({ hasText: 'The pod has changed. Compare before continuing.' });
  await changed.waitFor();
  assert.deepEqual(toggleWrites, ['"t1"', '"t2"', '"t3"']);
  assert.deepEqual(await milkState(), { checked: true, disabled: true });
  toggleConflict = false;
  await changed
    .getByRole('button', { name: 'Check current version', exact: true })
    .click();
  await changed
    .getByRole('button', { name: 'I have checked the pod', exact: true })
    .click();
  // Checked and acknowledged: the row is usable again and a new tick writes
  // against the current version.
  await page.waitForFunction(
    () =>
      document.querySelector('ul input[type="checkbox"]')?.disabled === false,
  );
  await tickMilk();
  await page.waitForFunction(() => {
    const box = document.querySelector('ul input[type="checkbox"]');
    return box?.checked === false && box.disabled === false;
  });
  assert.equal(toggleWrites.length, 4);
  assert.equal(toggleTask.status, 'https://schema.org/PotentialActionStatus');
  console.log(
    'Packed one-click overview recipe: usePodList with useContextUpdate, tick in its own Context with one If-Match write, overview kept in every frame while reloading, conflict notice with check and acknowledgement and no resend, recovered tick passed.',
  );
  // The task-with-note recipe (#149): one input written into two Contexts.
  await page.goto(origin + '/app?identity=split');
  await Promise.all([
    page.waitForURL('**/callback?**'),
    page.getByRole('button', { name: 'Sign in', exact: true }).click(),
  ]);
  await page.waitForURL(origin + '/app?identity=split');
  const splitContexts = origin + '/split-pod/_system/contexts/';
  // A label wrapping its field names it with the field's text, so the
  // fields are found as elements.
  const recipe = page.getByRole('region', {
    name: 'New task with a private note',
  });
  const taskInput = recipe.locator('input');
  const noteInput = recipe.locator('textarea');
  const linkOf = (created) =>
    created.body['https://schema.org/about']?.[0]?.['@id'];
  await taskInput.fill('Buy milk');
  await noteInput.fill('Oat, not cow');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.waitForFunction(
    () => document.querySelector('textarea')?.value === '',
  );
  assert.deepEqual(
    splitCreated.map((created) => created.context),
    [splitContexts + 'work', splitContexts + 'notes'],
  );
  assert.equal(linkOf(splitCreated[1]), splitCreated[0].iri);
  // A refused note keeps the created task; the retry sends only the note.
  splitRefuseNotes = true;
  await taskInput.fill('Call mum');
  await noteInput.fill('Ask about the weekend');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page
    .getByText('The task is saved; its private note is not yet.', {
      exact: true,
    })
    .waitFor();
  assert.equal(splitCreated.length, 3);
  assert.equal(await noteInput.inputValue(), 'Ask about the weekend');
  splitRefuseNotes = false;
  await page
    .getByRole('button', { name: 'Save the note again', exact: true })
    .click();
  await page.waitForFunction(
    () => document.querySelector('textarea')?.value === '',
  );
  assert.deepEqual(
    splitCreated.slice(2).map((created) => created.context),
    [splitContexts + 'work', splitContexts + 'notes'],
  );
  assert.equal(linkOf(splitCreated[3]), splitCreated[2].iri);
  console.log(
    'Packed task-with-note recipe: one input into a shared and a personal Context with a link, a refused note keeps the created task and its retry sends only the note passed.',
  );
  assert.deepEqual(errors, []);
  assert.deepEqual(serverErrors, []);
  console.log(
    'Packed runtime in Chromium: PKCE redirects, durable reload, two pods with independent callback/restore, reactive refresh, conditional editing/conflict/unknown outcome, explicit Context binding, did:web, native IndexedDB/Web Locks with two tabs sharing their sessions and cookie omission passed (production client).',
  );
} finally {
  await browser?.close();
  if (server) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
  await rm(temp, { recursive: true, force: true });
}
