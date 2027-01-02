# @sempods/app-sdk

Build a browser app on a person's Pod without writing sign-in, tokens or
conflict handling yourself. The runtime keeps the session and the access to the
chosen data area (a Context); the hooks and components keep drafts, safe edits
and their recovery attached to it.

For a new app, start in
[sempods-apps-template](https://github.com/sempods/sempods-apps-template).
Its workflow reads this package's
`docs/ai-app-builder.md` for safe behavior and useful first-design defaults.
To integrate the SDK into an existing React app, use the complete
[quickstart](https://github.com/sempods/sempods-typescript/blob/v0.11.0/docs/quickstart.md).

Choose the entry that fits your UI:

| Entry                      | What it supplies                                                                         | React required? |
| -------------------------- | ---------------------------------------------------------------------------------------- | --------------- |
| `@sempods/app-sdk`         | Browser runtime, bound readers/views, headless authoring, locale and EN/DE messages      | No              |
| `@sempods/app-sdk/react`   | Provider, access controls, loaders, typed lists/forms and editor/recovery components     | Yes, React 19   |
| `@sempods/app-sdk/testing` | `createMemoryPod`: an in-memory `BoundPod` over the app's own store, for demos and tests | No              |

The package depends on `@sempods/client-sdk` and uses its production client.
For portable Node scripts or protocol operations without browser sessions, use
[client-sdk](https://github.com/sempods/sempods-typescript/blob/v0.11.0/packages/client-sdk/README.md).
All entries provide ESM and TypeScript declarations. Importing the package or
constructing a runtime starts no requests, navigation or storage.

## A browser host

Create one stable runtime outside rendering. This composition uses the app's
HTTPS identity and lets the person choose a Pod and context:

```tsx
import { createBrowserRuntime } from '@sempods/app-sdk';
import {
  AppAccess,
  SempodsProvider,
  TargetScreen,
} from '@sempods/app-sdk/react';

const runtime = createBrowserRuntime({
  identity: {
    kind: 'did-web',
    clientId: 'did:web:tasks.example.org',
    redirectUri: 'https://tasks.example.org/callback',
  },
});

export function App() {
  return (
    <SempodsProvider runtime={runtime}>
      <AppAccess appName="My tasks" />
      <TargetScreen>
        <p>Your selected context is ready.</p>
      </TargetScreen>
    </SempodsProvider>
  );
}
```

Replace the identity with your own deployment and serve this app on the callback
route too. The provider initializes the runtime; the host disposes it when the
application lifetime ends. For local development, field definitions, a task
screen and access-management controls, follow the complete
[quickstart](https://github.com/sempods/sempods-typescript/blob/v0.11.0/docs/quickstart.md).

`AppAccess` provides login, context choice and recovery without a mandatory app
frame: a sign-in gate above the content while the app cannot work, the Context
choice, and dismissible prompts for the rest. It hides when access is usable,
including read-only access; apps can also place these parts themselves. Sign-in
centres the app identity above one editable Pod chooser and one outlined main
action, with device-local saved-address management inside the dropdown. Theme tokens, provider messages and
`components.Connections` customize it without replacing session behavior. The app owns
its layout and a **Pods & access** button that opens management (`open`). An
app that reads several Pods places the same chooser in its own panel with
`PodChooser`, to add another Pod while signed in. The
[API table](https://github.com/sempods/sempods-typescript/blob/v0.11.0/docs/react-authoring.md#api-at-a-glance)
maps each screen task (lists, creation, row updates, editors, notices) to its
hook or component; the runnable
[TODO example](https://github.com/sempods/sempods-typescript/blob/v0.11.0/examples/todo/README.md)
uses them together.

## Browser AI on a public screen

`useWebMcpView` from `@sempods/app-sdk/react` connects the committed screen
to a public reader created once with the optional `@sempods/web-mcp` package.
The host declares public sources, supplies the canonical URL and decides which
records it can open. Set `enabled: false` for previews. A preset or a session
alone never registers tools. See **Public screens and WebMCP** in the shipped
`docs/react-authoring.md` for a two-Pod reader and its publication checks.

## Connection and target choices

- Omit `preset` to let the person choose a Pod. A
  `preset: { podUrl, contextIri? }` supplies a default; it preserves other saved
  Pods and allows explicit connections elsewhere.
- Add `allowedPods: [url]` or several canonical URLs to restrict the permitted
  Pods. Excluded sessions stay saved but cannot restore or yield readers/views.
  A sole allowed Pod also supplies the default for argument-free connect.
- An exact preset context needs fresh readable catalogue evidence. There is no
  fallback to another context. Context grants and feature scopes remain separate;
  the Pod authorizes every operation.
- `signIn: 'optional'` reads a Pod's public Contexts without a token and offers
  signing in; `signIn: 'none'` never signs in and needs a `preset` or one
  allowed Pod, but no identity. `connection.reading` says whether a connection
  reads with a session, without a token, or not at all.

`runtime.preset` and `useAppState().preset` expose the frozen default as
`PodPreset | undefined`; `PodPreset` is exported by the root entry.

The runtime supports dynamic/did:web Code + PKCE login, IndexedDB sessions,
sequential multi-Pod connections and shared renewal before expiry or after a
refused request. Screens receive bound views/readers without credentials.
See [browser runtime](https://github.com/sempods/sempods-typescript/blob/v0.11.0/docs/browser-runtime.md)
for startup outcomes, restrictions and recovery limits.

If **Sign out** cannot be saved on this device, the connection stays locally
blocked and exposes an ended session with `saved: false`. `AppAccess` explains
the failure and offers **Try again**. The
guarded action's Boolean says whether it ran; the retained fact tells custom
controls that a retry is needed. A successful retry signs out. The Pod then
stays listed as signed out with its address, so signing in again is one
action; `forget(id)` removes it, and `rememberPods: false` turns remembering
off.

## Pod reads without a context choice

`runtime.bindPod(connectionId)` supplies read-only `select`/`construct`, `find` and `findFlat` methods
for a signed-in connection's authorized dataset, or a Pod's public data without
a token. It needs no catalogue or
selected context. Required feature scopes gate dispatch; Context/label changes
do not invalidate these independent reads. Writes remain on a validated
`BoundView`. `runtime.bindContext(connectionId, contextIri)` binds
such a view to an explicit Context, for example a row's `GRAPH` Context, without
changing the selection.

For a React overview, use `contextSelection="on-demand"` on `SempodsProvider`
and `usePodLoad`. Startup and read recovery then request no catalogue. Mount
`TargetScreen` when a Context flow is wanted, or open `AppAccess` management;
**Check access** retries failed discovery explicitly. Preset/remembered targets
still need fresh readable evidence. `useWorkflowAccess` remains Context-only.
`usePodLoad(pod, read)` reads an explicit `runtime.bindPod(id)` handle instead,
for example one read per connection, each with its own state and retry.
With many readers at once, the runtime option `podReadLimit: { perPod, total }`
bounds the requests in flight; further reads wait without spending their retry.
`usePodLoad`'s `priority: 'current'` moves the selected resource's waiting
read ahead in place, without restarting a running one. `usePodLoads(keys,
read)` keeps one such load per key, for many reads that come and go, such as
one count per filter: a key that leaves is kept, not aborted.

An app that switches Contexts in its own UI, such as a list switch, uses
`useContexts()`: readable Contexts with names and access, a guarded `select`,
catalogue state and a default selection; `AppAccess` then shows no chooser.
A view that combines Contexts or Pods uses `useContextFilter()` to show all of
them or one: it selects nothing, remembers the choice and filters rows with
`shows`.

`useCreation(definition, { initial, collection, context })` creates in an
explicit Context instead of the selected one; `bindCreation` does the same
without React. Its draft stays across Context selection and row navigation.
For create-only writes at a known subject IRI, replace `collection` with `iri`
in either API. Supply exactly one address choice.
For a write-only inbox pass its Context IRI as `context` and mount the form
outside `TargetScreen`. The usual `<UpdateNotice {...creation.notice} />`
offers recovery without a resource read. The installed package includes a
feedback form in `examples/todo/recipes/feedback.tsx`.

Context pickers use immediate derived-name/IRI fallbacks. Only the selected,
validated Context's label is fetched automatically; `loadContextLabels(id, iris)`
on the runtime or `useApp()` reads up to 20 more on demand. Labels never gate
selection or reads. `useContextEditor` edits an overview row in the Context its `GRAPH`
binding names, without changing the selection; given the row's `connection`,
also in a Pod that is not active, as `useContextUpdate` writes such rows. The
[copyable Pod overview](https://github.com/sempods/sempods-typescript/blob/v0.11.0/examples/todo/recipes/pod-overview.tsx)
shows it.

## Presentation and documentation

UI language, regional formatting, time zone and RDF text language are separate
choices. `SempodsProvider` follows the browser's language unless given locale
options, and accepts message overrides; SDK controls share
inherited `--sempods-*` styling tokens. Translating or theming the screen preserves
its drafts. The [authoring guide](https://github.com/sempods/sempods-typescript/blob/v0.11.0/docs/react-authoring.md)
shows message overrides, custom controls and non-React composition.

Override individual failure texts with `messages.errors[code]` as well as UI
text with `messages.controls`. Overrides are partial: new SDK failure codes
keep their defaults without requiring app changes. For headless presentation,
`createLocale(options).error(cause)` formats a caught cause;
`describeFailure(errors, reason)` formats an already structured failure using
a complete message catalog. Both helpers omit diagnostic details.

This package ships its app-author reference at the same version as the code.
Point your coding assistant to
`node_modules/@sempods/app-sdk/docs/ai-app-builder.md`; it links the guides and
examples installed with the SDK. The same entry is
[online](https://github.com/sempods/sempods-typescript/blob/v0.11.0/docs/ai-app-builder.md).

Use Node 24.15 or newer for tooling. The runtime needs browser IndexedDB and Web
Locks; plain consumers need neither React nor its types. React consumers install
React 19 and React DOM 19 themselves. Automated browser checks run in Chromium. Installed PWAs
are experimental; iOS/iPadOS home-screen login is unverified. See
[supported environments](https://github.com/sempods/sempods-typescript/blob/v0.11.0/README.md#supported-environments)
and [development evidence](https://github.com/sempods/sempods-typescript/blob/v0.11.0/docs/development.md).

Code is Apache-2.0; documentation is CC BY 4.0, as stated in `NOTICE`.
[Provenance](PROVENANCE.md) records the adaptations and their evidence.
