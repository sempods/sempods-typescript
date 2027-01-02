import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  writeFile,
} from 'node:fs/promises';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import ts from 'typescript';
import {
  discoveryDocument,
  resourceAnswer,
  queryAnswer,
} from './consumer-fixture.mjs';
import { checkReference, ENTRY } from './package-docs.mjs';
import { packRelease } from './release-packages.mjs';
import { examplePackages } from './example-packages.mjs';
import { checkWebMcpReader } from './check-web-mcp-reader.mjs';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const temp = await mkdtemp(join(tmpdir(), 'sempods-consumers-'));
const tools = JSON.parse(
  await readFile(join(root, 'package.json'), 'utf8'),
).devDependencies;
const run = (command, args, cwd) =>
  execFileSync(command, args, { cwd, stdio: 'inherit' });
const json = (path, value) => writeFile(path, JSON.stringify(value, null, 2));
let browser;
let server;
try {
  const archives = packRelease(temp);
  assert.equal(archives.length, 4);
  const tarballs = {};
  for (const { path, manifest } of archives) {
    tarballs[manifest.name] = `file:${path}`;
    const contents = execFileSync('tar', ['-tzf', path], { encoding: 'utf8' })
      .trim()
      .split('\n');
    assert.ok(
      contents.every(
        (file) =>
          /^package\/(dist\/.+\.(js|d\.ts)|README\.md|PROVENANCE\.md|LICENSE|NOTICE|package\.json)$/.test(
            file,
          ) ||
          (manifest.name === '@sempods/app-ui' &&
            file === 'package/styles.css') ||
          (manifest.name === '@sempods/app-sdk' &&
            /^package\/(docs|examples)\/.+/.test(file)),
      ),
      'Unexpected packed file',
    );
    for (const required of [
      'package/README.md',
      'package/LICENSE',
      'package/NOTICE',
      'package/PROVENANCE.md',
    ])
      assert.ok(contents.includes(required), `Missing ${required}`);
    assert.equal(manifest.license, 'Apache-2.0');
    if (manifest.name === '@sempods/web-mcp') {
      for (const field of [
        'dependencies',
        'optionalDependencies',
        'peerDependencies',
      ])
        assert.deepEqual(
          manifest[field] ?? {},
          {},
          `Unexpected WebMCP ${field}`,
        );
      assert.ok(contents.includes('package/dist/sempods-web-mcp.js'));
      assert.equal(manifest.publishConfig.access, 'public');
      assert.equal(manifest.publishConfig.provenance, true);
    }
    if (manifest.name === '@sempods/app-sdk') {
      assert.equal(
        manifest.dependencies['@sempods/client-sdk'],
        JSON.parse(
          await readFile(
            join(root, 'packages/client-sdk/package.json'),
            'utf8',
          ),
        ).version,
      );
      assert.equal(manifest.peerDependenciesMeta.react.optional, true);
      // The app-author reference ships with the code (see package-docs.mjs).
      assert.ok(
        contents.includes(`package/${ENTRY}`),
        `Missing package/${ENTRY}`,
      );
    }
  }
  const example = await examplePackages(root);
  async function consumer(name, react) {
    const path = join(temp, name);
    await mkdir(path);
    const devDependencies = { typescript: tools.typescript };
    // The React consumer also type-checks the shipped examples (types: node);
    // the DOM-only browser consumer stays without Node types.
    if (name === 'plain' || react)
      devDependencies['@types/node'] = tools['@types/node'];
    // The shipped examples include recipes with their own packages.
    if (react) Object.assign(devDependencies, example.devDependencies);
    if (react)
      Object.assign(devDependencies, {
        react: tools.react,
        'react-dom': tools['react-dom'],
        '@types/react': tools['@types/react'],
        '@types/react-dom': tools['@types/react-dom'],
      });
    // Only the React consumer needs the UI kit for the shipped TODO screen.
    const packages = { ...tarballs };
    if (!react) delete packages['@sempods/app-ui'];
    await json(join(path, 'package.json'), {
      name: `packed-${name}-consumer`,
      private: true,
      type: 'module',
      dependencies: react ? { ...example.dependencies, ...packages } : packages,
      devDependencies,
    });
    // Outside the workspace; npm's file dependencies install the tarballs together.
    run(
      'npm',
      ['install', '--ignore-scripts', '--no-audit', '--no-fund'],
      path,
    );
    for (const pkg of Object.keys(packages)) {
      const installed = join(path, 'node_modules', pkg);
      assert.equal((await lstat(installed)).isSymbolicLink(), false);
      assert.ok(
        (await realpath(installed)).startsWith(`${await realpath(path)}/`),
      );
    }
    if (!react)
      for (const pkg of ['react', '@types/react']) {
        await assert.rejects(lstat(join(path, 'node_modules', pkg)), {
          code: 'ENOENT',
        });
      }
    return path;
  }
  const plain = await consumer('plain', false);
  const withReact = await consumer('react', true);
  // The installed reference is complete on its own: entry present, no SDK
  // contributor instructions, every local link and anchor inside the package.
  const appSdk = join(withReact, 'node_modules/@sempods/app-sdk');
  assert.deepEqual(checkReference(appSdk), []);
  const entry = await readFile(join(appSdk, ENTRY), 'utf8');
  assert.ok(entry.includes('react-authoring.md#public-screens-and-webmcp'));
  assert.ok(entry.includes('node_modules/@sempods/web-mcp/README.md'));
  // The shipped examples type-check with their own shipped configs against
  // the installed packages; nothing outside the package is needed. The TODO
  // screen and recipes on the UI kit have their own, without
  // exactOptionalPropertyTypes.
  for (const config of [
    'examples/tsconfig.json',
    'examples/todo/tsconfig.json',
  ])
    run(
      process.execPath,
      [
        join(withReact, 'node_modules/typescript/bin/tsc'),
        '-p',
        `node_modules/@sempods/app-sdk/${config}`,
      ],
      withReact,
    );
  const strict = {
    target: 'ES2022',
    strict: true,
    skipLibCheck: false,
    noUncheckedIndexedAccess: true,
    exactOptionalPropertyTypes: true,
    verbatimModuleSyntax: true,
  };
  await cp(join(root, 'tests/consumers/node.mts'), join(plain, 'node.mts'));
  // The shipped React-free RDF value recipe runs from the installed package.
  await cp(
    join(
      plain,
      'node_modules/@sempods/app-sdk/examples/todo/recipes/rdf-values.ts',
    ),
    join(plain, 'rdf-values.ts'),
  );
  await cp(
    join(root, 'tests/consumers/rdf-values.mts'),
    join(plain, 'rdf-values.mts'),
  );
  // The resource card recipe builds on it and runs from the package too.
  await cp(
    join(
      plain,
      'node_modules/@sempods/app-sdk/examples/todo/recipes/resource-cards.ts',
    ),
    join(plain, 'resource-cards.ts'),
  );
  await cp(
    join(root, 'tests/consumers/resource-cards.mts'),
    join(plain, 'resource-cards.mts'),
  );
  // So does the neighborhood recipe.
  await cp(
    join(
      plain,
      'node_modules/@sempods/app-sdk/examples/todo/recipes/neighborhood.ts',
    ),
    join(plain, 'neighborhood.ts'),
  );
  await cp(
    join(root, 'tests/consumers/neighborhood.mts'),
    join(plain, 'neighborhood.mts'),
  );
  // And the feed recipe, on a memory Pod from the testing entry.
  await cp(
    join(plain, 'node_modules/@sempods/app-sdk/examples/todo/recipes/feed.ts'),
    join(plain, 'feed.ts'),
  );
  await cp(join(root, 'tests/consumers/feed.mts'), join(plain, 'feed.mts'));
  await json(join(plain, 'tsconfig.node.json'), {
    compilerOptions: {
      ...strict,
      module: 'NodeNext',
      moduleResolution: 'NodeNext',
      lib: ['ES2022'],
      types: ['node'],
      outDir: 'out',
    },
    files: [
      'node.mts',
      'rdf-values.mts',
      'resource-cards.mts',
      'neighborhood.mts',
      'feed.mts',
    ],
  });
  run(
    process.execPath,
    ['node_modules/typescript/bin/tsc', '-p', 'tsconfig.node.json'],
    plain,
  );
  run(process.execPath, ['out/node.mjs'], plain);
  run(process.execPath, ['out/rdf-values.mjs'], plain);
  run(process.execPath, ['out/resource-cards.mjs'], plain);
  run(process.execPath, ['out/neighborhood.mjs'], plain);
  run(process.execPath, ['out/feed.mjs'], plain);

  // Sparse SELECT bindings must remain optional for consumers that turn off
  // noUncheckedIndexedAccess. Compile every portable README recipe verbatim too.
  await cp(
    join(root, 'tests/consumers/select-types.ts'),
    join(plain, 'select-types.ts'),
  );
  const clientReadme = await readFile(
    join(plain, 'node_modules/@sempods/client-sdk/README.md'),
    'utf8',
  );
  const recipes = [...clientReadme.matchAll(/```ts\n([\s\S]*?)```/g)];
  assert.ok(recipes.length >= 5, 'Portable README examples missing');
  const recipeFiles = [];
  for (const [index, recipe] of recipes.entries()) {
    const file = `client-recipe-${index}.ts`;
    await writeFile(join(plain, file), recipe[1]);
    recipeFiles.push(file);
  }
  await json(join(plain, 'tsconfig.select.json'), {
    compilerOptions: {
      ...strict,
      noUncheckedIndexedAccess: false,
      module: 'NodeNext',
      moduleResolution: 'NodeNext',
      lib: ['ES2022'],
      types: ['node'],
      noEmit: true,
    },
    files: ['select-types.ts', ...recipeFiles],
  });
  run(
    process.execPath,
    ['node_modules/typescript/bin/tsc', '-p', 'tsconfig.select.json'],
    plain,
  );

  // Recipes must also work for consumers with indexed-access checks enabled.
  await json(join(plain, 'tsconfig.recipes.json'), {
    compilerOptions: {
      ...strict,
      module: 'NodeNext',
      moduleResolution: 'NodeNext',
      lib: ['ES2022'],
      types: ['node'],
      noEmit: true,
    },
    files: recipeFiles,
  });
  run(
    process.execPath,
    ['node_modules/typescript/bin/tsc', '-p', 'tsconfig.recipes.json'],
    plain,
  );

  // The ordinary browser consumer deliberately uses OAuth and app-sdk too.
  // Inspect a separate root-only graph, retaining all exports and imports.
  await cp(
    join(root, 'tests/consumers/client-root.ts'),
    join(plain, 'client-root.ts'),
  );
  const rootBundle = await build({
    absWorkingDir: plain,
    entryPoints: ['client-root.ts'],
    bundle: true,
    platform: 'browser',
    format: 'esm',
    treeShaking: false,
    write: false,
    metafile: true,
  });
  const rootInputs = Object.keys(rootBundle.metafile.inputs).map((input) =>
    input.replaceAll('\\', '/'),
  );
  assert.ok(
    rootInputs.includes('node_modules/@sempods/client-sdk/dist/index.js'),
  );
  assert.ok(
    rootInputs.every((input) => !input.includes(root)),
    'Root bundle used workspace source',
  );
  assert.deepEqual(
    rootInputs.filter(
      (input) =>
        /(?:^|\/)node_modules\/(?:oauth4webapi|react(?:-dom)?|@sempods\/app-sdk)(?:\/|$)/.test(
          input,
        ) ||
        /\/@sempods\/client-sdk\/dist\/(?:oauth|sessions|runtime|react)\//.test(
          input,
        ),
    ),
    [],
    'Client root imported OAuth, React or browser session facilities',
  );
  await writeFile(
    join(plain, 'client-root.mjs'),
    rootBundle.outputFiles[0].text,
  );
  run(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
    import assert from 'node:assert/strict';
    const touched = [];
    function refuse(name) { touched.push(name); throw new Error('Import touched ' + name); }
    globalThis.fetch = () => refuse('fetch');
    for (const name of [
      'window', 'document', 'navigator', 'localStorage', 'sessionStorage',
      'indexedDB', 'location', 'history', 'XMLHttpRequest', 'WebSocket', 'EventSource',
    ])
      Object.defineProperty(globalThis, name, { get() { return refuse(name); } });
    const client = await import('./client-root.mjs');
    assert.deepEqual(touched, [], 'Client root used request/browser facilities on import');
    assert.equal(typeof client.createPod, 'function');
    assert.equal(typeof client.bearer, 'function');
    assert.equal(typeof client.decodeCatalogue, 'function');
  `,
    ],
    plain,
  );
  console.log(
    'Packed client root: no OAuth/React/app runtime imports; no requests or browser facilities on import.',
  );

  // Compile the installed app README composition against the public React entry.
  const appReadme = await readFile(
    join(withReact, 'node_modules/@sempods/app-sdk/README.md'),
    'utf8',
  );
  const appRecipes = [...appReadme.matchAll(/```tsx\n([\s\S]*?)```/g)];
  assert.ok(appRecipes.length > 0, 'App README composition missing');
  const appRecipeFiles = [];
  for (const [index, recipe] of appRecipes.entries()) {
    const file = `app-recipe-${index}.tsx`;
    await writeFile(join(withReact, file), recipe[1]);
    appRecipeFiles.push(file);
  }
  // The custom sharing action of the shipped guide, verbatim (#362).
  const authoring = await readFile(
    join(withReact, 'node_modules/@sempods/app-sdk/docs/react-authoring.md'),
    'utf8',
  );
  const sharing = authoring
    .split('\n### Changing what the app may access\n')[1]
    ?.split('\n### ')[0]
    ?.match(/```tsx\n([\s\S]*?)```/)?.[1];
  assert.ok(
    sharing?.includes("intent: 'change-sharing'"),
    'Changing sharing example missing',
  );
  await writeFile(join(withReact, 'change-sharing.tsx'), sharing);
  appRecipeFiles.push('change-sharing.tsx');
  const publicScreen = authoring
    .split('\n### Public screens and WebMCP\n')[1]
    ?.match(/```tsx\n([\s\S]*?)```/)?.[1];
  assert.ok(
    publicScreen?.includes('useWebMcpView('),
    'Public screen example missing',
  );
  await writeFile(join(withReact, 'public-screen.tsx'), publicScreen);

  const webMcp = join(plain, 'node_modules/@sempods/web-mcp');
  // esbuild accepts JSON automatically. Consumers using a plain JS bundler
  // must be able to load every shipped module without a JSON plugin.
  const dist = join(webMcp, 'dist');
  for (const file of await readdir(dist, { recursive: true })) {
    if (!file.endsWith('.js')) continue;
    const source = await readFile(join(dist, file), 'utf8');
    const { importedFiles } = ts.preProcessFile(source, true, true);
    for (const { fileName } of importedFiles)
      assert.doesNotMatch(
        fileName,
        /\.json(?:$|[?#])/i,
        `${file} imports ${fileName}`,
      );
  }
  const readme = await readFile(join(webMcp, 'README.md'), 'utf8');
  const programmeScript = readme
    .split('\n## Add a public programme to a plain page\n')[1]
    ?.split('\n## ')[0]
    ?.match(/<script type="module">([\s\S]*?)<\/script>/)?.[1];
  assert.ok(programmeScript, 'Missing standalone programme example');
  const articleExample = readme.match(/```ts\n([\s\S]*?)```/)?.[1];
  assert.ok(articleExample, 'Missing public reader example');
  await writeFile(join(plain, 'web-mcp.ts'), articleExample);
  const assets = new Map();
  // Keep the installed example intact and expose its handle for teardown.
  assets.set('/programme-example.js', `${programmeScript}\nexport { site };`);
  assets.set(
    '/vendor/sempods-web-mcp.js',
    await readFile(join(webMcp, 'dist/sempods-web-mcp.js'), 'utf8'),
  );
  const articleModule = await build({
    absWorkingDir: plain,
    entryPoints: ['web-mcp.ts'],
    bundle: true,
    format: 'esm',
    platform: 'browser',
    write: false,
  });
  assets.set('/web-mcp-article.js', articleModule.outputFiles[0].text);
  const programme = await readFile(
    join(root, 'tests/consumers/web-mcp.html'),
    'utf8',
  );
  for (const [path, file, bundle, recipes] of [
    [plain, 'browser.ts', '/browser.js', ['web-mcp.ts']],
    [withReact, 'react.tsx', '/react.js', appRecipeFiles],
    [withReact, 'web-mcp-reader.tsx', '/web-mcp-reader.js', []],
  ]) {
    const react = path === withReact;
    await cp(join(root, 'tests/consumers', file), join(path, file));
    await json(join(path, 'tsconfig.browser.json'), {
      compilerOptions: {
        ...strict,
        module: 'ESNext',
        moduleResolution: 'Bundler',
        lib: ['ES2022', 'DOM', 'DOM.Iterable'],
        types: [],
        // Type checking alone misses private types in exported hooks (#517).
        ...(file === 'react.tsx'
          ? {
              declaration: true,
              emitDeclarationOnly: true,
              outDir: 'declarations',
            }
          : { noEmit: true }),
        ...(react ? { jsx: 'react-jsx' } : {}),
      },
      files: [file, ...recipes],
    });
    run(
      process.execPath,
      ['node_modules/typescript/bin/tsc', '-p', 'tsconfig.browser.json'],
      path,
    );
    const result = await build({
      absWorkingDir: path,
      entryPoints: [file],
      bundle: true,
      platform: 'browser',
      format: 'esm',
      jsx: 'automatic',
      write: false,
      metafile: true,
    });
    assert.ok(result.outputFiles[0]);
    assert.ok(
      Object.keys(result.metafile.inputs).every(
        (input) => !input.includes(root),
      ),
      'Bundle used workspace source',
    );
    assets.set(bundle, result.outputFiles[0].text);
  }
  // The quickstart's code blocks, verbatim, as a Vite react-ts app would compile
  // them: a renamed export or changed option breaks this check, not a reader.
  // Read from the installed package: the shipped reference must compile.
  const shippedDocs = join(withReact, 'node_modules/@sempods/app-sdk/docs');
  const guide = await readFile(join(shippedDocs, 'quickstart.md'), 'utf8');
  const block = (lang) =>
    guide.match(new RegExp('```' + lang + '\\n([\\s\\S]*?)```'))?.[1];
  const quickstart = join(withReact, 'quickstart');
  await mkdir(quickstart);
  for (const [file, source] of [
    ['tasks.ts', block('ts')],
    ['App.tsx', block('tsx')],
  ]) {
    assert.ok(
      source?.includes('@sempods/'),
      `quickstart ${file} block missing`,
    );
    await writeFile(join(quickstart, file), source);
  }
  await writeFile(
    join(quickstart, 'main.tsx'),
    "import { StrictMode } from 'react';\n" +
      "import { createRoot } from 'react-dom/client';\n" +
      "import App from './App.tsx';\n" +
      "createRoot(document.getElementById('app')!).render(\n" +
      '  <StrictMode>\n    <App />\n  </StrictMode>,\n);\n',
  );
  // The part of Vite's client types the quickstart uses.
  await writeFile(
    join(quickstart, 'vite-env.d.ts'),
    'interface ImportMeta {\n  readonly hot?: { dispose(callback: () => void): void };\n}\n',
  );
  // Compiler options of the create-vite react-ts template (tsconfig.app.json).
  await json(join(quickstart, 'tsconfig.json'), {
    compilerOptions: {
      target: 'ES2023',
      lib: ['ES2023', 'DOM', 'DOM.Iterable'],
      module: 'ESNext',
      types: [],
      skipLibCheck: true,
      moduleResolution: 'bundler',
      allowImportingTsExtensions: true,
      verbatimModuleSyntax: true,
      moduleDetection: 'force',
      noEmit: true,
      jsx: 'react-jsx',
      strict: true,
      noUnusedLocals: true,
      noUnusedParameters: true,
      erasableSyntaxOnly: true,
      noFallthroughCasesInSwitch: true,
      noUncheckedSideEffectImports: true,
    },
    include: ['.'],
  });
  run(
    process.execPath,
    ['../node_modules/typescript/bin/tsc', '-p', 'tsconfig.json'],
    quickstart,
  );
  const quickstartBundle = await build({
    absWorkingDir: quickstart,
    entryPoints: ['main.tsx'],
    bundle: true,
    platform: 'browser',
    format: 'esm',
    jsx: 'automatic',
    write: false,
    metafile: true,
  });
  assert.ok(
    Object.keys(quickstartBundle.metafile.inputs).every(
      (input) => !input.includes(root),
    ),
    'Quickstart bundle used workspace source',
  );
  assets.set('/quickstart.js', quickstartBundle.outputFiles[0].text);
  // Apply the PWA guide's App adaptation to the quickstart, compiling against
  // packed packages. Importing this component must not register a worker.
  const pwaGuide = await readFile(join(shippedDocs, 'pwa.md'), 'utf8');
  const pwaBlocks = [...pwaGuide.matchAll(/```tsx\n([\s\S]*?)```/g)].map(
    (match) => match[1],
  );
  const pwaApp = pwaBlocks.find((source) =>
    source.includes('export default function App('),
  );
  const pwaMain = pwaBlocks.find((source) => source.includes('createRoot('));
  assert.ok(pwaApp, 'PWA App adaptation missing');
  assert.ok(pwaMain, 'PWA entry missing');
  const quickstartApp = block('tsx');
  const appStart = quickstartApp.indexOf('export default function App(');
  const contentStart = quickstartApp.indexOf('\nfunction AppContent()');
  assert.ok(appStart >= 0 && contentStart > appStart);
  const pwaDocs = join(withReact, 'pwa-docs');
  await cp(quickstart, pwaDocs, { recursive: true });
  await writeFile(
    join(pwaDocs, 'App.tsx'),
    quickstartApp.slice(0, appStart) +
      pwaApp +
      quickstartApp.slice(contentStart),
  );
  await writeFile(join(pwaDocs, 'main.tsx'), pwaMain);
  await cp(
    join(root, 'examples/todo/pwa/register.tsx'),
    join(pwaDocs, 'pwa.tsx'),
  );
  await writeFile(
    join(pwaDocs, 'vite-env.d.ts'),
    (await readFile(join(quickstart, 'vite-env.d.ts'), 'utf8')) +
      'interface ImportMeta { readonly env: { readonly PROD: boolean }; }\n',
  );
  run(
    process.execPath,
    ['../node_modules/typescript/bin/tsc', '-p', 'tsconfig.json'],
    pwaDocs,
  );
  for (const [entry, asset] of [
    ['App.tsx', '/pwa-app.js'],
    ['main.tsx', '/pwa-main.js'],
  ]) {
    const result = await build({
      absWorkingDir: pwaDocs,
      entryPoints: [entry],
      bundle: true,
      platform: 'browser',
      format: 'esm',
      jsx: 'automatic',
      define: { 'import.meta.env.PROD': 'true' },
      write: false,
      metafile: true,
    });
    assert.ok(
      Object.keys(result.metafile.inputs).every(
        (input) => !input.includes(root),
      ),
      'PWA documentation bundle used workspace source',
    );
    assets.set(asset, result.outputFiles[0].text);
  }
  const requests = [];
  server = createServer((req, res) => {
    const path = req.url ?? '';
    const origin = `http://${req.headers.host}`;
    const resource =
      resourceAnswer(origin, req.method, path, req.headers) ??
      queryAnswer(origin, req.method, path, req.headers);
    if (resource) {
      requests.push({
        path,
        method: req.method,
        cookie: req.headers.cookie,
        authorization: req.headers.authorization,
      });
      res.writeHead(resource.status, resource.headers ?? {});
      res.end(resource.body ?? '');
      return;
    }
    const metadata = discoveryDocument(origin, path);
    if (metadata) {
      requests.push({
        path,
        method: req.method,
        cookie: req.headers.cookie,
        authorization: req.headers.authorization,
      });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(metadata));
    } else if (path === '/programme') {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(programme);
    } else if (assets.has(path)) {
      res.writeHead(200, { 'content-type': 'text/javascript' });
      res.end(assets.get(path));
    } else if (path === '/plain' || path === '/react') {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(
        `<div id="app"></div><script type="module" src="${path === '/react' ? '/react.js' : '/browser.js'}"></script>`,
      );
    } else if (path === '/quickstart') {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(
        '<div id="app"></div><script type="module" src="/quickstart.js"></script>',
      );
    } else if (path === '/pwa-docs') {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end('<div id="root"></div>');
    } else {
      res.writeHead(404);
      res.end();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error));
  // Tests are entirely loopback: no SDK call may hit the registry or a real Pod.
  await page.route('**/*', (route) =>
    new URL(route.request().url()).origin === origin
      ? route.continue()
      : route.abort(),
  );
  await page.goto(`${origin}/programme`);
  await page.waitForFunction(() => globalThis.webMcpTest !== undefined);
  // The standalone programme initializes one Pod, the bundled reader two.
  const { name, version } = JSON.parse(
    await readFile(join(webMcp, 'package.json'), 'utf8'),
  );
  const client = { name, version };
  assert.deepEqual(await page.evaluate(() => globalThis.webMcpTest.clients), [
    client,
    client,
    client,
  ]);
  assert.equal(
    await page.locator('output').innerText(),
    'Evening concert · #Article',
  );
  await checkWebMcpReader(page);
  await page.goto(`${origin}/plain`);
  await page.waitForFunction(() => document.body.dataset.ready === 'true');
  assert.equal(
    await page.locator('body').innerText(),
    `Zugriff prüfen | 1.234,5 | ${origin}/alice | 0 | ok | applied | ready`,
  );
  assert.deepEqual(
    requests.map((req) => req.path.split('?')[0]),
    [
      '/alice/.well-known/oauth-protected-resource',
      '/alice/.well-known/oauth-authorization-server',
      '/alice/_system/sparql/query',
      '/alice/_system/sparql/query',
      requests[4]?.path.split('?')[0],
      requests[4]?.path.split('?')[0],
      requests[4]?.path.split('?')[0],
    ],
  );
  assert.ok(requests[4]?.path.startsWith('/alice/_system/resources/'));
  assert.deepEqual(
    requests.slice(2).map((req) => req.method),
    ['POST', 'POST', 'GET', 'PATCH', 'GET'],
  );
  // Ambient cookies are never sent; the bearer goes only to data requests.
  assert.ok(requests.every((req) => req.cookie === undefined));
  assert.ok(
    requests.slice(0, 2).every((req) => req.authorization === undefined),
  );
  assert.ok(
    requests
      .slice(2)
      .every((req) => req.authorization === 'Bearer consumer-token'),
  );
  await page.goto(`${origin}/react`);
  await page.getByText('Review access', { exact: true }).waitFor();
  await page.getByLabel('draft').fill('Unfinished');
  await page.getByRole('button', { name: 'Deutsch' }).click();
  await page.getByText('Zugriff prüfen', { exact: true }).waitFor();
  assert.equal(await page.getByLabel('draft').inputValue(), 'Unfinished');
  assert.equal(await page.locator('output').innerText(), '1.234,5');
  assert.equal(await page.locator('#rdf-values code').innerText(), '"a  b"');
  // The quickstart app starts and offers its first step.
  await page.goto(`${origin}/quickstart`);
  await page.getByText('My tasks', { exact: true }).waitFor();
  await page.getByLabel('Pod address', { exact: true }).waitFor();
  assert.equal(
    await page.getByRole('button', { name: 'Sign in', exact: true }).count(),
    1,
  );
  await page.goto(`${origin}/pwa-docs`);
  const registrations = await page.evaluate(async () => {
    const calls = [];
    Object.defineProperty(globalThis.navigator, 'serviceWorker', {
      configurable: true,
      value: {
        register(url) {
          calls.push(url);
          return Promise.resolve(undefined);
        },
      },
    });
    await import('/pwa-app.js');
    const afterAppImport = [...calls];
    await import('/pwa-main.js');
    return { afterAppImport, afterEntry: [...calls] };
  });
  assert.deepEqual(
    registrations.afterAppImport,
    [],
    'Importing App registered a worker',
  );
  assert.deepEqual(registrations.afterEntry, ['/sw.js']);
  await page.getByText('My tasks', { exact: true }).waitFor();
  assert.deepEqual(errors, []);
  console.log(
    'Packed standalone and React WebMCP with simulated registration and public Pod responses, DOM-only browser discovery, the edit entry, React provider/draft preservation, the exact RDF value form, the verbatim quickstart and PWA entry-only registration passed in Chromium.',
  );
} finally {
  await browser?.close();
  if (server) {
    server.closeAllConnections();
    await new Promise((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
  await rm(temp, { recursive: true, force: true });
}
