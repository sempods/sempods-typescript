#!/usr/bin/env node
// Regressions for scripts/publish-packages.mjs against a fake `npm` registry:
// a fresh release, an interrupted release that resumes, a conflicting
// existing version, a failing publication and a prerelease's dist-tag.
// Nothing is sent to npm.
import { execFileSync, spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { packRelease } from './release-packages.mjs';

const script = join(
  dirname(fileURLToPath(import.meta.url)),
  'publish-packages.mjs',
);
const work = mkdtempSync(join(tmpdir(), 'publish-test-'));
try {
  // Small tarballs shaped like the packed packages.
  const pack = (name, content, into, version = '0.1.0', fields = {}) => {
    const root = join(work, 'src', `${name}-${content}-${version}`, 'package');
    mkdirSync(root, { recursive: true });
    writeFileSync(
      join(root, 'package.json'),
      JSON.stringify({ name: `@sempods/${name}`, version, ...fields }),
    );
    writeFileSync(join(root, 'index.js'), `export const v = '${content}';\n`);
    mkdirSync(into, { recursive: true });
    const file = join(into, `sempods-${name}-${version}.tgz`);
    execFileSync('tar', ['-czf', file, '-C', dirname(root), 'package']);
    return file;
  };
  const local = join(work, 'local');
  const packages = ['client-sdk', 'app-sdk', 'app-ui', 'web-mcp'];
  for (const name of packages) pack(name, 'a', local);

  // Fake registry: a directory of published tarballs plus a call log.
  const registry = join(work, 'registry');
  mkdirSync(registry);
  const bin = join(work, 'bin');
  mkdirSync(bin);
  writeFileSync(
    join(bin, 'npm'),
    `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const [command, target, ...rest] = process.argv.slice(2);
const registry = process.env.FAKE_REGISTRY;
const distTag = rest.includes('--tag') ? rest[rest.indexOf('--tag') + 1] : 'latest (default)';
const tag = command === 'publish' ? ['tag=' + distTag] : [];
fs.appendFileSync(path.join(registry, 'calls.log'), [command, path.basename(target), ...tag].join(' ') + '\\n');
const file = (spec) => path.join(registry, spec.replace('@sempods/', 'sempods-').replace('@', '-') + '.tgz');
if (command === 'view' && process.env.FAIL_VIEW && target.includes(process.env.FAIL_VIEW)) {
  console.error('npm error code ETIMEDOUT'); process.exit(1);
}
if (command === 'view') {
  if (fs.existsSync(file(target))) { console.log(JSON.stringify(target.split('@').at(-1))); process.exit(0); }
  // Some npm versions answer an unmatched version with empty output.
  if (process.env.KNOWN_PACKAGE) process.exit(0);
  console.error('npm error code E404'); process.exit(1);
}
if (command === 'pack') {
  const into = rest[rest.indexOf('--pack-destination') + 1];
  fs.copyFileSync(file(target), path.join(into, path.basename(file(target))));
  process.exit(0);
}
if (command === 'publish') {
  if (!rest.includes('--provenance') || rest[rest.indexOf('--access') + 1] !== 'public') process.exit(2);
  if (process.env.FAIL_PUBLISH && target.includes(process.env.FAIL_PUBLISH)) process.exit(1);
  fs.copyFileSync(target, path.join(registry, path.basename(target)));
  process.exit(0);
}
process.exit(2);
`,
  );
  chmodSync(join(bin, 'npm'), 0o755);
  const run = (env = {}, from = local, tag = 'v0.1.0') =>
    spawnSync(process.execPath, [script, from, tag], {
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH}`,
        FAKE_REGISTRY: registry,
        ...env,
      },
    });
  const calls = () =>
    readFileSync(join(registry, 'calls.log'), 'utf8').trim().split('\n');
  const reset = () => {
    rmSync(registry, { recursive: true, force: true });
    mkdirSync(registry);
  };

  // A bad tag stops the real packer before pnpm runs. The publisher separately
  // validates all four archives before its first registry call.
  const wrongTag = join(work, 'wrong-tag');
  assert.throws(
    () => packRelease(wrongTag, 'v0.0.0-wrong'),
    /Expected @sempods/,
  );
  assert.ok(!existsSync(wrongTag));
  const reject = (pattern, tag) => {
    const result = run({}, local, tag);
    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, pattern);
    assert.ok(!existsSync(join(registry, 'calls.log')));
  };
  reject(/Expected a version tag/, 'vlatest');
  reject(/Missing release archive/, 'v0.2.0');
  const web = join(local, 'sempods-web-mcp-0.1.0.tgz');
  rmSync(web);
  reject(/Missing release archive sempods-web-mcp/);
  cpSync(join(local, 'sempods-app-sdk-0.1.0.tgz'), web);
  reject(/Expected @sempods\/web-mcp@0.1.0, got @sempods\/app-sdk/);
  const stale = pack('web-mcp', 'a', local, '0.0.0');
  cpSync(stale, web);
  reject(/Expected @sempods\/web-mcp@0.1.0, got @sempods\/web-mcp@0.0.0/);
  pack('web-mcp', 'a', local);
  reject(/Unexpected release archives/);
  rmSync(stale);

  // 1. An interrupted release: client published, app publication fails.
  let result = run({ FAIL_PUBLISH: 'app-sdk' });
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, /Publishing @sempods\/app-sdk@0\.1\.0 failed/);
  assert.deepEqual(calls(), [
    'view client-sdk@0.1.0',
    'view app-sdk@0.1.0',
    'view app-ui@0.1.0',
    'view web-mcp@0.1.0',
    'publish sempods-client-sdk-0.1.0.tgz tag=latest (default)',
    'publish sempods-app-sdk-0.1.0.tgz tag=latest (default)',
  ]);

  // 2. Rerunning resumes: the identical client is verified and skipped.
  rmSync(join(registry, 'calls.log'));
  result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.match(
    result.stdout,
    /client-sdk@0\.1\.0 is already published with identical contents/,
  );
  assert.match(result.stdout, /app-sdk@0\.1\.0 published/);
  assert.match(result.stdout, /app-ui@0\.1\.0 published/);
  assert.match(result.stdout, /web-mcp@0\.1\.0 published/);
  assert.ok(!calls().some((c) => c.startsWith('publish sempods-client-sdk')));

  rmSync(join(registry, 'calls.log'));
  result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.match(
    result.stdout,
    /web-mcp@0\.1\.0 is already published with identical contents/,
  );
  assert.ok(!calls().some((c) => c.startsWith('publish')));

  // 3. A different artifact under the same version is never skipped.
  for (const name of ['client-sdk', 'web-mcp']) {
    reset();
    pack(name, 'b', registry);
    result = run();
    assert.equal(result.status, 1);
    assert.match(result.stderr, /already published with different contents/);
    assert.ok(!calls().some((c) => c.startsWith('publish')));
  }

  // 4. A fresh release publishes all four in dependency order.
  reset();
  result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(
    calls().filter((c) => c.startsWith('publish')),
    packages.map(
      (name) => `publish sempods-${name}-0.1.0.tgz tag=latest (default)`,
    ),
  );
  // 5. An empty answer (unmatched version) also counts as not yet published.
  reset();
  result = run({ KNOWN_PACKAGE: '1' });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(calls().filter((c) => c.startsWith('publish')).length, 4);

  // 6. A registry error other than "not found" never leads to a publication.
  reset();
  result = run({ FAIL_VIEW: 'web-mcp' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Could not check/);
  assert.ok(!calls().some((c) => c.startsWith('publish')));

  // 7. A prerelease is published under the dist-tag `next`.
  reset();
  const prerelease = join(work, 'prerelease');
  for (const name of packages) pack(name, 'a', prerelease, '0.7.0-dev.1');
  result = run({}, prerelease, 'v0.7.0-dev.1');
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(
    calls().filter((c) => c.startsWith('publish')),
    packages.map((name) => `publish sempods-${name}-0.7.0-dev.1.tgz tag=next`),
  );

  // 8. Only web-mcp is missing. pnpm can resolve workspace dependencies
  // in a different order each time the UI package is packed.
  const deps = { '@sempods/app-sdk': '0.1.0', '@sempods/client-sdk': '0.1.0' };
  const reversed = Object.fromEntries(Object.entries(deps).reverse());
  const conditions = { import: './index.js', default: './fallback.js' };
  const ui = {
    dependencies: { a: '1', b: '2' },
    optionalDependencies: { c: '3', d: '4' },
    devDependencies: deps,
    peerDependencies: deps,
    exports: { '.': conditions },
  };
  const retry = (published) => {
    reset();
    for (const name of ['client-sdk', 'app-sdk']) pack(name, 'a', registry);
    pack('app-ui', 'a', registry, '0.1.0', published);
    return run();
  };
  pack('app-ui', 'a', local, '0.1.0', ui);
  result = retry({
    ...ui,
    dependencies: { b: '2', a: '1' },
    optionalDependencies: { d: '4', c: '3' },
    devDependencies: reversed,
    peerDependencies: reversed,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(
    calls().filter((c) => c.startsWith('publish')),
    ['publish sempods-web-mcp-0.1.0.tgz tag=latest (default)'],
  );
  // A changed range or a new priority for conditional exports changes behavior.
  for (const changed of [
    { peerDependencies: { ...deps, '@sempods/app-sdk': '0.2.0' } },
    { exports: { '.': { default: './fallback.js', import: './index.js' } } },
  ]) {
    result = retry({ ...ui, ...changed });
    assert.equal(result.status, 1, result.stdout);
    assert.match(
      result.stderr,
      /app-ui@0\.1\.0 is already published with different contents/,
    );
    assert.ok(!calls().some((c) => c.startsWith('publish')));
  }
  console.log('Publish script regressions passed.');
} finally {
  rmSync(work, { recursive: true, force: true });
}
