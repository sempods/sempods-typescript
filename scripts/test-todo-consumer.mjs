/* global getComputedStyle, window, document, URLSearchParams, navigator, caches, Event */
import assert from 'node:assert/strict';
import { podActions } from './pod-actions.mjs';
import { execFileSync, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from 'node:fs/promises';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'esbuild';
import { examplePackages } from './example-packages.mjs';
import { todoCss } from './todo-css.mjs';
import { chromium } from 'playwright';

/** The menu names each language in itself. */
const german = 'Deutsch';
const english = 'English';
/**
 * The visible box of the UI kit's Checkbox around its hidden input: a press
 * lands there, as a person's would.
 */
const theBox = 'xpath=ancestor::label[@data-slot="checkbox"][1]';
/** Chooses an item of the TODO header menu (the UI kit's HeaderMenu). */
async function menu(page, name) {
  await page.getByRole('button', { name: /^(Menu|Menü)$/ }).click();
  await page
    .getByRole('menu')
    .getByRole(
      /^(English|Deutsch|System|Light|Dark)$/.test(name)
        ? 'menuitemradio'
        : 'menuitem',
      {
        name,
        exact: true,
      },
    )
    .click();
}
/** The header's list switch (the UI kit's ContextSwitch), by the list's name. */
const listSwitch = (page, name = '') =>
  page.getByRole('button', {
    name: new RegExp(
      '^(List|Liste): ' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
    ),
  });
/** Opens management: the last entry of the list switch (#523). */
async function openManagement(page) {
  await listSwitch(page).click();
  await page
    .getByRole('menuitem', { name: 'Pods & access', exact: true })
    .click();
}
/** Switches lists in the header. */
async function switchList(page, name) {
  await listSwitch(page).click();
  await page
    .getByRole('menu')
    .getByRole('menuitemradio', { name, exact: true })
    .click();
}
/** The app selects a list itself after sign-in: no chooser appears. */
async function listShown(page, name) {
  await listSwitch(page, name + ' · ').waitFor();
}
/** Closes the management dialog in either language. */
async function closeManagement(page) {
  await page.getByRole('button', { name: /^(Close|Schließen)$/ }).click();
  await page.getByRole('dialog').waitFor({ state: 'detached' });
}
/** Coming back to the page reloads the list (the example has no reload button). */
async function reloadList(page) {
  await page.evaluate(() =>
    document.dispatchEvent(new Event('visibilitychange')),
  );
}

const root = process.cwd();
const temp = await mkdtemp(join(tmpdir(), 'sempods-todo-'));
const execute = promisify(execFile);
const confirmText = 'Delete this from the pod? This cannot be undone.';
/** The editor asks before deleting; only its confirmation sends the DELETE. */
async function confirmDelete(page) {
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await page
    .getByRole('alertdialog', { name: confirmText, exact: true })
    .getByRole('button', { name: 'Delete', exact: true })
    .click();
}
let server;
let browser;
try {
  for (const name of ['client-sdk', 'app-sdk', 'app-ui'])
    execFileSync('pnpm', ['pack', '--pack-destination', temp], {
      cwd: join(root, 'packages', name),
      stdio: 'pipe',
    });
  const tools = JSON.parse(
    await readFile(join(root, 'package.json'), 'utf8'),
  ).devDependencies;
  const example = await examplePackages(root);
  const dependencies = {
    ...example.dependencies,
    react: tools.react,
    'react-dom': tools['react-dom'],
  };
  for (const name of await readdir(temp)) {
    if (!name.endsWith('.tgz')) continue;
    const manifest = JSON.parse(
      execFileSync('tar', ['-xOf', join(temp, name), 'package/package.json'], {
        encoding: 'utf8',
      }),
    );
    dependencies[manifest.name] = 'file:' + join(temp, name);
  }
  await writeFile(
    join(temp, 'package.json'),
    JSON.stringify({
      private: true,
      type: 'module',
      dependencies,
      devDependencies: {
        ...example.devDependencies,
        typescript: tools.typescript,
        // The TODO stylesheet is Tailwind CSS 4 with the UI kit's styles.css.
        tailwindcss: tools.tailwindcss,
        '@types/react': tools['@types/react'],
        '@types/react-dom': tools['@types/react-dom'],
        '@types/node': tools['@types/node'],
      },
    }),
  );
  execFileSync(
    'npm',
    ['install', '--ignore-scripts', '--no-audit', '--no-fund'],
    { cwd: temp, stdio: 'pipe' },
  );
  await cp(join(root, 'examples'), join(temp, 'examples'), {
    recursive: true,
    filter: (source) =>
      !source.includes('/node_modules') && !source.includes('/dist'),
  });
  // The consumer type-checks with its own config below.
  await rm(join(temp, 'examples/tsconfig.json'));
  await rm(join(temp, 'examples/todo/tsconfig.json'));
  await cp(
    join(root, 'tests/todo-browser/customized.tsx'),
    join(temp, 'customized.tsx'),
  );
  await cp(join(root, 'tests/todo-browser/pwa.tsx'), join(temp, 'pwa.tsx'));
  await cp(
    join(root, 'tests/todo-browser/baseline.tsx'),
    join(temp, 'baseline.tsx'),
  );
  await writeFile(
    join(temp, 'tsconfig.json'),
    JSON.stringify({
      compilerOptions: {
        module: 'NodeNext',
        moduleResolution: 'NodeNext',
        target: 'ES2022',
        jsx: 'react-jsx',
        types: ['node', 'react', 'react-dom'],
        lib: ['ES2022', 'DOM'],
        strict: true,
        noEmit: true,
        skipLibCheck: false,
      },
      include: [
        'examples/**/*.ts',
        'examples/**/*.tsx',
        'customized.tsx',
        'pwa.tsx',
        'baseline.tsx',
      ],
    }),
  );
  execFileSync(
    process.execPath,
    ['node_modules/typescript/bin/tsc', '-p', 'tsconfig.json'],
    { cwd: temp, stdio: 'inherit' },
  );
  // The stylesheet goes through Tailwind against the installed UI kit; the
  // bundles leave its import out.
  const bundle = await build({
    absWorkingDir: temp,
    entryPoints: ['examples/todo/src/main.tsx'],
    bundle: true,
    platform: 'browser',
    format: 'esm',
    jsx: 'automatic',
    loader: { '.css': 'empty' },
    write: false,
    outdir: 'out',
    metafile: true,
  });
  assert.ok(
    Object.keys(bundle.metafile.inputs).every((path) => !path.includes(root)),
  );
  await build({
    absWorkingDir: temp,
    entryPoints: ['examples/node-script/src/main.ts'],
    bundle: true,
    platform: 'node',
    format: 'esm',
    outfile: join(temp, 'node.mjs'),
  });
  const js = bundle.outputFiles.find((f) => f.path.endsWith('.js')).text;
  const css = await todoCss(temp);
  // Built from the installed packages: the kit's sources, no @source line.
  assert.match(css, /--sempods-bg:\s*var\(--background\)/);
  assert.ok(!css.includes(root));
  // Exercise the actual shipped quickstart, not a separately maintained screen.
  const quickstartDir = join(temp, 'quickstart');
  await mkdir(quickstartDir);
  const quickstartGuide = await readFile(
    join(temp, 'node_modules/@sempods/app-sdk/docs/quickstart.md'),
    'utf8',
  );
  for (const [language, file] of [
    ['ts', 'tasks.ts'],
    ['tsx', 'App.tsx'],
  ]) {
    const source = quickstartGuide.match(
      new RegExp('```' + language + '\\n([\\s\\S]*?)\\n```'),
    )?.[1];
    assert.ok(source, `Missing quickstart ${file}`);
    await writeFile(join(quickstartDir, file), source);
  }
  const quickstart = await build({
    stdin: {
      contents:
        "import { createRoot } from 'react-dom/client'; import App from './App'; createRoot(document.getElementById('root')).render(<App />);",
      resolveDir: quickstartDir,
      loader: 'tsx',
    },
    bundle: true,
    platform: 'browser',
    format: 'esm',
    jsx: 'automatic',
    write: false,
    metafile: true,
  });
  assert.ok(
    Object.keys(quickstart.metafile.inputs).every(
      (path) => !path.startsWith(root + '/'),
    ),
  );
  const customized = await build({
    absWorkingDir: temp,
    entryPoints: ['customized.tsx'],
    bundle: true,
    platform: 'browser',
    format: 'esm',
    jsx: 'automatic',
    write: false,
  });
  const pwa = await build({
    absWorkingDir: temp,
    entryPoints: ['pwa.tsx'],
    bundle: true,
    platform: 'browser',
    format: 'esm',
    jsx: 'automatic',
    loader: { '.css': 'empty' },
    write: false,
    outdir: 'out',
    metafile: true,
  });
  assert.ok(
    Object.keys(pwa.metafile.inputs).every((path) => !path.includes(root)),
  );
  const baseline = await build({
    absWorkingDir: temp,
    entryPoints: ['baseline.tsx'],
    bundle: true,
    format: 'esm',
    platform: 'browser',
    jsx: 'automatic',
    write: false,
  });
  const pwaFile = (name) => readFile(join(temp, 'examples/todo/pwa', name));
  const worker = (await pwaFile('sw.js')).toString();
  // The installable variant replaces the plain TODO bundle at the same paths.
  let pwaMode = false;
  let quickstartMode = false;
  let workerVersion = 'v1';
  const codes = new Map();
  const tasks = new Map();
  const serverErrors = [];
  let writes = 0;
  let registrations = 0;
  let version = 0;
  let conflict = false;
  const schema = 'https://schema.org/';
  const token = (base, client) => {
    const enc = (v) => Buffer.from(JSON.stringify(v)).toString('base64url');
    const now = Math.floor(Date.now() / 1000);
    return (
      enc({ alg: 'RS256' }) +
      '.' +
      enc({
        iss: base,
        client_id: client,
        sub: base + '/person',
        iat: now,
        exp: now + 3600,
        scope: '',
      }) +
      '.c2lnbmF0dXJl'
    );
  };
  server = createServer(async (req, res) => {
    try {
      const origin = 'http://' + req.headers.host;
      const url = new URL(req.url, origin);
      // A second copy of the PWA under /second/ shares this origin's caches.
      const second = pwaMode && url.pathname.startsWith('/second/');
      if (second) url.pathname = url.pathname.slice('/second'.length);
      const base = origin + '/alice';
      const json = (body, status = 200, headers = {}) => {
        res.writeHead(status, {
          'content-type': 'application/json',
          ...headers,
        });
        res.end(JSON.stringify(body));
      };
      if (url.pathname === '/away') {
        res.writeHead(200, { 'content-type': 'text/html' });
        res.end('<h1>Another page</h1>');
        return;
      }
      if (
        [
          '/',
          '/baseline',
          '/baseline/callback',
          '/callback',
          '/customized',
        ].includes(url.pathname)
      ) {
        res.writeHead(200, { 'content-type': 'text/html' });
        res.end(
          '<html lang="en"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="theme-color" data-sempods-theme media="(prefers-color-scheme: light)" content="#f7f9f7"><meta name="theme-color" data-sempods-theme media="(prefers-color-scheme: dark)" content="#131b18">' +
            (pwaMode
              ? '<link rel="manifest" href="/manifest.webmanifest">'
              : '') +
            (url.pathname.startsWith('/baseline')
              ? ''
              : '<link rel="stylesheet" href="/app.css">') +
            '<div id="root"></div><script type="module" src="' +
            (url.pathname.startsWith('/baseline')
              ? '/baseline.js'
              : url.pathname === '/customized'
                ? '/customized.js'
                : '/app.js') +
            '"></script></html>',
        );
        return;
      }
      if (url.pathname === '/baseline.js') {
        res.writeHead(200, { 'content-type': 'text/javascript' });
        res.end(baseline.outputFiles[0].text);
        return;
      }
      if (url.pathname === '/customized.js') {
        res.writeHead(200, { 'content-type': 'text/javascript' });
        res.end(customized.outputFiles[0].text);
        return;
      }
      if (url.pathname === '/app.js') {
        res.writeHead(200, { 'content-type': 'text/javascript' });
        res.end(
          quickstartMode
            ? quickstart.outputFiles[0].text
            : pwaMode
              ? pwa.outputFiles.find((f) => f.path.endsWith('.js')).text
              : js,
        );
        return;
      }
      if (url.pathname === '/app.css') {
        res.writeHead(200, { 'content-type': 'text/css' });
        // The PWA entry imports the same stylesheet.
        res.end(css);
        return;
      }
      if (pwaMode && url.pathname === '/sw.js') {
        res.writeHead(200, {
          'content-type': 'text/javascript',
          'cache-control': 'no-cache',
        });
        res.end(
          worker.replace(
            "const VERSION = 'v1';",
            `const VERSION = '${second ? 'v1' : workerVersion}';`,
          ),
        );
        return;
      }
      if (pwaMode && url.pathname === '/manifest.webmanifest') {
        res.writeHead(200, { 'content-type': 'application/manifest+json' });
        res.end(await pwaFile('manifest.webmanifest'));
        return;
      }
      if (pwaMode && /^\/icon-(192|512)\.png$/.test(url.pathname)) {
        res.writeHead(200, { 'content-type': 'image/png' });
        res.end(await pwaFile(url.pathname.slice(1)));
        return;
      }
      if (url.pathname.endsWith('/.well-known/oauth-protected-resource'))
        return json({
          resource: base,
          authorization_servers: [base],
          bearer_methods_supported: ['header'],
        });
      if (url.pathname.endsWith('/.well-known/oauth-authorization-server'))
        return json({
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
      if (url.pathname.endsWith('/authorize')) {
        const code = 'code-' + codes.size;
        codes.set(code, {
          client: url.searchParams.get('client_id'),
          challenge: url.searchParams.get('code_challenge'),
        });
        const redirect = new URL(url.searchParams.get('redirect_uri'));
        for (const [k, v] of [
          ['code', code],
          ['state', url.searchParams.get('state')],
          ['iss', base],
        ])
          redirect.searchParams.set(k, v);
        res.writeHead(302, { location: redirect.href });
        res.end();
        return;
      }
      let body = '';
      for await (const chunk of req) body += chunk;
      if (url.pathname.endsWith('/register'))
        return json(
          { ...JSON.parse(body), client_id: 'dyn:' + ++registrations },
          201,
        );
      if (url.pathname.endsWith('/token')) {
        const params = new URLSearchParams(body);
        const code = codes.get(params.get('code'));
        assert.ok(code);
        codes.delete(params.get('code'));
        assert.equal(
          createHash('sha256')
            .update(params.get('code_verifier'))
            .digest('base64url'),
          code.challenge,
        );
        return json({
          access_token: token(base, code.client),
          token_type: 'Bearer',
          refresh_token: 'fixture-refresh',
        });
      }
      if (url.pathname.startsWith('/alice/_system/')) {
        assert.equal(req.headers.cookie, undefined);
        assert.ok(req.headers.authorization?.startsWith('Bearer '));
      }
      const contexts = ['work', 'personal'].map(
        (s) => base + '/_system/contexts/' + s,
      );
      if (url.pathname.endsWith('/_system/contexts')) {
        const refs = contexts.map((iri) => ({ '@id': iri }));
        return json({
          '@id': base + '/_system/contexts',
          '@type': [
            'http://www.w3.org/ns/sparql-service-description#GraphCollection',
          ],
          'http://www.w3.org/ns/sparql-service-description#namedGraph': refs,
          'https://schema.sempods.org/readableContext': refs,
          'https://schema.sempods.org/writableContext': refs,
        });
      }
      if (url.pathname.endsWith('/sparql/query')) {
        const target = url.searchParams.get('default-graph-uri');
        assert.equal(url.searchParams.get('named-graph-uri'), target);
        return json(
          [...tasks.values()]
            .filter((t) => t.context === target)
            .map((t) => t.body),
        );
      }
      if (url.pathname.includes('/_system/resources/')) {
        const iri = Buffer.from(
          url.pathname.split('/').at(-1),
          'base64url',
        ).toString();
        const context = url.searchParams.get('context');
        assert.ok(contexts.includes(context));
        const key = context + '|' + iri;
        let task = tasks.get(key);
        if (req.method === 'GET')
          return task
            ? json(task.body, 200, { etag: `"v${task.version}"` })
            : json({}, 404);
        writes++;
        if (req.method === 'PUT') {
          assert.equal(req.headers['if-none-match'], '*');
          if (task) return json({}, 412);
          tasks.set(key, {
            context,
            body: JSON.parse(body),
            version: ++version,
          });
          res.writeHead(201);
          res.end();
          return;
        }
        if (!task) return json({}, 404);
        if (conflict) {
          conflict = false;
          task = {
            ...task,
            body: {
              ...task.body,
              [schema + 'name']: [{ '@value': 'Other writer' }],
            },
            version: ++version,
          };
          tasks.set(key, task);
        }
        if (req.headers['if-match'] !== `"v${task.version}"`)
          return json({}, 412);
        if (req.method === 'PATCH')
          tasks.set(key, {
            ...task,
            body: { ...task.body, ...JSON.parse(body) },
            version: ++version,
          });
        else {
          assert.equal(req.method, 'DELETE');
          tasks.delete(key);
        }
        res.writeHead(204);
        res.end();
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
  const pod = origin + '/alice';
  const work = pod + '/_system/contexts/work';
  const personal = pod + '/_system/contexts/personal';
  // Full Chromium and its normal cache behavior: Playwright disables BFCache
  // by default, and Headless Shell cannot establish this lifecycle evidence.
  browser = await chromium.launch({
    channel: 'chromium',
    headless: true,
    ignoreDefaultArgs: ['--disable-back-forward-cache'],
  });
  {
    tasks.clear();
    const context = await browser.newContext({ locale: 'en-US' });
    const page = await context.newPage();
    const pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(error));
    await page.addInitScript(() => {
      window.addEventListener('pageshow', (event) => {
        if (event.persisted)
          document.documentElement.dataset.restores = String(
            Number(document.documentElement.dataset.restores ?? 0) + 1,
          );
      });
    });
    let restores = 0;
    async function returnFromCache() {
      await page.goto(origin + '/away');
      await page.goBack({ waitUntil: 'commit' });
      await page.waitForFunction(
        (expected) =>
          Number(document.documentElement.dataset.restores) === expected,
        ++restores,
      );
    }
    await page.goto(origin + '/');
    await page.getByRole('button', { name: 'Sign in', exact: true }).waitFor();
    for (let i = 0; i < 2; i++) {
      await returnFromCache();
      await page
        .getByRole('button', { name: 'Sign in', exact: true })
        .waitFor();
    }
    await page.getByLabel('Pod address', { exact: true }).fill(pod);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await listShown(page, 'work');
    const input = page.getByLabel('New task', { exact: true });
    await input.fill('Before cache restore');
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    await page
      .getByRole('button', { name: 'Before cache restore', exact: true })
      .waitFor();
    // The callback loaded another Document; its own restoration counter starts at zero.
    restores = 0;
    const before = writes;
    await returnFromCache();
    await page
      .getByRole('button', { name: 'Before cache restore', exact: true })
      .waitFor();
    await input.fill('After cache restore');
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    await page
      .getByRole('button', { name: 'After cache restore', exact: true })
      .waitFor();
    assert.equal(writes, before + 1);
    // An unsaved draft asks before the document goes (#201); the SDK's one
    // `beforeunload` listener exists only while it is unsaved. React Aria
    // (the UI kit) adds a `once` listener of its own that never asks; it is
    // not counted.
    const cdp = await context.newCDPSession(page);
    async function unloadListeners() {
      const { result } = await cdp.send('Runtime.evaluate', {
        expression: 'window',
      });
      const { listeners } = await cdp.send('DOMDebugger.getEventListeners', {
        objectId: result.objectId,
      });
      return listeners.filter((l) => l.type === 'beforeunload' && !l.once)
        .length;
    }
    assert.equal(await unloadListeners(), 0);
    await page
      .getByRole('button', { name: 'After cache restore', exact: true })
      .click();
    const draft = page.getByLabel('Task', { exact: true });
    await draft.fill('Unsaved draft');
    assert.equal(await unloadListeners(), 1);
    const prompt = page.waitForEvent('dialog');
    await page.close({ runBeforeUnload: true });
    const dialog = await prompt;
    assert.equal(dialog.type(), 'beforeunload');
    await dialog.dismiss();
    assert.equal(page.isClosed(), false);
    assert.equal(await draft.inputValue(), 'Unsaved draft');
    // Cancelling discards the draft: no listener, and the page still
    // returns from the back/forward cache.
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    await draft.waitFor({ state: 'detached' });
    assert.equal(await unloadListeners(), 0);
    await returnFromCache();
    await page
      .getByRole('button', { name: 'After cache restore', exact: true })
      .waitFor();
    assert.equal(writes, before + 1);
    assert.deepEqual(pageErrors, []);
    await context.close();
  }
  console.log(
    'Packed TODO BFCache: repeated native restoration, sign-in, durable session/context restore, one creation after return and the leave prompt only while a draft is unsaved passed.',
  );
  await browser.close();
  // Other scenarios retain their ordinary Playwright setup, including worker
  // activation after closing all pages without cached Documents as clients.
  browser = await chromium.launch({ headless: true });
  {
    quickstartMode = true;
    tasks.clear();
    const iri = pod + '/tasks/recovered';
    tasks.set(work + '|' + iri, {
      context: work,
      version: ++version,
      body: {
        '@id': iri,
        '@type': [schema + 'Action'],
        [schema + 'name']: [{ '@value': 'Recovered task' }],
        [schema + 'actionStatus']: [
          { '@id': schema + 'PotentialActionStatus' },
        ],
      },
    });
    const context = await browser.newContext({ locale: 'en-US' });
    const page = await context.newPage();
    const pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(error));
    let reads = 0;
    await page.route('**/alice/_system/sparql/query?*', (route) => {
      reads++;
      return reads === 1 ? route.abort('failed') : route.continue();
    });
    await page.goto(origin + '/');
    await page.getByLabel('Pod address', { exact: true }).fill(pod);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await page.getByLabel('Data context', { exact: true }).selectOption(work);
    const failure = page.getByRole('alert').filter({
      hasText:
        'The pod could not be reached. Check the connection and try again.',
    });
    await failure.waitFor();
    assert.equal(reads, 1);
    assert.equal(
      await page
        .getByText('No tasks yet. Add your first task below.', { exact: true })
        .count(),
      0,
    );
    await page.getByRole('button', { name: 'Try again', exact: true }).click();
    await page
      .getByRole('button', { name: 'Recovered task', exact: true })
      .waitFor();
    assert.equal(await failure.count(), 0);
    assert.equal(reads, 2);
    // A missing row must not hide an unresolved write in the shipped example.
    const loseAnswer = async (route) => {
      const request = route.request();
      if (request.method() !== 'PATCH') return route.continue();
      const response = await fetch(request.url(), {
        method: request.method(),
        headers: request.headers(),
        body: request.postData(),
        redirect: 'error',
      });
      assert.ok(
        response.ok,
        `Quickstart lost-answer fixture returned ${response.status}`,
      );
      await route.abort('failed');
    };
    await page.route('**/_system/resources/**', loseAnswer);
    const before = writes;
    await page
      .getByRole('checkbox', { name: 'Complete Recovered task', exact: true })
      .click();
    const unresolved = page
      .getByRole('alert')
      .filter({ hasText: 'unconfirmed' });
    await unresolved.waitFor();
    assert.equal(writes, before + 1);
    await page.unroute('**/_system/resources/**', loseAnswer);
    // Another app removes the resource; the list's next read no longer has it.
    tasks.delete(work + '|' + iri);
    await reloadList(page);
    await page
      .getByRole('button', { name: 'Recovered task', exact: true })
      .waitFor({ state: 'detached' });
    await page
      .getByText('No tasks yet. Add your first task below.', { exact: true })
      .waitFor();
    await unresolved.waitFor();
    assert.equal(await unresolved.count(), 1);
    await page
      .getByRole('button', { name: 'Check current version', exact: true })
      .click();
    await page
      .getByText('This resource is not currently present on the pod.', {
        exact: true,
      })
      .waitFor();
    await page
      .getByRole('button', { name: 'I have checked the pod', exact: true })
      .click();
    await unresolved.waitFor({ state: 'detached' });
    assert.equal(
      writes,
      before + 1,
      'Comparison and acknowledgement must not resend the update',
    );
    // Keep a confirmed empty state through a pending refresh, but not a failure.
    const empty = page.getByText('No tasks yet. Add your first task below.', {
      exact: true,
    });
    let releaseReload;
    const heldReload = new Promise((resolve) => {
      releaseReload = resolve;
    });
    let reloadStarted;
    const startedReload = new Promise((resolve) => {
      reloadStarted = resolve;
    });
    const delayReload = async (route) => {
      reloadStarted();
      await heldReload;
      await route.continue();
    };
    await page.route('**/alice/_system/sparql/query?*', delayReload);
    await reloadList(page);
    await startedReload;
    await page.evaluate(
      () =>
        new Promise((resolve) =>
          window.requestAnimationFrame(() =>
            window.requestAnimationFrame(resolve),
          ),
        ),
    );
    assert.equal(
      await empty.isVisible(),
      true,
      'A retained empty list stays visible while reloading',
    );
    const refreshed = page.waitForResponse((response) =>
      new URL(response.url()).pathname.endsWith('/_system/sparql/query'),
    );
    releaseReload();
    await refreshed;
    await page.unroute('**/alice/_system/sparql/query?*', delayReload);
    await empty.waitFor();
    await page.route('**/alice/_system/sparql/query?*', (route) =>
      route.abort('failed'),
    );
    await reloadList(page);
    await failure.waitFor();
    assert.equal(
      await empty.count(),
      0,
      'A failed refresh is not presented as empty data',
    );
    assert.deepEqual(pageErrors, []);
    await context.close();
    quickstartMode = false;
  }
  console.log(
    'Packed verbatim quickstart: read failure/retry, retained empty state during refresh, failed refresh and missing-row recovery without replay passed.',
  );
  // The documented default is the actual shell-free TODO, installed from tarballs.
  for (const language of ['en', 'de']) {
    tasks.clear();
    // The gate covers the header menu before sign-in (#238): the sign-in
    // screen follows the browser's language.
    const context = await browser.newContext({
      viewport: { width: 320, height: 740 },
      colorScheme: language === 'de' ? 'dark' : 'light',
      locale: language === 'de' ? 'de-DE' : 'en-US',
    });
    const page = await context.newPage();
    await page.goto(origin + '/');
    const background =
      language === 'de' ? 'rgb(19, 27, 24)' : 'rgb(247, 249, 247)';
    await page.waitForFunction(
      (expected) =>
        document.querySelector('meta[name="theme-color"][data-sempods-theme]')
          ?.content === expected,
      background,
    );
    // The kit paints the body, which the canvas takes over.
    assert.equal(
      await page
        .locator('body')
        .evaluate((el) => getComputedStyle(el).backgroundColor),
      background,
    );
    assert.equal(
      await page
        .locator('[data-sempods-ui="access"]:visible')
        .evaluate((el) => getComputedStyle(el).backgroundColor),
      background,
    );
    await page.emulateMedia({
      colorScheme: language === 'de' ? 'light' : 'dark',
    });
    await page.waitForFunction(
      (expected) =>
        document.querySelector('meta[name="theme-color"][data-sempods-theme]')
          ?.content === expected,
      language === 'de' ? 'rgb(247, 249, 247)' : 'rgb(19, 27, 24)',
    );
    await page.emulateMedia({
      colorScheme: language === 'de' ? 'dark' : 'light',
    });
    await page.waitForFunction(
      (expected) =>
        document.querySelector('meta[name="theme-color"][data-sempods-theme]')
          ?.content === expected,
      background,
    );
    const address = page.getByLabel(
      language === 'de' ? 'Pod-Adresse' : 'Pod address',
      { exact: true },
    );
    // One focus ring: the SDK draws it around the combined field, and the
    // app's stylesheet adds none to the input inside it.
    await address.focus();
    assert.equal(
      await address.evaluate((input) => getComputedStyle(input).outlineStyle),
      'none',
    );
    await address.fill(pod);
    await page
      .getByRole('button', {
        name: language === 'de' ? 'Anmelden' : 'Sign in',
        exact: true,
      })
      .click();
    await listShown(page, 'work');
    if (language === 'de') await menu(page, english);
    // The appearance setting overrides the system's mode, page and SDK alike,
    // and the marked theme-color follows; System returns to it.
    const other = language === 'de' ? 'Light' : 'Dark';
    const otherBackground =
      language === 'de' ? 'rgb(247, 249, 247)' : 'rgb(19, 27, 24)';
    await menu(page, other);
    await page.waitForFunction(
      (expected) =>
        document.querySelector('meta[name="theme-color"][data-sempods-theme]')
          ?.content === expected,
      otherBackground,
    );
    assert.equal(
      await page
        .locator('body')
        .evaluate((el) => getComputedStyle(el).backgroundColor),
      otherBackground,
    );
    await menu(page, 'System');
    await page.waitForFunction(
      (expected) =>
        document.querySelector('meta[name="theme-color"][data-sempods-theme]')
          ?.content === expected,
      background,
    );
    const input = page.getByLabel('New task', { exact: true });
    await input.fill('Shell-free task');
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    await page
      .getByRole('button', { name: 'Shell-free task', exact: true })
      .waitFor();
    await page
      .getByRole('region', { name: 'Pods & access', exact: true })
      .waitFor({ state: 'hidden' });
    if (process.env.SEMPODS_UI_PREVIEW_DIR)
      await page.screenshot({
        path: join(
          process.env.SEMPODS_UI_PREVIEW_DIR,
          'todo-sage-' + (language === 'de' ? 'dark' : 'light') + '.png',
        ),
        fullPage: true,
      });
    await input.fill('Keep this draft');
    await openManagement(page);
    await podActions(page);
    await page
      .getByRole('button', { name: 'Change access …', exact: true })
      .click();
    await page.getByRole('alertdialog').waitFor();
    await page
      .getByRole('button', { name: 'Keep editing', exact: true })
      .click();
    assert.equal(await input.inputValue(), 'Keep this draft');
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    );
    await context.close();
  }
  console.log(
    'Packed default TODO: EN/DE login, 320px light/dark, explicit context, creation and guarded management with retained draft passed.',
  );
  // A Tailwind 4 host stylesheet (#200): a preflight-like reset in `base`, a
  // class in `utilities`, and no `sempods` in its order statement.
  const tailwindHost = `@layer theme, base, components, utilities;
@layer base {
  *, ::after, ::before, ::backdrop { box-sizing: border-box; margin: 0; padding: 0; border: 0 solid; }
  button, input { color: inherit; background-color: transparent; border-radius: 0; }
  dialog { padding: 0; }
}
@layer utilities {
  .host-fill { background-color: rgb(1, 2, 3); }
}`;
  for (const appearance of ['light', 'dark']) {
    tasks.clear();
    const context = await browser.newContext({
      viewport: { width: appearance === 'light' ? 320 : 375, height: 800 },
      colorScheme: appearance,
    });
    const page = await context.newPage();
    const labelRequests = [];
    await page.route('**/alice/_system/contexts/*', (route) => {
      const iri = route.request().url();
      labelRequests.push(iri);
      return route.fulfill({
        json: {
          '@id': iri,
          '@type': [
            'http://www.w3.org/ns/sparql-service-description#NamedGraph',
          ],
          'http://www.w3.org/ns/sparql-service-description#name': [
            { '@id': iri },
          ],
          'https://schema.sempods.org/public': [{ '@value': false }],
          'http://www.w3.org/2000/01/rdf-schema#label': [{ '@value': 'Tasks' }],
        },
      });
    });
    await page.goto(origin + '/baseline');
    assert.equal(await page.locator('link[rel=stylesheet]').count(), 0);
    await page.getByLabel('Pod address', { exact: true }).waitFor();
    const initialSignIn = page.getByRole('button', {
      name: 'Sign in',
      exact: true,
    });
    assert.equal(
      await initialSignIn.evaluate(
        (button) => getComputedStyle(button).backgroundColor,
      ),
      // The outlined action shares the sage page background.
      'rgb(247, 249, 247)',
    );
    // A dark OS preference alone must not create dark SDK islands on a light page.
    for (const surface of await page.locator('[data-sempods-ui]').all()) {
      assert.equal(
        await surface.evaluate(
          (element) => getComputedStyle(element).colorScheme,
        ),
        'normal',
      );
      assert.equal(
        await surface.evaluate(
          (element) => getComputedStyle(element).backgroundColor,
        ),
        // The gate covers the page; the access surface keeps its own background.
        ['access', 'gate'].includes(
          await surface.getAttribute('data-sempods-ui'),
        )
          ? 'rgb(247, 249, 247)'
          : 'rgba(0, 0, 0, 0)',
      );
    }
    // AppAccess under the Tailwind host: the reset in `base` stays below the
    // SDK, and the field, action and focus tokens reach the sign-in screen.
    const address = page.getByRole('combobox', {
      name: 'Pod address',
      exact: true,
    });
    const signInHost = await page.addStyleTag({ content: tailwindHost });
    const signInLook = () =>
      Promise.all([
        initialSignIn.evaluate((button) => {
          const style = getComputedStyle(button);
          return [
            style.backgroundColor,
            style.color,
            style.paddingTop,
            style.paddingLeft,
            `${style.borderTopWidth} ${style.borderTopColor}`,
          ];
        }),
        address.evaluate((input) => {
          const border = getComputedStyle(input.parentElement);
          return [
            border.borderBottomWidth,
            border.borderBottomColor,
            getComputedStyle(input).paddingTop,
          ];
        }),
      ]);
    // The outline uses the accent; the combined field owns its border.
    assert.deepEqual(await signInLook(), [
      [
        'rgb(247, 249, 247)',
        'rgb(62, 107, 86)',
        '9px',
        '13px',
        '1px rgb(62, 107, 86)',
      ],
      ['1px', 'rgb(126, 141, 131)', '14px'],
    ]);
    await page.evaluate(() => {
      const root = document.documentElement.style;
      root.setProperty('--sempods-field-line', 'rgb(11, 12, 13)');
      root.setProperty('--sempods-primary-bg', 'rgb(10, 20, 30)');
      root.setProperty('--sempods-primary-text', 'rgb(40, 50, 60)');
      root.setProperty('--sempods-primary-border', 'rgb(13, 14, 15)');
      root.setProperty('--sempods-focus', 'rgb(100, 110, 120)');
    });
    assert.deepEqual(await signInLook(), [
      [
        'rgb(10, 20, 30)',
        'rgb(40, 50, 60)',
        '9px',
        '13px',
        '1px rgb(13, 14, 15)',
      ],
      ['1px', 'rgb(11, 12, 13)', '14px'],
    ]);
    await address.fill(pod);
    await address.focus();
    await page.keyboard.press('Tab'); // Clear address.
    await page.keyboard.press('Tab'); // Help.
    await page.keyboard.press('Tab'); // Sign in.
    assert.deepEqual(
      await initialSignIn.evaluate((button) => [
        button === document.activeElement,
        getComputedStyle(button).outlineColor,
      ]),
      [true, 'rgb(100, 110, 120)'],
    );
    // As documented for 0.7.0: an unlayered app rule wins over the SDK.
    const unlayered = await page.addStyleTag({
      content: 'button { padding: 0; }',
    });
    assert.equal(
      await initialSignIn.evaluate(
        (button) => getComputedStyle(button).paddingTop,
      ),
      '0px',
    );
    await unlayered.evaluate((element) => element.remove());
    await signInHost.evaluate((element) => element.remove());
    await page.evaluate(() => {
      for (const name of [
        '--sempods-field-line',
        '--sempods-primary-bg',
        '--sempods-primary-text',
        '--sempods-primary-border',
        '--sempods-focus',
      ])
        document.documentElement.style.removeProperty(name);
    });
    await page.getByLabel('Pod address', { exact: true }).fill(pod);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    // Both lists are labelled "Tasks": the switch adds their short names.
    await listShown(page, 'Tasks · work');
    await page
      .getByRole('region', { name: 'Pods & access', exact: true })
      .waitFor({ state: 'hidden' });
    await page.getByLabel('New task', { exact: true }).fill('SDK baseline');
    // The list switch names each readable list once.
    assert.deepEqual([...labelRequests].sort(), [personal, work].sort());
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    await page
      .getByRole('button', { name: 'SDK baseline', exact: true })
      .click();
    const editor = page.locator('[data-sempods-ui="editor"]');
    await editor.waitFor();
    // Multiple notices, the shell, access UI and editor share one copy of each sheet.
    assert.equal(
      await page.locator('head style[data-href="sempods-sdk"]').count(),
      1,
    );
    assert.equal(
      await page.locator('head style[data-href="sempods-access"]').count(),
      1,
    );
    assert.equal(await page.locator('body style').count(), 0);
    const save = editor.getByRole('button', { name: 'Save', exact: true });
    const field = editor.getByLabel('Task', { exact: true });
    await field.fill('Unfinished baseline');
    // The keyboard follows the actions' DOM order: Delete, Cancel, Save (#401).
    const reached = [];
    for (let i = 0; i < 3; i++) {
      await page.keyboard.press('Tab');
      reached.push(
        await page.evaluate(() => document.activeElement?.textContent),
      );
    }
    assert.deepEqual(reached, ['Delete', 'Cancel', 'Save']);
    assert.equal(
      await save.evaluate((button) => button === document.activeElement),
      true,
    );
    assert.ok(
      await save.evaluate(
        (button) => getComputedStyle(button).outlineStyle !== 'none',
      ),
    );
    for (const control of [
      save,
      field,
      page.getByRole('button', { name: 'Check current version', exact: true }),
    ]) {
      const box = await control.boundingBox();
      assert.ok(box.height >= 44);
    }
    assert.equal(
      await editor.evaluate((element) => getComputedStyle(element).color),
      'rgb(38, 56, 47)',
    );
    // This is the entire host opt-in; no SDK stylesheet import is needed.
    await page.addStyleTag({ content: ':root { color-scheme: light dark; }' });
    for (const surface of await page.locator('[data-sempods-ui]').all())
      assert.equal(
        await surface.evaluate(
          (element) => getComputedStyle(element).colorScheme,
        ),
        'light dark',
      );
    // Embedded surfaces let the page show through: transparent, an editor in
    // place only a translucent tint.
    for (const surface of await page
      .locator('[data-sempods-ui="editor"], [data-sempods-ui="notice"]')
      .all()) {
      const [background, inline] = await surface.evaluate((element) => [
        getComputedStyle(element).backgroundColor,
        element.hasAttribute('data-inline'),
      ]);
      if (inline) assert.match(background, /\/ 0\.05\)$/);
      else assert.equal(background, 'rgba(0, 0, 0, 0)');
    }
    // The root declaration also changes the browser's page canvas, not just SDK boxes.
    const canvas = await page.evaluate(() => {
      const probe = document.createElement('div');
      probe.style.background = 'Canvas';
      document.body.append(probe);
      const color = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return color;
    });
    assert.equal(
      canvas,
      appearance === 'light' ? 'rgb(255, 255, 255)' : 'rgb(18, 18, 18)',
    );
    const expectedText =
      appearance === 'light' ? 'rgb(38, 56, 47)' : 'rgb(229, 237, 232)';
    assert.equal(
      await editor.evaluate((element) => getComputedStyle(element).color),
      expectedText,
    );
    // A host can force light even with a dark OS preference, without remounting.
    await page.evaluate(() => {
      document.documentElement.style.colorScheme = 'light';
    });
    assert.equal(
      await editor.evaluate((element) => getComputedStyle(element).color),
      'rgb(38, 56, 47)',
    );
    await page.evaluate(() => {
      document.documentElement.style.removeProperty('color-scheme');
    });
    assert.equal(await field.inputValue(), 'Unfinished baseline');
    // One inherited token styles every SDK control; the app's header button is its own.
    await page.evaluate(() =>
      document.documentElement.style.setProperty('--sempods-accent', '#654321'),
    );
    // Save is the editor's outlined main action: text follows the accent.
    assert.equal(
      await save.evaluate((button) => getComputedStyle(button).color),
      'rgb(101, 67, 33)',
    );
    assert.equal(
      await page
        .getByRole('button', { name: 'Check current version', exact: true })
        .evaluate((button) => getComputedStyle(button).color),
      'rgb(101, 67, 33)',
    );
    // App-owned list controls retain browser appearance; SDK styles do not leak into app content.
    assert.notEqual(
      await page
        .getByRole('button', { name: 'Add', exact: true })
        .evaluate((button) => getComputedStyle(button).color),
      'rgb(101, 67, 33)',
    );
    // Font and corner radius follow two more tokens; cards scale with them.
    await page.evaluate(() => {
      document.documentElement.style.setProperty('--sempods-radius', '0px');
      document.documentElement.style.setProperty('--sempods-font', 'serif');
    });
    assert.deepEqual(
      await save.evaluate((button) => {
        const style = getComputedStyle(button);
        return [style.borderTopLeftRadius, style.fontFamily];
      }),
      ['0px', 'serif'],
    );
    await page.evaluate(() => {
      document.documentElement.style.removeProperty('--sempods-radius');
      document.documentElement.style.removeProperty('--sempods-font');
    });
    assert.equal(
      await save.evaluate(
        (button) => getComputedStyle(button).borderTopLeftRadius,
      ),
      '8px',
    );
    // A Tailwind 4 host (#200) without its own order statement: its reset in
    // `base` stays below the SDK's layer, its classes in `utilities` above it.
    const host = await page.addStyleTag({ content: tailwindHost });
    assert.deepEqual(
      await page.evaluate(() =>
        [...document.styleSheets].flatMap((sheet) =>
          [...sheet.cssRules]
            .filter((rule) => rule.constructor.name === 'CSSLayerStatementRule')
            .map((rule) => rule.nameList.join()),
        ),
      ),
      // The shared sheet, the access sheet, the prompt stack's sheet and
      // the startup screen's sheet.
      [
        'base,sempods',
        'base,sempods',
        'base,sempods',
        'base,sempods',
        'theme,base,components,utilities',
      ],
    );
    // The reset loses although the host names `base` without `sempods`: the
    // SDK's statement put `base` first. With `@layer sempods` alone, `base`
    // would follow it and win.
    assert.deepEqual(
      await save.evaluate((button) => {
        const style = getComputedStyle(button);
        return [style.paddingTop, style.paddingLeft, style.borderTopLeftRadius];
      }),
      ['8px', '12px', '8px'],
    );
    assert.deepEqual(
      await field.evaluate((input) => {
        const style = getComputedStyle(input);
        return [style.borderTopWidth, style.borderTopColor, style.paddingLeft];
      }),
      [
        '1px',
        appearance === 'light' ? 'rgb(126, 141, 131)' : 'rgb(115, 139, 124)',
        '12px',
      ],
    );
    await save.evaluate((button) => button.classList.add('host-fill'));
    assert.equal(
      await save.evaluate((button) => getComputedStyle(button).backgroundColor),
      'rgb(1, 2, 3)',
    );
    await save.evaluate((button) => button.classList.remove('host-fill'));
    // Both action roles have a surface, text and border. By default the main
    // action's border takes its text and the other actions have none to see.
    const look = (button) =>
      button.evaluate((element) => {
        const style = getComputedStyle(element);
        return [
          style.backgroundColor,
          style.color,
          style.borderTopWidth,
          style.borderTopColor,
        ];
      });
    const cancel = editor.getByRole('button', { name: 'Cancel', exact: true });
    const compare = page.getByRole('button', {
      name: 'Check current version',
      exact: true,
    });
    // Away from the actions: a hovered one mixes its text into its surface.
    await page.mouse.move(0, 0);
    const [, saveText, saveBorderWidth, saveBorder] = await look(save);
    assert.deepEqual([saveBorderWidth, saveBorder], ['2px', saveText]);
    for (const other of [cancel, compare]) {
      const [fill, , width, border] = await look(other);
      assert.deepEqual(
        [fill, width, border],
        ['rgba(0, 0, 0, 0)', '1px', 'rgba(0, 0, 0, 0)'],
      );
    }
    // Field boundaries retain their contrast independently of separators.
    const tokens = {
      '--sempods-line': 'rgb(7, 8, 9)',
      '--sempods-primary-bg': 'rgb(10, 20, 30)',
      '--sempods-primary-text': 'rgb(40, 50, 60)',
      '--sempods-primary-border': 'rgb(13, 14, 15)',
      '--sempods-secondary-bg': 'rgb(16, 17, 18)',
      '--sempods-secondary-text': 'rgb(70, 80, 90)',
      '--sempods-secondary-border': 'rgb(19, 20, 21)',
      '--sempods-focus': 'rgb(100, 110, 120)',
    };
    await page.evaluate((tokens) => {
      for (const [name, value] of Object.entries(tokens))
        document.documentElement.style.setProperty(name, value);
    }, tokens);
    assert.equal(
      await field.evaluate((input) => getComputedStyle(input).borderTopColor),
      appearance === 'light' ? 'rgb(126, 141, 131)' : 'rgb(115, 139, 124)',
    );
    await page.evaluate(() =>
      document.documentElement.style.setProperty(
        '--sempods-field-line',
        'rgb(11, 12, 13)',
      ),
    );
    assert.equal(
      await field.evaluate((input) => getComputedStyle(input).borderTopColor),
      'rgb(11, 12, 13)',
    );
    // An app's action variants reach every part of the SDK's actions and
    // their focus ring.
    assert.deepEqual(await look(save), [
      'rgb(10, 20, 30)',
      'rgb(40, 50, 60)',
      '2px',
      'rgb(13, 14, 15)',
    ]);
    for (const other of [cancel, compare])
      assert.deepEqual(await look(other), [
        'rgb(16, 17, 18)',
        'rgb(70, 80, 90)',
        '1px',
        'rgb(19, 20, 21)',
      ]);
    await cancel.focus();
    await page.keyboard.press('Tab'); // Save, the last action.
    assert.equal(
      await save.evaluate((button) => getComputedStyle(button).outlineColor),
      'rgb(100, 110, 120)',
    );
    await page.evaluate(
      (names) => {
        for (const name of names)
          document.documentElement.style.removeProperty(name);
      },
      [...Object.keys(tokens), '--sempods-field-line'],
    );
    // Management is a modal dialog; the leave prompt opens above it. On a
    // phone it is a bottom sheet across the width, also under the host's reset.
    await openManagement(page);
    await page.getByRole('dialog', { name: 'Pods & access' }).waitFor();
    assert.deepEqual(
      await page
        .getByRole('dialog', { name: 'Pods & access' })
        .evaluate((dialog) => {
          const box = dialog.getBoundingClientRect();
          return [
            Math.round(box.left),
            Math.round(box.right),
            Math.round(box.bottom),
          ];
        }),
      await page.evaluate(() => [
        0,
        document.documentElement.clientWidth,
        window.innerHeight,
      ]),
    );
    await podActions(page);
    await page
      .getByRole('button', { name: 'Change access …', exact: true })
      .click();
    await page.getByRole('alertdialog').waitFor();
    // The reset's margin:0 does not move the confirmation off centre.
    const [left, right, top, bottom] = await page
      .getByRole('alertdialog')
      .evaluate((dialog) => {
        const box = dialog.getBoundingClientRect();
        return [
          box.left,
          document.documentElement.clientWidth - box.right,
          box.top,
          window.innerHeight - box.bottom,
        ];
      });
    assert.ok(left >= 15 && Math.abs(left - right) <= 1, `${left} ${right}`);
    assert.ok(top > 15 && Math.abs(top - bottom) <= 1, `${top} ${bottom}`);
    // A confirmation's two answers are the same two action roles.
    await page.evaluate((tokens) => {
      for (const [name, value] of Object.entries(tokens))
        document.documentElement.style.setProperty(name, value);
    }, tokens);
    const question = page.getByRole('alertdialog');
    assert.deepEqual(
      await Promise.all([
        look(question.locator('button.sp-sdk-primary')),
        look(question.locator('button:not(.sp-sdk-primary)')),
      ]),
      [
        ['rgb(10, 20, 30)', 'rgb(40, 50, 60)', '2px', 'rgb(13, 14, 15)'],
        ['rgb(16, 17, 18)', 'rgb(70, 80, 90)', '1px', 'rgb(19, 20, 21)'],
      ],
    );
    await page.evaluate((names) => {
      for (const name of names)
        document.documentElement.style.removeProperty(name);
    }, Object.keys(tokens));
    await page.keyboard.press('Escape');
    assert.equal(await field.inputValue(), 'Unfinished baseline');
    await closeManagement(page);
    // Above 30rem, management is a centred dialog, also under the reset. Its
    // Pod's actions are quiet entries behind their button (#386), like its
    // close icon, whatever the secondary tokens say.
    await page.setViewportSize({ width: 800, height: 800 });
    const secondary = {
      '--sempods-secondary-bg': 'rgb(16, 17, 18)',
      '--sempods-secondary-text': 'rgb(70, 80, 90)',
      '--sempods-secondary-border': 'rgb(19, 20, 21)',
    };
    await page.evaluate((tokens) => {
      for (const [name, value] of Object.entries(tokens))
        document.documentElement.style.setProperty(name, value);
    }, secondary);
    await openManagement(page);
    const management = page.getByRole('dialog', { name: 'Pods & access' });
    await management.waitFor();
    const [wideLeft, wideRight, wideTop, wideBottom] =
      await management.evaluate((dialog) => {
        const box = dialog.getBoundingClientRect();
        return [
          box.left,
          document.documentElement.clientWidth - box.right,
          box.top,
          window.innerHeight - box.bottom,
        ];
      });
    assert.ok(
      wideLeft > 100 && Math.abs(wideLeft - wideRight) <= 1,
      `${wideLeft} ${wideRight}`,
    );
    assert.ok(
      wideTop > 15 && Math.abs(wideTop - wideBottom) <= 1,
      `${wideTop} ${wideBottom}`,
    );
    await podActions(management);
    const [itemFill, , , itemBorder] = await look(
      management.getByRole('button', { name: 'Change access …', exact: true }),
    );
    assert.deepEqual(
      [itemFill, itemBorder],
      ['rgba(0, 0, 0, 0)', 'rgba(0, 0, 0, 0)'],
    );
    const [closeFill, , , closeBorder] = await look(
      management.locator('.sp-access-close'),
    );
    assert.deepEqual(
      [closeFill, closeBorder],
      ['rgba(0, 0, 0, 0)', 'rgba(0, 0, 0, 0)'],
    );
    await closeManagement(page);
    await page.evaluate((names) => {
      for (const name of names)
        document.documentElement.style.removeProperty(name);
    }, Object.keys(secondary));
    await page.setViewportSize({
      width: appearance === 'light' ? 320 : 375,
      height: 800,
    });
    await host.evaluate((element) => element.remove());
    await menu(page, german);
    await editor
      .getByRole('button', { name: 'Speichern', exact: true })
      .waitFor();
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    );
    await page.evaluate(() =>
      document.documentElement.style.removeProperty('--sempods-accent'),
    );
    if (process.env.SEMPODS_UI_PREVIEW_DIR)
      await page.screenshot({
        path: join(
          process.env.SEMPODS_UI_PREVIEW_DIR,
          'sdk-baseline-' + appearance + '.png',
        ),
        fullPage: true,
      });
    await context.close();
  }
  console.log(
    'Packed SDK baseline without a stylesheet: standard TODO screen, editor, inherited tokens, app-content isolation, EN/DE, 320/375px light/dark, touch targets, focus, guarded drafts, and under a Tailwind 4 host its layer order, field/action/focus tokens, AppAccess and centred dialogs passed.',
  );
  {
    tasks.clear();
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
    });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => {
      errors.push(e);
      console.error('Browser error:', e.message);
    });
    await page.route('**/*', (route) =>
      new URL(route.request().url()).origin === origin
        ? route.continue()
        : route.abort(),
    );
    await page.goto(origin + '/');
    await page.getByLabel('Pod address', { exact: true }).fill(pod);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await listShown(page, 'work');
    await page.getByText('No tasks yet.', { exact: true }).waitFor();
    await openManagement(page);
    // New drafts cannot start while a sign-in awaits discovery/registration.
    let releaseDiscovery;
    const discoveryStarted = new Promise((resolve) => {
      releaseDiscovery = resolve;
    });
    let heldDiscovery;
    const holdDiscovery = (route) => {
      heldDiscovery = route;
      releaseDiscovery();
    };
    await page.route('**/.well-known/oauth-protected-resource', holdDiscovery);
    await podActions(page);
    await page
      .getByRole('button', { name: 'Change access …', exact: true })
      .click();
    await discoveryStarted;
    const newDraft = page.getByLabel('New task', { exact: true });
    assert.equal(
      await newDraft.evaluate((input) => Boolean(input.closest('[inert]'))),
      true,
    );
    await newDraft.evaluate((input) => input.focus());
    await page.keyboard.type('Must not become a draft');
    assert.equal(await newDraft.inputValue(), '');
    await page.unroute(
      '**/.well-known/oauth-protected-resource',
      holdDiscovery,
    );
    await heldDiscovery.abort('failed');
    await page.waitForFunction(() => !document.querySelector('[inert]'));
    await closeManagement(page);
    const add = async (title) => {
      await page.getByLabel('New task', { exact: true }).fill(title);
      await page.getByRole('button', { name: 'Add', exact: true }).click();
      await page.getByRole('button', { name: title, exact: true }).waitFor();
    };
    // A blank title is nothing to add: Add stays enabled, sends nothing and
    // puts the focus back into the field.
    await newDraft.fill('   ');
    const beforeBlank = writes;
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    await page.waitForFunction(
      () => document.activeElement?.getAttribute('aria-label') === 'New task',
    );
    assert.equal(writes, beforeBlank);
    await newDraft.fill('  First  ');
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    await page.getByRole('button', { name: 'First', exact: true }).waitFor();
    // The row is the confirmation: creation, row changes and the inline
    // editor's save stay quiet (#107); a confirmed save closes the editor.
    const created = page.getByRole('status').filter({ hasText: /^Created\.$/ });
    const saved = page.getByRole('status').filter({ hasText: /^Saved\.$/ });
    assert.equal(await created.count(), 0);
    // The kit's box takes a press across its whole target: 44px at the
    // default root font size, and in step with the row's `size-11` slot when
    // an app raises it (#382).
    const target = (rootSize) =>
      page
        .getByRole('checkbox', { name: /^Done: /, checked: false })
        .evaluate((input, rootSize) => {
          const root = document.documentElement;
          root.style.fontSize = rootSize;
          try {
            const box = input.closest('[data-slot="checkbox"]');
            const r = box.getBoundingClientRect();
            const after = getComputedStyle(box, '::after');
            const size = [parseFloat(after.width), parseFloat(after.height)];
            const reach = Math.min(...size) / 2 - 1;
            const [cx, cy] = [r.x + r.width / 2, r.y + r.height / 2];
            return {
              size,
              slot: box.parentElement.getBoundingClientRect().width,
              pressable: [
                [cx - reach, cy],
                [cx + reach, cy],
                [cx, cy - reach],
                [cx, cy + reach],
              ].every(([x, y]) =>
                box.contains(document.elementFromPoint(x, y)),
              ),
            };
          } finally {
            root.style.fontSize = '';
          }
        }, rootSize);
    const standard = await target('');
    assert.deepEqual(
      standard,
      { size: [44, 44], slot: 44, pressable: true },
      'the row checkbox keeps its 44px target',
    );
    const larger = await target('112.5%');
    assert.ok(
      larger.pressable &&
        larger.slot === 49.5 &&
        larger.size.every((side) => side >= larger.slot),
      'the row checkbox target grows with a 112.5% root like its size-11 slot: ' +
        JSON.stringify(larger),
    );
    await page
      .getByRole('checkbox', { name: /^Done: /, checked: false })
      .locator(theBox)
      .click();
    await page
      .getByRole('checkbox', { name: /^Done: /, checked: true })
      .waitFor();
    assert.equal(await saved.count(), 0);
    await page
      .getByRole('checkbox', { name: /^Done: /, checked: true })
      .locator(theBox)
      .click();
    await page
      .getByRole('checkbox', { name: /^Done: /, checked: false })
      .waitFor();
    await page.getByRole('button', { name: 'First', exact: true }).click();
    const draft = page.getByLabel('Task', { exact: true });
    await draft.fill('Renamed');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await page.getByRole('button', { name: 'Renamed', exact: true }).waitFor();
    await draft.waitFor({ state: 'detached' });
    assert.equal(await saved.count(), 0);
    // Escape asks before discarding an edit; Escape in the question stays.
    await page.getByRole('button', { name: 'Renamed', exact: true }).click();
    const beforeEscape = writes;
    await draft.fill('Escaped');
    await draft.press('Escape');
    await page.getByRole('alertdialog').waitFor();
    await page.keyboard.press('Escape');
    assert.equal(await draft.inputValue(), 'Escaped');
    await draft.press('Escape');
    await page
      .getByRole('button', { name: 'Discard and continue', exact: true })
      .click();
    await page.getByRole('button', { name: 'Renamed', exact: true }).waitFor();
    assert.equal(writes, beforeEscape);
    await page.getByRole('button', { name: 'Renamed', exact: true }).click();
    await draft.fill('Draft retained');
    await menu(page, german);
    assert.equal(
      await page.getByLabel('Aufgabe', { exact: true }).last().inputValue(),
      'Draft retained',
    );
    // Switching lists in the header asks before the draft is lost.
    await switchList(page, 'personal');
    await page.getByRole('alertdialog').waitFor();
    assert.equal(
      await page.evaluate(() => document.activeElement?.textContent),
      'Weiter bearbeiten',
    );
    await page.keyboard.press('Escape');
    await listShown(page, 'work');
    await menu(page, english);
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    await page.getByRole('button', { name: 'Renamed', exact: true }).click();
    conflict = true;
    await draft.fill('Mine');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    // The person's own Save: the review, named by its heading, takes the
    // focus there instead of announcing itself (#437).
    await page
      .getByRole('region', {
        name: 'Keep your changes or use the pod’s version?',
      })
      .filter({ hasText: 'The pod has changed' })
      .waitFor();
    await page.waitForFunction(() => document.activeElement?.tagName === 'H3');
    assert.equal(await draft.inputValue(), 'Mine');
    await page
      .getByRole('button', { name: 'Continue with my changes', exact: true })
      .click();
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await page.getByRole('button', { name: 'Mine', exact: true }).click();
    // Dispatch through the real client, apply on the fixture, then hide the answer.
    let loseMethod = 'PATCH';
    const loseAnswer = async (route) => {
      const r = route.request();
      if (r.method() !== loseMethod) return route.continue();
      const response = await fetch(r.url(), {
        method: r.method(),
        headers: r.headers(),
        body: r.postData(),
        redirect: 'error',
      });
      assert.ok(
        response.ok,
        `${r.method()} lost-answer fixture returned ${response.status}`,
      );
      await route.abort('failed');
    };
    await page.route('**/_system/resources/**', loseAnswer);
    const before = writes;
    await draft.fill('Unknown');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    // The person's own Save: the review is named by its heading (#437).
    await page
      .getByRole('region', {
        name: 'Check whether your change reached the pod',
      })
      .waitFor();
    assert.equal(writes, before + 1);
    await page.unroute('**/_system/resources/**', loseAnswer);
    // Cancel discards after the comparison read and closes; reopen the row.
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    // The row's title (its only button besides a delete) opens its editor.
    await page
      .getByRole('region', { name: 'Tasks', exact: true })
      .locator('li > button:not([data-sempods-ui])')
      .click();
    // The first Delete only asks; Escape keeps the task, confirming sends one DELETE.
    const beforeAsk = writes;
    await page.getByRole('button', { name: 'Delete', exact: true }).click();
    const ask = page.getByRole('alertdialog', {
      name: confirmText,
      exact: true,
    });
    await ask.waitFor();
    assert.equal(
      await ask
        .getByRole('button', { name: 'Cancel', exact: true })
        .evaluate((button) => button === document.activeElement),
      true,
    );
    await page.keyboard.press('Escape');
    await ask.waitFor({ state: 'detached' });
    assert.equal(writes, beforeAsk);
    await confirmDelete(page);
    await page.getByText('No tasks yet.', { exact: true }).waitFor();
    assert.equal(writes, beforeAsk + 1);
    // A done task deletes from its row, after the same question.
    await add('Done row');
    assert.equal(
      await page.getByRole('button', { name: 'Delete: Done row' }).count(),
      0,
    );
    await page
      .getByRole('checkbox', { name: 'Done: Done row' })
      .locator(theBox)
      .click();
    const trash = page.getByRole('button', {
      name: 'Delete: Done row',
      exact: true,
    });
    await trash.waitFor();
    await page.waitForFunction(
      () =>
        !document
          .querySelector(
            'section[aria-label="Tasks"] [data-sempods-ui="remove-button"]',
          )
          ?.hasAttribute('disabled'),
    );
    const beforeTrash = writes;
    await trash.click();
    await ask.getByRole('button', { name: 'Delete', exact: true }).click();
    await page.getByText('No tasks yet.', { exact: true }).waitFor();
    assert.equal(writes, beforeTrash + 1);
    await add('Existing row');
    // C1: observing absence preserves the draft for an explicit same-IRI retry.
    const createAttempts = [];
    const observeCreate = (request) => {
      if (request.method() === 'PUT') createAttempts.push(request.url());
    };
    page.on('request', observeCreate);
    const absentCreation = async (route) => {
      if (route.request().method() === 'PUT')
        await route.fulfill({ status: 202 });
      else await route.continue();
    };
    await page.route('**/_system/resources/**', absentCreation);
    await newDraft.fill('Retry captured task');
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    await page.getByRole('alert').filter({ hasText: 'unconfirmed' }).waitFor();
    await page.unroute('**/_system/resources/**', absentCreation);
    await page
      .getByRole('button', { name: 'Check current version', exact: true })
      .click();
    await page
      .getByText('This resource is not currently present on the pod.', {
        exact: true,
      })
      .waitFor();
    await page
      .getByRole('button', { name: 'I have checked the pod', exact: true })
      .click();
    assert.equal(await newDraft.inputValue(), 'Retry captured task');
    assert.equal(await newDraft.isDisabled(), true);
    assert.equal(createAttempts.length, 1);
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    await page
      .getByRole('button', { name: 'Retry captured task', exact: true })
      .waitFor();
    assert.equal(createAttempts.length, 2);
    assert.equal(createAttempts[1], createAttempts[0]);
    assert.equal(await newDraft.inputValue(), '');
    page.off('request', observeCreate);
    await page
      .getByRole('button', { name: 'Retry captured task', exact: true })
      .click();
    await page.getByLabel('Task', { exact: true }).waitFor();
    await confirmDelete(page);
    await page
      .getByRole('button', { name: 'Retry captured task', exact: true })
      .waitFor({ state: 'detached' });
    // An uncertain creation cannot be submitted twice, even after same-view navigation.
    loseMethod = 'PUT';
    await page.route('**/_system/resources/**', loseAnswer);
    await page.getByLabel('New task', { exact: true }).fill('Maybe created');
    const beforeCreate = writes;
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    await page.getByRole('alert').filter({ hasText: 'unconfirmed' }).waitFor();
    assert.equal(writes, beforeCreate + 1);
    assert.equal(
      await page.getByLabel('New task', { exact: true }).isDisabled(),
      true,
    );
    assert.equal(
      await page.getByRole('button', { name: 'Add', exact: true }).isDisabled(),
      true,
    );
    await page
      .getByRole('button', { name: 'Existing row', exact: true })
      .click();
    assert.equal(await page.getByRole('alertdialog').count(), 0);
    assert.equal(
      await page.getByRole('button', { name: 'Add', exact: true }).isDisabled(),
      true,
    );
    assert.equal(
      await page
        .getByRole('button', { name: 'I have checked the pod', exact: true })
        .isDisabled(),
      true,
    );
    assert.equal(
      await page.getByLabel('New task', { exact: true }).inputValue(),
      'Maybe created',
    );
    assert.equal(writes, beforeCreate + 1);
    await page.unroute('**/_system/resources/**', loseAnswer);
    await page
      .getByRole('button', { name: 'Check current version', exact: true })
      .click();
    await page
      .getByRole('button', { name: 'Maybe created', exact: true })
      .waitFor();
    await page
      .getByRole('button', { name: 'I have checked the pod', exact: true })
      .click();
    await confirmDelete(page);
    await page
      .getByRole('button', { name: 'Existing row', exact: true })
      .waitFor({ state: 'detached' });
    await page
      .getByRole('button', { name: 'Maybe created', exact: true })
      .click();
    await page.getByLabel('Task', { exact: true }).fill('Leave me');
    await switchList(page, 'personal');
    await page
      .getByRole('button', { name: 'Discard and continue', exact: true })
      .click();
    await page.getByText('No tasks yet.', { exact: true }).waitFor();
    await switchList(page, 'work');
    await page
      .getByRole('button', { name: 'Maybe created', exact: true })
      .waitFor();
    assert.equal(
      await page
        .locator('input')
        .evaluateAll((nodes) => nodes.some((n) => n.value === 'Leave me')),
      false,
    );
    // A row mutation's acknowledgement must not discard a separate creation draft.
    await page
      .getByLabel('New task', { exact: true })
      .fill('Keep this new title');
    loseMethod = 'PATCH';
    await page.route('**/_system/resources/**', loseAnswer);
    await page
      .getByRole('checkbox', { name: /^Done: /, checked: false })
      .locator(theBox)
      .click();
    await page.getByRole('alert').filter({ hasText: 'unconfirmed' }).waitFor();
    await page.unroute('**/_system/resources/**', loseAnswer);
    await page
      .getByRole('button', { name: 'Check current version', exact: true })
      .click();
    await page
      .getByRole('button', { name: 'I have checked the pod', exact: true })
      .click();
    assert.equal(
      await page.getByLabel('New task', { exact: true }).inputValue(),
      'Keep this new title',
    );
    await page.getByLabel('New task', { exact: true }).fill('');
    // A lost deletion answer stays uncertain even when a subsequent read finds absence.
    await page
      .getByRole('button', { name: 'Maybe created', exact: true })
      .click();
    await page.getByLabel('Task', { exact: true }).waitFor();
    loseMethod = 'DELETE';
    await page.route('**/_system/resources/**', loseAnswer);
    const beforeDelete = writes;
    await confirmDelete(page);
    // The person's own Delete opens the review in the editor (#437).
    await page.locator('[data-sempods-ui="review"]').waitFor();
    assert.equal(writes, beforeDelete + 1);
    await page.unroute('**/_system/resources/**', loseAnswer);
    await page
      .getByRole('button', { name: 'Check current version', exact: true })
      .click();
    // The delete took effect: the check finds the task gone.
    await page.getByRole('region', { name: 'No longer on the pod' }).waitFor();
    await page
      .getByRole('button', { name: 'I have checked the pod', exact: true })
      .click();
    // The list reloads with the app's own label, not the SDK's.
    await reloadList(page);
    await page.getByText('No tasks yet.', { exact: true }).waitFor();
    await add('After unknown deletion');
    // #136: a retained list keeps its rows in every frame while it reloads,
    // after a confirmed change and after a refused refresh; lost read access
    // still removes them.
    const kept = 'After unknown deletion';
    const keptRow = () => page.getByRole('button', { name: kept, exact: true });
    const listQuery = (url) => url.pathname.endsWith('/_system/sparql/query');
    const listRequest = () =>
      page.waitForRequest((request) => listQuery(new URL(request.url())));
    await page.evaluate((name) => {
      const has = () =>
        [...document.querySelectorAll('button')].some(
          (button) => button.textContent === name,
        );
      window.__emptyFrames = 0;
      window.__rowObserver = new window.MutationObserver(() => {
        if (!has()) window.__emptyFrames++;
      });
      window.__rowObserver.observe(document.body, {
        childList: true,
        subtree: true,
        characterData: true,
      });
    }, kept);
    const holdList = async () => {
      let release;
      const held = new Promise((resolve) => (release = resolve));
      await page.route(listQuery, async (route) => {
        await held;
        await route.continue();
      });
      return async () => {
        const answered = page.waitForResponse((response) =>
          listQuery(new URL(response.url())),
        );
        release();
        await answered;
        await page.unroute(listQuery);
      };
    };
    const loadingStatus = page
      .getByRole('status')
      .filter({ hasText: /^Loading/ });
    let release = await holdList();
    let requested = listRequest();
    await reloadList(page);
    await requested;
    assert.equal(await keptRow().count(), 1);
    assert.equal(await loadingStatus.count(), 0);
    await release();
    release = await holdList();
    requested = listRequest();
    await page
      .getByRole('checkbox', { name: /^Done: /, checked: false })
      .locator(theBox)
      .click();
    await requested;
    assert.equal(await keptRow().count(), 1);
    assert.equal(await loadingStatus.count(), 0);
    await release();
    await page
      .getByRole('checkbox', { name: /^Done: /, checked: true })
      .waitFor();
    await page.route(listQuery, (route) =>
      route.fulfill({ status: 403, body: '' }),
    );
    await reloadList(page);
    const stale = page
      .getByRole('alert')
      .filter({ hasText: 'What is shown may be out of date.' });
    await stale.waitFor();
    assert.equal(await keptRow().count(), 1);
    await menu(page, german);
    await page
      .getByRole('alert')
      .filter({ hasText: 'Die Anzeige ist vielleicht nicht aktuell.' })
      .waitFor();
    await menu(page, english);
    await page.unroute(listQuery);
    await reloadList(page);
    await stale.waitFor({ state: 'detached' });
    assert.equal(
      await page.evaluate(() => {
        window.__rowObserver.disconnect();
        return window.__emptyFrames;
      }),
      0,
    );
    await page
      .getByRole('checkbox', { name: /^Done: /, checked: true })
      .locator(theBox)
      .click();
    await page
      .getByRole('checkbox', { name: /^Done: /, checked: false })
      .waitFor();
    await page.route('**/alice/_system/contexts', async (route) => {
      const response = await route.fetch();
      const body = await response.json();
      body['https://schema.sempods.org/readableContext'] = [];
      body['https://schema.sempods.org/writableContext'] = [];
      body['http://www.w3.org/ns/sparql-service-description#namedGraph'] = [];
      await route.fulfill({ response, json: body });
    });
    // Lost access shows AppAccess with Check access; the management dialog
    // checks again by itself when it opens.
    const recheck = async () => {
      const check = page.getByRole('button', {
        name: 'Check access',
        exact: true,
      });
      if ((await check.count()) > 0) return check.click();
      await openManagement(page);
      await closeManagement(page);
    };
    await recheck();
    await keptRow().waitFor({ state: 'detached' });
    await page.unroute('**/alice/_system/contexts');
    await recheck();
    await keptRow().waitFor();
    // Creation drafts use the same keyboard-accessible leave confirmation.
    await page.getByLabel('New task', { exact: true }).fill('Uncreated');
    await page
      .getByRole('button', { name: 'After unknown deletion', exact: true })
      .click();
    assert.equal(await page.getByRole('alertdialog').count(), 0);
    assert.equal(
      await page.getByLabel('New task', { exact: true }).inputValue(),
      'Uncreated',
    );
    await switchList(page, 'personal');
    await page.getByRole('alertdialog').waitFor();
    await page.keyboard.press('Tab');
    assert.equal(
      await page.evaluate(() => document.activeElement?.textContent),
      'Discard and continue',
    );
    await page.keyboard.press('Escape');
    assert.ok(
      await page.evaluate(
        () =>
          document.documentElement.scrollWidth <=
          document.documentElement.clientWidth,
      ),
    );
    await page.screenshot({
      path: join(tmpdir(), 'issue18-todo-standard.png'),
      fullPage: true,
    });
    // A second tab shares the session (#374): it lists the tasks without a
    // sign-in of its own and without a gate.
    const second = await context.newPage();
    await second.goto(origin + '/');
    await second
      .getByRole('button', { name: 'After unknown deletion', exact: true })
      .waitFor();
    assert.equal(await second.locator('[data-sempods-ui="gate"]').count(), 0);
    await second.close();
    // A reload keeps the session and reselects the last chosen context from
    // localStorage while it is still readable; no new login, no new choice.
    await page.reload();
    await page
      .getByRole('button', { name: 'After unknown deletion', exact: true })
      .waitFor();
    await page.goto(origin + '/customized');
    await page
      .getByRole('button', { name: 'Pods & access', exact: true })
      .click();
    await page.getByRole('button', { name: 'Use work', exact: true }).click();
    const beforeRemount = writes;
    await page
      .getByRole('button', { name: 'Open test editor', exact: true })
      .click();
    await page
      .getByLabel('Retained editor draft', { exact: true })
      .fill('Keep this editor draft');
    await page
      .getByRole('button', { name: 'Unmount test screen', exact: true })
      .click();
    await page
      .getByLabel('Retained editor draft', { exact: true })
      .waitFor({ state: 'detached' });
    await page
      .getByRole('button', { name: 'Mount test screen', exact: true })
      .click();
    assert.equal(
      await page.getByLabel('Retained editor draft', { exact: true }).count(),
      0,
      'Remount does not automatically restore row selection',
    );
    await page
      .getByRole('button', { name: 'Open test editor', exact: true })
      .click();
    await page.getByLabel('Retained editor draft', { exact: true }).waitFor();
    assert.equal(
      await page
        .getByLabel('Retained editor draft', { exact: true })
        .inputValue(),
      'Keep this editor draft',
    );
    assert.equal(await page.getByRole('alertdialog').count(), 0);
    assert.equal(
      writes,
      beforeRemount,
      'Reopening must not save or replay a write',
    );
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    await page
      .getByLabel('Retained editor draft', { exact: true })
      .waitFor({ state: 'detached' });
    // A plain editor on a routed screen: no card, a fixed field/action spacing
    // that also holds after an app-owned last control, and onClose unchanged.
    for (const width of [320, 375, 600, 1280]) {
      await page.setViewportSize({ width, height: 800 });
      await page
        .getByRole('button', { name: 'Open plain test editor', exact: true })
        .click();
      const plain = page.locator('[data-sempods-ui="editor"]');
      const layout = await plain.evaluate((element) => {
        const style = getComputedStyle(element);
        const field = element.querySelector('input').getBoundingClientRect();
        const custom = [...element.querySelectorAll('button')]
          .find((b) => b.textContent === 'Pick a day')
          .getBoundingClientRect();
        const actions = element
          .querySelector('.sp-sdk-actions')
          .getBoundingClientRect();
        return {
          inline: element.hasAttribute('data-inline'),
          background: style.backgroundColor,
          padding: style.paddingTop + ' ' + style.paddingLeft,
          fieldGap: custom.top - field.bottom,
          actionGap: actions.top - custom.bottom,
          overflow:
            document.documentElement.scrollWidth >
            document.documentElement.clientWidth,
        };
      });
      assert.deepEqual(layout, {
        inline: false,
        background: 'rgba(0, 0, 0, 0)',
        padding: '0px 0px',
        fieldGap: 12,
        actionGap: 24,
        overflow: false,
      });
      await page
        .getByLabel('Retained editor draft', { exact: true })
        .press('Escape');
      await page
        .getByLabel('Retained editor draft', { exact: true })
        .waitFor({ state: 'detached' });
    }
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.getByLabel('Custom draft').fill('Untouched');
    await page.getByText('Store my task', { exact: true }).waitFor();
    await page.getByRole('button', { name: 'German', exact: true }).click();
    await page.getByText('Aufgabe ablegen', { exact: true }).waitFor();
    assert.equal(
      await page.getByLabel('Custom draft').inputValue(),
      'Untouched',
    );
    await page
      .getByRole('button', { name: 'Use personal', exact: true })
      .click();
    await page.getByRole('alertdialog').waitFor();
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('output').textContent(), 'work');
    assert.deepEqual(errors, []);
    await context.close();
    const unavailable = await browser.newContext();
    await unavailable.addInitScript(() =>
      Object.defineProperty(globalThis, 'indexedDB', {
        value: undefined,
        configurable: true,
      }),
    );
    const failed = await unavailable.newPage();
    await failed.goto(origin + '/');
    await failed
      .getByRole('alert')
      .filter({ hasText: 'storage could not be opened' })
      .waitFor();
    assert.equal(
      await failed
        .getByRole('button', { name: 'Connect', exact: true })
        .count(),
      0,
    );
    // The gate only explains; the header menu stays behind it (#238), and
    // only the app's settings remain. The German text is covered by the
    // unit tests.
    assert.deepEqual(
      await failed
        .locator('[data-sempods-ui="gate"]')
        .getByRole('button')
        .evaluateAll((buttons) =>
          buttons.map((b) => b.getAttribute('aria-label') ?? b.textContent),
        ),
      ['Settings'],
    );
    await unavailable.close();
  }
  // The TODO app as an installable PWA with the recipe's service worker. The
  // Pod shares this origin, the hardest case for a worker's request filter.
  {
    pwaMode = true;
    tasks.clear();
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
    });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e));
    const seen = [];
    context.on('response', (r) => {
      const url = new URL(r.url());
      seen.push({
        path: url.pathname,
        query: url.search,
        sw: r.fromServiceWorker(),
      });
    });
    await page.goto(origin + '/');
    assert.ok(
      await page.evaluate(() =>
        navigator.serviceWorker.ready.then((r) => Boolean(r.active)),
      ),
    );
    // A worker never claims an open page; the next navigation is controlled.
    assert.equal(
      await page.evaluate(() => navigator.serviceWorker.controller),
      null,
    );
    await page.reload();
    assert.ok(
      await page.evaluate(() => Boolean(navigator.serviceWorker.controller)),
    );
    assert.equal(
      await page.evaluate(async () => {
        const manifest = document.querySelector('link[rel=manifest]');
        const body = await (await fetch(manifest.href)).json();
        return [
          body.id,
          body.display,
          body.start_url,
          body.scope,
          body.icons.length,
        ].join();
      }),
      '/,standalone,./,./,2',
    );
    seen.length = 0;
    await page.getByLabel('Pod address', { exact: true }).fill(pod);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await listShown(page, 'work');
    await page.getByText('No tasks yet.', { exact: true }).waitFor();
    await page.getByLabel('New task', { exact: true }).fill('Installed');
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    await page
      .getByRole('button', { name: 'Installed', exact: true })
      .waitFor();
    // Shell files come from the worker; Pod, OAuth and callback never do.
    assert.ok(seen.some((r) => r.path === '/app.js' && r.sw));
    const passing = seen.filter(
      (r) => r.path.startsWith('/alice') || r.path === '/callback',
    );
    assert.ok(passing.some((r) => r.path === '/callback' && r.query));
    assert.ok(passing.some((r) => r.path.includes('/_system/resources/')));
    assert.deepEqual(
      passing.filter((r) => r.sw),
      [],
    );
    const cached = () =>
      page.evaluate(async () => {
        const entries = [];
        for (const name of await caches.keys())
          for (const request of await (await caches.open(name)).keys()) {
            const url = new URL(request.url);
            entries.push(name + ' ' + url.pathname + url.search);
          }
        return entries.sort();
      });
    const shell = (base, version) =>
      [
        '',
        'app.css',
        'app.js',
        'icon-192.png',
        'icon-512.png',
        'manifest.webmanifest',
      ].map((path) => `sempods-shell:${base}:${version} ${base}${path}`);
    // A second app on this origin, under /second/: its own scope and caches.
    await page.evaluate(
      () =>
        new Promise((resolve, reject) =>
          navigator.serviceWorker.register('/second/sw.js').then((r) => {
            const worker = r.installing ?? r.waiting;
            if (!worker) return resolve();
            worker.addEventListener('statechange', () => {
              if (worker.state === 'activated') resolve();
              if (worker.state === 'redundant') reject(new Error('redundant'));
            });
          }, reject),
        ),
    );
    assert.deepEqual(
      await cached(),
      [...shell('/', 'v1'), ...shell('/second/', 'v1')].sort(),
    );
    // An offline start keeps the saved session: the Pod is reported unreachable
    // with Try again instead of Sign in, and coming back online restores it
    // without a reload or another authorization.
    await context.setOffline(true);
    await page.reload();
    // A prompt, not a sign-in screen (#238): the retry and its reason.
    const offline = page.locator(
      '[data-sempods-ui="prompt"][data-reason="unreachable"]',
    );
    await offline
      .getByRole('button', { name: 'Try again', exact: true })
      .waitFor();
    await offline.getByText('The Pod cannot be reached right now.').waitFor();
    assert.equal(await page.locator('[data-sempods-ui="gate"]').count(), 0);
    assert.equal(
      await page.getByRole('button', { name: 'Sign in', exact: true }).count(),
      0,
    );
    assert.equal(
      await page.getByLabel('Pod address', { exact: true }).count(),
      0,
    );
    const afterOffline = { loads: 0, auth: 0 };
    const countLoad = () => afterOffline.loads++;
    const countAuth = (request) => {
      if (/\/(authorize|token)(\?|$)/.test(new URL(request.url()).pathname))
        afterOffline.auth++;
    };
    page.on('load', countLoad);
    page.on('request', countAuth);
    await context.setOffline(false);
    await page
      .getByRole('button', { name: 'Installed', exact: true })
      .waitFor();
    page.off('load', countLoad);
    page.off('request', countAuth);
    assert.deepEqual(afterOffline, { loads: 0, auth: 0 });
    // An update is announced but never reloads over a draft.
    await page.getByLabel('New task', { exact: true }).fill('Unsaved draft');
    await menu(page, german);
    workerVersion = 'v2';
    await page.evaluate(() =>
      navigator.serviceWorker.getRegistration().then((r) => r.update()),
    );
    // The SDK's notification host shows it outside the page's flow (#385)
    // and announces it once; a language change is no second announcement.
    const notice = page.locator('[data-sempods-ui="toast"]');
    const germanUpdate = notice.filter({
      hasText: 'Eine neue Version ist bereit.',
    });
    const englishUpdate = notice.filter({
      hasText: 'A new version is ready.',
    });
    const announcements = page.locator(
      '[data-sempods-ui="notices"] [role="status"] p',
    );
    await germanUpdate.waitFor();
    assert.equal(await englishUpdate.count(), 0);
    assert.equal(
      await page
        .locator('[data-sempods-ui="notices"]')
        .evaluate((element) => getComputedStyle(element).position),
      'fixed',
    );
    // Earlier prompts, such as the offline one, may still be in the region.
    const updates = async () =>
      (await announcements.allTextContents()).filter((text) =>
        /^(Eine neue Version|A new version)/.test(text),
      );
    assert.deepEqual(await updates(), [
      'Eine neue Version ist bereit. Sie wird verwendet, sobald alle Fenster dieser App geschlossen sind.',
    ]);
    assert.equal(
      await page.getByLabel('Neue Aufgabe', { exact: true }).inputValue(),
      'Unsaved draft',
    );
    // The already-visible notice follows the app's language without a remount
    // or worker takeover; the creation draft survives both changes.
    await menu(page, english);
    await englishUpdate.waitFor();
    assert.equal(await germanUpdate.count(), 0);
    assert.equal(
      await page.getByLabel('New task', { exact: true }).inputValue(),
      'Unsaved draft',
    );
    await menu(page, german);
    await germanUpdate.waitFor();
    assert.equal(await englishUpdate.count(), 0);
    assert.equal(
      await page.getByLabel('Neue Aufgabe', { exact: true }).inputValue(),
      'Unsaved draft',
    );
    assert.ok((await updates()).length <= 1);
    assert.deepEqual(
      await cached(),
      [
        ...shell('/', 'v1'),
        ...shell('/', 'v2'),
        ...shell('/second/', 'v1'),
      ].sort(),
    );
    // Once every window is closed, the next start uses the new version. Only
    // this app's old shell is removed; the other app's shell and the session
    // stay.
    await page.close();
    const next = await context.newPage();
    next.on('pageerror', (e) => errors.push(e));
    await next.goto(origin + '/');
    await next.waitForFunction(
      async () =>
        (await caches.keys()).sort().join() ===
        'sempods-shell:/:v2,sempods-shell:/second/:v1',
    );
    assert.deepEqual(
      await next.evaluate(async () => {
        const entries = [];
        for (const name of await caches.keys())
          for (const request of await (await caches.open(name)).keys()) {
            const url = new URL(request.url);
            entries.push(name + ' ' + url.pathname + url.search);
          }
        return entries.sort();
      }),
      [...shell('/', 'v2'), ...shell('/second/', 'v1')].sort(),
    );
    await next
      .getByRole('region', { name: 'Pods & access', exact: true })
      .waitFor({ state: 'hidden' });
    await next
      .getByRole('button', { name: 'Installed', exact: true })
      .waitFor();
    assert.deepEqual(errors, []);
    await context.close();
    pwaMode = false;
    console.log(
      'Packed PWA recipe: manifest, controlled shell, same-origin Pod/OAuth/callback untouched by the worker, install-time-only cache, offline start without logout, waiting update follows EN/DE without reload or draft loss, two apps on one origin keep separate shells.',
    );
  }
  // The same domain mapper and edit helpers also work without app-sdk, React or browser storage.
  tasks.clear();
  const node = async (args) =>
    (
      await execute(
        process.execPath,
        [join(temp, 'node.mjs'), pod, work, ...args],
        { env: { ...process.env, SEMPODS_TOKEN: token(pod, 'node-fixture') } },
      )
    ).stdout;
  const created = await node(['create', 'Node task']);
  const { iri, outcome } = JSON.parse(created);
  assert.equal(outcome.kind, 'created');
  // A taken IRI is never definitive: it may hold this creation's own resource.
  assert.deepEqual(
    JSON.parse(await node(['create-at', iri, 'Node task'])).outcome,
    { kind: 'unconfirmed', desiredObserved: true },
  );
  // Repeating the same IRI cannot duplicate it; a fresh IRI can be created explicitly.
  assert.equal(JSON.parse(await node(['list'])).length, 1);
  const explicitIri = 'urn:uuid:node-create-at';
  assert.equal(
    JSON.parse(await node(['create-at', explicitIri, 'Explicit Node task']))
      .outcome.kind,
    'created',
  );
  assert.equal(
    JSON.parse(await node(['delete', explicitIri])).outcome.kind,
    'removed',
  );
  assert.equal(JSON.parse(await node(['list']))[0].title, 'Node task');
  assert.equal(
    JSON.parse(await node(['rename', iri, 'Renamed in Node'])).outcome.kind,
    'saved',
  );
  assert.equal(
    JSON.parse(await node(['rename', iri, ' '])).outcome.kind,
    'not-saved',
  );
  assert.equal(JSON.parse(await node(['list']))[0].title, 'Renamed in Node');
  assert.equal(JSON.parse(await node(['complete', iri])).outcome.kind, 'saved');
  assert.equal(JSON.parse(await node(['list']))[0].done, true);
  assert.equal(JSON.parse(await node(['reopen', iri])).outcome.kind, 'saved');
  assert.equal(JSON.parse(await node(['delete', iri])).outcome.kind, 'removed');
  assert.deepEqual(JSON.parse(await node(['list'])), []);
  assert.deepEqual(serverErrors, []);
  console.log(
    'Packed TODO: standard UI, EN/DE, CRUD, row delete of a done task, conflict/unknown save/create/delete, custom message/picker, draft guards, A-B-A, keyboard/mobile, a second tab sharing the session, reload with remembered context; shared Node CRUD passed.',
  );
} finally {
  await browser?.close();
  if (server) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
  await rm(temp, { recursive: true, force: true });
}
