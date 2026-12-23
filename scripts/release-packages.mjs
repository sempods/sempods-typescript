// One release set for CI, packed consumers and resumable publication.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

// app-sdk depends on client-sdk, app-ui needs both. web-mcp stands alone.
const order = ['client-sdk', 'app-sdk', 'app-ui', 'web-mcp'];
const packages = resolve(import.meta.dirname, '../packages');

function releaseVersion(tag) {
  if (!/^v\d+\.\d+\.\d+(?:-[\da-zA-Z-]+(?:\.[\da-zA-Z-]+)*)?$/.test(tag))
    throw new Error(`Expected a version tag, got ${tag}`);
  return tag.slice(1);
}

function checkManifest(manifest, name, version) {
  if (manifest.name !== `@sempods/${name}` || manifest.version !== version)
    throw new Error(
      `Expected @sempods/${name}@${version}, got ${manifest.name}@${manifest.version}`,
    );
}

// Local consumers use the workspace version. CI always supplies the Git tag.
export function packRelease(directory, tag) {
  const manifests = order.map((name) =>
    JSON.parse(readFileSync(join(packages, name, 'package.json'), 'utf8')),
  );
  const version = releaseVersion(tag ?? `v${manifests[0].version}`);
  manifests.forEach((manifest, i) =>
    checkManifest(manifest, order[i], version),
  );
  mkdirSync(directory, { recursive: true });
  for (const name of order)
    execFileSync('pnpm', ['pack', '--pack-destination', resolve(directory)], {
      cwd: join(packages, name),
      stdio: 'inherit',
    });
  return releaseArtifacts(directory, `v${version}`);
}

// Check the entire directory before the publisher contacts npm. Neither the
// filename nor a manifest inside an archive can choose what we publish.
export function releaseArtifacts(directory, tag) {
  const version = releaseVersion(tag);
  const files = readdirSync(directory).filter((file) => file.endsWith('.tgz'));
  const artifacts = order.map((name) => {
    const file = `sempods-${name}-${version}.tgz`;
    if (!files.includes(file))
      throw new Error(`Missing release archive ${file}`);
    const path = resolve(directory, file);
    const manifest = JSON.parse(
      execFileSync('tar', ['-xOzf', path, 'package/package.json'], {
        encoding: 'utf8',
      }),
    );
    checkManifest(manifest, name, version);
    return { path, manifest };
  });
  if (files.length !== order.length)
    throw new Error(`Unexpected release archives in ${directory}`);
  return artifacts;
}

if (import.meta.main) {
  const [, , directory, tag] = process.argv;
  if (!directory || !tag)
    throw new Error(
      'Usage: release-packages.mjs <tarball-directory> <vVERSION>',
    );
  packRelease(directory, tag);
}
