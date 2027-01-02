# Architecture decisions

The decisions that shape the SDK packages, each with the reason behind it.
Details live in the package READMEs and guides; this page explains why the
code is the way it is.

## Two packages, one direction

`@sempods/client-sdk` is the portable protocol client for browsers and Node:
Pod handle, context views, subject and query operations, portable OAuth and
editing. `@sempods/app-sdk` adds the browser runtime (login, durable sessions,
bound views and Pod readers), UI messages and an optional React layer. app-sdk depends on
client-sdk, never the other way round.

_Why:_ scripts, servers and agents need the protocol without browser storage or
React; apps need sessions and UI on top of the same client, not a second one.

## Public WebMCP tools as an optional browser package

[web-mcp](../packages/web-mcp/README.md) offers the same anonymous, stateless Pod MCP reads to plain HTML pages and app readers. It has no dependency on the app runtime, React or credential handling. The MCP transport goes directly to a site-selected public endpoint. The app supplies current selection and routing. A host-supplied reading profile describes one interpretation of the data within a context. It grants no access.

The [React hook](react-authoring.md#public-screens-and-webmcp) accepts a configured public reader from the host. This keeps both the React entry and its types usable without installing the optional package. The reader owns source matching, discovery and anonymous requests. React owns the registration lifetime. A change of view cancels descriptions and navigation checks that depend on the old screen. Independent reads keep their original Pod targets and can finish while the same registration is active. Neither component derives public sources from a session.

## A UI kit beside the SDK, gated where the SDK changes

`@sempods/app-ui` holds shadcn/ui components on React Aria Components, a few
adapters (routed screen dialog, header menu, calendar-date chooser, action
button), the router over an app-owned address model and the theme token
contract. The router is the template's own, not a router library
(sempods/sempods-apps-template#121): it moves every switch, Back and Forward
through the SDK's `navigate` and passed the template's 29-check routing matrix
where the tried library adapters did not; shipping it in the package lets
corrections reach existing apps. It depends on app-sdk's React entry and on
client-sdk's `edit` entry, whose classification of stored dates the `date`
field and the formatters share, and is released with them; app-sdk and
client-sdk never depend on it and stay free of a UI framework. Apps own their
palette, screens and copy, and take anything else from React Aria directly.
The kit shapes SDK surfaces only through app-sdk's public hooks: the theme
tokens, and the host frame (`data-sempods-frame` with `--sempods-frame-*`)
whose footer a plain `ResourceEditor` becomes (#428). It never uses SDK class
names or markup.

_Why:_ a UI kit copied into every app drifts apart, and an update cannot reach
a customised copy. The kit's correctness depends on SDK behaviour (Escape
boundaries, the SDK's native `<dialog>` confirmations, editor close semantics),
so its browser gate runs in this repository, where SDK changes originate. React
Aria handles dismissal through its own overlay's events and so respects the
SDK's boundaries, and its calendar works on `CalendarDate`, which matches the
SDK's `date` field; Radix blocked the SDK confirmations. The comparison is in
the template's spike, sempods/sempods-apps-template#120.

Markdown text is an opt-in entry of the kit, `@sempods/app-ui/markdown`,
with `react-markdown` and Tiptap as optional peers, so apps that show plain
text load nothing for it and install only the small parser extension for
GitHub's strikethrough, a dependency of the kit. People who write notes
mostly do not know Markdown, so the field writes text formatted, as it
reads, and stores
standard Markdown: Tiptap's headless editor with the kit's own toolbar for
paragraphs, headings, bold, italic, strikethrough, web links and lists. A
text with anything else, which another app may have stored, is written as
Markdown in the kit's textarea, with the same preview. UIW's React
Markdown Editor, which Focus used first, needed its own stylesheet and a
dozen colour overrides, drew an overlay with its own type sizes and showed
Markdown's characters to people who do not know them (#395).

_Why:_ the stored text stays the format every app reads, and the person
never sees its characters. The editor's document is read and written by the
kit, not by Tiptap's Markdown extension, whose parser differs from the
view's and which leaves a typed `1.` or `#` at a line's start unescaped: the
field reads with react-markdown's parser, so writer and view agree, and a
text it cannot represent is never rewritten in the editor, so nothing is
lost. Writing is loaded after the first paint, which reading never waits
for.

The photo viewer (`PhotoViewer`) is the kit's own code on its React Aria
modal: zoom, pan, swipe and the gallery strip are Pointer Events and a pure
geometry module, without a new dependency. The shown photo is the app's
value on a history entry at the same address (`nav.state`), so Back closes
the viewer and moving between photos replaces that entry. The kit sets
`aria-modal`, which React Aria leaves out for a WebKit bug that would focus
the first control in an iframe; the photo comes first here (#445).

_Why:_ PhotoSwipe opens its own overlay beside React Aria's, so its focus,
Escape and inert page would need patches tied to its internal event order,
and it brings its own stylesheet; react-zoom-pan-pinch moves one picture
and has neither keys nor a gallery; Yet Another React Lightbox is a second
modal system with its own styles. The viewer's needs are small: one modal,
three slides, a transform per photo.

## The protocol stays pure; convenience lives in the SDK

Pods speak RDF, JSON-LD and SPARQL with absolute IRIs. The SDK adds field
definitions, lists without SPARQL, safe editing and session handling, without
inventing protocol extensions. A `fields()` definition is plain mapping data
shared by Node and React, not a service instance.

_Why:_ every client of a Pod sees the same data model; conveniences can evolve
without changing servers.

## Expanded JSON-LD is read by one local subset, not a JSON-LD processor

Where the SDK reads a Pod answer by its RDF, one internal module in
client-sdk (`src/rdf/`) turns expanded JSON-LD into quads and quads into
canonical flattened node objects: JSON-LD 1.1 toRdf for documents without an
active context, relative references against the document URL. Any `@context`
other than `null`, `{}` or a list of them rejects the document. Find is the
first reader on it (#418, #422); the shared node shape is the one resource
reads already return. Resource reads, the catalogue and the Context
descriptions keep their spec-pinned canonical shapes, and CONSTRUCT passes
its body through unchanged; moving one of them onto the module would change
what it accepts and needs a decision of its own. The module is not exported.
Its evidence is the context-free toRdf part of the W3C JSON-LD API test
suite, vendored with its source commit; the cases where the SDK
deliberately differs are listed in that test.

_Why:_ Pods answer expanded JSON-LD, so a context processor (remote
contexts, a document loader, compaction) would add code and a fetch path
for input the SDK never needs, and a context it cannot apply fails closed
instead of being misread. A JSON-LD library as a dependency would also give
up the package's only-`oauth4webapi` runtime footprint. Apps that read
arbitrary public RDF keep jsonld.js and n3 as their own dependencies, as the
[public-RDF recipe](../examples/todo/recipes/public-rdf.ts) does. N-Quads
were not chosen as the shared basis: JSON-LD is what Pods answer and what
the SDK hands to callers.

## One owner renews credentials, one executor resends

`PodAuth` supplies and renews credentials; the client's request executor alone
decides whether to send a request again. It resends at most once, only after an
answered Bearer `401`, only with a different credential, and only while the
caller's signal and dispatch guards still allow it.

_Why:_ resend decisions in two places duplicate writes. A refused request that
cannot be renewed stays `refused 401` instead of becoming an unknown outcome.

## Results say what is known

Writes distinguish `applied`, `precondition-failed`, `not-found`, `refused`,
`not-sent` (nothing was dispatched, safe to retry) and `uncertain` (it may have
reached the Pod). Reads return refusals and cancellation as results and reject
real failures with a structured `SdkError` reason. UI text comes from app-sdk's
EN/DE messages, never from diagnostics.

_Why:_ an app can only recover correctly if it knows whether a write happened,
did not happen, or is unknown.

## Nothing is resent after an unknown outcome

An `uncertain` write, an unconfirmed creation or a lost delete is shown for
review and never repeated automatically. With read access, the person can
check the Pod. A [write-only submission](react-authoring.md#submit-without-read-access)
can be closed without claiming success. A person can explicitly send the
same conditional creation again while still authorized, unless the Pod
reported that the address was occupied.

_Why:_ a write-only inbox cannot be checked by reading. The create-only
condition protects an existing entry, but a recipient that processes and
removes it could process the same submission twice.

## Conditional writes by default

Saving and deleting use the strong entity tag that was read (`If-Match`);
creation uses `If-None-Match: *`. Overwriting is an explicit, visible choice.

_Why:_ concurrent edits from several devices are normal for personal data.

## Editing: conservative, with a bounded field rebase

An editor bases a draft on the whole version it read. For definitions created by
`fields()`, a `412` is rebased once onto the current version when exactly the
changed fields' terms are unchanged there, so two devices changing different
fields both keep their change. The same field changed on both sides, any other
definition and any lost answer go to review. Drafts are private, frozen copies
and are never dropped silently. A creation captures one subject IRI. Deletion
targets only the version the person saw.

_Why:_ safety must not mean a conflict dialog for every unrelated change, and a
merge must never guess for definitions whose dependencies are unknown.

## Reads span the readable Pod; writes name one context

A portable Pod read is an explicit, read-only operation on the Pod handle. Without
query-level dataset selection it queries the caller's authorized Pod dataset;
the server enforces that boundary. It needs neither Context selection nor a
catalogue. Provenance is requested in the query, for example `GRAPH ?g` in SELECT.

Context views retain scoped reads and are the only write path. Every write names
one Context; an empty selection, 404 or empty catalogue never retargets a request.
Context queries send dataset parameters and never retry without them. A merged
Pod result is not an editable snapshot: editing requires a known target and a
fresh Context-bound resource read with its applicable ETag. The complete catalogue
is a validated, response-relative permission summary; the server authorizes each
later request.

_Why:_ overviews and cross-Context joins need one authorized query, while scoped
reads and writes need explicit targets. Readers do not need to enumerate Contexts.

The write target need not be the selected Context. `runtime.bindContext` binds
an explicit, catalogue-checked Context without changing or remembering the
selection. It always returns a handle of its own and keeps a read-invalidation
domain per Context that selection changes never touch. Access follows the same
retained catalogue evidence as the selected view. An exact preset `contextIri`
also restricts explicit targets on its Pod. Handles for one Context of one
authorization lifetime share an internal write-observation identity owned by
the connection, so writes through either refresh the other's lists; handle
lifetimes and `key`s stay separate. React's `useContextEditor` edits a Pod-overview row through
such a binding and registers its editor as a `connection`-scoped guard, so
editing a row never retargets the app's selection or its other screens.
Given the row's connection, the editor and `useContextUpdate`'s row lanes
belong to that connection rather than to the active one: another active
connection leaves them alone, and only actions on their own connection and
sign-ins, which leave the page, ask about them (`LeaveGuard.connection`,
#408).

Client-sdk and the browser runtime implement independent Pod readers.
`BoundPod` invalidation depends on connection/session/grants, while Context
switches and catalogue/label changes affect only Context-bound flows. The
headless controller exposes the active reader in `AppSnapshot.pod`.
An opt-in runtime `podReadLimit` bounds explicit Pod reads per Pod URL and in
total, with Pods taking turns and a bounded `current` priority. Admission
lives in the runtime, not in an app queue, for two reasons. Only the runtime
holds a request until it settles, so a cancelled read keeps its slot until
then. And only the runtime can tell a loader that its read merely waited, so
waiting spends no recovery retry while the queued reads of old grants are
still dropped. For the same reason a loader's priority is a live value that
admission asks while its reads wait, not a restart: only the runtime knows
whether a read still waits or already runs, and a restart would abort a running
request that keeps its slot. Context reads, discovery and writes stay outside the bound.
Automatic labels load only for the selected, validated Context for every catalogue
size, with fallback names and cache lifetime tied to access authority, so a Pod
with thousands of Contexts never costs one description request per entry. An app
that shows more names, such as a list menu, asks for them explicitly with
`loadContextLabels`: at most 20 named, readable Contexts per call, sharing the
same cache and invalidation. The cost depends on how many Contexts are
requested, not on the catalogue size.

Controller/provider `contextSelection: 'required' | 'on-demand'` defaults to
`required`, preserving automatic catalogues and Context-based access UI.
With `on-demand`, startup, restore and Pod read/recovery need no catalogue or
description request, even with preset/remembered Contexts and several saved Pods.
Only a callback whose code could not be exchanged reads the catalogue once, to
find out whether the Pod still accepts the earlier session.
`usePodLoad` and `useLoad` share the cancellable, bounded loader while keeping
their handle/callback types correlated. Context failures never fall back to Pod reads.

Mounting `TargetScreen` or explicitly opening `AppAccess` management demands the
active connection's catalogue before a view exists, including when login becomes
eligible later. Concurrent demand shares the runtime operation; ready/empty/failed
catalogues are reused until explicit refresh, with chooser/retry reachable beside
the content. A headless/custom UI calls the existing `runtime.loadContexts` or
React `refreshContexts` action. The catalogue contract remains one complete
response; no paging, description sweep or per-Context query fallback is introduced.
`useWorkflowAccess` stays Context-only. Labels never gate selection or read access.

_Why:_ a Pod overview should not pay for Context discovery, while editing still
requires explicit, validated Context authority. One loader and the existing
coordinator keep these paths small and consistent. Scale evidence against a local
reference server is in [#40](https://github.com/sempods/sempods-typescript/issues/40);
evidence on a deployed Pod and in a real browser is tracked in
[#52](https://github.com/sempods/sempods-typescript/issues/52).

A reload may reselect the context the person chose last for that connection.
That is their own explicit choice, remembered as a browser preference rather
than a grant, applied only while the fresh catalogue lists it as readable and
never substituted by another context.

## Delegated login: dynamic locally, did:web when deployed

Login uses Authorization Code with PKCE. Local development registers a dynamic
client on a loopback callback; deployed apps identify themselves as `did:web` on
their own HTTPS origin, with no registration; a conforming Pod needs no DID
document, though [some Pods require one](deployment.md#pods-that-also-require-a-did-document).
The runtime never falls back from did:web to registration, and requires the
`iss` callback parameter whenever the Pod announces it (RFC 9207).

_Why:_ the app's identity follows from where its callback lives, and mix-up
attacks between Pods are ruled out wherever servers support it.

## Durable sessions shared by tabs, renewal before expiry

Sessions are stored as validated, versioned IndexedDB records with
compare-and-swap. The app's tabs share them: a tab claims a refresh under the
connection's Web Lock, after reading the record again, so its token is sent
once, and the other tabs wait for that lock and then read the stored result.
The store announces each change to the other tabs (`BroadcastChannel`), so a
renewal, a new sign-in, a sign-out or a forget reaches every tab. A first
sign-in under way in one tab shows as interrupted in the others until its
result is stored. A re-authorization stores its attempt beside the session
instead (0.9.0): the session keeps working in every tab, under the refresh
lock that also serializes the callback's code exchange, and only a
validated, stored result replaces it. A tab uses another tab's renewal of
the same session as it is; any other change makes it list that connection
anew, as a reload would, so nothing of the earlier state continues. Context selection and drafts stay per tab. A store that cannot
announce changes keeps one active tab per app, and a second tab shows a clear
notice. Renewal happens on demand: before a request whose credential is about to expire,
or after a request refused with a Bearer challenge. There is no background timer.
A `401` without a challenge on an unexpired credential neither renews nor ends
the session.
A refresh is claimed durably before its token is sent, while a failure
before that point keeps the session signed in. A refresh token is reused at
most once, within the Pod's grace period, only after an unknown outcome: when
the token request loses its answer (no connection, a timeout, a gateway
failure instead of a token or OAuth error answer) or a page left during it, the claim, which keeps the token
and when it was sent, sends it once more. Only an OAuth error answer of the token
endpoint, an expired access token without a refresh token, or an outcome still
unknown beyond the grace period ends the session; the Pod address stays.
Startup never waits for a Pod's discovery, and discovery, which only reads
metadata, gives up after a deadline: a Pod that does not answer is unreachable
and its saved session stays restorable. The storage namespace
derives from the app identity, so renaming the app or changing scopes keeps
sessions.

_Why:_ a reload or a short network failure must not log people out. A Pod with
a rotation grace period (sempods-kotlin#447) answers the one resend with a
fresh successor; a Pod without one treats it as reuse and refuses it, which
ends the session as before. Beyond the grace period the client holds no token
the server would accept, and another attempt would only trigger reuse
detection. People keep several conversations or lists open side by side; the
lock makes the other tabs wait for one refresh instead of failing its
compare-and-swap, and a claim no tab holds the lock for is one whose tab left,
so another tab may send its one resend. Listing a changed record as a start
does reuses one path instead of a rule for each pair of local and stored
state; the cost is a short `restoring` where a tab could have taken a stored
session as it is. The two leases exclude each other, also
against a tab of an SDK before 0.9.0. The token's own lifetime justifies renewal
without trusting a response, so a Pod that omits its challenge cannot strand a
session past its token's expiry; idle apps send nothing. A challenge-less `401`
does not conform to the specification and its cause is unknown: acting on it
could spend refresh tokens in a loop or sign people out on a Pod that uses `401`
for other refusals.

## A silent first sign-in is an opt-in, tried once per tab

Signing in stays one explicit action. A deployed `did:web` app in front of one
Pod (a preset or a single allowed Pod) may opt in to `firstSignIn: 'silent'`:
with nothing stored for the app on the device, startup asks that Pod once with
`prompt=none`. A session at the Pod with a standing grant signs the person in
without a click. `login_required`, `consent_required` and
`interaction_required` are not failures: the connection is signed out as one
never signed in to, and nothing is remembered. A per-tab note, written before
the redirect, makes it one attempt per tab, also after coming back without an
answer; without a tab storage nothing is tried. The portable client allows
`prompt: 'none'` as a protocol building block and keeps an authorization error's
`error_uri` as `providerLink` only when it has the issuer's origin and no user
information; the provider's free text is never kept.

_Why:_ a redirect without a click risks loops and lost drafts, so the opt-in is
bound to the first start, where neither a session nor a draft exists, and to
one note per tab, so no answer can start it again. Where a person usually has a
session at the app's only Pod (single sign-on), the click is redundant. A Pod
never grants a dynamically registered client silently
([SPS-AUTH-040](https://github.com/sempods/sempods-spec/blob/c6308c157d8c78be0ba6e9d91dba39a11a9ce883/spec/core/auth.md#SPS-AUTH-040)),
so `silent` needs a `did:web` identity. A link on the issuer's own origin leads
nowhere the person was not about to go to sign in, whereas provider text or a
foreign link inside the app's UI would let any Pod speak with the app's
voice. The flow stays internal to the runtime; an app with other needs builds
it from the client's building blocks until a second use shows its shape
([#373](https://github.com/sempods/sempods-typescript/issues/373)).

## Bound views, guarded navigation, safe UI defaults

The runtime binds a view to one connection and context for one target lifetime;
a target or access change invalidates pending reads, and loaders retry once.
A Pod result belongs to its grants, and so does a Pod refusal: changed grants
refresh a ready Pod load and read a failed one once more, while a Context
load keeps its failure (its revision also moves for write-only changes).
Under the same grants nothing repeats a refusal. Only a transient read
failure (no answer, `408`, `429`, `500`, `502`, `503`, `504`) is sent again,
when the app asks for it (`retry`, at most three times, after growing pauses
and through `podReadLimit` like a new read); writes never are.
Losing read access clears server data but keeps drafts; losing write access
disables writes. React screens get a provider, a composable `AppAccess` login/recovery
surface and hooks over a framework-free controller. The app owns its frame and
an optional way to open access management.
The access surface does not own children or unmount drafts when access is lost.
Navigation that would replace a dirty draft or an
unresolved outcome asks first, and the UI is inert while a transition prepares. The controller exposes no
Context view until startup settles, so no Context screen can start a draft on a
connection that a returning sign-in is about to replace. A pending prompt whose
connection stops being active is cancelled without discarding anything. Guard
scopes say which changes leave a draft: row navigation keeps `target` guards, a
Context selection keeps `connection` guards (drafts bound to an explicit
Context), and connection actions leave all. A pending write blocks every change,
except that a saving `connection` guard does not block a Context selection.
Selecting a Context on another Pod (`selectTarget`) is one connection action
with one prompt: it selects the Context on the inactive connection first and
only then makes it active, so no intermediate target is writable.
Leaving the document is outside any router's reach, so the same guards drive
the browser's own `beforeunload` prompt: one listener per controller, present
only while a guard holds unsaved work, because a registered listener can keep
a page out of the back/forward cache. Apps may opt out (`unloadPrompt`); draft
persistence across reloads is not part of the SDK.

_Why:_ recovery should be the default behaviour of the building blocks, not
code every app writes again. A refusal under new grants is a new question,
asked once per change, so it is not a repeat; apps did that themselves
(#436). A transient repeat stays an opt-in with a small bound: the Pod's
store timeout comes from load, and a loader that repeats at once would add
to it.

## A known-Pod preset is configuration, not authority

The browser runtime accepts one immutable `preset: { podUrl, contextIri? }` next
to its identity and runtime-wide feature scopes. Headless and React controls
consume that same declaration; it removes repeated URL/reuse logic from the
ordinary app. It does not restrict explicit connections to other Pods or erase
foreign saved sessions. The durable namespace remains identity-based.

An exact configured context is an explicit app target, validated with the same
canonical rules as the catalogue. It wins over a remembered choice, is selected
only after fresh readable catalogue evidence, and has no alternative-context
fallback. Without it, user selection/remembered choice remains unchanged.
Neither a configured target nor readable catalogue evidence overrides required
feature scopes or the server's authorization.

_Why:_ a convenient default and an enforced allowed-Pod policy are different
contracts. The separate `allowedPods` option restricts exact canonical Pod URLs
without turning existing presets into authorization or changing stored identity.
Foreign records stay durable but cannot restore, become targets or exchange a
callback code under the restriction. The list is immutable for the runtime's
lifetime; omission preserves unrestricted behavior. The client exports
`isContextIri`, so configuration and catalogue validation share one canonical
predicate.

## PWA through guidance, not SDK tooling

Apps become installable through a guide and copyable recipes: a vetted
`vite-plugin-pwa` configuration and a dependency-free service worker. Workers
cache only the build-time app shell, answer only the app's own files and routes,
never touch callback, Pod or OAuth requests or session storage, and never take
over open pages; a new version starts after all windows close. The SDK ships no
service worker, manifest helper or build plugin.

_Why:_ caching, routing and hosting differ per build tool and site, while these
rules are what keeps sign-in and uncertain writes safe. A packaged helper can
follow once recipes show repeated boilerplate; an immediate “reload to update”
needs a page-level leave check first.

## Host-integrated widgets share one target and guard registry

Widget libraries consume the host's provider; the host owns identity, preset,
scopes, initialization, callback, disposal and worker registration. React and
both imported SDKs remain external peers of the widget library. A packed
list/quick-add consumer demonstrates this.

Widgets share one selected target. Multiple providers over a
runtime would split guard registries, not establish safe independent targets.
A mutating widget stays mounted through access changes, with recovery outside
hidden content. Arbitrary unmount/reload is not guarded by the local navigation
action. Independent targets, general removal guards and isolated iframe login
need separate contracts and evidence.

_Why:_ the small composition supports useful widget libraries with the current API while
keeping session authority and pending work in one place. See [widgets](widgets.md).

## Read-only is the app's choice, not a grant

An ordinary sign-in cannot ask a Pod for read access only: the person selects contexts at consent time
([SPS-AUTH-024](https://github.com/sempods/sempods-spec/blob/4a33f5d74e6100aad0fa1a2fc56b4843ab993685/spec/core/auth.md#SPS-AUTH-024)),
and the Pod enforces what was granted. An app can name Contexts and ask for
`read` on them, where the Pod supports it
([ask for named Contexts](browser-runtime.md#ask-for-named-contexts)).
Such a request only adds, so it takes away no `write` grant from an earlier
consent ([SPS-AUTH-078](https://github.com/sempods/sempods-spec/blob/4a33f5d74e6100aad0fa1a2fc56b4843ab993685/spec/core/auth.md#SPS-AUTH-078)).

app-sdk has no read-only mode. An app that only reads leaves out the write APIs;
a Pod overview through `BoundPod` has none to call. That restricts the app's
code, not its authority, and the person consenting cannot see the difference.

_Why:_ an SDK switch that disables write hooks would look like a permission while
the granted access still allows writes.
[Local testing](local-testing.md#test-an-app-that-only-reads) explains how to
keep an app read-only and check it.

## A named request never becomes an ordinary one

`prepareAuthorization` refuses `access` for a Pod that does not list the
authorization details type, instead of signing in without it. It accepts the
tokens of an answer whose grant report is missing or malformed, and says that
the grants are unknown.

_Why:_ an ordinary consent replaces all grants of the app
([SPS-AUTH-077](https://github.com/sempods/sempods-spec/blob/4a33f5d74e6100aad0fa1a2fc56b4843ab993685/spec/core/auth.md#SPS-AUTH-077)),
so a silent fallback could cost the app access it already has. A refused token
answer would cost the session: the refresh token is spent by then. The report is
a snapshot, so it is not part of the stored credentials.

app-sdk keeps the same line. `access` and `intent` are one or the other, a Pod
without support is refused before the page leaves, and a prompt after a failed
named request offers no **Sign in** while the session still works. It asks with
the session's own client ID, since grants belong to that. The app compares
`requestedAccess` with `reportedGrants` itself: the runtime calls a partial
approval `completed` and sends no second request.

_Why:_ each of these would otherwise turn an addition into a replacement, or ask
the person again for what they just declined.

## A kept session is proven after an approved request

After a callback whose code could not be exchanged, app-sdk reads the catalogue
once before it reports `resumed`. This also holds for an ordinary **Change
access**.

_Why:_ the person had approved, and an approval that widens `manage**` ends the
app's earlier sessions at the Pod
([SPS-AUTH-082](https://github.com/sempods/sempods-spec/blob/4a33f5d74e6100aad0fa1a2fc56b4843ab993685/spec/core/auth.md#SPS-AUTH-082)).
Without the read, the app would say that it goes on with a session the Pod no
longer accepts. A request to the Pod is the only evidence. The catalogue was
chosen because every Pod has it and because the narrower grants of an ordinary
choice show there as well.

## Captured work outlives access, not authorization

Drafts, pending writes and unresolved outcomes of resource editors,
creations and row updates belong to the app controller, not to a component.
Each is bound to the view it was captured with: its origin and its only
write authority. One rule decides how long it lasts, for selected and
explicit Contexts alike: while that view is current; after that, only while
it still holds work and its connection lost access without a new
authorization (the session ended, it is restoring, or it reads without a
token). Showing, hiding or unmounting a screen plays no part. Work kept that
way is found again by its target (Pod, Context, subject) through the view
that replaced its own, or without one; it is never written again without
access. A new session, another active connection or disposal ends it, so
earlier work is never handed to a new authorization. A sent write turns from
pending to unresolved in one step, so its late answer is always kept.

_Why:_ runtime handles are rightly replaced on every authorization change,
but they also served as the identity of stored work, so each store and hook
had its own rule for finding it again, and several combinations of an
ended session and a hidden or unmounted screen lost work (#274). One
controller-owned rule keeps the promise of same-target access loss without
per-hook special cases.

## Public data without a token, sign-in only when the app needs it

The runtime option `signIn: 'required' | 'optional' | 'none'` declares whether
an app needs a session. Under `optional` and `none` a connection without a
session sends its requests without a credential and reads the Pod's public
Contexts, which every read surface serves to a caller without a token
([SPS-GRANT-031](https://github.com/sempods/sempods-spec/blob/c6308c157d8c78be0ba6e9d91dba39a11a9ce883/spec/core/grants.md#SPS-GRANT-031)).
There is no anonymous session state: such a connection is `signed-out`, or
`ended` in the page where its session ended, and the runtime publishes
`Connection.reading` (`session`, `anonymous` or `null`). Reading without a
token gets a lifetime and generation of its own, so no request refused with a
token is sent again without one, and no handle survives the change. The app
controller treats the switch as same-target access loss
([captured work](#captured-work-outlives-access-not-authorization)): while a
guard holds a draft or an unresolved write, the selected view stays (without
access) until that work is resolved or discarded. Writes
follow the anonymous catalogue, which lists nothing as writable. Under
`optional` a runtime reads several Pods that way, each its own connection,
and remembers the address of an added one as a record without discovery or
client (#372), so the next start and other tabs list it as a Pod never
signed in to. `none` uses no session store or lock and needs one default Pod.
Under `optional`, signing in adds `public-read` to the optional scopes, and
required scopes are a configuration error.

_Why:_ a Pod's public data is Linked Open Data, and a presented but rejected
token never falls back to anonymous access
([SPS-CORE-015](https://github.com/sempods/sempods-spec/blob/c6308c157d8c78be0ba6e9d91dba39a11a9ce883/spec/core/index.md#SPS-CORE-015)),
so the client has to decide explicitly to read without one. Plain requests
without a token read exactly what the anonymous `scope=public-read&prompt=none`
token would, without its redirect, client identity and expiry without a refresh
token. A separate session state would duplicate `signed-out` and its reasons,
and break every app that switches over `session.kind`. Discovery and client
resolution wait for an actual sign-in, so an added Pod's address is saved
without them: in the one session store, forgetting, `rememberPods` and tab
sharing stay one mechanism, and SDKs without that record kind leave it
untouched. The analysis is in
[#240](https://github.com/sempods/sempods-typescript/issues/240#issuecomment-6751445738).

## A memory Pod beside the runtime, without an RDF engine

`@sempods/app-sdk/testing` offers `createMemoryPod`: a `BoundPod` for demo
modes and tests that answers from the app's own store. It is the client's
`createPod` over an in-memory `fetch`, bound by the same internal read
function as the runtime's `bindPod` (cancellation, invalidation, revision,
`podReadLimit` admission and `priority`), with controls for grant changes,
lost access and retirement. The app passes one function that answers a query
in the Pod's wire format (SPARQL JSON results, JSON-LD), or a `Response`. The
package takes no RDF engine, not even as an optional peer. The explicit-handle
form of `usePodLoad` needs no provider, so a demo renders real components
without a runtime. Context views, writes and Find stay out of it.

_Why:_ apps built their demos by casting a stand-in to `BoundPod`, which hid
the parts the loaders need and broke silently when `BoundPod` grew (#435).
Sharing the read function and the client's decoding keeps the memory Pod in
step by construction. A WASM engine as a peer would be the package's first
heavy optional dependency, while apps already choose their own store
(Oxigraph's browser or Node build, n3); the adapter is three lines.

## Not implemented yet

Preferred-language editing and multi-language maps, DPoP, revocation, server-side
rendering, and a browser-hosted Pod. Each can be added behind the existing
boundaries.
