// The UI gate for @sempods/app-ui: packs client-sdk, app-sdk and app-ui,
// installs the tarballs in a fresh directory outside the workspace, compiles
// the reference screen in tests/ui-browser against the packed declarations,
// builds it with Vite and Tailwind CSS 4 (no @source line, no optimizeDeps
// hint) and runs the checks of scripts/ui-checks.mjs against a loopback Pod
// in each browser: Chromium and WebKit, plus Firefox on Linux. With --lanes,
// each browser runs its suites in that many lanes side by side, each lane
// against its own Pod and browser instance.
//
// Usage: node scripts/test-ui-consumer.mjs [--browsers=chromium,webkit,firefox]
//        [--only=contexts,contextFilter,contextQualifiers,sourceBadges,gate,roundtrip,interaction,integration,contrast,routing,theme,compact,insets,screenFooter,review,workspace,search,accessSettings,startup,addPod,checkbox,confirmation,menuDialog,popoverTouch,viewTabs,viewStrip,entryState,ghost,solid,editorFooter,dateChoice,rename,deleteIcon,markdown,photoViewer]
//        [--lanes=<suites at once per browser, default 1>]
//        [--evidence=<directory for JSON results>] [--keep]
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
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
import { freemem, tmpdir, totalmem } from 'node:os';
import { join } from 'node:path';
import { setInterval } from 'node:timers';
import { chromium, firefox, webkit } from 'playwright';
import { startPod } from './ui-pod.mjs';
import { suites } from './ui-checks.mjs';

const args = process.argv.slice(2);
const option = (name) =>
  args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const engines = { chromium, webkit, firefox };
// Firefox does not launch in every macOS sandbox; CI runs it on Linux.
const browsers = (
  option('browsers') ??
  (process.platform === 'linux' ? 'chromium,webkit,firefox' : 'chromium,webkit')
).split(',');
const only = option('only')?.split(',');
const evidence = option('evidence');
const lanes = Number(option('lanes') ?? 1);
for (const name of browsers)
  assert.ok(engines[name], `Unknown browser ${name}`);
for (const suite of only ?? [])
  assert.ok(suites[suite], `Unknown suite ${suite}`);
assert.ok(Number.isInteger(lanes) && lanes >= 1, `Invalid --lanes=${lanes}`);
// Lanes take the longest suites first (seconds in Firefox on CI, 2026-11-16),
// so no lane is left with a long suite at the end; the rest keep their order.
const expectedSeconds = {
  contrast: 71,
  theme: 57,
  roundtrip: 30,
  gate: 24,
  interaction: 22,
  routing: 22,
};
const selected = Object.keys(suites).filter(
  (suite) => !only || only.includes(suite),
);
const queueOrder = [...selected].sort(
  (a, b) => (expectedSeconds[b] ?? 0) - (expectedSeconds[a] ?? 0),
);

