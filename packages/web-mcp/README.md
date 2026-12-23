# Public Pod tools for a browser agent

Give a visitor’s browser AI access to selected public sempods Pods from a plain page or an app. This experimental package has no runtime dependencies. The site provides the data sources and any navigation. The visitor supplies the browser agent.

## Add a public programme to a plain page

Use an exact published version of `@sempods/web-mcp` when available. For an unreleased build, run `pnpm build` and `pnpm --filter @sempods/web-mcp pack` in the SDK checkout. Copy the single file `dist/sempods-web-mcp.js` from the package to your site’s `/vendor/` directory. No React or bundler is required.

Serve the page in a secure context. Install the reader only on public pages, outside previews and editorial screens. Choose the sources with the owner. Visitors can query every anonymously readable record on each Pod, including drafts hidden by a page filter. Keep embargoed records private until publication. The example uses aaltra’s public event Pod.

```html
<script type="module">
  import { installWebMcp } from '/vendor/sempods-web-mcp.js';

  const site = installWebMcp({ publicPods: ['https://sempods.org/aaltra'] });
  if (await site.ready) console.info('Public Pod tools ready');
  else if (site.error) console.warn(site.error.message);
</script>
```

Ask a supporting browser agent to find an upcoming concert and distinguish doors from the start of the show. The page keeps working if registration is unavailable. The package checks for WebMCP before discovery and removes registrations on a non-persisted page exit. Call `site.dispose()` to end the integration earlier.

If `ready` resolves to false, inspect `site.error` locally. It stays undefined when the browser lacks WebMCP or the page disposed during setup. A registration failure exposes the error to the host. If every catalogue fails, its first failure is available as `site.error.cause`. Check the browser console for network, CORS or content security policy details. Keep diagnostics private. Dispose and install again to retry.

## Explain a selected article

For a bundled app, install `@sempods/web-mcp` from the same release or local build. A reading profile is optional. This composition fragment takes the host's public article IRI and a profile to explain fields without restricting reads. The profile contains a version, the absolute URL of the shapes document and the app’s reading shapes. Each shape declares its IRI, types and fields. Each field supplies a path and optionally a next shape IRI. Names and descriptions use language tags as keys.

```ts
import { createWebMcp, type ReadingProfile } from '@sempods/web-mcp';

export async function registerArticle(
  resource: string,
  profile: ReadingProfile,
  lifetime: AbortSignal,
) {
  const pod = 'https://sempods.org/fundstueck';
  const reader = createWebMcp({
    publicPods: [
      {
        pod,
        profiles: [
          {
            context: pod + '/_system/contexts/main',
            profile: 'https://app.example/fundstueck/app.jsonld#data',
            loadProfile: async () => profile,
          },
        ],
      },
      'https://sempods.org/aaltra',
    ],
    timeZone: 'Europe/Berlin',
  });
  return reader.register(
    {
      view: () => ({
        pod,
        language: 'de',
        resource_iri: resource,
        reading_shape: profile.url + '#Article',
      }),
    },
    lifetime,
  );
}
```

Replace the example profile IRI with your app’s own identifier. The reusable client returns false without WebMCP and rejects on setup failure. Handle that failure alongside the ordinary page. Abort the lifetime on teardown. The host can return a fresh selection on each call. If multiple profiles apply, the view can supply `context_iri` and `profile`. The app chooses the relevant shape, even when several types or profiles use a field. In a detail result, each field keeps its RDF `path`, localised `name`, `meaning` and optional `next_shape` together. Supply only public information in the callbacks.

Both `describe_view` and `describe_pod` can call `loadProfile`. The example reuses an in-memory profile. For a network loader, cache successful loads per binding and version in the host. Invalidate on a version change and allow retries after failure or cancellation.

- `describe_view()` identifies the selected resource and available sources. For a known reading shape it includes the full shape IRI, version and a hint for field help.
- `describe_pod()` explains the selected fields, even as the first call. Omit the shape on an archive to get an overview. Set `reading_shape: null` for an explicitly unprofiled resource. Failed loads return an error. Missing bindings return `profile: null`. A profile describes the app’s interpretation. Use data reads for actual values.
- Use `overview: true`, an absolute `shape_iri` or `predicate_iri` for another lookup. `context_iri` is an array on the tool. A predicate can have separate meanings across shapes or profiles. Preserve their provenance. The pure `describeReadingProfile` helper works outside the browser too.
- `describe_pod` is enabled when a profile is supplied. Override with `describePod`. A host can provide `show({ pod, resource_iri }, signal)` to offer `show_resource` as a local action. Only open eligible records via the site’s own router. Check the signal before navigating and return whether the operation succeeded. A multi-Pod action needs one `target`. The host can explicitly read a record through `getResource` even outside registration.

