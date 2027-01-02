# React and headless authoring

Build a sempods screen with `@sempods/app-sdk/react`, or the same behaviour
without React. Start with the [complete minimal screen](quickstart.md) when
integrating the SDK; new apps start in
[sempods-apps-template](https://github.com/sempods/sempods-apps-template).
This guide is a task reference. The [TODO screen](../examples/todo/src/app.tsx)
adds a list switch and a header menu from `@sempods/app-ui`; its
[domain functions](../examples/todo/src/domain.ts) hold the field definition.

1. [Model and setup](#part-1-model-and-setup)
2. [The core screen](#part-2-the-core-screen)
3. [Contexts](#part-3-contexts)
4. [Customizing](#part-4-customizing)
5. [Reference](#part-5-reference)

## Part 1: Model and setup

### How the pieces fit

```text
runtime ─ SempodsProvider ─ AppAccess        sign-in, choice, sharing, recovery
                         └ TargetScreen      renders once a target is usable
                             └ your screen   useList, useCreation, useFieldUpdate,
                                             useResourceEditor, notices
```

- **Pod**: a person's data service. **Connection**: a signed-in session with
  one Pod; several can exist, one is active.
- **Context**: a named area of data in a Pod (for example a task list), with
  its own read and write access per app. The **catalogue** lists the Contexts
  this app may use.
- **Selection**: the Context the app currently works in; `AppAccess` or
  `useContexts()` choose it. With `contextSelection: 'on-demand'` an app works
  across Contexts and selects one only where a screen needs it.
- **Target**: the current connection and Context for a screen. Its access can
  change without replacing the screen or discarding its draft.
- **Preset**: a Pod (and optionally a Context) the app suggests or fixes.
- **Write outcomes**: `saved`/`created`/`removed`; `not-saved` and its
  siblings (refused or failed; nothing changed); `changed-on-pod` (someone
  changed it first: compare, then decide); `unconfirmed` (the answer was lost:
  check the Pod, never resend blindly). `UpdateNotice` renders all of them.

### State ownership and lifetime

An ordinary app creates the runtime and provider once, then composes the
screen. The provider creates the controller; the screen does not need another
store for SDK drafts or write recovery.

| Owner                                    | What it keeps                                                                                                          |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Browser runtime                          | Connections, session persistence, access evidence and bound read/write handles                                         |
| App controller (created by the provider) | Resource-editor drafts, pending/unresolved resource writes, captured creations and their recovery, guarded transitions |
| React screen                             | Row selection, filters, other app-local state and a creation form's own unsent draft                                   |

| Change                                                               | What happens                                                                                                                                                                                                                   |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Rerender, language or visual change                                  | Keep the runtime/provider and target stable; drafts and recovery stay                                                                                                                                                          |
| Same-target read/write access loss                                   | Keep the screen mounted. Server data/comparison evidence follows read access; drafts and unresolved outcomes stay. Writes follow current eligibility                                                                           |
| Temporarily hide a screen with Suspense or Activity                  | React state is retained. Controller-owned editors and writes remain; show their recovery when the screen is visible again                                                                                                      |
| Unmount a screen, then mount it under the same controller and target | Resource-editor drafts and guards remain; opening the same subject again with the same definition reclaims them. Captured pending/unresolved writes return. App-local state, row selection and an unsent creation draft do not |
| Guarded row, Context or connection change                            | Ask about the work being left; pending writes block relevant changes. `TargetScreen` resets local state for a new target. Explicit-Context flows have their own [scope](#selection-and-draft-lifetime)                         |
| Dispose/replace the host, reload or leave the page                   | In-memory drafts and recovery end. Saved sessions can restore. The browser asks first while unsaved work is left ([leave prompt](#selection-and-draft-lifetime)); it is not the SDK's guarded navigation                       |

**Session end is same-target access loss, also while a screen is away.** A
draft, pending write or unresolved outcome is bound to the view it was
captured with, which stays its only write authority. When a session ends, or
the connection reads without a token (`signIn: 'optional'`), the controller
keeps that work for its target, including resource editors and creations in
an explicit Context and `useContextUpdate` rows, also when their screen is
hidden or unmounted. Showing the screen again, opening the same subject again
or `for({ context, iri })` finds it again. Nothing of it is written again
without access, and a new sign-in starts fresh: earlier work is never handed
to a new authorization. The work ends when it is saved, checked and
acknowledged, or discarded (a leave confirmation or `close()`); a
`useContextEditor` without work then follows the current view with a fresh
editor.

Hidden Activity retains local state but disconnects effects, including an
unsent creation form's draft guard. Keep that form outside the hidden boundary
when navigation elsewhere must still ask about its draft. Controller-owned
editors and pending/unresolved writes keep their guards while hidden.

Render row notices with the row and `UnresolvedNotices` below the list.
An editor for a selected resource must remain reachable even if its list row
disappears. The [quickstart](quickstart.md#3-the-app-srcapptsx) shows both.
For precise scopes and custom navigation, see
[selection and draft lifetime](#selection-and-draft-lifetime).

Unmounting is not guarded navigation. After a remount, `useSelection` starts
with no row selected. Selecting the retained editor's subject opens its draft
or review without discarding it; other local/connection guards still ask, and
pending writes still block navigation until they settle. This does not restore
selection automatically or carry an editor across a target change.

### Runtime and provider

```tsx
import { createBrowserRuntime } from '@sempods/app-sdk';
import {
  SempodsProvider,
  AppAccess,
  TargetScreen,
} from '@sempods/app-sdk/react';

const runtime = createBrowserRuntime({
  identity: {
    kind: 'dynamic',
    name: 'My tasks',
    redirectUri: location.origin + '/callback',
  },
  // Return to the page the person was on when signing in (deep links).
  returnTo: () => location.pathname + location.search + location.hash,
  development: 'loopback-http', // only for local HTTP development
});

<SempodsProvider runtime={runtime}>
  <AppAccess appName="My tasks" />
  <TargetScreen>
    <TaskScreen />
  </TargetScreen>
</SempodsProvider>;
```

- Create one runtime outside render for one `SempodsProvider`, which consumes
  `runtime.initialize()` (no second session coordinator). Keep it stable:
  changing it is an application lifetime change; equal inline locale or message
  props never replace the runtime or an editor.
- Keep `contextSelection` and `unloadPrompt` fixed for the provider's
  lifetime: changing either replaces the controller and cancels a pending
  leave confirmation.
- The host calls `runtime.dispose()` at shutdown; unmounting the provider does
  not dispose it.
- Serve the same app at the redirect path. Startup processes the callback and
  restores other connections independently; a returning connection becomes
  active, Context selection stays explicit, and Context screens appear only once
  startup settles. The startup report exposes `connectionId` for headless hosts.
- Screens never handle callbacks, credentials, ETags or authentication
  recovery; see [browser runtime](browser-runtime.md) for identity, sessions and
  the one-active-tab contract.

`AppAccess` is the default access UI beside your content, not a frame. While
the app cannot work it shows a sign-in screen as a modal layer above the app,
which stays mounted behind it; for Context choice it shows a centered surface;
outcomes that need a decision or none appear as prompts at the bottom of the
viewport. It takes no children and never unmounts your screen: keep
`TargetScreen` and mutation controllers mounted through same-target access
loss, and keep uncertain-write recovery outside hidden or inert regions.
Disable edits by operation eligibility; `<AccessNotice only="write" />` beside
`AppAccess` says only that the list is read-only. Options:
[customizing](#part-4-customizing); placing the parts yourself:
[access prompts](#access-prompts-and-your-own-placement).

## Part 2: The core screen

### API at a glance

The one API map of these guides. Entries: **app** = `@sempods/app-sdk`,
**React** = `@sempods/app-sdk/react`, **edit** = `@sempods/client-sdk/edit`,
**testing** = `@sempods/app-sdk/testing`.

| Task                                                                              | Hook or component (entry)                                                  | What to pass                                                                 |
| --------------------------------------------------------------------------------- | -------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| [Start the browser session](#runtime-and-provider)                                | `createBrowserRuntime` (app)                                               | Identity, optional `preset`/`allowedPods`; one stable runtime outside render |
| [Bind the UI](#runtime-and-provider)                                              | `SempodsProvider`, `TargetScreen` (React)                                  | The runtime; your screen inside `TargetScreen`                               |
| [Sign-in, Context choice, recovery](#appaccess-props)                             | `AppAccess` (React)                                                        | `appName`; a host button sets `open`                                         |
| [Place access prompts yourself](#access-prompts-and-your-own-placement)           | `AccessGate`, `ContextAccess`, `AccessPrompts`, `useAccessPrompts` (React) | `AppAccess only="management"` for management                                 |
| [App-wide notices](#app-wide-notices)                                             | `Notices`, `useNotice`, `useNotices` (React)                               | A stable `key`, localized `text`; render `<Notices />` once                  |
| [Startup screen and splash](#startup-screen-and-static-splash)                    | `AppStartup`, `useAppState().starting` (React)                             | `appName`, `icon`; match the static HTML splash to it                        |
| [App settings before sign-in](#app-settings-before-sign-in)                       | `AppAccess`, `AccessGate` (React)                                          | `settings={{ label, content }}` with the app's own controls                  |
| [Describe your data](#field-definitions)                                          | `fields`, `text`, `flag`, `iri`, `dateTime`, `date` (edit)                 | Type and predicate IRIs, explicit text language, `trim: true` for text       |
| [Show a list](#lists-uselist-and-loadnotice)                                      | `useList`, `LoadNotice` (React)                                            | The definition; render `list.data?.items` and `<LoadNotice {...list} />`     |
| [Add an item](#creating-usecreation)                                              | `useCreation` (React)                                                      | `{ initial, collection }`; inputs to `canEdit`, submit to `canCreate`        |
| [Update or delete a row](#updating-and-deleting-rows-usefieldupdate)              | `useFieldUpdate`, `RemoveButton`, `UnresolvedNotices` (React)              | One hook per list; `const row = mutate.for(item)` per row                    |
| [Rename one value in a row](#renaming-one-value-in-a-row)                         | `useFieldUpdate` (React), `InlineTextEdit` (app-ui)                        | `row.update(change)`, the app's draft, `pending` and `readOnly`              |
| [Edit one item in a form](#editing-a-form-useresourceeditor)                      | `useResourceEditor`, `ResourceEditor` (React)                              | Selected IRI and definition; inputs calling `change`; `onClose` in place     |
| [Explain an outcome](#notices-updatenotice)                                       | `UpdateNotice` (React)                                                     | `{...creation.notice}` or `{...row.notice}`; `quiet` when the row confirms   |
| [Open another item](#selection-useselection)                                      | `useSelection` (React)                                                     | Guarded `select(iri)`; `select(null)` closes                                 |
| [Translate the app's texts](#app-texts-usemessages)                               | `useMessages` (React)                                                      | One `{ en, de }` catalogue outside components                                |
| [Offer public Pod tools](#public-screens-and-webmcp)                              | `useWebMcpView` (React)                                                    | One public reader, the current selection and a host navigation policy        |
| [Switch between Contexts](#apps-that-switch-contexts)                             | `useContexts` (React)                                                      | Mount outside `TargetScreen`                                                 |
| [Switch across Pods](#one-chooser-across-pods)                                    | `usePodContexts` (React)                                                   | Optional `podNames`; `select({ connectionId, contextIri })`                  |
| [Show all Contexts or one](#a-choice-that-only-filters)                           | `useContextFilter` (React), `ContextSwitch` with `filter` (app-ui)         | One call per screen; `filter.shows(row)` for every list                      |
| [Name a row's source](#naming-a-rows-source)                                      | `useContextSources` (React), `SourceBadge` (app-ui)                        | Optional `podNames`; `of({ connection, context })` per row                   |
| [Share more Contexts with the app](#changing-what-the-app-may-access)             | `AppAccess`, `useContexts().share()` (React), `ContextSwitch` (app-ui)     | Own control: `authorize(id, { intent: 'change-sharing' })`                   |
| [Add another Pod while signed in](#adding-another-pod-while-signed-in)            | `PodChooser` (React)                                                       | Optional `podNames`, `podAddressPrefix`; place it in the app's own panel     |
| [Pod actions in an own panel](#pod-actions-in-an-own-panel)                       | `usePodActions` (React)                                                    | Optional `podView`, `signOut`; `of(id)` per row, `run(id, key)`, `held`      |
| [Create in another Context](#creating-in-an-explicit-context)                     | `useCreation` with `context` (React), `bindCreation` (app)                 | The Context IRI; one hook per Context                                        |
| [Read across the Pod](#pod-overviews-with-contexts-on-demand)                     | `usePodLoad` (React)                                                       | `pod.sparql.select`/`construct`; provider `contextSelection="on-demand"`     |
| [Search across Pods](#search-across-pods)                                         | `usePodLoad` with `runtime.bindPod(id)` (React)                            | `pod.find(text)`; one source per connection                                  |
| [One type across Contexts](#pod-overviews-with-contexts-on-demand)                | `usePodList` + `LoadNotice` (React)                                        | A `fields()` definition with a `type`                                        |
| [One-click overview rows](#one-click-overview-rows)                               | `useContextUpdate` (React)                                                 | The same definition as `usePodList`                                          |
| [Edit a Pod-overview row](#editing-an-overview-row)                               | `useContextEditor`, `ResourceEditor` (React)                               | The row's subject and `GRAPH` Context                                        |
| [Write rows of several Pods](#rows-of-several-connected-pods)                     | `useContextUpdate`, `useContextEditor` with `connection` (React)           | The connection each row was read from                                        |
| [Read arbitrary resources](#read-arbitrary-resources)                             | `useLoad` (React)                                                          | A `ViewRead`; `key` for its inputs                                           |
| [Read each connection's Pod](#reads-per-connection)                               | `usePodLoad(pod, read)` + `LoadNotice` (React)                             | A `runtime.bindPod(id)` handle per connection; one component each            |
| [Many keyed reads at once](#many-keyed-reads-at-once)                             | `usePodLoads` (React)                                                      | The keys shown now; `(pod, key, signal) => read`; `priority`, `keep`         |
| [Demo or test without a Pod](local-testing.md#demo-modes-and-tests-without-a-pod) | `createMemoryPod` (testing), `usePodLoad(pod, read)` (React)               | A `query` over the app's own store; no provider needed                       |
| [Custom connection controls](#custom-layouts-without-appaccess)                   | `useApp`, `useAppState`, `useConnections` (React)                          | Guarded actions only                                                         |

### Field definitions

A `fields()` definition describes RDF terms once for the hooks,
`ResourceEditor` and Node code. Declare text fields with `trim: true` instead
of trimming before `create()`.

- Inline definitions are fine: hooks compare `fields()` definitions by
  structure and share one instance per structure, so `useList` snapshots work
  with `useFieldUpdate`. A real change (type, language, predicate) starts a new
  editor, list read or form; the console says when that discards a draft or a
  pending or unconfirmed write.
- A copied or custom definition cannot be compared: it never restarts anything
  by itself, its latest value is used when an editor or form starts, and a
  changed identity is reported once in the console. Remount (for example with a
  `key`) to apply another custom mapping.
- `fields(spec, { timestamps })` lets `useCreation`, `useFieldUpdate` and
  `ResourceEditor` maintain [creation and modification times](timestamps.md)
  outside the draft.
- `text()` edits one fixed language. To show and edit whichever variant the app
  prefers, define the custom mapping once at module level with the
  [preferred-language recipe](../packages/client-sdk/README.md#show-and-edit-a-preferred-language-variant)
  and use it with `useResourceEditor`. `ResourceEditor` compares the variants
  with their language and conflicts after a conflicting or unconfirmed write.

### Lists: useList and LoadNotice

`useList(definition, { type?, retain?, key? })` lists subjects with the loader
of [`useLoad`](#load-states): `state`, `data`, `reload`, `cancel`.

- Render `list.data?.items`: the current rows, or the kept ones while
  reloading or after a failed refresh (`retain` is on by default;
  `retain: false` shows only `loading`).
- `<LoadNotice {...list} />` covers what the rows do not: loading before any
  data, a failed refresh (noting kept rows), a cancelled or unavailable read,
  each with a retry, and entries the definition cannot show (`data.skipped`).
- `data.skippedRecords` says why, for a separate check view rather than every
  screen: the first 100 entries left out, each with its `iri` (`null` when it
  has none an app could address), a `reason` (`not-addressable`, `unreadable`,
  `invalid`, `duplicate`) and the names of the `fields` behind it. No values,
  no UI text and no repair; the app words the report and decides any repair
  as an explicit edit. `usePodList` adds each record's `context`.

```tsx
const why = { title: 'Title', done: 'Status' } as const;

function SkippedReport() {
  const list = useList(taskFields);
  const records = list.data?.skippedRecords ?? [];
  if (records.length === 0) return null;
  return (
    <ul aria-label="Entries this app cannot show">
      {records.map((record, i) => (
        <li key={i}>
          {record.iri ?? 'An entry without an address'}:{' '}
          {record.reason === 'duplicate'
            ? 'listed twice'
            : record.fields.map((f) => why[f as keyof typeof why]).join(', ') ||
              record.reason}
        </li>
      ))}
      {records.length < (list.data?.skipped ?? 0) && <li>…and more</li>}
    </ul>
  );
}
```

- It reads again after a confirmed creation, row mutation or bound editor save
  or delete on the same target (same Context, connection, subject and
  authorization, through the selected view or a `runtime.bindContext` handle),
  and when the page becomes visible again, so other devices' changes appear.
  It does not poll or subscribe. A cancelled list stays cancelled until
  `reload()`; an equal inline definition or `type` does not restart it.

### Creating: useCreation

`useCreation(definition, { initial, collection, context? })` returns `draft`,
a partial `change`, `create`, `canEdit`, `canCreate`, `outcome`, `notice` and
`refused` (for an unusable [`context`](#creating-in-an-explicit-context)).

- Make `initial` blank; equal inline values are fine. Keep `collection` stable;
  a change of definition or creation address starts a fresh form. Bind inputs to
  `!creation.canEdit` and submit to `!creation.canCreate`, and render
  `<UpdateNotice {...creation.notice} />`.
- A pending or uncertain creation locks the draft (in `change` too). Its
  subject IRI and command stay captured until it settles. Nothing is replayed
  automatically. A [write-only form](#submit-without-read-access) can close
  an unconfirmed submission without checking it.
  Every sent `create()` resolves with that `iri`, for example to link a second
  creation.
- A confirmed creation, or acknowledging present evidence (`unreadable` counts
  as present), resets only this draft. Observed absence keeps draft and command:
  Create becomes an explicit retry of the same IRI and body with
  `If-None-Match: *`, so a late original write cannot duplicate under a new
  IRI. A retry that finds the resource stays unconfirmed; observing it never
  proves which request wrote it.
- Row updates never clear the creation draft. Its guard survives row
  navigation and asks before a Context, Pod or disconnect change.
- Advanced clients may keep a portable `prepareCreation` command and retry the
  same IRI explicitly.

#### Create at a known IRI

Use exactly one of `collection` or `iri`. For a singleton or an externally
assigned identifier, replace `collection` with the full subject IRI:

```tsx
const creation = useCreation(settings, {
  initial: { title: '' },
  iri: 'urn:example:my-settings',
});
```

This is create-only, with the same draft, notice and retry flow. It never
updates an existing resource. A taken IRI is `unconfirmed`. Check the
resource when readable or [close the submission](#submit-without-read-access).
Use a row update or editor to change an existing resource. A confirmed creation
resets the form, but its next submission still uses that fixed IRI.

Keep the address stable while the person is working. Changing it starts a new
form; retained commands cannot target the new IRI. An unresolved command stays
with its old address and is shown again on returning to it. Forms of the same
address and definition share pending work by default; use `id` for independent
forms. `bindCreation(view, definition, draft, { iri })` offers the same address
choice without React, while the host owns draft and recovery presentation.

#### Several resources from one input

One input can name several resources, for example “Milk, 2 Bananas, Bread”.
Create them one at a time with the same hook, inside `TargetScreen`:

```tsx
const creation = useCreation(item, {
  initial: { title: '' },
  collection: 'items',
});
const [input, setInput] = useState('');

async function addAll() {
  // Settle a pending, uncertain or stopped item in the draft first.
  if (!creation.canEdit || creation.draft.title !== '') return;
  const names = input
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean);
  for (const [index, name] of names.entries()) {
    creation.change({ title: name });
    const outcome = await creation.create();
    if (outcome.kind === 'created') continue;
    // Stop. The item stays in the draft (or may already exist) and never
    // returns to the input; only the unsent rest does. An item not sent
    // because the target ended returns too: its draft ended with it.
    const ended = outcome.kind === 'not-sent' && outcome.reason === 'ended';
    setInput(names.slice(ended ? index : index + 1).join(', '));
    return;
  }
  setInput('');
}
```

`change` applies at once and both actions use the hook's latest state, so the
`create()` after it submits exactly that draft. Start only while `canEdit` is
true and the draft is blank (otherwise `change` is ignored, or a stopped item
is overwritten); keep the input disabled until `addAll` returns; never create
in parallel. Render the draft and its notice like the single-item form.

| Stopping result | What it leaves                                                                                                              |
| --------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `unconfirmed`   | The item may exist. Keep the draft locked for [recovery](#notices-updatenotice).                                            |
| `not-created`   | Nothing written; the item stays editable and Create resends it under the captured IRI. A taken IRI (`412`) is `unconfirmed` |
| `not-sent`      | Nothing sent; the item stays editable. With reason `ended` the new lifetime starts blank and the item returns to the input  |

Earlier items stay created; later ones were never sent; nothing is retried and
an uncertain item never gets a new IRI. A creation in flight when the target
changed resolves its own outcome but is not shown in the new lifetime. Keep the
input in the same `TargetScreen`, so a target change drops it. Without React,
`await` one `prepareCreation` (with `newSubjectIri`) per item the same way.
Parts for different Contexts use one hook per Context, as the
[task-with-note recipe](../examples/todo/recipes/task-with-note.tsx) does.

### Updating and deleting rows: useFieldUpdate

`useFieldUpdate(definition)` exposes the controller's write state per resource.
Use one hook for the list and give each row `mutate.for(item)`, as the
[TODO example's `TaskRow`](../examples/todo/src/app.tsx) does with the UI
kit's `Checkbox`; a native checkbox works the same with `checked` and
`onChange`:

```tsx
const mutate = useFieldUpdate(taskFields); // once, for the list

function TaskRow({ row }: { row: FieldUpdateRow<Task> }) {
  const task = row.data; // what to show
  return (
    <li>
      <Checkbox
        aria-label={`Done: ${task.title}`}
        isSelected={task.done}
        isDisabled={!row.canMutate}
        onChange={(done) => void row.update({ done })}
      />
      {task.title}
      {task.done && (
        <RemoveButton
          label={`Delete: ${task.title}`}
          disabled={!row.canMutate}
          onRemove={row.remove}
        />
      )}
      <UpdateNotice {...row.notice} quiet />
    </li>
  );
}
// <TaskRow key={item.iri} row={mutate.for(item)} />
// below the list: <UnresolvedNotices of={mutate} shown={list.data?.items} />
```

- Pass the original `useList` snapshot, never one rebuilt from plain values: it
  carries what the person saw. A write locks only its row and reports there.
- After a confirmed update `row.data` shows the new values while the list
  reads again, and `row.timestamps` the modification instant it wrote
  ([timestamps](timestamps.md#before-the-list-reads-again)); until then the
  row stays locked (`update` would resolve `not-sent`, `stale`).
- One hook for the list, not one per row. The app controller owns the write
  lanes of a target, not the component: a pending or unresolved write keeps
  its outcome and leave guard while its row or whole screen is not rendered,
  hidden (React `<Activity mode="hidden">`) or mounted again, until it is
  resolved or the target changes. `unresolved` lists only unconfirmed or
  conflicting writes, not pending ones; it is not an availability check;
  `<UnresolvedNotices>` shows the notices of those without a row
  (`mutate.for(iri).notice` for one). New commands start only from a mounted,
  shown screen (`not-sent`, `ended` otherwise). All `useCreation` forms of a
  collection or fixed IRI share one creation: while it is pending, unconfirmed or held for
  a same-IRI retry after observed absence, each of them (also one shown again
  or mounted again) shows it, locked, and none sends another. Give forms that
  should create independently side by side an `id` each
  (`useCreation(fields, { initial, collection, id: 'quick-add' })`).
- `RemoveButton` asks with `ResourceEditor`'s delete dialog and calls
  `onRemove`, as it was when asked, only after confirmation (a row read again
  meanwhile shows as a conflict). A quiet trash icon with a 44px target, named
  **Delete** or `label`; children replace the icon, `className` its look. The
  icon is the UI kit's `DeleteIcon` (Lucide's `Trash2`, 1rem), so a bulk
  action beside it shows the same glyph. `question` replaces the dialog's
  text where the name alone does not say which row it deletes; it is captured
  with `onRemove`.
- The hook returns only `{ for, unresolved }`, like `useContextUpdate`.
  Use `row.canMutate` for each row's availability and `row.notice` for its
  feedback. An IRI-only handle (`mutate.for(iri)`) exposes recovery and always
  has `canMutate: false`, because there is no snapshot to write from.
- Several rows from one decision (**Clear done tasks**): see
  [several rows from one decision](#several-rows-from-one-decision).
- Create with `useCreation`; pass `iri` instead of `collection` when its
  identity is already known. Portable raw JSON-LD creation stays in
  `client-sdk/edit.prepareCreation`; its caller owns the UI recovery lifecycle.
- Failures keep `reason` and a structured `problem`: check `problem.status` for
  a refusal, and pass a present `problem.failure` to `describeFailure`.
  Unconfirmed writes carry no failure.

A command that sends nothing resolves `{ kind: 'not-sent', reason }`; nothing
changed, so the draft or row is as before. Never resend on any other result.

| `reason`      | Why nothing was sent                          |
| ------------- | --------------------------------------------- |
| `unavailable` | No write access now, or a guarded change runs |
| `busy`        | This resource's write is pending              |
| `unresolved`  | Its last write needs a check                  |
| `stale`       | The snapshot no longer shows the resource     |
| `invalid`     | A creation draft the definition rejects       |
| `ended`       | The hook unmounted or its target changed      |

A sent command always resolves its outcome, also after a target change.
Neither `useFieldUpdate` nor `useContextUpdate` guarantees stable identities
for row wrappers or commands returned by `for(...)`; do not treat them as stable
effect dependencies. A retained row command keeps its original target and
snapshot and sends nothing once that target or hook lifetime has ended.
`useCreation`'s `change` and `create`, `useList`'s `reload` and `cancel`, and
`useSelection().select` retain their identities for their target and definition
(and creation address/form ID, where applicable).

### Renaming one value in a row

To rename one text value in its row, such as a shopping item, compose the
row's `useFieldUpdate` command with the UI kit's `InlineTextEdit`, the
leave guard and the row's notice instead of opening a `ResourceEditor`. The
[app-ui README's `rename-row.tsx`](../packages/app-ui/README.md#renaming-in-a-row)
is the complete, tested shopping list; its `useRename` holds the rule every
rename of the app shares, and the core is:

```tsx
const edit = useRename(row, rename, setRename, list.state.kind === 'loading');

<InlineTextEdit
  label={`${t.rename}: ${row.data.title}`}
  value={rename.text}
  onChange={(text) => setRename({ ...rename, text })}
  onSave={async () => {
    if (edit.invalid) return setError(edit.invalid); // the app validates
    setSaving(true);
    const result = await edit.save(); // from the row's current snapshot
    setSaving(false);
    if (result === 'done') close(); // otherwise the draft stays
  }}
  onCancel={close}
  onDismiss={park} // or close, or keep it open: the app's policy
  returnFocus={() => trigger.current?.focus()}
  pending={saving}
  readOnly={edit.readOnly}
  error={error}
>
  {edit.notices}
</InlineTextEdit>;
```

- **The app keeps** the trigger (the name as a button, a menu item, a deep
  link beside it), the field it writes and its validation, the draft and its
  policy, and its own list actions. Offer the trigger only with
  `useWorkflowAccess().write`; without it the name is text.
- **Save writes only over the name the person saw.** Keep with the draft
  the name it continues from (`seen`): the one the row showed when the
  rename opened (`row.data.title`, which already shows a name just saved),
  or the one the person last reviewed. Save writes from the row's current
  snapshot, and only while that shows `seen`; the SDK then guards the name
  up to the write, and a change on the Pod meanwhile is `changed-on-pod`.
  Never write from a snapshot that shows another name: its write would take
  the other writer's name as what the person saw and overwrite it without a
  question. A newer name that the list reads, after a refresh, the row's own
  tick or another client's rename, keeps Save unavailable and is shown in
  the field until the person continues from it. Acknowledging a checked
  `changed-on-pod` continues from the version the check compared, not from
  whatever the list shows by then: a rename after the check is shown as
  well. A failed list read keeps the newer name and its way out; show it
  with `<LoadNotice state={list.state} reload={list.reload} />`. Keep `seen`
  exactly as read for this comparison, but tell a change by comparing the
  trimmed text with the trimmed `seen` (`edited`): a stored name with spaces
  around it, opened and left, is no change and is never rewritten. Keep
  this rule in one place, as `useRename` does, for every rename of the app. A refusal keeps the draft and the field open with the notice;
  the person may save again. Never resend on any other result.
- **Leaving is a dismissal, not a save.** A press beside the field or Tab
  past it calls `onDismiss`. Park a changed draft, as the README example does
  with a "Not saved" mark and the next rename resuming it, and drop one whose
  trimmed text still equals the trimmed `seen`: a parked copy of the old name would
  later show as unsaved after a rename elsewhere. Guard every changed draft,
  open or parked, with `useDraftGuard(dirty, discard)`, comparing it with
  `seen`, so changing the list or the Pod asks first, also while the list
  cannot be read (`list.data` is undefined after lost read access). An item
  is gone only when a complete read (`skippedRecords.length === skipped`)
  neither lists it nor skips it: an item whose name was cleared elsewhere is
  skipped, not removed.
- **Focus.** Save, Cancel and Escape return the focus to the trigger through
  `returnFocus`, also after a slow save; a person who moved on meanwhile keeps
  their focus. A trigger that the field replaces is focused after the app's
  render, so keep its element by ref.
- Pass the notices (the row's, and the newer name to review) as `children`
  while the field is open and keep them in the row while it is closed, so
  their controls are part of the field. Name the
  input, the trigger and the row's other controls with the item's name in the
  app's language; Save and Cancel take the SDK's texts.

### Editing a form: useResourceEditor

`useResourceEditor(iri, definition)` manages subscription, access and disposal;
`<ResourceEditor editor={editor}>{(draft, change) => …}</ResourceEditor>`
supplies save, delete, discard and comparison controls around your inputs.

- `change` takes a partial draft for an original `fields()` definition; copied
  or arbitrary definitions keep complete-draft replacement and typing,
  including unions.
- **Delete** asks in a modal dialog (`controls.confirmRemove`, role
  `alertdialog`); only its **Delete** sends one conditional `DELETE` of the
  version shown. Cancel or Escape keeps draft and target; any newer editor state
  withdraws the question. Headless `editor.remove()` stays direct.
- The actions follow the SDK's confirmations and the UI kit's `DialogFooter`
  in DOM order, so keyboard and assistive technology read them the same way:
  **Delete** first, set apart at the start of the row, **Check again** while
  the editor is blocked, then **Cancel** (or **Discard changes**) and
  **Save** last. Actions that do not fit wrap to further rows at the end.
- A save or delete that meets a change on the Pod, or whose answer was lost,
  opens a review before the fields (`data-sempods-ui="review"`), a region
  named by its heading, which names the decision ("Keep your changes or use
  the pod's version?"). Below it, the fields that differ, the edited ones
  first, show each draft value beside the current one: stacked when narrow,
  in two columns where the review is at least 34rem wide. **Show all fields**
  lists every field. For an original `fields()` definition the editor knows
  which fields the person edited (`review.edited`); a differing field they
  did not edit says that continuing keeps the Pod's value. Its actions,
  **Check current version**, **Use the pod's version** (`editor.discard()`,
  once the current version was read, unless it shows what an unconfirmed
  save sent and the draft still matches it) and **Continue with my
  changes**, stay at the bottom of the view while the review is in it; below
  30rem high they scroll with it, unless they fit in one row. Save stays
  disabled until Continue.
- After the person's own Save or Delete opens the review, its heading scrolls
  to the top and takes the focus; it reads the explanation as its
  description, which is not announced again. Any other review is announced
  as an alert and takes no focus: one that a read opens (`refresh()`, or the
  read after a stored save), one that opened while the editor was hidden or
  another editor was shown, one whose heading could not take the focus, and
  one shown again with another, a hidden or a remounted editor. When the
  explanation the heading read changes later (what **Check current version**
  found), the change is announced. Continue moves the focus to Save, or to the first
  field when nothing is left to save; **Use the pod's version** moves it to
  the first field, and **Check current version** keeps it.
- In place (for example in a row) pass `onClose={() => select(null)}`: it shows
  **Cancel** instead of **Discard changes**, Cancel discards and closes, and a
  confirmed save or delete closes it; refusals, conflicts and unconfirmed
  answers keep it open. Escape anywhere in the editor, in its fields and on its
  own buttons, closes too, but with unsaved changes it first
  asks "Discard unsaved changes?", as closing the row, switching rows or
  Contexts, or an enclosing app dialog's × does. The editor keeps that Escape
  from reaching an enclosing dialog; Escape and Enter inside a nested dialog,
  popover or portal in the fields (a date chooser) belong to it alone and
  neither discard nor save the parent draft.
- `presentation` sets only the frame, never these semantics. `'card'` (the
  default with `onClose`) is the quiet tinted card for a row. `'plain'` has no
  frame, for a routed screen or an app dialog that frames the form already:
  the fieldset's direct children stack 12px apart, SDK-styled inputs keep their
  6px gap below a label text but no trailing margin, and the actions start 24px
  below the last field, also after an app-owned control. Lay out a richer form
  in one app grid as the fieldset's child; no SDK margin reaches into it.
- In a host frame, `'plain'` actions are the frame's footer. A frame is an
  element with `data-sempods-frame`, such as app-ui's `ScreenDialog` content.
  It states its padding in `--sempods-frame-left`, `--sempods-frame-right` and
  `--sempods-frame-bottom`, safe-area insets included, and its surface in
  `--sempods-frame-bg`. Each token defaults to `0px`, or to `--sempods-bg` for
  the surface. The row stays a fixed row at the frame's bottom edge while the
  content scrolls. Its divider (`--sempods-line`) spans the frame's padding to
  both edges, and its actions are inset by that padding again, so they line
  up with the fields. Make the editor the frame's one plain editor and its last
  content, spanning its width. The row then covers the frame's bottom space,
  so an app frame keeps that space as its last box rather than as
  `padding-bottom`; otherwise the row stops short of the edge. Content after
  the editor, or an outcome notice after the row, keeps that space below
  itself. The frame scrolls a focused field clear of the row's height, also
  when its actions wrap to more rows: the editor measures the row and sets it
  on the frame as `--sempods-frame-footer`, its `scroll-padding-bottom` (one
  row until measured). Below 20rem high the row scrolls with the content and
  nothing is reserved. A
  message that appears while the editor shows scrolls into view, smoothly
  unless the person prefers reduced motion, and the focus stays where it is:
  each save or delete outcome with a notice (such as "not saved", or a
  non-quiet "Saved"), a review that a read opens (whole, or from its top
  where it is taller than the frame; after a stored save, instead of its
  "Saved") and a problem. Typing during a review or
  comparing again does not scroll. The review's actions stay above the row,
  never over it. Below 20rem high (a phone in landscape with its keyboard)
  the row scrolls with the content, so it never covers the focused field.
- The app controller owns the editor, not the component: hiding the screen
  (`<Activity mode="hidden">`) or mounting it again keeps its draft, a pending
  save with its outcome, an open review and its leave guard, and the same
  editor comes back. A guarded change asks about unsaved work also while no
  screen shows it. This holds for `useContextEditor`'s editor too.
- Enter in a text field saves when Save is enabled; Delete is the last action.
  A `<label>` whose direct child is a native checkbox or radio is its 44px
  target. A checkbox whose input is not the label's direct child, such as
  app-ui's `Checkbox` (React Aria's hidden input), keeps its own box and
  target there. Labels and accessibility of custom fields stay the
  app's job.
- Feedback applies only to the state it settled on: a newer dirty draft is
  never labelled saved.

### Notices: UpdateNotice

`<UpdateNotice {...notice} />` shows every write outcome with its controls.
An unconfirmed write stays visible until resolved and is never replayed automatically.

- `quiet` (also on `ResourceEditor`) hides confirmed `saved`, `created` and
  `removed` when the changed row is the confirmation; refusals, conflicts, a
  save beside another change and unconfirmed outcomes still show.
- With read access, its comparison reads the captured subject and shows the
  observed values or absence. A successful check enables acknowledgement.
  A present resource the definition cannot read sets `unreadable`. Pass
  `labels={{ title: 'Task' }}` to name fields; values are localized.
- The comparison shows structured draft values as they are, in `UpdateNotice`
  and in `ResourceEditor`'s review alike: a `TextVariant` with its language
  tag, and a conflict (several values in one language) as the list of all of
  them. No value (a missing field, `null`, an empty list) reads differently
  from empty text, and lists and nested objects show their parts. Keep such
  values in the draft as read; do not flatten them for the comparison.
- `valueLabels` (on both) names a field's enumerated values in the
  comparison, by field and exact string value, as the form's own select shows
  them: `valueLabels={{ status: { open: 'Offen', done: 'Erledigt' } }}`. It
  applies to a string field and to the string items of a list field; an
  unlisted value shows its code. On `ResourceEditor` the keys are typed by the
  draft. The draft and the observed data keep their codes; do not translate
  them for the review.
- `checked` decides the acknowledgement button; pass it through to a custom
  recovery UI (without it, a caller keeps the state set by its `onCheck`).
- Lost read access clears comparison values, `checked`, `outcome.current` and
  `desiredObserved`; a new check is needed. Lost write access keeps evidence.
  Outcome, locked draft, captured IRI and leave guard always remain.

Creation, row and bound-editor feedback on one target follow one rule: a
success retires when another such write starts (through any handle of the
target) and is not shown if one started while it was pending; a failure stays
until its source acts again; `unconfirmed` and `changed-on-pod` stay until
checked and acknowledged. Client-sdk writes and unbound editors take no part.

### Selection: useSelection

`useSelection<T>()` gives `selected` and a guarded `select(value)`;
`select(null)` closes. Row navigation leaves only editor guards: list writes,
creation drafts and uncertain outcomes stay. Put app-local screen state inside
`TargetScreen` to reset it per target.

### App texts: useMessages

The app's texts follow the provider's language with one catalogue defined
outside components. German is optional; when given it needs every key:

```tsx
const text = {
  en: { add: 'Add', left: (n: number) => `${n} left` },
  de: { add: 'Hinzufügen', left: (n: number) => `${n} offen` },
};

function Composer() {
  const m = useMessages(text);
  return <button>{m.add}</button>;
}
```

Reuse SDK texts where they fit (`useSdkLocale().messages.controls`, for
example `remove`). SDK texts and formats: [messages and language](#messages-and-language).

## Part 3: Contexts

### Choose the app shape

- **One Context:** chosen once in `AppAccess`, or fixed by `preset.contextIri`.
- **Switch Contexts, act in the selected one** (task lists in the header):
  [`useContexts()`](#apps-that-switch-contexts).
- **Read all Contexts, write in one:**
  [Pod overview](#pod-overviews-with-contexts-on-demand) plus `useCreation`
  (selected Context, or a fixed one with `context`).
- **Write into several Contexts** (a shared task with a private note): one
  `useCreation` per Context with `context`, one after the other, as in the
  [task-with-note recipe](../examples/todo/recipes/task-with-note.tsx). There is
  no transaction across Contexts; each part reports its own outcome.
- **Pod overview with edits:** [editing an overview row](#editing-an-overview-row).
- **Combined overview with an area filter:**
  [a view-only area filter](#a-view-only-area-filter).

### Apps that switch Contexts

```tsx
const lists = useContexts();
// lists.contexts: [{ iri, name, label, contextLabel, qualifier?, writable }]
// lists.selected: the selected one or null
// lists.select(iri): guarded; resolves false when refused or not selectable
// lists.loading / lists.failed / lists.retry(): catalogue state
// lists.canShare / lists.share(): ask the Pod to share more Contexts (never rejects)
// lists.shareProblem: why the last share failed before the Pod, or null
```

- Mount it outside `TargetScreen`, so it can select before a view exists. It
  loads the catalogue in both modes, reads up to 20 labels once and keeps known
  Contexts during a reload. Equal names add the short name ("Tasks · work"),
  then the IRI. For display, `contextLabel` is the label (or readable last
  segment) alone and `qualifier` is set only where that would repeat within
  the Pod: the short name, then the path below the Pod, then the IRI.
  `label` joins both (`Tasks · work`) and is unique within the Pod.
- Without a remembered or preset Context it selects the first writable, else
  the first readable; an exact preset keeps only its Context.
- `select` and `share()` run under the leave policy; `share()`
  [changes sharing](#changing-what-the-app-may-access) on the Pod's consent
  page.
- `share()` never rejects, so `void lists.share()` is safe. `false` means
  the page did not leave: declined, another change running, or a failure
  before the Pod. `shareProblem` holds that failure, or stays `null` when the
  person declined; after a confirmed leave question the SDK's confirmation
  reports the failure instead.
- `canShare` only says whether there is a connection to ask. Like any
  [own control](#custom-layouts-without-appaccess), a menu entry also stays
  disabled while `changing` or `confirmingLeave` and until
  `startup.storage === 'durable'` (all from `useAppState()`).
- Several components may call the hook, for example an own menu beside
  `ContextSwitch`, which calls it too: the initial selection and the label
  reads still happen once.
- While mounted, `AppAccess` shows no chooser (only its loading status until
  the hook selects), unless a kept selection loses access. Management still
  lists every readable Context with its access. Sign-in, recovery, **Change
  access …** and **Remove from this device** stay in `AppAccess`.

The [TODO example](../examples/todo/src/app.tsx) puts `ContextSwitch` (below)
in its header and opens **Pods & access** from it.

#### One chooser across Pods

For the default UI, use `ContextSwitch` from `@sempods/app-ui`. It
supplies Pod groups, a trigger with the Context and, once a second Pod is
connected, its Pod, a **Read only** mark on Contexts the app cannot change,
per-Pod recovery and guarded selection feedback.

The chooser selects a Context; it does not manage access. Changing what is
shared, connecting another Pod and signing out stay in `AppAccess`. With
`onManage` the chooser's menu ends with the way there: **Pods & access**
(`controls.dataAccess`), also without a Pod or while one is unavailable. The
entry only calls the app; it asks for no consent, signs in nowhere and selects
nothing. Pass the chooser's button (`ref`) to `AppAccess` as `focusTarget`,
since the entry has left with the menu by the time management closes. Leave
the same entry out of the app's `HeaderMenu` while the chooser is shown; an
app without a chooser keeps it there.

The one sharing action in the chooser is contextual: a Pod that loaded and
shares no readable Context offers **Share contexts …** for exactly that Pod. A
Pod that is still loading, failed or signed out is not empty and offers its
retry or sign-in instead. An app may still offer its own entry, such as
**Share another list …** in its menu, with `useContexts().share()` beside the
chooser ([changing sharing](#changing-what-the-app-may-access)).

```tsx
import { useRef, useState } from 'react';
import { AppAccess } from '@sempods/app-sdk/react';
import { ContextSwitch } from '@sempods/app-ui';

// Mount in the header, outside TargetScreen. AppAccess owns sign-in and management.
export function ListHeader() {
  const [managing, setManaging] = useState(false);
  const lists = useRef<HTMLButtonElement>(null);
  return (
    <>
      <ContextSwitch
        ref={lists}
        title="Groceries"
        label="List"
        texts={{ shareContexts: 'Share lists …' }}
        onManage={() => setManaging(true)}
      />
      <AppAccess
        appName="Groceries"
        open={managing}
        onClose={() => setManaging(false)}
        focusTarget={lists}
      />
    </>
  );
}
```

`label` names a Context in the trigger's and menu's accessible names. The
adapter's own messages say "context" until the app names its Contexts in
`texts`, as strings in its current language: `shareContexts`, `chooseContext`
(the trigger while nothing is selected), `contextsLoading`, `contextsFailed`,
`contextsEmpty`, `switchUnavailable`, `actionNotCompleted` and `noPods`. Each
one left out keeps the English or German default, so a German shopping app
writes the gender and plural it needs:

```tsx
<ContextSwitch
  title="Einkauf"
  label="Liste"
  texts={{
    shareContexts: 'Listen freigeben …',
    chooseContext: 'Liste auswählen',
    contextsLoading: 'Listen werden geladen …',
    contextsEmpty: 'Keine lesbaren Listen freigegeben.',
    switchUnavailable: 'Diese Liste ist gerade nicht verfügbar.',
  }}
/>
```

For a view that combines Contexts, the same component takes a `filter`
instead of selecting: [a choice that only filters](#a-choice-that-only-filters).

For a custom presentation, `usePodContexts({ podNames })` supplies the facts.
`pod.label` is the configured name as given, else the host and decoded path
without scheme and terminal slash; where that fallback would equal another
Pod's label, it is the exact address. In a Pod section, show
`choice.contextLabel` and, when present, `choice.qualifier` more quietly;
equal names on different Pods get no qualifier, since their sections differ.
`choice.label` joins both and is unique within its Pod, without adding that
Pod. A standalone trigger shows the Context above `choice.podLabel`, and its
accessible name keeps both (`List: Tasks · work · Privat`).
`pod.podUrl`, `choice.podUrl` and `choice.contextIri` retain exact identities
for details; no app should strip suffixes from `name` or construct targets
from labels. A supplied name ending in `/` is not an address to normalize.
The existing `name` fields keep their previous behavior for compatibility.

`select(choice)` (also `useApp().selectTarget`) switches Pod and Context in
one guarded step. A custom presentation must implement the complete feedback
contract below; the standard component already does so.

- `pods` keeps each connection's `status`: its session while it is not signed
  in (`signed-out`, `restoring`, `leaving`, `ended`), else its catalogue
  (`unknown`, `loading`, `ready`, `failed`). An ended or restoring Pod is not an
  empty one; `retry()` restores a `restorable` session or reloads the catalogue.
- Names work as in `useContexts`; names still equal across Pods add the Pod's
  name ("Shopping · Bob"). `key` is stable for React keys. Known entries stay
  while a catalogue reloads or after it failed, but only `selectable` ones
  (signed in with the required access, listed as readable, allowed by an exact
  preset) can be selected. Labels are read once per Pod, not again on token
  renewal.
- `select` resolves a `TargetSelection`: `selected`, `declined`, `blocked`
  (a pending write, another change or a Pod's pending sign-in redirect) or
  `unavailable` with a `reason`. It asks at most once about drafts and
  unconfirmed writes; a Pod change leaves guards as `selectConnection` does,
  the same Pod as `selectContext`. The Context is
  selected on the target Pod before it becomes active, so no screen ever sees
  that Pod with its previous, possibly writable, Context. A target whose Pod,
  sign-in or listing disappears while the person is asked withdraws the
  question and switches nothing.
- Unlike `useContexts` it selects nothing by itself; the runtime restores a
  remembered or preset Context. While mounted, `AppAccess` shows no chooser.

#### Naming a row's source

A view that combines Contexts or Pods (an overview from `usePodList`, rows
of several connected Pods) names where each row comes from. Read those names
with `useContextSources`, not `usePodContexts`: it chooses nothing, so
`AppAccess` keeps its own chooser where a Context flow needs one.

```tsx
import { useContextSources } from '@sempods/app-sdk/react';

// Once per screen; the same podNames as the app's ContextSwitch.
const sources = useContextSources({ podNames });
// Per row: { context, connection? }, as usePodList or a read per connection
// gives it; without `connection`, the active one.
const source = sources.of(row);
// source: { text, tint, label, podLabel, podUrl, contextIri, key, writable, … } or null
```

- `source.text` is the row's source as the view shows it: `label` ("Tasks ·
  work") while one connection is listed, and `label · podLabel` ("Tasks ·
  work · Alice") on every source once more are, as the `ContextSwitch`
  trigger names its selection. It counts listed connections, not their state,
  so the text does not change when another Pod's Contexts load. Never build
  it from IRIs or `name`.
- `of` returns `null` while that connection's catalogue does not list the
  Context: before it is read, once the connection signs out or ends, and for
  a Context an exact preset leaves out. Show nothing or a placeholder then. A
  source keeps its text while its catalogue reloads or after a failed reload.
- `sources.listing(row)` says whether the row's Context can be read, as far
  as is known: `listed` when `of` names its source; `unlisted` when the
  connection's last catalogue (also one kept while it reloads or after a
  failed reload) does not list it, an exact preset leaves it out, or the
  connection no longer reads and cannot be restored, or is gone; `unknown`
  before a first catalogue read, while the session restores or leaves for a
  sign-in, and after it ended `restorable`. Under `signIn: 'optional'` or
  `'none'` a connection that signs out reads on anonymously, so its rows
  follow that catalogue. Hide a row only when it is `unlisted`.
- `source.tint` is a decorative index from 0 to 7 for a colour. It comes from
  the Pod's address and the Context's IRI, and up to eight Contexts of one
  Pod get different indexes. Sorting, labels, write access and a reload do
  not change it. A Context the Pod starts or stops listing (sharing changed,
  or the last connection listing it signed out) can move another one whose
  index it collides with. The text stays the identity; a colour only
  decorates it.
- `sources.pods` and `sources.choices` list every readable Context as
  `usePodContexts` does, for example for a filter. There is no `select`:
  naming a source never chooses one.
- `SourceBadge` from `@sempods/app-ui` shows a source: the text, a quiet
  tint and no actions. Use the same badge under the row's title, in its
  details, beside each area of a grouped confirmation
  ([several rows from one decision](#several-rows-from-one-decision)) and as
  the selected value of a labelled destination control ("Save in"). Its
  README's destination control lets the trigger grow so a long name wraps.
  Beside it, mount `ContextSwitch` with a
  [`filter`](#a-choice-that-only-filters), or without one only where the app
  works in a selected Context.
- It reads what `usePodContexts` reads: under `contextSelection="on-demand"`
  each signed-in connection's catalogue and the labels of up to 20 Contexts
  per Pod, shared with every other reader of the same labels. An overview
  that otherwise reads with `usePodLoad` alone, without catalogue requests,
  gains these.

#### A choice that only filters

A view that combines Contexts or Pods can offer **All** or one of them in its
header. `useContextFilter` holds that choice, and `ContextSwitch` shows it
with the same trigger, Pod groups, **Read only** mark and per-Pod recovery:

```tsx
import { useContextFilter } from '@sempods/app-sdk/react';
import { ContextSwitch } from '@sempods/app-ui';

// Once per screen, passed down: each call holds its own choice.
const filter = useContextFilter({ podNames });

<ContextSwitch
  title="Tasks"
  label="Area"
  texts={{ allContexts: 'All areas' }}
  filter={filter}
/>;

const visible = rows.filter(filter.shows);
```

- **It selects nothing.** Choosing changes neither the selected Context nor
  the active Pod and asks no question about drafts, so the write target stays
  as it is, and `AppAccess` keeps its chooser. Creating still needs a concrete
  destination ([a view-only area filter](#a-view-only-area-filter)). Use
  `contextSelection="on-demand"`.
- **`filter.shows(row)`** takes `{ context, connection? }` as
  `sources.of(row)` does. With one Context chosen, only its rows show. With
  all, a row shows unless `sources.listing(row)` is `unlisted`. Use it for
  every list, count and bulk action of the view.
- **`filter.sources`** is what `useContextSources` returns, to name rows;
  **`filter.chosen`** is the chosen source, or `null`. `filter.choose(source)`
  and `filter.choose(null)` serve an app's own control.
- **Every listed Context can be chosen**, also an empty or a read-only one,
  and one kept from the last catalogue read while its Pod reloads or after
  that failed.
- **The choice is remembered** on this device like the selected Context
  (`preferences`; `null` disables it), each tab's own first. The first visit
  shows all. A Context of a Pod
  [listed in this page only](browser-runtime.md#apps-without-sign-in)
  is not remembered. `filter.waiting` is true until the chosen Context's Pod
  has restored its session and listed its Contexts, after a reload and when
  its session ends under `signIn: 'optional'`: show that the view loads, not
  an empty list, and pass no rows as `shown` to `UnresolvedNotices` meanwhile,
  so the notice of an unconfirmed write stays reachable.
- **A chosen Context that goes away** returns the view to all, never to
  another Context: its Pod stopped sharing it, was signed out or removed, or
  cannot be reached. `filter.gone` is true until the next choice, and
  `ContextSwitch` announces it below the trigger (`texts.contextGone`). The
  view does not move back by itself. One the Pod no longer shares is
  forgotten; one whose Pod was only signed out or unreachable is tried again
  at the next start, also when only the Pod's public Contexts were read
  meanwhile.
- With `filter`, `podNames` belong to the hook; `onManage` and `ref` work as
  [without it](#one-chooser-across-pods). Two more texts apply:
  `allContexts`, by default "All contexts", and `contextGone`.

### Changing what the app may access

The Pod's consent page is where the person shares more Contexts with this app,
or fewer. Signing in, changing sharing and asking for named Contexts are
separate requests:

- **Sign in** (`connect()`, `authorize(id)`) lets the Pod reuse the grant this
  app already has, so it may return at once without asking. Startup never
  authorizes at all: it restores a saved session, renewing it with its refresh
  token when due, and offers recovery when that fails.
- **Change access** (`authorize(id, { intent: 'change-sharing' })`) asks the
  Pod to show its consent page even when it could reuse the grant
  (`prompt=consent`). Only that one request carries it; later sign-ins and
  startups do not. The new choice replaces the one before.
- **Named Contexts** (`authorize(id, { access })`, or `connect(url, { access })`
  for a first sign-in) ask about exactly the Contexts and permissions the app
  lists and keep every other grant, on Pods that take such requests
  ([ask for named Contexts](browser-runtime.md#ask-for-named-contexts)). No
  standard control sends this request; it is for the app's own.

The standard controls already change sharing: **Change access** in
[`AppAccess` management](#pods--access-management), in the gate when
required feature scopes are missing and in
[`PodChooser`](#adding-another-pod-while-signed-in) for a Pod already signed
in, **Share contexts …** in
[`ContextSwitch`](#one-chooser-across-pods) for a Pod without readable
Contexts, and `useContexts().share()` for an own control.
Their **Sign in** entries stay sign-ins. For another connection, or your own
label, a guarded action:

```tsx
import { useState } from 'react';
import { useApp, useAppState, useSdkLocale } from '@sempods/app-sdk/react';

export function ShareAnotherList({ connectionId }: { connectionId: string }) {
  const app = useApp();
  const { changing, confirmingLeave, signIn, startup } = useAppState();
  const { error } = useSdkLocale();
  const [problem, setProblem] = useState<string | null>(null);
  if (signIn === 'none') return null;
  return (
    <>
      <button
        // Until startup storage is durable, no sign-in can be prepared.
        disabled={changing || confirmingLeave || startup?.storage !== 'durable'}
        onClick={() => {
          setProblem(null);
          app
            .authorize(connectionId, { intent: 'change-sharing' })
            .catch((cause: unknown) => setProblem(error(cause)));
        }}
      >
        Share another list
      </button>
      {problem && <p role="alert">{problem}</p>}
    </>
  );
}
```

- It runs under the leave policy, like choosing another Pod: with a draft or
  an unconfirmed write the person is asked first. Declining resolves `false`
  and changes nothing.
- A failure before the Pod (discovery, storage) rejects; the session, the
  selected Pod and Context stay as they were. Show it with
  `useSdkLocale().error`. After a confirmed leave question it resolves
  `false` instead, and the SDK's confirmation reports the failure.
- Otherwise the page leaves for the Pod: the connection is `leaving` and the
  content inert. Until the page has left, `share` and the other connection
  actions resolve `false`, also for another Pod, so none replaces that
  redirect. After consent the app returns to `returnTo`, the new grant
  replaces the old one and that Pod is the active one; the catalogue is read
  again, and the remembered Context is selected while it stays readable.
- Meanwhile the session keeps working in the app's other tabs, and coming
  back without consenting restores it at once. Cancelled, declined or failed,
  the session stays in use (`startup.resumed`). After a cancel or decline a
  notice says neutrally that the change was not confirmed: the Pod may still
  have removed access, which its next renewal shows. A failure names its
  cause; after a request for named Contexts it says neutrally that the Pod did
  not confirm the access, unless the provider needs a step first or is
  unavailable. If the person had already approved, startup first checks that
  the Pod still accepts the session, for at most 15 seconds.
- Leaving for the Pod is real navigation. Drafts and other in-memory state do
  not survive it, which is why the leave policy asks. Going back may restore
  the page from the browser's back/forward cache; do not rely on it.

This grants **this app** access. Choosing a Context already shared with it is
`select`, and inviting another person to a Context happens in the Pod's own
sharing settings, not through this app.

### Creating in an explicit Context

`useCreation(definition, { initial, collection, context })` binds `context`
with `runtime.bindContext` once startup has settled and demands catalogue
discovery (no selection) to learn its write access. `refused` means the Context
is not on the active connection's Pod, or not an exact preset's; nothing is
created. Draft and pending or uncertain creation survive Context selection and
row navigation (guard scope `explicit`); connection actions ask first. Without
React, `bindCreation(runtime.bindContext(id, context), definition, draft, {
collection })` captures one creation whose `run()` counts as a write on that
Context.

#### Submit without read access

The [feedback form](../examples/todo/recipes/feedback.tsx) sends one entry to
an inbox with a known Context IRI. Mount it under `SempodsProvider` with
`contextSelection="on-demand"`, outside `TargetScreen`. A write-only inbox
cannot be selected. Pass its IRI as `context` to `useCreation`, enable
submission with `canCreate` and render `<UpdateNotice {...entry.notice} />`
as usual. The SDK reads the catalogue for permissions. It never reads the
submitted resource automatically when sending without read access.

If the answer is lost, the form keeps its draft locked. **Send again** uses
the original Context, IRI, body and create-only condition. A recipient that
has already processed and removed the entry could process it twice. **Close**
discards the local draft and recovery information. The entry may have arrived.

If the Pod answered `412`, the address was occupied. Either this submission
or another one could have used it. Only **Close** remains. If the same view
gains read access, the usual **Check current version** becomes available.
Losing read access after an ordinary submission never enables a blind resend.

For custom controls, `@sempods/app-sdk/react` exports the `WriteOnlyRecovery`
type for `entry.notice.writeOnly`. It supplies the captured `iri`, `onClose`
and, when available, `onSendAgain`. Show the risk of duplicate
processing before offering that action. Calling `create()` on an unresolved
submission still sends nothing. A headless `bindCreation` reports a write-only
`412` as `unconfirmed` with `occupied: true`. Stop there and keep the outcome
unknown.

### Pod overviews with Contexts on-demand

Omit `contextSelection` (or use `'required'`) for a Context-based app. For an
overview, opt in on the provider and mount `TargetScreen` only for a Context
flow:

```tsx
<SempodsProvider runtime={runtime} contextSelection="on-demand">
  <AppAccess appName="My overview" />
  <Overview />
  {editing && (
    <TargetScreen>
      <Editor />
    </TargetScreen>
  )}
</SempodsProvider>
```

`Overview` calls `usePodLoad((pod, signal) => pod.sparql.select(query, { signal }))`
or `construct`; `useAppState().pod` is the same active `BoundPod`.
To read through several connections at once, pass each one's handle instead:
[reads per connection](#reads-per-connection).

- `usePodLoad` infers the handle and data type and behaves like
  [`useLoad`](#load-states); pass the signal to every read and `key` (or call
  `reload()`) when the query's inputs change. Renders, Context switches and
  label updates do not restart it; Pod or session changes retire the loader.
- Startup, restore, reads and recovery send **zero** catalogue or description
  requests in this mode, also with remembered or preset Contexts. `AppAccess`
  hides for usable Pod access and leaves the overview mounted.
- A Pod `403` is `failed`, without catalogue recovery, until an explicit
  `reload()` or the next grant change: changed grants refresh ready results
  and read a failed one again once. Reauthorization creates a new handle and
  loader.
- `TargetScreen` demands the active connection's catalogue as soon as it
  mounts, also before login completes. Then `AppAccess` offers the chooser and
  **Check access**; settled catalogues are reused without retry loops. Opening
  management (`open`) demands discovery but no selection. Custom UI uses
  `useApp().refreshContexts(id)` and the guarded `selectContext`.
- `useWorkflowAccess` stays Context-only (false before a validated view).
  Preset or remembered targets are validated on demand; an unreadable exact
  preset never falls back.
- Context names fall back at once to a readable last path segment; only the
  selected Context's label loads automatically. A custom menu asks for others
  with `useApp().loadContextLabels(id, iris)`: up to 20 readable IRIs of a
  ready catalogue (more reject with `RuntimeError` before any request), results
  in `catalogue.labels`, no retry. Narrow an `unknown` catalogue before reading
  labels. Labels never gate reads, selection or drafts.

The [overview recipe](../examples/todo/recipes/pod-overview.tsx) combines a Pod
SELECT, a later Context-bound creation form and editing a row.
To show the terms such a SELECT returns, with labels, dates and web addresses,
see [RDF values](rdf-values.md).

For items of one type, `usePodList(definition)` does the reading across
Contexts. The definition needs a `type`:

```tsx
const overview = usePodList(taskFields);
// overview.data?.items: [{ context, snapshot }] from every readable Context
// overview.contexts: [{ context, name, state, problem, retry }] per Context
// overview.complete: false until every Context that holds the type was read
<LoadNotice {...overview} />; // also "1 of 3 lists could not be read" + retry
```

- It asks the Pod once which Contexts hold the type
  (`SELECT DISTINCT ?graph`). It then lists each one the catalogue marks
  readable with `listSubjects`, at most four at a time, so the items are real
  snapshots of their own Context.
- Unlike `usePodLoad`, it demands the catalogue, because readability decides
  which Contexts it reads. The load costs 1 catalogue request, 1 discovery
  query and 1 read per Context.
- A Context that fails, is not readable here (`problem: 'unreadable'`,
  `'discovery-failed'` or `'refused'`) or lost read access does not hide the
  others. Its items leave the list, `complete` turns false, and `LoadNotice`
  names how many are missing, with a retry of just those.
- A confirmed write of this app re-reads its Context. A write anywhere on the
  Pod, such as the first item created in another Context, also runs the
  discovery again. Back in the tab or app, everything reads again. Items other
  apps add to a new Context appear then, or after `reload()`.
- Its rows are changed in one click with
  [`useContextUpdate`](#one-click-overview-rows), or edited in full through
  [editing an overview row](#editing-an-overview-row).

### One-click overview rows

`useContextUpdate(definition)` is to `usePodList` what `useFieldUpdate` is to
`useList`: each row is written in its own Context, from the snapshot the list
read.

```tsx
const list = usePodList(taskFields);
const overview = useContextUpdate(taskFields);
list.data?.items.map((item) => {
  const row = overview.for(item); // { data, timestamps, context, canMutate, notice, problem, update, remove }
  return (
    <li key={`${item.context} ${item.snapshot.iri}`}>
      <Checkbox
        aria-label={row.data.title}
        isSelected={row.data.done}
        isDisabled={!row.canMutate}
        onChange={(done) => void row.update({ done })}
      />
      {row.data.title}
      <UpdateNotice {...row.notice} />
    </li>
  );
});
<UnresolvedNotices of={overview} shown={list.data?.items} />;
```

- Row semantics match `useFieldUpdate`: `changed-on-pod`, `unconfirmed` with
  check and acknowledgement, a confirmed update shown at once on a locked
  (spent) snapshot until the list reads again. Nothing is resent.
- Each resource has its own write lane, owned by the app controller per
  Context: rows in several Contexts can be written at once, and an
  unresolved write keeps its notice and leave guard while its row is not
  rendered or the screen is hidden. `unresolved` lists `{ context, iri }`;
  `for({ context, iri })` gives the notice of one whose row is gone.
- The SDK binds each Context, demands the catalogue and knows the write rights;
  the selected Context and its drafts stay as they are. `row.problem` says why
  a Context is not available here, with SDK texts in
  `messages.contextProblems`.
- The guards survive row navigation and Context selection; connection actions
  ask first. Another active connection retires them, unless the rows are
  [bound to their own connection](#rows-of-several-connected-pods).

See the [one-click recipe](../examples/todo/recipes/overview-toggle.tsx).

### Rows of several connected Pods

An overview across connected Pods, such as one task queue from every
readable connection, reads each Pod on its own
([reads per connection](#reads-per-connection)) and keeps which connection a
row came from. Pass that connection with the row, and the row is written or
edited there, whichever Pod is active:

```tsx
// Fragment: `rows` are { connection, context, snapshot }, each read in its
// Context through `runtime.bindContext(connection, context)`.
const overview = useContextUpdate(taskFields);
const edit = useContextEditor(taskFields);
rows.map((item) => {
  const row = overview.for(item);
  return (
    <li key={`${item.connection}\n${item.context} ${item.snapshot.iri}`}>
      <Checkbox
        aria-label={row.data.title}
        isSelected={row.data.done}
        isDisabled={!row.canMutate}
        onChange={(done) => void row.update({ done })}
      />
      {row.data.title}
      <button
        onClick={() =>
          void edit.open({
            subject: item.snapshot.iri,
            context: item.context,
            connection: item.connection,
          })
        }
      >
        Edit
      </button>
      <UpdateNotice {...row.notice} />
    </li>
  );
});
<UnresolvedNotices of={overview} shown={rows} />;
```

- The write uses the row's own snapshot evidence in that connection's
  Context, with the same conditional writes, `changed-on-pod`, `unconfirmed`
  recovery, spent snapshots, drafts and reviews as for the active
  connection. Nothing selects that connection, changes its Context or the
  destination of a creation, or switches the active Pod.
- Its work stays with its connection. Switching the active Pod neither asks
  about it nor retires it, and its pending write does not block that.
  Signing out or removing that connection, and any sign-in, ask first
  ([which actions](#selection-and-draft-lifetime)). A new sign-in or removing
  the connection ends that work, also an editor on screen; a session that
  ends by itself keeps it, as for the active connection.
- `unresolved` lists such resources with their `connection`
  (`{ connection, context, iri }`), and `for` of that entry gives its notice.
  The same subject IRI read from two connections is two resources; key rows
  by connection, Context and IRI, and pass `connection` in `shown` too.
- `row.problem` and the editor's `problem` use that connection's catalogue.
  Under `contextSelection="on-demand"` the SDK asks for that catalogue once
  a row or editor of the connection is rendered, and not once none is. A
  connection added again under the same ID waits for a row of its own.
  `AppAccess` keeps presenting the active connection only, also for its rows
  and editors opened with `connection`. After a failed catalogue the app
  offers its own retry, `useApp().refreshContexts(connection)`, or a
  `usePodContexts` group's `retry()`.
- `useContextEditor().open({ subject, context, connection })` opens the
  editor in that connection. It is `retired` only once the connection is
  removed, also when the runtime adds one under the same ID again (the
  default Pod read without a token after `forget`). Opening another row or
  `close()` asks first, as for the active connection.
- While the person is asked, a row whose connection goes or stops reading
  (signed out in another tab) withdraws the question and keeps the open
  editor, as a Context that loses its access does. Another active Pod keeps
  the question.
- A bulk action captures the shown rows' commands and runs them one after
  the other, as [several rows from one decision](#several-rows-from-one-decision)
  describes, stopping at the first result that is not `removed`.
- Use one form per resource. A row with `connection` and the same row
  without it have separate lanes.

### A view-only area filter

A combined overview, such as one task queue across connected Pods, can offer
a header choice of **All areas** or one readable Context, applied to every
list of the view. The [area-filter recipe](../examples/todo/recipes/area-filter.tsx)
composes it from [`useContextFilter` and `ContextSwitch`](#a-choice-that-only-filters),
`SourceBadge` and the row commands above:

- **The filter only filters.** The SDK's selected Context, the write target,
  stays as it is until an operation needs one.
- **One predicate**, `filter.shows`, narrows every list, its counts and its
  bulk action to the visible rows. A failed reload keeps an area that a read
  found gone hidden, and a row whose source the kept listing still names keeps
  its badge. Before a first catalogue read the row stays without a badge. A
  bulk action captures only visible rows (see
  [several rows from one decision](#several-rows-from-one-decision)); pass
  the visible rows to `UnresolvedNotices`, none while `filter.waiting`, so
  hidden rows keep their notices.
- **A read-only area** stays a usable filter: its rows show, and
  `row.canMutate` disables their actions.
- **Links** name a task's source exactly (Pod address, Context IRI, task
  IRI) and resolve only to that source among every connection to that Pod.
  While the Pod restores or reads its Contexts the link waits; a Pod that is
  not connected, failed to list its Contexts or does not list that one is
  said so. A resolved link hands its source and task IRI to the app's
  focused-task view, which reads that task.
- **Creating** asks for a concrete writable destination: the filtered area
  when it is writable, else a "Save in" choice among writable, selectable
  sources, never an implicit fallback. Build that choice like app-ui's
  destination control: its value is the source's badge, and the control and
  its options wrap a long name, where a native select widens to its longest
  option and cuts the Pod off its value on a phone. Once a task is typed, its
  destination is held: a filter change, a reload or lost write access
  never moves it or discards the draft, and the creation keeps it from
  being sent while the area cannot take it. On the active connection,
  `useCreation` with `context` creates there and leaves the selection alone.
  On another connection, `useApp().selectTarget(source)` first makes that
  Pod and Context the active target, guarded, with at most one question:
  creating is the operation that moves the write target.

### Several rows from one decision

One confirmation can delete a set of rows, such as **Clear done tasks**,
in one list (`useFieldUpdate`) or across the readable Contexts of a Pod
(`useContextUpdate`). Both use the rows' own commands:

- When the question opens, capture the shown rows' `row.remove` commands
  (typed `FieldUpdateRow<D>['remove']`; a `ContextUpdateRow` has the same).
  A row completed or added later is not part of the decision. Each command
  deletes only the version its row showed, in the Context where it was read,
  so the same IRI in two Contexts is two rows, and a row reopened elsewhere is
  not deleted.
- Ask in the compact `Dialog` with the SDK's Cancel and Delete
  (`controls.cancel`, `controls.remove`) and the total once in the question.
  Across Contexts, list the areas below it with their counts, and say how many
  read-only rows are kept when there are any; a long list of areas scrolls
  so Cancel and Delete stay on screen. Add text only when it says something
  about the scope the question and counts do not. Cancel sends nothing.
- The question and the summary belong to the authorization they were made
  under: render them in a component keyed by `useAppState().pod?.key`, so
  another Pod, a sign-out or a new sign-in starts afresh, and close the
  question when an area it names can no longer be read. Switching Pods
  retires the previous connection's recovery notices, unless the rows are
  [bound to their own connection](#rows-of-several-connected-pods), as in an
  overview across Pods; render that one outside a component keyed by the
  active Pod.
- Then `await` one command after the other with a progress line, and stop at
  the first result that is not `removed`: a change on the Pod, an unconfirmed
  answer such as a lost response, a refusal, or `not-sent`. Its `reason` says
  why nothing was sent: `busy` when the row's own delete or change started
  meanwhile has no answer yet, `ended` or `unavailable` when the Context, the
  Pod or access changed. Never retry or resend the rest. Report the confirmed
  count, why the run stopped and the unsent remainder. The summary names no
  row: the stopped row's notice does, as long as it may be read.
- While the same Pod connection remains active, a stopped row keeps its
  recovery notice even after it leaves a filtered view. Pass the rows the
  screen shows to `UnresolvedNotices`, for example the done tasks in a
  completed-tasks view.
- A single row is deleted with a plain `RemoveButton`; the bulk action shows
  the kit's `DeleteIcon`, the same glyph. Each button's name says what it
  deletes. Where the same title can be in two areas, the row's `question`
  names its area too, for example `Delete “Shared” from work? This cannot be
undone.`; the app decides which rows the bulk action includes, the areas'
  names and the texts.

The [clear-done recipe](../examples/todo/recipes/clear-done.tsx) covers one
list, the [overview recipe](../examples/todo/recipes/clear-done-overview.tsx)
the Contexts of a Pod; both share the run, its summary and the dialog in
[`remove-rows.tsx`](../examples/todo/recipes/remove-rows.tsx).

### Editing an overview row

A row is a pointer, not an editable snapshot: its subject and its `GRAPH`
Context. `useContextEditor(definition)` edits it in exactly that Context
through an [explicit binding](browser-runtime.md#bind-an-explicit-context),
without changing the selection, so a creation form elsewhere keeps its draft.

```tsx
function Notes() {
  const edit = useContextEditor(note);
  return (
    <>
      <Overview onEdit={(row) => void edit.open(row)} />
      {edit.target && edit.phase !== 'retired' && (
        <section aria-label="Edit note">
          {edit.problem ? (
            <p role="alert">This note cannot be edited here.</p>
          ) : (
            <ResourceEditor editor={edit.editor}>
              {(draft, change) => (
                <input
                  value={draft.title}
                  onChange={(e) => change({ title: e.target.value })}
                />
              )}
            </ResourceEditor>
          )}
          <button onClick={() => void edit.close()}>Close</button>
        </section>
      )}
    </>
  );
}
```

`Overview` passes `{ subject, context }` from a row's IRI bindings, with the
`GRAPH` binding as `context`.

| `phase`       | Meaning                                                                                                                          |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `idle`        | Nothing opened, or `close()` cleared it                                                                                          |
| `loading`     | Startup, sign-in or the catalogue is not settled; no editor starts before startup settles                                        |
| `unavailable` | `problem` is `unreadable`, `discovery-failed` or `refused` (sends nothing); a later catalogue listing the Context still opens it |
| `ready`       | The editor exists; loading, `404`, offline, blocked access and review are its own states, with its retry                         |
| `retired`     | Another connection became active (with `connection`: that connection was removed); never revived, `close()` clears it            |

- `open` needs no `TargetScreen` or selection; it resolves `true` once the
  target is open. `AppAccess` stays hidden while the catalogue loads but shows
  a failure with **Check access**; for `unreadable`, management offers
  **Change access**.
- A Context listed as readable when the row was opened (by a read
  catalogue, or one being read again) must still be listed by a freshly read
  catalogue when the person confirms. Not listed there
  (access revoked, or a sign-out that leaves reading without a token), or a
  failed refresh, withdraws the question: `open` resolves `false` and the
  open editor keeps its draft. While that catalogue is still being read,
  confirming changes nothing.
- Activation needs a successful catalogue listing the Context as readable,
  also on reopening (after a failed refresh: `discovery-failed`). Afterwards,
  lost access or an ended session keep the draft and any unconfirmed review,
  never attached to another Context, connection or subject.
- It is a `connection`-scoped guard: a Context selection leaves it alone;
  opening another row, `close()` and connection actions ask first, and its
  pending write blocks them. With `connection` in the target, of the
  connection actions only those on that connection and sign-ins ask first
  ([rows of several connected Pods](#rows-of-several-connected-pods)).
- Its writes refresh lists and retire success feedback of the same Context's
  selected view, and the other way round.
- A subject in several Contexts gives one row per Context, each with only its
  part: offer "Edit in Home", "Edit in Work"; never merge them.

For a one-click change (ticking a task) use
[`useContextUpdate`](#one-click-overview-rows) instead; `problem` has SDK
texts in `messages.contextProblems`.

### Read arbitrary resources

For resources without a `fields()` definition, use `useLoad(read)` inside
`TargetScreen` with a `ViewRead<T>`: a read-only function
`(view, signal) => Promise<BoundRead<QueryResult<T>>>`, not an OAuth hook. A
`QueryResult` has no `not-found`, so carry absence in the `ok` body:

```tsx
// Fragment: ViewRead from @sempods/app-sdk, JsonLd from @sempods/client-sdk.
/** `null`: no description of `iri` is readable in this Context. */
const resource =
  (iri: string): ViewRead<JsonLd | null> =>
  async (view, signal) => {
    const read = await view.subjects.get(iri, { signal });
    if (read.kind === 'ok') return { kind: 'ok', body: read.body };
    if (read.kind === 'not-found') return { kind: 'ok', body: null };
    return read; // refused, cancelled or invalidated
  };

function Resource({ iri }: { readonly iri: string }) {
  const { state, reload } = useLoad(resource(iri), { key: iri });
  if (state.kind === 'failed')
    return <button onClick={() => void reload()}>Retry</button>;
  if (state.kind !== 'ready') return <p>{state.kind}</p>;
  return state.data ? <pre>{JSON.stringify(state.data)}</pre> : <p>Absent</p>;
}
```

- `key` (a string or number) names the read's inputs: a new value reads again
  without the old data. The latest committed inline `read` is used on every
  (re)load; suspended or abandoned renders never replace the active inputs.
  Reloads from a child layout effect also use that commit's inputs and options.
- A CONSTRUCT needs no wrapping:
  `useLoad((view, signal) => view.sparql.construct(query, { signal }))`.
- `not-found` means absent or hidden in this Context; the two look the same.
- Bodies: [JSON-LD reads](../packages/client-sdk/README.md#json-ld-read-bodies)
  and [Pod SELECT terms](../packages/client-sdk/README.md#reading-across-the-pod).

#### Refresh on return

`useList` reads again when the tab becomes visible; a custom read through
`useLoad` or `usePodLoad` does so only when the app asks. A page that stays
open for hours, such as a feed others publish to, can revalidate on return
with the [foreground refresh recipe](../examples/todo/recipes/foreground-refresh.tsx):

```tsx
const feed = useLoad(readFeed, { retain: true, retry: { transient: 1 } });
useForegroundRefresh(feed, { interval: 5 * 60_000 });
```

- It reads again when the tab becomes visible, when the browser restores the
  page from its back/forward cache, and every `interval` while the page is
  visible; a hidden tab sends nothing. The interval is the app's choice.
- It uses the loader's own `reload`: with `retain` the data stays on screen
  and a failed refresh keeps it beside its notice; `retry` repeats a transient
  failure first. A new target's `reload` is used from then on; unmount
  cleans up.
- Returns that overlap read once, and a running read is not restarted.
- It refreshes ready data and transient failures, never a refusal, which
  waits for the person's retry or a grant change. For several loads, pass
  the recipe's `useOnReturn` a callback that reloads each one whose state is
  `refreshable`.
- Comparing records, scheduling and announcing new content (for example with
  `useNotice`) stay in the app.

### Reads per connection

To show one resource as each connection's Pod sees it, pass that connection's
`BoundPod` from `runtime.bindPod(id)` as the first argument of `usePodLoad`. It
reads with the same loader as the active-Pod form, but only through that handle:

```tsx
// Fragment: `runtime` is the app's one BrowserRuntime; Connection from
// @sempods/app-sdk. describe(iri) is your CONSTRUCT for a validated IRI.
/** Reading (signed in, or without a token): bindPod never throws for it. */
const reads = ({ reading }: Connection) => reading !== null;

function Sources({ iri }: { readonly iri: string }) {
  return useConnections()
    .filter(reads)
    .map((connection) => (
      <Source key={connection.id} connection={connection} iri={iri} />
    ));
}

function Source(props: {
  readonly connection: Connection;
  readonly iri: string;
}) {
  const { connection, iri } = props;
  const load = usePodLoad(
    // Checked again here, so Source stays safe wherever it is used.
    reads(connection) ? runtime.bindPod(connection.id) : null,
    (pod, signal) => pod.sparql.construct(describe(iri), { signal }),
    { key: iri },
  );
  return (
    <section aria-label={connection.podUrl}>
      {load.data && <pre>{JSON.stringify(load.data)}</pre>}
      <LoadNotice {...load} />
    </section>
  );
}
```

- Binding in render is cheap: `bindPod` returns the same handle while the
  connection's session lasts; a new sign-in gives a new handle and a fresh
  read. Bind only while `connection.reading` is not `null` (signed in, or
  reading without a token under `signIn: 'optional'` or `'none'`); otherwise
  `bindPod` throws `RuntimeError('disconnected')`.
- `useConnections()` also lists connections that do not read (`restoring`,
  `leaving`, and, where sign-in is required, `signed-out` and `ended`). Leave
  them out as above: a
  `null` handle reads `unavailable`, and `reload()` has nothing to read. For a
  remembered `signed-out` Pod, offer **Sign in** (`useApp().authorize(id)`, a
  guarded navigation to its sign-in) as `AppAccess` does.
- Each source has its own state, `LoadNotice` and retry: a `403`, a failure or
  `cancel()` of one never touches another. Nothing combines Pods or falls back
  to another connection, and credentials stay with the runtime.
- `key` names the read's inputs, as with `useLoad`: a new IRI aborts the
  superseded query and never shows the old one's data. A new handle does the
  same.
- Sign-out, a session that ends or lost read access withdraws that source's
  data (`unavailable`), also from a handle the app kept; changed grants
  refresh ready data and read failed data again once. `null` is `loading`
  until startup settles, then
  `unavailable`.
- Which connections to read is the app's choice: filter `useConnections()`
  further, for example to the Pods the person enabled. Each source shows
  `loading` from its first render and reads as soon as it mounts.
- Many sources at once, such as hundreds of graph nodes across Pods: set
  `podReadLimit` on the runtime instead of queueing reads in the app. Reads
  beyond the limit wait in `loading`, and a grant change while they wait
  spends no retry. For what the person looks at now, such as the selected
  node, pass `priority: selected ? 'current' : undefined` to `usePodLoad`: a
  change moves a waiting read ahead in place and never restarts a running
  one, unlike a new `key`
  ([bounded Pod reads](browser-runtime.md#bounded-pod-reads)).
  [Resource cards](resource-cards.md) is a complete recipe for this: cards
  with pictures from every reading connection.
- A long list of one Pod, page by page, with a second read for the details
  of each page: [Feed](feed.md) runs every page and both reads in one
  `usePodLoad`.
- The explicit form needs no `SempodsProvider`, unlike the active-Pod form:
  a demo or a test can pass a memory Pod from `@sempods/app-sdk/testing`
  without a runtime ([demo modes and tests](local-testing.md#demo-modes-and-tests-without-a-pod)).
  Without a provider, `null` is `unavailable`.

#### Search across Pods

A search box uses the same pattern. Each `Source` finds through its own handle,
and `key` restarts the search when the text changes. Pass `null` while the box
is empty: `find` refuses blank text, and every source would fail.

```tsx
const load = usePodLoad(
  reads(connection) && text.trim() ? runtime.bindPod(connection.id) : null,
  (pod, signal) => pod.find(text, { signal, limit: 20 }),
  { key: text },
);
```

Each [Find](../packages/client-sdk/README.md#finding-resources) answer groups
the hits by source Context (`FindGraph`), with any excerpts in its
`observations`. The SDK neither merges Pods nor
ranks hits. To show one merged list, combine the **current** state of every
source on each render, never results kept from a settled promise. Then a
source whose grants changed, or that was cancelled or signed out, drops out
by itself. A source's hits are its `load.data`: `data` when `ready`,
otherwise `previous` when present:

| Source state                    | Its hits                                   | Counts as failed |
| ------------------------------- | ------------------------------------------ | ---------------- |
| `ready`, also with no hits      | `data`                                     | no               |
| `loading`                       | only `previous` with `retain`              | no               |
| `failed` with a `refused` error | only `previous` with `retain`, unconfirmed | yes, access      |
| `failed` otherwise              | only `previous` with `retain`, unconfirmed | yes              |
| `cancelled`, `unavailable`      | none                                       | no               |

"Nothing could be searched" means at least one source, and every source is
`failed`. No sources, or only `loading`, `cancelled` or `unavailable` ones, is
not a failure. A `ready` source with no hits is a successful empty answer.

### Many keyed reads at once

Some screens show many reads of one kind that come and go, such as one
`COUNT` per chosen filter value. `usePodLoads(keys, read, options)` keeps one
loader per key, with the rules of `usePodLoad`; the explicit form
`usePodLoads(pod, keys, read, options)` takes a handle, as `usePodLoad(pod, …)`
does, and needs no provider. `keys` are the keys the screen shows now:

```tsx
// countPeople(pod, restriction, signal) is your COUNT query.
const counts = usePodLoads(
  restrictions,
  (pod, restriction, signal) => countPeople(pod, restriction, signal),
  { priority: 'current', retain: true, retry: { transient: 1 } },
);
// counts.state(key), counts.data(key); counts.reload(key) for a retry button.
```

- A key that leaves `keys` is not aborted: cancelling would not stop the
  Pod's work, and toggling a filter back would start it again. Its read goes
  on at normal priority, in place, and its result is kept; when the key
  returns, it shows its last state at once without reading again.
- `keep` (default 50) bounds the settled keys no longer shown; the ones shown
  longest ago go first. `keep` never drops a running read, so it aborts
  nothing. A dropped key is `undefined` and reads again when it returns.
- Changed grants refresh the shown keys (ready ones, and failed ones once, as
  `usePodLoad`) and drop the others, also while they run, since their
  results belong to the old grants. Lost read access withdraws the shown keys
  (`unavailable`) and drops the others; when it is back, only the shown keys
  read. A new handle starts every key fresh, and unmount stops them all.
- `state(key)` is `loading` at least for a shown key, the last state for a
  kept one and `undefined` for any other. `reload(key)` reads one key;
  `reload()` reads every shown key whose read is not running, refused ones
  included, so call it from a button, not a timer. There is no `cancel`.
- A read that needs another's result, such as counts that need each space's
  readers, is two hooks: the app passes the first one's data into the
  second's keys or read.

## Part 4: Customizing

### AppAccess props

| Prop                     | Type                              | Effect                                                                                                                                    |
| ------------------------ | --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `appName`                | `string` (required)               | The app's name on sign-in and recovery                                                                                                    |
| `icon`                   | `ReactNode`                       | Decorative app icon, usually `<img src="/icon.png" alt="" />`                                                                             |
| `description`            | `ReactNode`                       | One line under the name on sign-in only; never sent to the Pod, not a consent purpose or scope                                            |
| `podNames`               | `Record<string, string>`          | Exact canonical Pod URL → display name; the address stays visible, duplicates are disambiguated                                           |
| `podAddress`             | `'visible'` \| `'hidden'`         | `'hidden'` omits the address at sign-in while exactly one Pod is permitted; see [sign-in](#sign-in-and-pod-addresses)                     |
| `podAddressPrefix`       | `string`                          | Initial editable address, default `https://sempods.org/`; empty disables it. Never changes permitted Pods or a configured target.         |
| `open`                   | `boolean`                         | Host-owned **Pods & access** management; never starts a login, demands discovery in on-demand mode                                        |
| `onClose`                | `() => void`                      | Management as a modal dialog; Escape, **Close** and a click beside it call this to reset `open`. Without it, management is in place       |
| `podView`                | `'selected'` \| `'combined'`      | How the app's view uses its Pods: `selected` (default) marks the active Pod **Selected**; `combined` shows several at once, no switch     |
| `podViewDescription`     | `ReactNode`                       | With `podView="combined"`: one short line above management's Pod list on which Pods this view shows                                       |
| `signOut`                | `boolean`                         | Management also offers **Sign out on this device** (keeps the address) beside removal; default off. For apps with `firstSignIn: 'silent'` |
| `only`                   | `'management'`                    | Renders management alone (while `open`), for an app that places the gate, Context surface and prompts itself                              |
| `focusTarget`            | `RefObject<HTMLElement \| null>`  | Focus returns here when the focused surface hides after its guarded transition (not for visible retry or error feedback)                  |
| `settings`               | `{ label, content, icon? }`       | The app's own settings while the gate blocks, in a dialog above it; see [settings before sign-in](#app-settings-before-sign-in)           |
| `startup`                | `'screen'` \| `'none'`            | `'screen'` (default) shows the [startup screen](#startup-screen-and-static-splash) while the app starts; `'none'` leaves it to the app    |
| `mode`                   | `'single'` \| `'multiple'`        | `'single'` hides adding another Pod once one is selected; presentation only, enforce with runtime `allowedPods`                           |
| `headingLevel`           | `1` \| `2`                        | Default: `h1` for first sign-in, `h2` for recovery and management. Use `2` under a host title                                             |
| `components.Connections` | `ComponentType<ConnectionsProps>` | Replaces the connection view; see [replacing it](#replacing-the-connection-view)                                                          |
| `className`, `style`     | `string`, `CSSProperties`         | Styling of the gate and the Context surface, for example `--sempods-*` tokens, which also cover the gate's whole layer                    |

### What AppAccess shows

`AppAccess` combines `AppStartup`, `AccessGate`, `ContextAccess`,
`AccessPrompts` and management. It follows `useAppState().starting` and
`useAppState().access` ([access prompts](#access-prompts-and-your-own-placement)):

- **While the app starts** (`starting`: records, restoration and the first
  catalogue a Context needs): the [startup screen](#startup-screen-and-static-splash)
  with the app's name and `icon`, above the content, which stays mounted and
  inert. No sign-in screen, Pod chooser or loading card appears, and prompts
  wait until it ends. With `startup="none"` nothing shows instead; the app
  draws its own skeleton.
- **The gate**, while the app cannot work (`access.blocking`): a full-viewport
  modal layer with the app's name, `icon` and `description`. The content stays
  mounted and inert behind it, and Escape does not close it. Without a
  connection, after a sign-out or an ended session and with missing required
  scopes it is the sign-in view: one Pod choice and one main action,
  in one editable chooser, with saved-address management in its dropdown
  (see [sign-in](#sign-in-and-pod-addresses)); a failed or cancelled callback
  names its cause there. A startup failure or a tab beside one that holds the session alone (`busy`) offer **Reload**,
  unavailable session storage only explains. An app opened on another origin
  than its `redirectUri` says so (`controls.wrongAddress`) without **Reload**;
  the console names both origins. A sign-out or forget that could
  not be saved offers **Try again** and never a sign-in. With `settings`, a
  corner button opens the app's own settings above it, for every reason.
- **The Context surface**, while the active connection is usable and a flow
  needs a Context: the first catalogue load, the **Data context** chooser, an
  empty or unreadable catalogue, a failed one with **Check access**, an
  unavailable preset Context. For an explicit target (`useContextEditor`) it
  shows only the catalogue's state and retry, never a chooser.
- **Prompts** at the bottom of the viewport: a Pod whose session ended beside
  the active one, missing required scopes of another Pod, an unreachable Pod
  (**Try again**; it also restores when back online), a failed sign-in, and
  information such as a cancelled sign-in or unchanged sharing, which hides
  after about 6 seconds.
- **Management** while `open` (see below). In place (without `onClose`) it does
  not show while the gate blocks; as a dialog it opens above the gate.

Catalogue failures stay visible even when earlier access facts are kept.

### Pods & access management

The app opens management from the end of its
[`ContextSwitch`](#one-chooser-across-pods) (`onManage`), or puts its own
**Pods & access** button (`controls.dataAccess`) in a menu or header:

```tsx
function AppContent() {
  const [open, setOpen] = useState(false);
  const target = useRef<HTMLButtonElement>(null);
  const { connections } = useAppState();
  const { messages } = useSdkLocale();
  return (
    <>
      {connections.length > 0 && (
        <button ref={target} onClick={() => setOpen(true)}>
          {messages.controls.dataAccess}
        </button>
      )}
      <AppAccess
        appName="My tasks"
        open={open}
        onClose={() => setOpen(false)}
        focusTarget={target}
        icon={<img src="/icon.png" alt="" />}
        podNames={{ 'https://pods.example/alice': 'Personal' }}
      />
      <TargetScreen>
        <TaskScreen />
      </TargetScreen>
    </>
  );
}
```

- As a dialog (`onClose`) the app behind it is inert, a leave confirmation
  opens above it, and opening re-checks access (no **Check access**). Sign-in
  is the gate's. Up to 30rem wide it is a bottom sheet across the
  screen's width, as small-screen app dialogs usually are; wider, it is centred.
- Each Pod is one row: its name (`podNames`, equal names with their address)
  opens what this app may do there, and a 44px **⋯** button, named "Actions
  for" the Pod (`podActions`), holds the actions for that Pod. With one Pod
  its row is open; of several, the selected one's. Opening a row only
  inspects it: it never switches Pods or changes the Context or a draft.
- A row's marker says **Selected** for the Pod the app works in, or
  **Signed out**, **Unavailable** (unreachable) or **Session ended**. Its
  actions are **Change access …** (`controls.updateAccess`; the "…" says
  the Pod's page follows), **Use this Pod** for another connected Pod (a
  guarded switch, asking before drafts are left), and **Remove from this
  device**, which signs out and removes the address in one step; a
  signed-out Pod offers **Sign in** and **Remove from this device**, an
  unreachable one **Try again**. An app that signs in on its own
  (`firstSignIn: 'silent'`) passes `signOut` to also offer **Sign out on
  this device**: a removed Pod signs in again on the next visit without a
  click, a signed-out one waits for **Sign in**. With `rememberPods: false`
  both remove the address. Removal stays on this device; revoking
  access is the Pod's consent behind **Change access …**. An app can name
  its Contexts in that label, for example
  `messages={{ controls: { updateAccess: 'Share lists …' } }}` on the
  provider. Signing out of or removing a Pod that is not the selected one
  keeps the selected Pod's drafts, also those of SDK forms and editors in
  an explicit Context; it asks only about work that may belong to that Pod,
  such as an app's own `useDraftGuard` with the `connection` or `explicit`
  scope (`useApp().disconnect`). Its **Try again** holds only that Pod's
  row. After a sign-out that could not be saved, **Try again** repeats it,
  also from its notice. A Pod action that fails, such as **Change access**
  while that Pod cannot be reached, shows its error in that Pod's row.
- Open, a row shows the Pod's address beside a display name, then all its
  readable Contexts with **Read only** or **Can edit**, or that they are
  loading, unavailable (with **Check access**) or none. The list is the same
  whether or not the Pod is selected; a preset Context is named alone. Where a
  Context flow needs a choice (`'required'` mode, or while such a flow is
  open), the selected Pod's **Data context** chooser stands above the list. It
  is left out for a single Context once selected, and while the app has its own
  switch (`useContexts`). Another Pod's access is read when its row opens.
- An app that shows several Pods at once sets `podView="combined"`: no
  marker and no **Use this Pod**, and `podViewDescription` may say which Pods
  the view shows. A connection alone does not tell the SDK how the app uses
  it.
- **Connect another Pod** follows the list (`mode="multiple"`, while sign-in
  and `allowedPods` permit another Pod). It opens a step in the same dialog
  with the sign-in's Pod chooser and **Back** (Escape too), which returns the
  focus to it. It is disabled while the Pods' actions are held, except by one
  Pod's **Try again**. Without a connected Pod, management is that chooser.
- These are the catalogue's rights for this session, not whether a Context is
  shared or public; changing them is the Pod's consent behind **Change
  access** ([changing sharing](#changing-what-the-app-may-access)). Opening
  the dialog sends one catalogue request for the selected Pod and no extra
  label reads.

### Pod actions in an own panel

An app that lists its Pods in a panel of its own, such as a sources panel
beside a full-screen view, takes each Pod's actions from `usePodActions`
instead of rebuilding them from `useApp()` and `useAppState()`. Management
renders from the same list, so labels, guards and session states match
`AppAccess`:

```tsx
function PodRows({ onAdd }: { onAdd: () => void }) {
  const { connections } = useAppState();
  const pods = usePodActions({ podView: 'combined' });
  return (
    <>
      {connections.map((connection) => {
        const { actions, held, failure } = pods.of(connection.id);
        return (
          <div key={connection.id} role="group" aria-label={connection.podUrl}>
            {actions.map((action) => (
              <button
                key={action.key}
                disabled={held}
                onClick={() => void pods.run(connection.id, action.key)}
              >
                {action.label}
              </button>
            ))}
            {failure && <p role="alert">{failure}</p>}
          </div>
        );
      })}
      <button disabled={pods.held} onClick={onAdd}>
        Add a Pod
      </button>
    </>
  );
}
```

- Call it once for the panel: its actions share one guard, so one action
  runs at a time, a guarded change holds every Pod, and **Try again** holds
  only its own. The control that started an action gets the focus back.
- Keys are stable: `share`, `sign-in`, `use`, `sign-out`, `remove`,
  `retry`. Leave an action out or place it elsewhere by its key; keep the
  rest. `share` always opens the Pod's consent page
  (`intent: 'change-sharing'`).
- `podView` is as on `AppAccess`: only `'selected'` (the default) offers
  `use`. `signOut: true` adds **Sign out on this device** beside **Remove
  from this device**, for example on shared devices; by default removal
  signs out too.
- Disable a row's actions while `held`, and show `failure` in its row. A
  held Pod's `run` does nothing either, and `run` always checks the Pod's
  current actions, also when an app's menu kept it from an earlier render.
- Disable the panel's own controls for the whole list, such as one that opens
  `PodChooser`, while `pods.held`: during startup, without durable storage and
  during a guarded change, also one the panel started. Management's **Connect
  another Pod** follows the same rule. One Pod's **Try again** does not set it.
- `failure` also says when a sign-out or removal could not be saved on this
  device; it stays until **Try again** saves it, also in a panel mounted later.
- Check what the app may use in a Pod when its row opens
  (`useApp().refreshContexts(id)`), as management does, rather than with a
  button of its own.

### Startup screen and static splash

An app with a saved session starts in stages; `useAppState().starting`
(headless: `createAppController(…).getSnapshot().starting`) is true until the
first usable screen, then stays false:

| Stage                  | What happens                                                                                                                                                           | `starting` |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| Before JavaScript runs | The browser shows the static HTML splash                                                                                                                               | –          |
| Records                | Saved sessions are read; `startup` is unset                                                                                                                            | true       |
| Restoring              | Each saved Pod restores on its own (discovery, a due credential's renewal); the active one is chosen as for [several Pods](browser-runtime.md#several-pods-at-startup) | true       |
| Active                 | The active Pod reads; on demand without a selection demand, this is the first screen                                                                                   | true       |
| First catalogue        | Under `required`, or for a `TargetScreen` on demand: the catalogue confirms the remembered Context                                                                     | true       |
| First screen           | Content, a Context chooser, a catalogue failure, the gate or a prompt                                                                                                  | false      |

Startup never waits for other Pods' discovery, no Context screen starts
before startup settles, and an unreachable Pod still ends `restorable` after
15 seconds and shows its prompt, which ends `starting`. A later restoration,
Pod switch or Context demand keeps its own states.

`AppStartup` (placed by `AppAccess`) shows the app's `icon` (56px) and
`appName` (1.75rem, weight 500) centred on `--sempods-bg`, like the sign-in
screen's header. After 350 ms it adds a progress indicator and
`controls.starting` in a polite status, so a fast start shows no progress
and announces nothing. It has no controls and never takes focus; the content
behind it stays mounted and inert. It keeps the React context and the
`--sempods-*` tokens and `color-scheme` of the place where `AppAccess` (or
`AppStartup`) is rendered. One shows per provider. For an app that
composes the access parts itself, place `<AppStartup appName="…" icon={…} />`
beside them.

Match the static splash in `index.html` to it, so the hand-over is invisible:

```html
<div id="splash" aria-hidden="true">
  <img src="/icon.png" alt="" width="56" height="56" />
  <p>My tasks</p>
</div>
<style>
  #splash {
    position: fixed;
    inset: 0;
    display: grid;
    place-content: center;
    justify-items: center;
    gap: 20px;
    background: var(--sempods-bg, light-dark(#f7f9f7, #131b18));
    color: var(--sempods-text, light-dark(#26382f, #e5ede8));
    font: 500 1.75rem/1.25 var(--sempods-font, system-ui, sans-serif);
    color-scheme: light dark;
  }
  #splash p {
    margin: 0 0 calc(28px + 1.3125rem);
  }
</style>
```

Put the splash inside the element React renders into, so the first render
replaces it with the startup screen in the same frame. The bottom margin
keeps the name where `AppStartup` places it, above its status line.

### App settings before sign-in

People may need to change the app's language or appearance before they can
read the sign-in screen. The gate is a native modal layer: a header button
behind it is inert, and an app dialog that renders into `document.body` (as
the UI kit's `Dialog` does) stays below it. Give the gate the app's settings
instead:

```tsx
// SettingChoices, LanguageSetting and texts are the app's own.
function Access({ language, setLanguage }: LanguageSetting) {
  const t = useMessages(texts);
  return (
    <AppAccess
      appName="My tasks"
      settings={{
        label: t.settings,
        // The same controls as the app's own Settings dialog after sign-in.
        content: (
          <SettingChoices language={language} setLanguage={setLanguage} />
        ),
      }}
    />
  );
}
```

- `AccessGate` takes the same prop; `ContextAccess` and management do not
  show it. The app keeps its own settings entry for the signed-in screen.
- The gate shows a 44px button in its top inline-end corner, named and titled
  by `label` (a gear unless `icon` is given). The gate still opens on its
  sign-in view; the button comes first in the Tab order.
- The button opens `content` in a modal dialog with `label` as its title and
  **Close**, above the gate: a bottom sheet up to 30rem wide, centred above.
  **Close**, Escape and a click beside it close only this dialog and return
  focus to the button. The gate stays open throughout, so the content behind
  it stays covered and mounted, drafts included.
- Apply each choice at once; closing saves nothing. When the gate's cause
  ends while the dialog is open, both go and focus follows `focusTarget`.
- Change the language through the provider's `language`/`locale`: the gate
  and the dialog re-render in place, and the runtime is not created or
  initialized again. Do not key the provider or the runtime on the language.
- Use controls that render in place, such as radio groups, toggles and
  switches. A popover, menu, select or dialog that renders into
  `document.body` is inert below the gate. Plain controls get the SDK's
  defaults: a `fieldset` with a `legend` and `label`s around radio buttons or
  checkboxes shows one choice per 44px row, the groups apart. The app's own
  classes take precedence.
- Only device-local presentation choices belong here. The gate grants no
  session or write access: no data or account actions.

### Access prompts and your own placement

The controller derives **access prompts** from runtime facts
(`useAppState().access`, React-free as `createAppController().getSnapshot().access`).
They add no session states. Each has a `severity` that says what the app can
still do:

- **`blocking`** (at most one, `access.blocking`): the app cannot work: show a
  sign-in screen. Startup problems, no connection, and the active connection's
  ended session, failed sign-out or missing required scopes. Never dismissible.
  A connection that still reads without a token
  ([apps without sign-in](#apps-without-sign-in)) never blocks: its ended
  session is an `action`.
- **`action`** (`access.prompts`): something needs a decision, the app stays
  usable: a dialog or banner. Another Pod's ended session, an unreachable Pod,
  a failed sign-in.
- **`info`**: nothing needs doing: a toast that disappears. A cancelled sign-in,
  unchanged sharing.

While `access.pending` (startup, or the active connection restoring), nothing
is derived. A prompt's
`reason` names the cause, `connectionId` its connection and `actions` the
offered steps, the first primary. `providerLink`, when present, is the Pod's
own page for signing in there, on its issuer's origin: from a Pod that answered
a sign-in with `login_required` or a similar step, or from a
[silent first sign-in](browser-runtime.md#silent-first-sign-in) while its
connection stays signed out. `AccessGate` and `AccessPrompt` show it as a link
beside **Sign in** that opens in a new tab (`controls.providerLink`). A prompt
keeps its `id` while its cause lasts; `dismiss(id)` retires a prompt that
offers `dismiss` for the controller's lifetime, and returns `false` for any
other.

To place them yourself, compose the parts and render management on its own:

```tsx
import {
  AccessGate,
  AccessPrompt,
  AppAccess,
  AppStartup,
  ContextAccess,
  useAccessPrompts,
} from '@sempods/app-sdk/react';

function Access({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { prompts } = useAccessPrompts();
  return (
    <>
      <AppStartup appName="My tasks" />
      <AccessGate appName="My tasks" />
      <ContextAccess appName="My tasks" />
      {/* Or <AccessPrompts /> for the default stack. */}
      <MyToasts>
        {prompts.map((prompt) => (
          <AccessPrompt key={prompt.id} prompt={prompt} />
        ))}
      </MyToasts>
      <AppAccess
        appName="My tasks"
        only="management"
        open={open}
        onClose={onClose}
      />
    </>
  );
}
```

- `<AccessPrompt>` renders one prompt's localized message and buttons,
  unstyled and unpositioned; Escape dismisses a dismissible one. Its buttons
  run the guarded actions and do nothing once the prompt is no longer current,
  also after a leave confirmation. When it goes while it holds focus, focus
  returns to its `focusTarget` prop, otherwise to where focus came from.
- `<AccessPrompts />` is the default stack: a polite live region at the bottom
  of the viewport. Info prompts hide after about 6 seconds unless focused or
  hovered, and hiding dismisses them, so they do not return. It passes its
  `focusTarget` prop on to each prompt (`AppAccess` passes its own).
- Own buttons call the guarded actions directly: `sign-in` is
  `authorize(connectionId)` (for `missing-scopes`, labelled **Change access**,
  `authorize(connectionId, { intent: 'change-sharing' })`), or without a
  connection `connect()` for a preset or
  sole allowed Pod and otherwise `connect(url)` from an address field; `retry`
  is `retryRestore(id)` for `unreachable` (not guarded) and `disconnect(id)` for
  `sign-out-failed` (it forgets too when the person asked to); `forget` is
  `forget(id)`; `reload` reloads the page.
- `startup-failed` without a `startupError` and without actions is an app
  opened on another origin than its `redirectUri`
  (`startup.problem === 'configuration'` with `storage: 'unavailable'`):
  show `controls.wrongAddress` rather than `error(startupError)`; reloading
  does not help.
- **Drafts behind the gate:** the content stays mounted, so a draft stays in
  memory, but it cannot be viewed or copied while the gate shows. Signing in
  navigates to the Pod; the leave confirmation asks first, and declining keeps
  the draft behind the gate for as long as the page stays open.

### App-wide notices

`<Notices />` is the shared notification host for the app's own notices and
the access prompts. Render it once beneath `SempodsProvider`, beside
`AppAccess`: while it is mounted, `AppAccess` shows no prompt stack of its own,
and one stack holds both. Without it, `AppAccess` behaves as before. An app
that presents the access prompts itself (`AccessPrompt`, `useAccessPrompts`)
or keeps `AppAccess`'s stack passes `accessPrompts={false}`, so no prompt
shows twice; the host then stays above `AppAccess`'s stack.

```tsx
import { Notices, useNotice, useNotices } from '@sempods/app-sdk/react';

function PodWarning({ pod, failed }: { pod: string; failed: boolean }) {
  // Held while the problem lasts; `null` or unmounting retires it.
  useNotice(
    failed
      ? {
          key: `pod-unreachable:${pod}`,
          severity: 'warning',
          title: `${pod} cannot be reached`,
          text: 'Your other Pods keep working.',
        }
      : null,
  );
  return null;
}

function BuyAll({ count }: { count: number }) {
  const { show } = useNotices();
  // One event: a brief summary once the batch is done.
  return (
    <button onClick={() => show({ key: 'bought', text: `${count} bought.` })}>
      Buy all
    </button>
  );
}

export function Shell() {
  return (
    <>
      <PodWarning pod="pod.example/alice" failed />
      <BuyAll count={3} />
      <Notices />
    </>
  );
}
```

- **Key:** one stable `key` per message. Publishing it again updates the
  notice in place, so repeats coalesce: a Pod that keeps failing has one
  warning whose text changes, not a growing stack. Several publishers may
  share a key. A `show` takes it until that notice goes, also an identical
  one, which is not announced again; a `useNotice` behind it waits and returns
  as it was afterwards, without a new announcement and with an action it
  started still guarded, and letting go of the key never removes the newer
  `show`. Among `useNotice` holders, the one that declared last owns the
  notice and its action; when it unmounts, the holder that stays takes over
  with its own text and action. Give holders of one key the same message, or
  separate keys.
- **Severity and acknowledgement are separate.** `severity` is `info`,
  `warning` or `error`. `duration` decides whether the notice waits for the
  person: an `info` without an action hides after about 6 seconds, warnings,
  errors and notices with an action stay until dismissed or retired, and
  either can be overridden (`duration: 'until-dismissed'` or milliseconds).
  Hovering or focusing a notice pauses its timer.
- **`useNotice(notice | null)`** holds a notice for a state that lasts: a
  waiting update, an unreachable Pod. Passing `null` or unmounting retires it,
  so a warning ends with its cause, also when the Pod or Context changes.
  Changes update it in place without a new announcement (a language change
  is no new event). Once dismissed it stays hidden until retired and passed
  again.
- **`useNotices()`** returns `show` and `dismiss` for events: each `show` is
  announced once, starts its full duration and shows again after a
  dismissal; an identical repeat of a visible notice only restarts its
  timer.
- **One action**, `action: { label, run }`, runs through the host's guards:
  disabled while it runs and while a guarded change or its leave question is
  open, also when the notice remounts or moves into the gate, and checked
  again when it runs, so a renderer that keeps an earlier callback is guarded
  too; one kept from a notice a changed `show` replaced or that was dismissed
  runs nothing, and a kept `dismiss` hides only the notice it was shown for. A
  rejection shows its localized error in the notice, also after a remount or
  once a `show` that covered the held notice goes, but not on a notice a
  changed `show` replaced meanwhile. A shown notice retires once its action
  resolves, unless the action showed it again; a held one stays its holder's.
- **The host** shows at most `limit` notices (3 by default, at least 1); over
  the limit, those waiting for the person go first, so a burst of brief
  information never pushes a pending action out of reach. It is fixed at the
  bottom of the viewport, outside the document flow, above the safe area and
  above every element marked `data-sempods-notices-avoid`, such as a composer
  at the bottom (app-ui's `WorkspacePanel` marks its phone layout itself).
  It stays inside the visual viewport, its sides included, when a pinch zoom
  or a keyboard shrinks only that one, and above avoided elements
  the app keeps at its visible bottom, also when one moves through its style
  or a class. `--sempods-notices-offset` adds a fixed distance. It never takes
  the focus. Each event is announced once through its own live region (errors
  assertively); the visible notices have no live role. Escape dismisses the
  focused notice, and focus then returns to `focusTarget`, for an access
  prompt to `AppAccess`'s `focusTarget` when the host has none, or else to
  where it came from. Its entrance motion stops under reduced motion.
  `--sempods-warning` and `--sempods-danger` colour warnings and errors.
  Without a mounted host, notices show nowhere; the SDK reports that once in
  the console.
- **Modals:** while a modal dialog covers the page (the app's own or an SDK
  one), the stack waits and covers nothing: its notices stay mounted but
  hidden, their timers and announcements wait. A dialog kept mounted but
  hidden (`hidden`, `display: none`, `visibility: hidden`) covers nothing,
  and one that opens or closes through its styles or a class is seen at
  once. The waiting notices show and are announced once it closes, an error
  too, so keep an error that concerns the dialog inside it. Beside
  `AppAccess` the stack also waits while the app starts. Before sign-in, app
  notices show inside the SDK's sign-in gate, which keeps room for them at
  its end; they wait there too while the gate's settings, another dialog
  above it or an overlay inside it, such as one of a custom `Connections`
  renderer, are open.
- **Another renderer:** `components={{ Notice }}` receives a `NoticeView`
  (`source`, `severity`, `title`, `text`, `actions`, `dismiss`, …) for an
  app notice or an access prompt alike. The host still owns position,
  timers, announcements, keyboard dismissal and the action guards; render
  `actions` as buttons and `dismiss` as one more. A renderer may ask before
  it runs an action, in its own modal dialog, in a portal or a native or
  ARIA dialog inside the notice, mounted when it opens or kept mounted and
  shown through `hidden`, its styles or a class: the stack waits under it
  and keeps the renderer mounted, and that notice drawn, so the dialog stays
  open, also when another notice would take its place, even in the same
  update that opens it. Escape in the dialog belongs to it and never
  dismisses the notice. A new event under the same key mounts the renderer
  anew, so a question still open about the event before closes instead of
  answering the new one; focus inside it returns as when the notice goes.

Choose the place by what the person has to do:

| The message                                                                                              | Where                                                                                                            |
| -------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| App-wide and incidental: a waiting update, a finished batch, another Pod unreachable while the rest work | A notice (`useNotice` for a lasting state, `show` for an event)                                                  |
| About one field, row or record: validation, a conflict, an unconfirmed write, a stopped batch item       | Inline, beside it: `ResourceEditor`, `UnresolvedNotices`, the field's own error. A notice may only summarize     |
| The app cannot work until the person acts: sign-in, missing sharing, a storage failure                   | A blocking prompt: the SDK's gate (`access.blocking`), or the app's own confirmation dialog for its own decision |

Dismissing a notice is never a decision about data: it never acknowledges,
discards or retries a write. Keep the recovery of an uncertain write at the
affected row, where it stays until resolved.

### Sign-in and Pod addresses

- The centred sign-in shows the app icon, name, optional one-line description,
  one **Pod address** field and one outlined main action. With saved Pods, the
  field also opens their list; a display name is accompanied by its address.
  Type to filter the list or enter another address. Arrow keys move through
  choices, Enter chooses, and Escape closes the list. Choosing never switches
  the active connection, navigates or discards a draft until the main action.
- On a first unrestricted visit the field starts at `https://sempods.org/`.
  Complete the Pod name, edit the whole address or clear it with the adjacent
  button. The prefix alone cannot be submitted. Set `podAddressPrefix` to
  another prefix or `""` for an empty field. A configured target takes precedence;
  this is a typing convenience, not an `allowedPods` restriction or a connection.
- A preset pre-fills the field. With `allowedPods`, the chooser is read-only
  and contains only permitted Pods. `mode="single"` keeps its existing limit.
  A working session offers **Open**, missing scopes **Change access**, and an
  unreachable retained session **Try again**.
- **Manage saved Pods**, inside the dropdown, separates removal from sign-in.
  **Remove from this device** deletes the address and local session record,
  never Pod data. Errors and guarded leave decisions stay with the SDK.
- Input may omit `https://`, also before a host with a port
  (`pod.example:8443/alice`); surrounding whitespace and one trailing slash are
  removed, other noncanonical input is rejected. Configured URLs must be
  canonical. Enter `http://127.0.0.1:…` explicitly for local HTTP.
- The small help button reveals `controls.podHint` and `controls.loginHint`;
  neither is shown by default. Override either through provider messages; an
  empty string omits it. All control labels follow the provider's language,
  including `controls.podHelp` and `controls.clearPodAddress`. The provider uses
  browser preferences unless the app supplies `language` or `locale`; EN/DE are
  built in, unsupported UI languages fall back to English. Localize `appName`
  and `description` in the app with the same provider. Language changes keep
  the field and connection state in place.
- No sign-in or consent without the person's action: login and consent use
  the Pod's UI. Startup still restores and renews a saved session without
  interaction. A sign-in may reuse this app's grant; **Change access** always
  shows the consent page ([changing sharing](#changing-what-the-app-may-access)).
- `podAddress="hidden"` works only while exactly one Pod is permitted, also
  when signing in again. A `podNames` name remains; without one no Pod line
  shows and duplicate saved connections are numbered. The sign-in then has no
  **Manage saved Pods**: its main action covers that Pod, a session there
  also offers **Sign out**, and once the app is usable, management
  (`AppAccess` with `open`) shows the address and removes a saved Pod. With several or
  unrestricted Pods (including a preset without `allowedPods`) the address
  stays, as does management's and **Full addresses**. A custom
  `components.Connections` receives this presentation preference; a replacement
  must enforce the same single-permitted-Pod rule. CSS on SDK markup is no stable
  way to hide it.

### Adding another Pod while signed in

An app that reads several Pods at once, such as a sources panel beside its
content, places `PodChooser` where people add the next Pod. It is the
sign-in's chooser, not a field of the app's own: the **Pod address** field
with `podAddressPrefix`, the saved Pods and **Manage saved Pods** in its list,
help on request, the same keyboard use and labels, and the guarded `useApp`
actions.

```tsx
import { useState } from 'react';
import { PodChooser } from '@sempods/app-sdk/react';

function Sources() {
  const [adding, setAdding] = useState(false);
  return (
    <section aria-label="Sources">
      {/* The app's list of connected Pods (usePodContexts) … */}
      <button aria-expanded={adding} onClick={() => setAdding(!adding)}>
        Add a Pod
      </button>
      {adding && (
        <PodChooser podNames={{ 'https://pods.example/alice': 'Personal' }} />
      )}
    </section>
  );
}
```

- It starts on a new address, not on the active Pod. The address is cleaned
  up as at sign-in and matched to a saved connection by the runtime's
  [connection reuse](browser-runtime.md#one-known-pod): a remembered Pod is
  signed in to, a signed-in one offers **Change access**, a new one
  connects. It never adds a Pod twice, and the app compares no addresses.
- While that Pod restores, the action is disabled and says **Loading…**.
  After a sign-out or removal that could not be saved, **Try again** repeats it
  first. Other addresses stay available meanwhile.
- Like `connect`, it makes the Pod it opens the active one, and leaving with
  a draft asks first. Under `signIn: 'optional'` a Pod opens without a
  sign-in page, and the field is ready for the next address.
- It renders inside `SempodsProvider` with the SDK's appearance and no
  padding, heading or surface of its own: its group is named **Connect another
  Pod** (`controls.connectAnother`). Under `signIn: 'none'` it renders nothing,
  since no other Pod can be added.
- It always offers another Pod, also where `AppAccess` has `mode="single"`;
  with `allowedPods` it starts on a permitted Pod not connected yet.
- Keep `AppAccess` for the first sign-in and the gate. An Escape that closes
  the chooser's list stays with it, also in a `WorkspacePanel`.

### One known Pod

Put the preset in the runtime and keep the same screen code:

```tsx
const runtime = createBrowserRuntime({
  identity: {
    kind: 'did-web',
    clientId: 'did:web:tasks.example.org',
    redirectUri: 'https://tasks.example.org/callback',
  },
  preset: { podUrl: 'https://pods.example/alice' },
  allowedPods: ['https://pods.example/alice'], // enforces it; lets podAddress hide
});
// <AppAccess appName="My tasks" headingLevel={2} mode="single"
//   podAddress="hidden" open={open} focusTarget={focusTarget} />
```

- The first visit offers **Sign in** without an address field; after consent
  the person chooses a Context. A header **Pods & access** button keeps sign
  out, sharing and Context choice reachable once `AppAccess` hides.
- The preset is a default, not an allowlist: with `mode="multiple"` other Pods
  stay possible unless `allowedPods` restricts them, which the runtime also
  enforces on restore and callbacks ([permitted Pods](browser-runtime.md#restrict-the-permitted-pods)).
- `preset.contextIri` fixes an exact Context: the SDK waits for fresh readable
  catalogue evidence, shows it instead of a picker and never falls back.
  Missing scopes, failed loads and an unreadable Context keep distinct feedback.
- Custom controls read `useAppState().preset`/`allowedPods` and call
  `useApp().connect()` without an argument for the preset or sole allowed Pod
  (pass a URL otherwise), following the
  [custom-control rules](#custom-layouts-without-appaccess). Feature
  requirements go through the runtime-wide `scopes` option.

[One known Pod](browser-runtime.md#one-known-pod) in the runtime guide covers
validation, precedence, reload and foreign sessions.

### Apps without sign-in

An app that shows public data sets `signIn` in the runtime and keeps the same
screens:

```tsx
const runtime = createBrowserRuntime({
  identity: {
    kind: 'did-web',
    clientId: 'did:web:recipes.example.org',
    redirectUri: 'https://recipes.example.org/callback',
  },
  signIn: 'optional', // or 'none': no identity, no sign-in at all
  preset: { podUrl: 'https://pods.example/alice' },
});
// <AppAccess appName="Recipes" />
// <TargetScreen><RecipeList /></TargetScreen>
```

- **`optional`**: the app starts reading the preset's public data, without a
  sign-in screen. The Context chooser lists the public Contexts, and a view of
  one reads but never writes (`write: false`; `AccessNotice` says read-only).
  An `action` prompt with reason `anonymous` offers **Sign in**, and
  **Forget** after the person signed out
  (`controls.anonymous`); after signing in, the app reads with the session.
  When a session ends, the app keeps reading without a token, and the
  `signed-out` prompt asks instead of blocking. That is same-target access
  loss: while a draft or a pending or unconfirmed write remains, the screen
  keeps its earlier view (now without access) and the work stays; the view
  that reads without a token follows once it is resolved or discarded. Work
  in explicit Contexts follows the same rule
  ([state ownership and lifetime](#state-ownership-and-lifetime)). Without a
  preset, the gate's
  address field **Open**s a Pod (`controls.open`) instead of signing in.
- **`none`**: no prompts, no sign-in or sign-out buttons, no gate for storage.
- A Pod without public Contexts shows `controls.noPublicData` with sign-in.
- `useAppState().signIn` tells custom controls which mode applies;
  `connection.reading` (`'session'`, `'anonymous'` or `null`) tells how the
  active connection reads. `useApp().connect(url)` opens a Pod without
  signing in under `optional` and `none`; `authorize(id)` signs in. Under
  `optional` that also opens further Pods, each read without a token and
  remembered like a signed-out Pod
  ([several Pods](browser-runtime.md#apps-without-sign-in)).

The [runtime guide](browser-runtime.md#apps-without-sign-in) covers requests,
handles, scopes and the specification rules behind them.

### Public screens and WebMCP

To let a browser agent explore a public article, install the optional
`@sempods/web-mcp` package alongside the app SDK at the same version. Use
locally packed tarballs for unreleased versions. Create **one** reader outside
rendering from the public Pods the owner chose. A shape, preset, grant or
sign-in cannot establish public intent. Apps without a declaration can omit
the hook or pass `reader: undefined`.

This composition fragment takes the published shapes URL and a lazy, versioned
profile from the host. The site also offers aaltra’s public events without a
profile. Replace the example URLs and the host’s publication check with your own.

```tsx
import { useView, useWebMcpView } from '@sempods/app-sdk/react';
import { createWebMcp, type ReadingProfile } from '@sempods/web-mcp';

const stories = 'https://sempods.org/fundstueck';
const events = 'https://sempods.org/aaltra';
const shapesUrl = 'https://app.example/shapes.ttl';

export function createReader(
  loadProfile: (signal: AbortSignal) => Promise<ReadingProfile>,
) {
  return createWebMcp({
    publicPods: [
      {
        pod: stories,
        profiles: [
          {
            context: stories + '/_system/contexts/main',
            profile: 'https://app.example/app.jsonld#data',
            loadProfile,
          },
        ],
      },
      events,
    ],
  });
}

export function useStoryTools(
  reader: ReturnType<typeof createReader> | undefined,
  screen: { url: string; story?: string; preview: boolean },
  published: (iri: string, signal: AbortSignal) => Promise<boolean>,
  openStory: (iri: string) => void,
) {
  const view = useView();
  useWebMcpView({
    reader,
    source: view,
    url: screen.url,
    enabled: !screen.preview,
    resource: screen.story,
    shape: '#Article',
    shapesUrl,
    async showResource({ pod, resource_iri: iri }, signal) {
      if (pod !== stories || !(await published(iri, signal))) return false;
      signal.throwIfAborted();
      openStory(iri);
      return true;
    },
  });
}
```

Call `createReader(loadProfile)` once where the public sources are declared.
Use one hook for the active screen. Supply a canonical **public** URL and an
exact resource IRI. The hook uses the SDK language unless you pass `language`.
It reads only `podUrl` and `contextIri` from a bound view. A null view or a
source outside the declaration keeps the tools off. With no provider, pass a
public Pod URL as `source` and the page language explicitly.

- On the article, `describe_pod()` explains the fields of the shape resolved
  against `shapesUrl`. A full shape IRI also works. Use `profile` to choose a
  specific declared interpretation.
- On the archive, omit `resource` to clear the selection and shape. Pass
  `source: events` for `describe_view()` to identify the event Pod, or omit
  `source` for an archive spanning both Pods. In either case `describe_pod()`
  returns the overview of all declared Pods.
- For an event, pass `source: events`, the event IRI and no shape.
  The agent then sees only that Pod with a null profile. A missing or invalid
  base for a local shape also leaves the selection unprofiled.
- Only supply `showResource` if the host can check publication and route the
  result. Missing, withdrawn and future records must leave the page unchanged.
  Check cancellation after asynchronous work and before navigating. The agent
  can still query **all anonymously readable data** on the listed Pods. Keep
  embargoed data in a private Context until publication.
- A change of selection or language cancels pending `describe_view`,
  `describe_pod` and `show_resource` checks. Independent Pod reads such as
  `find` continue while the registration stays active.
- Disable the hook while inactive, previewing or waiting for the first public
  screen. This cancels discovery and all pending calls and removes the tools.
  Removing the host callback removes
  `show_resource`. Without browser support, reading continues without discovery.
  A setup failure leaves the page usable. Use `onError` for local diagnostics
  and disable then re-enable to retry.

### Shared SDK appearance

`AppAccess`, `ResourceEditor`, `UpdateNotice`, `AccessNotice` and
`CallbackNotice` share a scoped baseline: light and dark, 44px targets, visible
focus, wrapping comparisons; no stylesheet import or UI framework. The app's
own header, rows and controls stay unstyled. `ResourceEditor` styles its fields
and actions; in place it is a quiet tinted card, or unframed with
`presentation="plain"`, whose actions become the footer of a host frame
([editing a form](#editing-a-form-useresourceeditor)). `RemoveButton` brings its own
icon look. Notices and editors are transparent; `AppAccess` keeps its themed
background.

The host owns the colour scheme. A page without one stays light, so enable dark
appearance in the app's CSS and keep page colours compatible (`light-dark()`):

```css
:root {
  color-scheme: light dark;
}
```

Theme with `--sempods-bg`, `--sempods-text`, `--sempods-muted`, `--sempods-line`,
`--sempods-accent` (controls; the default is muted sage) and
`--sempods-on-accent`, on an ancestor or a component's `style`/`className`.
`--sempods-font` sets the font family (default `system-ui, sans-serif`) and
`--sempods-radius` the corner radius of controls (default `8px`); cards and
dialogs use 1.5 times it, `0` makes every SDK surface square.

A UI kit with its own action variants and field style maps them onto eight more
tokens; each defaults to the token in the last column, so the look stays the same
until you set one. The SDK has two action roles, the one main action of a
surface (Save, Confirm, Sign in) and its other actions (Cancel, Discard, text
buttons), and each role has the same three parts:

| Token                        | Styles                                              | Default                             |
| ---------------------------- | --------------------------------------------------- | ----------------------------------- |
| `--sempods-field-line`       | Borders of fields; keep it at 3:1 to the background | Sage grey, separate from separators |
| `--sempods-primary-bg`       | Surface of the main action                          | `--sempods-bg`                      |
| `--sempods-primary-text`     | Text of the main action                             | `--sempods-accent`                  |
| `--sempods-primary-border`   | Border of the main action                           | `--sempods-accent`                  |
| `--sempods-secondary-bg`     | Surface of the other actions                        | `transparent`                       |
| `--sempods-secondary-text`   | Text of the other actions                           | `--sempods-accent`                  |
| `--sempods-secondary-border` | Border of the other actions (1px)                   | `transparent`                       |
| `--sempods-focus`            | Focus outline of SDK controls                       | `--sempods-accent`                  |

When a role changes, check its three parts together and keep its text at 4.5:1
to its surface, or to the page where the surface is transparent. States follow from
the parts: hover mixes 12% of the text into the main action's surface and 8%
into the other actions' surface (in `oklch`), disabled actions are dimmed, and
focus draws `--sempods-focus`. The borders stay inside the 44px target.

The default field border is stronger than the separator. When changing the
background, set `--sempods-field-line` with at least 3:1 contrast.

On Tailwind CSS 4, [@sempods/app-ui](../packages/app-ui/README.md) sets all of
these tokens from one palette and adds shadcn/ui components that work inside
SDK editors and beside SDK confirmations. Its stylesheet marks the root with
`--sempods-app-ui-loaded: 1`, part of its contract: a tool reads that
property on `document.documentElement` to tell a kit app from one with its own
styles.

React 19 [hoists the scoped sheets](https://react.dev/reference/react-dom/components/style);
they need a CSP that allows inline styles, otherwise build presentation from
the public hooks.

#### Cascade layer order

The SDK's sheets sit in the cascade layer `sempods`. Declare the order at the
top of the app's first stylesheet, before any other rule or import:

```css
@layer theme, base, sempods, components, utilities;
@import 'tailwindcss';
```

A reset in `base`, such as Tailwind 4's preflight, then stays below the SDK,
and the app's classes in `components` and `utilities` apply on and inside SDK
surfaces without importing utilities unlayered. The order is fixed by the
first statement that names a layer. The SDK's sheet carries
`@layer base, sempods;`, which yields the same order when React inserts it at
the start of the head, ahead of the app's CSS. When the app's CSS comes first,
for example because a framework hoists it as a sheet with its own precedence,
the app's statement decides alone; without `sempods` in it, the SDK's layer
ends up last, above the app's classes.

Two kinds of app rules override every SDK rule, so keep element selectors
(`button { … }`, `input { … }`, `*`) out of them or scope them to the app's
own elements:

- **Unlayered rules.** An unlayered reset (Tailwind 3's preflight,
  normalize.css, Bootstrap's reboot, `* { margin: 0 }`) reaches AppAccess's
  sign-in screen and dialogs. Move it into `base`; upgrading from 0.6.0 is
  described in the [migration guide](migration.md#sdk-styles-in-a-cascade-layer).
- **Layers after `sempods`.** `components`, `utilities` and any layer first
  named after it, such as `@import 'app.css' layer(app)` or `@layer reset`,
  win over the SDK, its base sheet included. Name such layers in the order
  statement, a reset before `sempods`.

The SDK's modal dialogs set `margin: auto` themselves, so a reset in `base`
does not move them off centre.

### Replacing the connection view

`components={{ Connections: MyPicker }}` replaces the connection view in the
sign-in gate, Context surface and management while keeping startup and callback
presentation. Standalone `AccessGate` accepts the same replacement. It receives
`ConnectionsProps` (`mode`, `podNames`, `podAddress`, `podAddressPrefix` and
`surface`, which is
`sign-in`, `context` or `management`) and uses `useConnections`, `useAppState` and guarded `useApp()`
actions, never raw runtime selection. The **Pods & access** button opens it;
access loss and toggling keep mounted content and drafts.

### Messages and language

| Provider prop | Controls                                       |
| ------------- | ---------------------------------------------- |
| `language`    | EN/DE messages; alone keeps English formatting |
| `locale`      | Formatting; alone it also picks the messages   |
| `timeZone`    | Displayed times                                |
| `direction`   | Text direction                                 |
| `messages`    | Partial overrides of `controls` and `errors`   |

- Without `language` and `locale` the provider reads `navigator.languages` once
  and uses the first German or English preference (else the first valid, else
  `en`). Pin English with `language="en" locale="en"`. Outside a browser pass
  preferences to `resolveLocale(undefined, languages)`.
- `messages={{ controls: { save: translate('save') } }}` or
  `messages={{ errors: { catalogue: () => '…' } }}` override single texts and
  retranslate in place; other codes keep defaults, so new SDK codes need no
  change.
- Texts added after a minor release, such as `controls.wrongAddress` (0.9.1,
  an app opened on another origin), are optional in the type: `createLocale`
  fills them, so a complete custom catalogue keeps compiling.
- The provider does not touch the page: set `document.documentElement.lang`
  to `useSdkLocale().language` so screen readers pronounce the app in its
  language, and with `@sempods/app-ui` wrap the content in its `I18nProvider`
  with `useSdkLocale().locale`, as the [TODO example](../examples/todo/src/app.tsx)
  does.
- RDF text language comes from the field definitions; the UI language never
  changes the RDF slot being edited.
- Headless: `createLocale(options).error(cause)` and
  `describeFailure(errors, reason)` (a complete `FailureMessages`, a structured
  `SdkFailure`) from `@sempods/app-sdk` give failure text without diagnostics.

### Dialogs and accessibility

The leave confirmation is a native modal `<dialog>` (role `alertdialog`) with
focus, Escape and focus restoration, in the top layer above an app's own
`showModal()` dialog, which becomes inert. Editors and an inline `AppAccess`
may live in an app modal under the same provider; keep it mounted while a
confirmation is pending. Above an open React Aria overlay (the UI kit's
`Dialog`, `ScreenDialog` or a popover), the SDK's modal dialogs carry
`data-react-aria-top-layer`, so the overlay does not mark them or their
ancestors `inert` and test tools such as Playwright click them directly.

### Custom layouts without AppAccess

Keep the provider and compose `CallbackNotice`, `AccessNotice` and own controls
from the guarded `useApp()` actions.

- A control that shares more or changes what the app may access passes
  `{ intent: 'change-sharing' }` to `authorize`
  ([changing sharing](#changing-what-the-app-may-access)); a sign-in control
  does not.
- Call actions only from user input. Disable controls until startup storage is
  durable and while `changing` or `confirmingLeave`; show errors with
  `useSdkLocale().error`. `false` means the leave policy declined (a sign-in it
  cancelled is not an error).
- Restoration is per connection. While one connection is `restoring`, keep
  global actions (adding a Pod, choosing another one) and other connections'
  actions enabled. On the restoring connection, show its status and offer no
  sign-in; adding its own Pod address counts as that sign-in. Its sign-out and
  **Forget** stay available and win over the restoration. `PodChooser`
  follows these rules for adding a Pod. While the app
  starts, `starting` is true: show a startup screen or a skeleton (see the
  [startup sequence](#startup-screen-and-static-splash)); while the active
  connection restores later, `access.pending` is true. A
  saved session whose Pod does not answer its discovery within 15 seconds ends
  `restorable` with the prompt `unreachable`: offer `retryRestore(id)`. A due
  credential is renewed while it restores, which can take up to 20 seconds
  more. With several Pods, a working one takes over from an active one that
  cannot work, or that still restores after 5 seconds
  ([several Pods at startup](browser-runtime.md#several-pods-at-startup)). A
  re-authorization's callback waits for a renewal of that session under way;
  one that waits too long fails with `coordination` and keeps the session.
- Read `useAppState().access` for what needs attention, or compose the
  [access parts](#access-prompts-and-your-own-placement). A failed or cancelled
  callback activates its connection; its prompt (or the deprecated
  `callbackNotice`) tells whether a `startup.interaction` outcome is current.
- A `leaving` connection (navigating to the Pod) stays inert without a
  sign-in. `active` and `renewing` are authentication, not Context access. A
  cancelled or failed re-authorization keeps the session (`startup.resumed`); an
  unreachable Pod at startup is `ended` with `restorable: true`, like a saved
  session that timed out.
- `access_denied` cannot tell cancel from decline and its
  `error_description` is never shown: the notice says no access was granted
  (`controls.signInCancelled`) with **Sign in**, or after a declined
  re-authorization that the change was not confirmed
  (`controls.sharingUnchanged`), an
  information that needs no action.
- A request for named Contexts that failed beside a working session shows
  `controls.accessUnconfirmed` and only **OK**: the prompt's **Sign in** would
  replace the grants the app has. Your own control asks again. Do not tell the
  person whether the Context exists; the Pod does not say.
- Select a readable Context explicitly; reloads reselect the last one while
  readable. Catalogue refresh and authorization never retry a write. A busy
  startup offers reload guidance, not a fake restart. Saved-record warnings do
  not hide healthy connections.
- Keep content mounted through same-target access loss (hide or make inert),
  keep notices outside the hidden part and move focus to the access feedback.
  Hiding neither cancels code nor authorizes requests. `AccessNotice` keeps an
  empty catalogue, no selection and read-only distinct. The widgets example's
  `AccessPanel` shows this.

### Several widgets in one host

The [widget guide](widgets.md) composes a list and a quick-add form under one
host runtime and provider, without `AppAccess` in every widget.

## Part 5: Reference

### Load states

`useLoad`, `usePodLoad` and `useList` return `state`: `loading`, `ready`,
`unavailable`, `cancelled` or `failed`. Failed is not empty.

| The read settles with                                          | `LoadState`                                                              |
| -------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `ok`                                                           | `ready`; `data` is the body                                              |
| `cancelled`                                                    | `cancelled` until `reload()`                                             |
| `invalidated`, or read access lost or target changed meanwhile | `unavailable`, after one retry while the target stays readable           |
| `refused` (`401` or `403`)                                     | `failed`; `error` is the result, e.g. `{ kind: 'refused', status: 403 }` |
| another kind (an unwrapped `not-found` is a type error)        | `failed`; `error` is the result                                          |
| a thrown error, such as an `SdkError`                          | `failed`; `error` is the thrown value                                    |
| a transient thrown error, with `retry`                         | sent again after a pause, still `loading`; `failed` once spent           |

- `reload()` starts a new cycle, `cancel()` stops one; late results are
  ignored even if a reader ignores abort. A new target starts a new loader;
  old ones never restart. Write-only loss keeps data; read loss removes it.
- Before a Context read reports `403` the runtime
  [reloads the catalogue](browser-runtime.md#subscribe-and-bind): no longer
  readable gives `unavailable`, otherwise `failed`. An unrenewable `401` is
  `failed`. Nothing repeats a refusal under the same grants; offer
  `reload()`. When a Pod's grants change, a failed Pod load (a refusal
  included) reads once more under the new grants; a Context load keeps its
  failure. `sdkFailure(error)` from `@sempods/client-sdk` gives an
  `SdkError`'s reason. A guard stop arrives as `invalidated`.
- `retry: { transient: 1 }` (at most 3, default 0) repeats a read that failed
  transiently, as `isTransientFailure(error)` from `@sempods/client-sdk`
  tells: no answer, or `408`, `429`, `500`, `502`, `503`, `504`, such as a
  Pod's store timeout under load. The loader waits about 1, 4 and 16 seconds
  first and stays `loading` (with `previous` under `retain`); only the last
  failure shows. With `podReadLimit` the repeat waits for a slot like a new
  read, with the loader's current priority. `reload()`, `cancel()`, changed
  grants and lost read access end a waiting repeat. A refusal or another
  failure is never repeated, and writes are never sent again.
- With `retain` a reload shows `{ kind: 'loading', previous }` and a failed
  refresh `{ kind: 'failed', error, previous }` (unconfirmed by that read).
  Retained data is only what a read returned; another connection,
  authorization, Context, definition or `key`, lost read access, changed grants
  and `cancel()` drop it.

### Selection and draft lifetime

`useApp()` has the guarded `selectConnection`, `selectContext`, `connect`,
`authorize`, `disconnect`, `forget` and `navigate(action)`, plus unguarded
`refreshContexts(id)`, `loadContextLabels(id, iris)`, `retryRestore(id)` and
`cancelAuthorization(id)`.
Read state with `useAppState`, `useConnections` and `useView`.
`useDraftGuard(dirty, discard, scope?)` registers your own draft:

| Scope                | Use for                                                    |
| -------------------- | ---------------------------------------------------------- |
| `'target'` (default) | A draft that survives row navigation                       |
| `'local'`            | A draft that row navigation leaves                         |
| `'connection'`       | A draft at an explicit Context (`bindContext`)             |
| `'explicit'`         | A creation at an explicit Context; only connection changes |

| Change                                                             | Leaves (asks, then discards)                  |
| ------------------------------------------------------------------ | --------------------------------------------- |
| Row navigation (`navigate`, `useSelection().select`)               | `local` (or unscoped) and `connection` guards |
| Context selection (`selectContext`)                                | `local` (or unscoped) and `target` guards     |
| `selectConnection`, `connect`, `authorize`, `disconnect`, `forget` | every guard, except as below                  |

- `disconnect` or `forget` of a connection that is not the active one leaves
  only the work bound to it: SDK forms and editors name their connection
  (`LeaveGuard.connectionId`), and an app's own `connection` or `explicit`
  guard that names none, which may be bound to that Pod, is asked about too.
- Work bound to its own connection
  ([rows of several connected Pods](#rows-of-several-connected-pods),
  `LeaveGuard.connection` for a guard registered with the controller) is left
  by a connection action only when it acts on that connection (`disconnect`
  or `forget` with its ID) or signs in, which leaves the page: `authorize` of
  any connection and `connect` under `signIn: 'required'`.
  `selectConnection`, `selectTarget` to another Pod and `connect` without a
  sign-in leave it alone.
- A pending write blocks every change, except that a saving `connection` or
  `explicit` draft does not block a Context selection, work bound to its own
  connection blocks only the connection actions that leave it, and signing
  out of or removing another Pod waits only for the writes it would leave. A
  confirmation names unconfirmed writes it leaves and warns that discarding
  does not undo them.
- A declined change discards nothing; the target stays when its replacement is
  gone. A prompt whose connection stops being active (a returning sign-in, a
  removal, a sign-out) is cancelled: the action resolves `false`, nothing runs.
  A prompt to open a row bound to its own connection follows that connection
  instead: it is cancelled once that connection goes or stops reading.
- While any Pod's sign-in or **Change access** redirect is pending, not only
  the selected Pod's, the page is leaving: every guarded change resolves
  `false` at once, a prompt still open is cancelled, and the content is
  inert. Selecting the Pod or Context that is already selected resolves
  `true` and changes nothing. A redirect still here after three seconds (the
  browser stopped it, or the person stayed in a leave prompt) asks whether
  to **Stay on this page** or **Keep waiting**; staying abandons the redirect
  (`cancelAuthorization(id)`), so a re-authorized session restores (a first
  sign-in ends `interrupted`) and the content works again. Each
  redirect waits its own three seconds. A custom surface can offer the same.
- Content is inert during confirmation and action preparation. The policy
  does not cover direct runtime calls.
- Leaving the document (reload, closing the tab, typing an address, Back past
  the app's first entry) cannot be guarded or undone by the app. While any
  guard has a dirty draft or a pending or unconfirmed write, the controller
  registers one `beforeunload` listener, so the browser shows its own leave
  prompt (its text cannot be chosen; browsers show it only after the person
  interacted with the page). It removes the listener once nothing unsaved is
  left, so a clean page keeps its back/forward cache. A confirmed connection
  action that leaves the page itself, such as a sign-in, does not ask again.
  Pass `unloadPrompt={false}` to `SempodsProvider` to opt out, for example
  when the app keeps its drafts across reloads itself.
- Until startup settles there is no Context view: `TargetScreen` renders
  nothing, while Pod reads work. Hooks outside it, such as `useCreation`, reset
  their draft when a view appears; disable their inputs while
  `useWorkflowAccess().write` is false.
- A confirmed target change discards editor state and aborts reads (A → B → A
  is fresh). Same-target refresh, access or locale changes keep drafts. Read
  loss clears the server baseline, not the draft; a failed catalogue check
  keeps the last accepted facts and the editor beside its feedback.
- `disconnect(id)` resolves `true` when it ran, not when sign-out was saved. If
  saving failed the connection keeps an ended session with
  `problem: 'disconnected', saved: false`; offer a retry (custom sign-out
  controls carry the advice, `AccessNotice` does not), and do not suggest
  reloading, which may restore it. Once saved, the Pod stays listed as
  `signed-out` with its address; `forget(id)` removes it (see
  [remembered Pods](browser-runtime.md#remembered-pods)).

`useWorkflowAccess()` gives read, write and catalogue facts and each requested
feature scope's required/optional and granted/missing/unknown status, for the
Context only. Missing optional features keep the session; nothing is inferred
from an absent grant, and the server decides each operation.

### Without React

- A `BoundView` has an immutable `getSnapshot()` (`current`, `read`, `write`,
  `catalogue`, `revision`; no credentials) and `subscribe(listener)`, which
  sends changes, not an initial call. An invalid view never revives; get the
  next one from the runtime.
- `createAppController(runtime, options?)` gives the same guarded policy;
  `start()` and `stop()` it. `register` guards (default `scope: 'local'`; the other
  scopes as in the tables above) and `unconfirmed()` for pending write-outcome
  evidence. Give a guard `subscribe(listener)` so the browser's leave prompt
  follows its `dirty()` and `blocked()`; `{ unloadPrompt: false }` opts out.
  Block input while `changing` or `confirmingLeave`; close a custom prompt
  whenever `confirmingLeave` turns false. `view` is `null` until `startup` or
  `startupError` is set.
- The snapshot's `pod` is the active `BoundPod` for
  [direct Pod reads](browser-runtime.md#read-the-authorized-pod-dataset). With
  `{ contextSelection: 'on-demand' }` call `runtime.loadContexts(id)` for a
  Context flow.
- `createViewLoader(view | pod, read)` and
  `bindResourceEditor(view, iri, definition)` behave like their hooks (no
  fallback from Context to Pod reads). A loader starts on `reload()`; dispose
  both on a target change. `bindCreation` and `prepareCreation` capture
  creations.
- Subscriber exceptions are reported asynchronously, isolated from other
  subscribers and settlement; `editor.loaded` still settles.