const root = process.cwd();
const execute = promisify(execFile);
const temp = await mkdtemp(join(tmpdir(), 'sempods-ui-'));
const pods = [];
try {
  for (const name of ['client-sdk', 'app-sdk', 'app-ui'])
    execFileSync('pnpm', ['pack', '--pack-destination', temp], {
      cwd: join(root, 'packages', name),
      stdio: 'pipe',
    });
  const tools = JSON.parse(
    await readFile(join(root, 'package.json'), 'utf8'),
  ).devDependencies;
  const dependencies = { react: tools.react, 'react-dom': tools['react-dom'] };
  // The Markdown entry's optional peers, as an app that uses it installs them.
  const uiManifest = JSON.parse(
    await readFile(join(root, 'packages/app-ui/package.json'), 'utf8'),
  );
  for (const name of Object.keys(uiManifest.peerDependenciesMeta))
    dependencies[name] = uiManifest.devDependencies[name];
  for (const name of await readdir(temp)) {
    if (!name.endsWith('.tgz')) continue;
    const manifest = JSON.parse(
      execFileSync('tar', ['-xOf', join(temp, name), 'package/package.json'], {
        encoding: 'utf8',
      }),
    );
    dependencies[manifest.name] = 'file:' + join(temp, name);
    if (manifest.name === '@sempods/app-ui') {
      // The packed peer ranges name the SDK's minor; workspace: is resolved.
      for (const peer of ['@sempods/app-sdk', '@sempods/client-sdk'])
        assert.equal(manifest.peerDependencies[peer], '~' + manifest.version);
      assert.ok(!JSON.stringify(manifest).includes('workspace:'));
      const files = execFileSync('tar', ['-tf', join(temp, name)], {
        encoding: 'utf8',
      })
        .split('\n')
        .filter(Boolean);
      for (const file of [
        'styles.css',
        'dist/index.js',
        'dist/index.d.ts',
        'dist/theme-check/index.js',
        'dist/theme-check/index.d.ts',
        'dist/markdown/index.js',
        'dist/markdown/index.d.ts',
        'LICENSE',
        'NOTICE',
      ])
        assert.ok(files.includes('package/' + file), `app-ui lacks ${file}`);
      assert.equal(manifest.license, 'Apache-2.0');
      // Optional: an app that only shows plain text installs no Markdown.
      assert.deepEqual(manifest.peerDependenciesMeta, {
        '@tiptap/core': { optional: true },
        '@tiptap/extensions': { optional: true },
        '@tiptap/pm': { optional: true },
        '@tiptap/react': { optional: true },
        '@tiptap/starter-kit': { optional: true },
        'react-markdown': { optional: true },
      });
      assert.deepEqual(
        files.filter(
          (f) =>
            !/^package\/(dist\/.+\.(js|d\.ts)|styles\.css|README\.md|PROVENANCE\.md|LICENSE|NOTICE|package\.json)$/.test(
              f,
            ),
        ),
        [],
        'unexpected files in the app-ui tarball',
      );
    }
  }
  await writeFile(
    join(temp, 'package.json'),
    JSON.stringify({
      private: true,
      type: 'module',
      dependencies,
      devDependencies: {
        typescript: tools.typescript,
        vite: tools.vite,
        tailwindcss: tools.tailwindcss,
        '@tailwindcss/vite': tools['@tailwindcss/vite'],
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
  const app = join(temp, 'app');
  await cp(join(root, 'tests/ui-browser'), app, { recursive: true });
  // The installed README's examples: its task dialog, its creation form,
  // its quick edit, its workspace, its view links, its view strip, its
  // confirmation, its "Not today" action, its delete actions, its task
  // notes, its destination control with sources, its photo viewer and its
  // address model are the reference screen's, so the checks run them as
  // shipped; other TSX examples are only compiled. Its stylesheet setup is
  // the one the screen uses.
  const readme = await readFile(
    join(temp, 'node_modules/@sempods/app-ui/README.md'),
    'utf8',
  );
  const blocks = (lang) =>
    [
      ...readme.matchAll(new RegExp('```' + lang + '\\n([\\s\\S]*?)```', 'g')),
    ].map((m) => m[1]);
  /** Writes the example that starts with `// <file>` as the app's file. */
  const ship = async (lang, file) => {
    const block = blocks(lang).find((b) => b.startsWith(`// ${file}`));
    assert.ok(block, `the README has no ${file} example`);
    await writeFile(join(app, file), block);
    return block;
  };
  const shipped = [
    await ship('tsx', 'task-dialog.tsx'),
    await ship('tsx', 'new-task.tsx'),
    await ship('tsx', 'quick-edit.tsx'),
    await ship('tsx', 'workspace.tsx'),
    await ship('tsx', 'view-tabs.tsx'),
    await ship('tsx', 'view-strip.tsx'),
    await ship('tsx', 'confirm-dialog.tsx'),
    await ship('tsx', 'rename-row.tsx'),
    await ship('tsx', 'not-today.tsx'),
    await ship('tsx', 'delete-actions.tsx'),
    await ship('tsx', 'task-notes.tsx'),
    await ship('tsx', 'source-select.tsx'),
    await ship('tsx', 'photo-viewer.tsx'),
  ];
  for (const [i, example] of blocks('tsx').entries())
    if (!shipped.includes(example))
      await writeFile(join(app, `readme-${i}.tsx`), example);
  await ship('ts', 'places.ts');
  await ship('ts', 'check-theme.ts');
  const documentedCss = blocks('css')
    .find((block) => block.includes("@import '@sempods/app-ui/styles.css'"))
    ?.split('\n')
    .filter((line) => line && !line.startsWith('/*'));
  assert.ok(documentedCss, 'the README has no stylesheet setup');
  const appCss = await readFile(join(app, 'index.css'), 'utf8');
  assert.deepEqual(
    appCss.split('\n').filter((line) => documentedCss.includes(line)),
    documentedCss,
    'the reference screen does not use the documented stylesheet setup',
  );
  // A strict app compiles against the packed declarations, React Aria's
  // included (skipLibCheck stays off).
  await writeFile(
    join(temp, 'tsconfig.json'),
    JSON.stringify({
      compilerOptions: {
        module: 'ESNext',
        moduleResolution: 'bundler',
        target: 'ES2022',
        jsx: 'react-jsx',
        lib: ['ES2022', 'DOM', 'DOM.Iterable'],
        types: ['vite/client'],
        strict: true,
        noUncheckedIndexedAccess: true,
        noEmit: true,
        skipLibCheck: false,
      },
      include: ['app/**/*.ts', 'app/**/*.tsx'],
    }),
  );
  // The app's Vite config has only the Tailwind plugin: no optimizeDeps and
  // no alias; the app's CSS has no @source line for the package.
  await writeFile(
    join(temp, 'vite.config.mjs'),
    `import tailwindcss from '@tailwindcss/vite';
export default { root: 'app', plugins: [tailwindcss()], build: { outDir: 'dist', emptyOutDir: true }, logLevel: 'error' };
`,
  );
  assert.doesNotMatch(appCss, /^\s*@source/m);
  // Type checking and the build are independent.
  await Promise.all(
    [
      ['tsc', '-p', temp],
      ['vite', 'build'],
    ].map(([tool, ...rest]) =>
      execute(join(temp, 'node_modules/.bin', tool), rest, { cwd: temp }).catch(
        (error) => {
          process.stdout.write(error.stdout ?? '');
          process.stderr.write(error.stderr ?? '');
          throw error;
        },
      ),
    ),
  );
  const dist = join(app, 'dist');
  // A host without Preflight (#392): its stylesheet, built after the app
  // into the same directory as /no-preflight.css, for the ghost and Markdown
  // dialog checks.
  await writeFile(
    join(temp, 'vite.no-preflight.mjs'),
    `import tailwindcss from '@tailwindcss/vite';
export default { root: 'app', plugins: [tailwindcss()], build: { outDir: 'dist', emptyOutDir: false, copyPublicDir: false, rollupOptions: { input: ${JSON.stringify(join(app, 'no-preflight.css'))}, output: { assetFileNames: '[name][extname]' } } }, logLevel: 'error' };
`,
  );
  await execute(
    join(temp, 'node_modules/.bin/vite'),
    ['build', '--config', 'vite.no-preflight.mjs'],
    { cwd: temp },
  );
  const css = (
    await Promise.all(
      (await readdir(join(dist, 'assets')))
        .filter((f) => f.endsWith('.css'))
        .map((f) => readFile(join(dist, 'assets', f), 'utf8')),
    )
  ).join('\n');
  // Classes that only the package's built JavaScript uses reached the CSS.
  for (const candidate of [
    '30rem\\)\\]\\:h-dvh',
    '--cell-size',
    'bg-action',
    'data-exiting\\:animate-out',
  ])
    assert.ok(css.includes(candidate), `built CSS lacks ${candidate}`);
  // The documented marker of the kit's stylesheet (#496) survives the
  // production build.
  assert.match(
    css,
    /--sempods-app-ui-loaded:\s*1\b/,
    'built CSS lacks the stylesheet marker',
  );

  if (args.includes('--keep')) {
    // Debugging: keep the built app and a Pod running until interrupted.
    const pod = await startPod(dist);
    pods.push(pod);
    console.log(
      `UI gate on ${pod.origin}, built app in ${dist}; Ctrl+C stops.`,
    );
    await new Promise(() => {});
  }
  const failures = [];
  const report = {};
  // A run that stalls names its suite and the machine's memory while it still
  // writes a log: each minute, every suite that runs for longer reports, and a
  // suite that does not end within its deadline fails the gate.
  const running = new Map();
  const heartbeat = setInterval(() => {
    const mib = (bytes) => Math.round(bytes / 2 ** 20);
    for (const { label, suite, started } of running.values())
      console.log(
        `${label} ${suite} still running after ${Math.round((Date.now() - started) / 1000)}s; ` +
          `free memory ${mib(freemem())} of ${mib(totalmem())} MiB, gate process ${mib(process.memoryUsage().rss)} MiB`,
      );
  }, 60_000);
  heartbeat.unref();
  const SUITE_DEADLINE_MS = 6 * 60_000;
  const withinDeadline = (label, suite, pending) => {
    let timer;
    return Promise.race([
      pending,
      new Promise((_, reject) => {
        timer = setTimeout(
          () =>
            reject(
              new Error(
                `${label} ${suite} did not end in ${SUITE_DEADLINE_MS / 1000}s`,
              ),
            ),
          SUITE_DEADLINE_MS,
        );
      }),
    ]).finally(() => clearTimeout(timer));
  };
  // Browsers run side by side, and so do the lanes of a browser. Each lane
  // has its own Pod (the checks reset it) and browser instance, and takes the
  // next suite of its browser's queue when its previous one ends.
  const byBrowser = {};
  await Promise.all(
    browsers.map(async (name) => {
      const queue = [...queueOrder];
      const lane = async () => {
        const pod = await startPod(dist);
        pods.push(pod);
        const browser = await engines[name].launch();
        const label = `${name} ${browser.version()}`;
        byBrowser[name] ??= { label, suites: {} };
        try {
          for (let suite; (suite = queue.shift());) {
            // A suite prints its results when it ends; these lines show which
            // one runs, and for how long.
            console.log(`${label} ${suite} started`);
            const started = Date.now();
            const key = `${name} ${suite}`;
            running.set(key, { label, suite, started });
            const checks = await withinDeadline(
              label,
              suite,
              suites[suite]({ browser, origin: pod.origin, engine: name }),
            );
            running.delete(key);
            console.log(
              `${label} ${suite}: ${checks.length} checks in ${((Date.now() - started) / 1000).toFixed(1)}s`,
            );
            byBrowser[name].suites[suite] = checks;
            for (const r of checks) {
              // A check that this engine cannot run names why (`skip`).
              const mark = r.skip ? '–' : r.pass ? '✓' : '✗';
              const line = `${label} ${suite} ${mark} ${r.id}${r.timezoneId ? ' ' + r.timezoneId : ''}`;
              if (r.skip) console.log(`${line} skipped: ${r.skip}`);
              else console.log(r.pass ? line : `${line} ${JSON.stringify(r)}`);
              if (!r.pass && !r.skip) failures.push(line);
            }
          }
        } finally {
          await browser.close();
        }
      };
      await Promise.all(
        Array.from({ length: Math.min(lanes, queue.length) }, lane),
      );
    }),
  );
  // The report lists browsers and suites in their declared order, whichever
  // lane ran them.
  for (const name of browsers) {
    const { label, suites: ran } = byBrowser[name];
    report[label] = Object.fromEntries(
      selected.map((suite) => [suite, ran[suite]]),
    );
  }
  if (evidence) {
    await mkdir(evidence, { recursive: true });
    await writeFile(
      join(evidence, 'ui-gate.json'),
      JSON.stringify(report, null, 2) + '\n',
    );
  }
  assert.deepEqual(failures, [], `${failures.length} UI checks failed`);
  const results = Object.values(report)
    .flatMap((s) => Object.values(s))
    .flat();
  const skipped = results.filter((r) => r.skip).length;
  console.log(
    `UI gate: ${results.length - skipped} checks passed, ${skipped} skipped, in ${browsers.join(', ')}`,
  );
} finally {
  await Promise.all(pods.map((pod) => pod.close()));
  await rm(temp, { recursive: true, force: true });
}
