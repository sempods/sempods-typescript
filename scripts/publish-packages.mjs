#!/usr/bin/env node
// Publishes the packed tarballs in dependency order after checking the whole set.
// A prerelease (a version with `-`, such as 0.7.0-dev.1) gets the dist-tag
// `next`, so `latest` keeps pointing at the last release; npm 11 refuses a
// prerelease without a tag.
// On retry, verify the extracted files of every published version before
// uploading anything. See sameContents for the manifest comparison.
//
// Usage: node scripts/publish-packages.mjs <tarball-directory> <vVERSION>
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, relative } from 'node:path';
import { releaseArtifacts } from './release-packages.mjs';

const [, , directory, tag] = process.argv;
if (!directory || !tag)
  throw new Error('Usage: publish-packages.mjs <tarball-directory> <vVERSION>');
const artifacts = releaseArtifacts(directory, tag);
const work = mkdtempSync(join(tmpdir(), 'sempods-publish-'));
try {
  const pending = [];
  for (const { path: local, manifest } of artifacts) {
    const spec = `${manifest.name}@${manifest.version}`;
    const view = spawnSync('npm', ['view', spec, 'version', '--json'], {
      encoding: 'utf8',
    });
    if (
      view.status === 0 &&
      view.stdout.trim() === JSON.stringify(manifest.version)
    ) {
      // Already published (for example by an interrupted earlier run).
      const fetched = join(work, basename(local));
      execFileSync('npm', ['pack', spec, '--pack-destination', work], {
        stdio: ['ignore', 'ignore', 'inherit'],
      });
      if (!sameContents(local, fetched))
        throw new Error(
          `${spec} is already published with different contents.`,
        );
      console.log(
        `${spec} is already published with identical contents; skipped.`,
      );
      continue;
    }
    // npm answers E404 for an unknown package or version (checked with npm 10);
    // some npm versions answer an unmatched version with empty output instead.
    // Any other answer is not "absent" and stops the release.
    const absent =
      (view.status === 0 && !view.stdout.trim()) ||
      (view.status !== 0 &&
        /E404|404 Not Found/.test(`${view.stdout}${view.stderr}`));
    if (!absent)
      throw new Error(
        `Could not check ${spec} on the registry:\n${view.stderr}`,
      );
    pending.push({ local, spec });
  }
  // Keep npm's implicit latest so it refuses to move latest backwards.
  const distTag = tag.includes('-') ? ['--tag', 'next'] : [];
  for (const { local, spec } of pending) {
    const publish = spawnSync(
      'npm',
      ['publish', local, '--provenance', '--access', 'public', ...distTag],
      { stdio: 'inherit' },
    );
    if (publish.status !== 0) throw new Error(`Publishing ${spec} failed.`);
    console.log(`${spec} published.`);
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}

// pnpm resolves workspace ranges in varying order. Sort only the top-level
// dependency maps. In particular, conditional exports and imports have priority
// rules that depend on the order of their keys.
function comparableManifest(bytes) {
  const manifest = JSON.parse(bytes.toString('utf8'));
  for (const key of [
    'dependencies',
    'devDependencies',
    'peerDependencies',
    'optionalDependencies',
  ]) {
    const deps = manifest[key];
    if (deps && typeof deps === 'object' && !Array.isArray(deps))
      manifest[key] = Object.fromEntries(
        Object.keys(deps)
          .sort()
          .map((name) => [name, deps[name]]),
      );
  }
  return JSON.stringify(manifest);
}

/** Match file paths, manifest contents and the exact bytes of all other files. */
function sameContents(a, b) {
  const files = (archive, into) => {
    rmSync(into, { recursive: true, force: true });
    execFileSync('mkdir', ['-p', into]);
    execFileSync('tar', ['-xzf', archive, '-C', into]);
    const result = new Map();
    const walk = (dir) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) walk(path);
        else result.set(relative(into, path), readFileSync(path));
      }
    };
    walk(into);
    return result;
  };
  const left = files(a, join(work, 'local'));
  const right = files(b, join(work, 'published'));
  return (
    left.size === right.size &&
    [...left].every(([path, bytes]) => {
      const published = right.get(path);
      if (!published) return false;
      if (path === join('package', 'package.json'))
        return comparableManifest(bytes) === comparableManifest(published);
      return published.equals(bytes);
    })
  );
}