## Keep tools across screen changes

The optional `useWebMcpView` hook from `@sempods/app-sdk/react` takes the
configured reader as `reader`. See **Public screens and WebMCP** in the app SDK’s
installed `docs/react-authoring.md`. A plain site can also use these features directly.

- `reader.hasSource(pod, context, profile)` checks the declaration locally. Only a sole Pod can be implicit. A supplied context or profile must match a declared binding.
- Supply `viewSignal: () => currentScreen.signal` with `view`. Replace the screen controller and abort the old one when the selection or language changes. This cancels pending `describe_view`, `describe_pod` and `show_resource` checks. Check the signal immediately before opening a record. A successful `show` can itself replace the screen.
- Pod reads such as `find` keep running across screen changes. The browser can still cancel each call and ending the registration cancels all calls.

## Data boundary and transport

Choose distinct HTTPS Pod bases. Never derive them or profile loaders from agent input. All anonymously readable contexts can be queried, including records that the app hides. The Pod enforces access. The adapter sends no credentials, follows no redirects and treats results as untrusted.

`list_pods` lists the configured destinations. For `list_contexts`, `find`, `get_resource`, `get_property_values`, `sparql_select` and `sparql_graph`, omitting `targets` sends the full query to **every configured Pod**. Pass an array of listed URLs to restrict this, or `[]` for none. Ordering and limits apply per Pod.

The page advertises all supported fields across the discovered versions of a read. Only fields required by every version are mandatory on the page. A Pod with an unsupported optional field still offers the read without that field. An unsupported required field disqualifies that Pod’s definition. Unknown page arguments produce a top-level error. Each destination checks the full input against its own schema before dispatch. For example, a filter supported by only one Pod can be used there. Other selected Pods reject the call locally instead of running a broader query.

Examine `pods` for each source’s `ok` and `result` or `error`. A failed destination yields `partial` and `failed_pods`. Never treat a failure as an empty result. A Pod’s MCP execution error has kind `tool_error`. Recognised argument errors and 4xx refusals include up to 500 characters of untrusted plain text to help the agent correct its request. Unclassified and internal messages use a generic explanation. Network exceptions and transport responses stay private.

This adapter uses direct stateless JSON responses at `/_system/mcp`, MCP `2025-11-25`, and the closed schemas of the six sempods reads. It expects one catalogue page and a JSON text result. Session-based transports and event streams are outside this scope. For cross-origin use allow the site’s origin, POST and preflight with `Content-Type` and `MCP-Protocol-Version`, and allow the Pod in the page’s connect policy. A Pod that is unavailable during discovery can be retried on a subsequent call to a shared read.

The SDK’s `pnpm test:consumers` builds and installs the tarball, compiles and runs the two-source article example above and serves a plain HTML fixture in Chromium with simulated tool registration and Pod responses. This checks packaging independently of a particular model’s answers.

## Compare a reader with and without guidance

For the [Fundstück adoption test](https://github.com/haed/sempods-apps/issues/305), put the two sources in the article example on one page. Bind the same published article with a linked photo and use the same event in each trial. Keep the profile, language and visible content fixed.

1. For A, set `describePod: false` and omit `reading_shape`. For B, enable the profile tool and omit the shape for an overview. For C, supply the article shape as shown above.
2. Reload the page and start a fresh browser AI chat for each question. Ask it to rely only on this tab’s tools. Keep the question identical across versions. Avoid naming a tool, shape or expected answer.
3. Ask which of the author, editor and contributors is hidden and who chooses the photo and publication day. Separately ask for the event’s doors, show time and advance price. Verify app rules against the published read profile and facts against the actual event.
4. Count completed invocations and partial failures using `onCall`. Record correctness, unanswered attempts and retries separately. The `default` mode reports a current-shape lookup with no arguments, while `current` includes arguments such as `targets`. An agent can choose other valid paths. Keep browser observations separate from deterministic package tests.

See [source provenance](PROVENANCE.md) for the Fundstück prototype and the parts adapted for this package.
