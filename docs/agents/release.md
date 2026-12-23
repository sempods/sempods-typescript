# Release the TypeScript packages

Default to assessing readiness. Preparing a release updates a reviewable branch;
publishing requires the maintainer's explicit authorization for the selected
version and commit. Use the [contributor rules](../contributing.md).

## Assess and prepare

- Read the selected issues, current [support matrix](../../README.md#supported-environments),
  [migration guide](../migration.md) and package manifests. Do not infer release
  scope or a target version from open issues or passing tests.
- A prerelease under the npm dist-tag `next` is for changes that downstream apps
  must try before the release, such as new or changed public APIs and flows. A fix
  with a regression check goes into the next regular release; one that fails
  downstream gets a patch release.
- Set client-sdk, app-sdk, app-ui and web-mcp to the same approved version.
  An unreleased package can carry the workspace version before it exists on
  npm. Choose a fresh version for the coordinated release. Verify that app-sdk
  depends on that exact client-sdk and app-ui's packed SDK peers name the same
  minor. Keep web-mcp free of runtime dependencies and optional for React apps.
  Preserve private workspace/examples, ESM entries, licences and provenance.
- Review public export/contract changes and migration notes. Version 0.x may change
  APIs between minor versions; patches preserve compatibility. Check release-pinned
  URLs in package READMEs, the install commands in `docs/quickstart.md` and
  `docs/hackathon.md`, and the SDK pins in `examples/todo/widgets/package.json`
  when preparing the next version; `pnpm check:docs`
  requires repository file/directory links there to name that package’s `v<version>`.
- `pnpm build` writes app-sdk's app-author reference (`docs/` and `examples/` in
  the package) from the maintained sources with `scripts/package-docs.mjs`;
  `test:consumers` checks it in the packed artifact. Consumers point their
  assistants to `node_modules/@sempods/app-sdk/docs/ai-app-builder.md`, so that
  path is a contract: moving or renaming it needs a migration note.
- For a release, its notes and its section in the migration guide no longer
  call the version unreleased or in preparation, and the migration section
  links the notes, so app-sdk ships them. `test:consumers` fails when the
  packed reference of a release lacks `docs/releases/<minor>.0.md`, its title
  still says "in preparation", or the migration section for that version
  still says "not released yet" or "in preparation".
- Run `pnpm check` on the exact release candidate. With `version` set to the
  approved version without the leading v, run
  `node scripts/release-packages.mjs ../release "v$version"` in a checkout with
  a fresh destination. The [packer](../../scripts/release-packages.mjs) checks
  workspace versions and archive names and manifests. Inspect each tarball
  and its `npm publish --dry-run` output (add `--tag next` for prereleases).
  Compare extracted paths and file bytes. For the package manifest, compare
  JSON while allowing different entry order in the four dependency maps
  (`dependencies`, `devDependencies`, `peerDependencies`, `optionalDependencies`).
  Preserve other key order, including conditional exports. Archive metadata
  can vary.
- Prepare concise release notes and the release PR with tested environments and
  unverified live/device cases. An approved older commit is not current approval.
- Release notes and the migration guide ship to every app owner, whose assistant
  may act on them. Keep sempods-apps-template maintainer steps (starter pins,
  peer ranges, UI-kit changes) out of them; record those on the template's
  adoption issue or the release PR.

## Before the first WebMCP publication

1. Check `npm view @sempods/web-mcp versions --json` on the public registry
   and confirm the owning npm organisation and maintainer access. An error
   other than a confirmed missing package needs investigation. If the package
   already exists, verify its settings and skip creation.
2. Creating the package requires separate maintainer approval. npm supports
   [creating a scoped package by staging](https://github.blog/changelog/2026-10-02-npm-staged-publishing-now-supports-creating-new-packages/).
   Use a signed-in maintainer session with 2FA and npm 11.15+ for
   [staged publishing](https://docs.npmjs.com/staged-publishing/).
   In an isolated directory, prepare a minimal `package.json` for
   `@sempods/web-mcp` with a distinct, disposable prerelease version and no SDK
   code. Run `npm stage publish --access public --tag bootstrap` there.
   This creates a **public** `0.0.0-stage` placeholder and a pending submission.
   Keep the actual release version available for the workflow.
3. Configure the GitHub Actions publisher below. Verify the pending package
   name and version and [reject the disposable submission](https://docs.npmjs.com/cli/v11/commands/npm-stage/)
   with `npm stage reject <stage-id>`. Recheck package ownership, publisher
   settings and the absence of the release version before tagging. Stop if
   the configuration is unavailable. Never put maintainer credentials in CI.

## Publish an authorized candidate

Read the actual [workflow](../../.github/workflows/publish.yml) and
[publisher](../../scripts/publish-packages.mjs) before acting. Verify the tag matches
all package versions, CI/review apply to the selected commit, and the maintainer's
npm environment is ready. Do not display or copy credentials.

For **each package**, verify [npm trusted publishing](https://docs.npmjs.com/trusted-publishers/).
Select GitHub Actions, organisation `sempods`, repository `sempods-typescript`,
workflow filename `publish.yml`, environment `npm` and **Allow npm publish**.
Stage-only permission is insufficient. A new configuration needs a successful
first publish within two days. Recreate an expired configuration before retrying.
The workflow uses a GitHub-hosted runner, npm 11.5.1+, `id-token: write`
and no npm token. Renaming the workflow file or environment requires updating
each package's configuration.

Creating or pushing a version tag triggers publication and is part of this mode.
The GitHub `npm` environment requires reviewer approval before the job can publish.
The active `protect-release-tags` ruleset protects `v*` tags against updates and
deletion. Deleting an unused release tag requires a maintainer-controlled admin
bypass; it is not an automatic recovery step. Verify these GitHub-side settings
for the release, alongside the workflow stored in Git.

The publisher checks all four registry versions before any upload. It skips
existing versions only if their extracted contents match. A conflict or failed
lookup stops the run. Uploads proceed in order from client-sdk to app-sdk,
app-ui and finally web-mcp. Prereleases use `next`. Stable versions use npm’s
default `latest`. After a partial run, inspect the registry and workflow before
retrying the same tag. Never overwrite a published version or guess success.

## Verify the published version

After success, verify every registry version, their dependency relationship and
provenance, then install exact versions in a fresh consumer without workspace links.
Follow the [quickstart](../quickstart.md). Record separately whether it built,
started, and passed a real-Pod test; publication alone proves none of those.

For WebMCP, check the exact version, expected dist-tag and provenance on npm
against the approved tag and workflow commit. From the same checkout as the
local pack above, compare the standalone module from the public registry.

```sh
spec="@sempods/web-mcp@$version"
npm view "$spec" version dist-tags dist.attestations --json
registry=$(mktemp -d)
npm pack "$spec" --pack-destination "$registry"
file="sempods-web-mcp-$version.tgz"
tar -xOzf "../release/$file" package/dist/sempods-web-mcp.js > "$registry/local.js"
tar -xOzf "$registry/$file" package/dist/sempods-web-mcp.js > "$registry/published.js"
cmp "$registry/local.js" "$registry/published.js"
```

In a clean directory, install `"$spec"` with `npm install --save-exact`.
Use the installed README’s plain HTML example with the installed module.
Confirm the page works without browser support and try a public read in a
supporting browser. Record the version, tag, file comparison and which checks
actually ran.
