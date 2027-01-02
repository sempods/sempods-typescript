# Development and package evidence

Node is pinned in `.node-version` (the supported minimum) and pnpm in `package.json`.
Tool dependencies have exact versions; `pnpm-lock.yaml` is committed. CI tests
only that minimum Node version; newer versions are expected to work but are not
tested.

## Commands

```sh
pnpm install --frozen-lockfile
pnpm exec playwright install chromium webkit
pnpm build
pnpm format:check
pnpm lint
pnpm typecheck
pnpm check:docs
pnpm test
pnpm test:publish
pnpm test:consumers
pnpm test:runtime
pnpm test:todo
pnpm test:ui
pnpm check
```

`pnpm check` runs format, lint, docs, typecheck, unit, publish, consumer, runtime,
TODO and UI checks in that order; `pnpm check:base` is the same without the UI
checks. `pnpm build:examples` bundles the examples for
manual runs; it is not part of `pnpm check`, because `typecheck` already compiles
them.

Linux CI runs the same checks in parallel jobs: `pnpm check:base` with Chromium,
and `pnpm test:ui --lanes=3` once each in Chromium, WebKit and Firefox.
`--lanes=<n>` (default 1) runs a browser's suites in n lanes side by side,
longest first, each lane against its own loopback Pod and browser instance;
locally, `pnpm test:ui --lanes=3` shortens the run too. The required
status check `Packages and consumers` passes only when all of them do. They run
for pull requests, for pushes to `main` and for merge-queue groups; the DCO check
runs for pull requests and is skipped in a merge group, whose commits it has
already checked on the pull request. These
jobs run in the official Playwright image of the pinned Playwright version
instead of installing browsers through apt. A Playwright bump must update that
image in `.github/workflows/check.yml` too, and a CI step fails while the two
differ. In the UI gate, a check that does not settle within 120s fails under its
own name, and so does a suite that does not end within 6 minutes. The
release workflow runs `pnpm check` in one job. CI reads `.node-version`; libraries emit ESM plus declarations with plain
`tsc -b` project references. Both `pnpm build` and `pnpm test` generate the
WebMCP version constant from its package manifest. Exports resolve built files,
with no source aliases.
Tests are typechecked too. `skipLibCheck` is false throughout.

## What the checks establish

- `format:check` and `lint`: Prettier and ESLint over packages, scripts, tests and
  examples.
- `test:publish` rejects missing or mismatched archives and tags. A fake
  registry exercises all four packages, stable and prerelease tags, failures,
  retries and conflicts. Reordered workspace dependencies allow a retry.
  Changes to dependency ranges, export priority or code stop the release.
  Nothing is sent to npm.
- `check:docs`: offline local Markdown file/heading validation, including agent and
  skill files, plus reachability from README and AGENTS. Regression fixtures prove
  failures for missing targets/anchors and isolated documents, valid unstaged moves,
  and package README links staying within the package or matching its release revision. See
  [documentation strategy](agents/documentation-strategy.md#automated-checks-and-their-limits)
  for deliberately separate checks and limits.
- `test` includes the JSON-LD reader's
  [W3C toRdf cases](../packages/client-sdk/src/rdf/w3c-to-rdf.test.ts): 62
  context-free cases of the W3C JSON-LD 1.1 API test suite, vendored unchanged
  with their [notice](../packages/client-sdk/src/fixtures/w3c-to-rdf.NOTICE.md).
  `node scripts/vendor-w3c-to-rdf.mjs <json-ld-api checkout>` regenerates them.
- `build`: strict library compilation, explicit `.js` ESM imports and a one-way
  app-sdk → client-sdk dependency. Test sources are not part of library output.
  It also writes app-sdk's app-author reference (`scripts/package-docs.mjs`): the
  AI entry and the guides and examples it links, without SDK contributor
  instructions, with links to anything not shipped pinned to the release tag.
  `check:docs` runs its fixtures, including a missing entry, a missing linked
  document, a broken anchor, a link leaving the package and shipped contributor
  instructions.
- `typecheck`: portable client source in Node-only and DOM-only environments,
  plus unit test sources and example sources. Browser policy options remain in the transport type
  even when Node's RequestInit declaration lacks them.
- `test`: retained catalogue/discovery validation cases (including real loopback
  HTTP), locale/date formatting and React draft preservation. These are fixture
  tests, not live Kotlin interoperability evidence. Runtime scenarios also cover
  durable storage, callbacks, scope/identity continuity, refresh (including
  renewal before expiry and the one resend after a lost answer: online,
  offline within and beyond the grace period, a page left mid-refresh, a
  resend refused or lost too), a discovery that never settles (beside a
  healthy Pod, a late answer after the deadline or a sign-out, explicit
  retry, other connections' actions meanwhile), target races and remembered Pods (sign-out and session
  end across a reload, `forget`, `rememberPods: false`, 0.7 records).
- `test:consumers` uses the [release packer](../scripts/release-packages.mjs)
  to install all four tarballs in a fresh React project and all except app-ui
  in a React-free project. It checks allowed files, required documentation and
  licences, workspace dependency resolution, the absence of links back to the
  workspace and the standalone reader's dependency boundary. It checks the
  installed app-sdk reference and its routes to both public reader examples.
  `test:runtime` also builds and runs a React app without web-mcp installed.
- Packed [WebMCP](../packages/web-mcp/README.md) runs the installed README’s
  programme script with its self-hosted module on a
  [plain HTML fixture](../tests/consumers/web-mcp.html) in Chromium. The page
  supplies an in-memory tool manager and public MCP responses. Both entry
  points must report the installed version on initialization. A separate
  check rejects JSON imports in any shipped JavaScript module. The article
  example in the package README compiles against the installed package in the
  React-free consumer. The [React reader](../tests/consumers/web-mcp-reader.tsx)
  creates its two-Pod client from the installed authoring guide. The same
  simulated browser checks article and archive selection, language, an event
  without a profile, publication checks, cancellation, preview and cleanup.
  No browser agent or real Pod is needed.
- Packed client root: a separate root-only browser bundle retains every export
  with tree-shaking disabled. Its import graph excludes oauth4webapi, React,
  app-sdk and client OAuth/session entry paths. Importing that bundle in Node
  with traps checks for calls to `fetch` and access to `window`, `document`,
  `navigator`, `localStorage`, `sessionStorage`, `indexedDB`, `location`,
  `history`, `XMLHttpRequest`, `WebSocket` and `EventSource`. Caught accesses
  also fail the probe. OAuth remains an installed dependency used by the
  separate `./oauth` entry.
- Packed Node: NodeNext, no DOM lib, strict declaration checking, actual execution;
  discovery, Pod SELECT/CONSTRUCT and a bearer read plus conditional writes hit a loopback HTTP fixture. A separate packed type check disables `noUncheckedIndexedAccess` and still requires a guard for absent SELECT bindings; all portable client README examples are compiled verbatim.
  Portable did:web authorization preparation needs no browser session fields.
  Import starts no requests.
- Packed browser: DOM only, no Node globals, esbuild browser bundle and Chromium
  execution; real loopback discovery, Pod SELECT/CONSTRUCT, a bearer read and a conditional write; verifies
  ambient cookies are omitted and the bearer reaches only data requests.
- Packed React: separately installs React/ReactDOM and their types, compiles and
  renders a provider/hook consumer in Chromium; language change retains the draft.
  The consumer emits declarations for an exported hook around `useCreation`
  so a private type in its inferred return value fails the build.
  Both bundles resolve installed artifacts, not workspace aliases.
- Documented apps: compiles the quickstart and its PWA adaptation, read from the
  installed app-sdk reference, against packed SDKs, and the React guide's
  custom sharing action. Chromium checks startup and, with a registration spy, verifies that
  importing the PWA `App` component registers no worker while the production
  entry registers exactly once. Native worker behavior is covered by `test:todo`.

- `test:ui`: the browser gate of `@sempods/app-ui`
  (`scripts/test-ui-consumer.mjs`). It packs client-sdk, app-sdk and app-ui,
  checks the app-ui tarball's files and its packed peer range (the same minor as
  app-sdk), installs them outside the workspace, compiles the reference screen
  in `tests/ui-browser` strictly against the packed declarations (React Aria's
  included, `skipLibCheck` off). Its task dialog and its address model are the
  installed README's `task-dialog.tsx` and `places.ts` examples as shipped, so
  every check below runs the documented recipe; its compact quick edit is the
  README's `quick-edit.tsx`, its view links on `?screen=tabs` the README's
  `view-tabs.tsx`, its view strip on `?screen=strip` the README's
  `view-strip.tsx`, its confirmation on `?screen=confirm` and
  `?screen=menu-confirm` the README's `confirm-dialog.tsx`; the screen routes with the
  package's `useNav` and uses the README's stylesheet setup. The README's other
  TSX examples are compiled. It is
  built with Vite and Tailwind CSS 4. The
  app's CSS has no `@source` line and its Vite config no `optimizeDeps` hint;
  the build must contain classes that only the package's JavaScript uses. A
  loopback fixture Pod (`scripts/ui-pod.mjs`) serves the build. Each browser
  runs against its own Pod, side by side: Chromium and WebKit, plus Firefox on
  Linux (`--browsers=` overrides; `--keep` leaves the build and a Pod running).
  The checks (`scripts/ui-checks.mjs`, ported from the template's spike #120):
  - the interop gate: Escape in a dirty field, in the SDK's leave and delete
    confirmations, on Close and in the heading menu and date chooser; Close
    then Cancel (question on top, centred, Tab kept); focus trap with the page
    behind inert; focus restored to the opener; Save after a cancelled close;
    closing the dialog, a menu and the date chooser right after opening; the
    date chooser's trigger still while pressed, so a slow press places the
    popover as a quick click does (#469), and so is a kit Button in an app's
    `PopoverTrigger` and `DialogTrigger` on `?screen=popovers` (#474);
    1280 → 375 → 1280px with a draft;
    Back and Forward, and Back with a dirty draft, staying and discarding
    (a ResizeObserver loop there reports the last observed elements and the
    popover's geometry with its page error);
  - the compact `Dialog` around an SDK editor: Close, then Cancel or Escape in
    the SDK's question, and Cancel in its delete question, keep the dialog
    and the draft; a press beside it asks, and discarding closes it unsaved;
    an unreadable source Context shows its problem instead of an editor; its
    close button is named in German; its corner Close is a 44px target around
    a 16px glyph, inside the dialog and clear of its title and fields, at
    375px and 1280px in light and dark, and closes it by pointer anywhere in
    the target and by keyboard;
  - a short confirmation (#368), the README's and one with `ActionButton`
    pills, labelled "Abbrechen" and "Gekaufte Artikel löschen" around a long
    unbroken list name, at 1280, 375 and 320px (1280px at 400% zoom) in light
    and dark: the dialog, its footer and every line of text inside the screen
    and the dialog, no sideways scroll, room for the focus rings, 44px targets
    (56px pills), Cancel before the answer and, for the README's buttons, side
    by side at 1280px; Tab reaches Cancel, then the answer, which Enter gives;
  - a menu action that asks first with the README's confirmation on
    `?screen=menu-confirm` (#391), answered at once by pointer or keyboard
    while the menu is still in its exit animation, at 375px in light and dark:
    the menu opened again at once by pointer, or by Enter once the focus is
    back on its button, holds the focus, moves with the arrow keys, closes with
    Escape and returns the focus to its button; Escape and an action without a
    dialog still play the menu's exit animation; on a touch screen (#426) the
    menu tapped open again after its dialog was dismissed, or tapped open on
    its own, and closed with Escape at once leaves and returns the focus to
    its button; WebKit reports an iPhone's five touch points, so React Aria
    defers the reveal there too; in Chromium and WebKit Escape must come
    before React Aria reveals the popover, with up to five runs to land
    there; in every engine the page itself presses Escape one frame after
    the popover is placed (#494);
  - the kit's other popovers on `?screen=popovers` on a touch screen (#452),
    in light and dark: a `DateChooser`, a `Select` and a `SuggestField`,
    each tapped open and closed with Escape at once, leave and keep the
    focus on their trigger; the `SuggestField` list is typed open and the
    on-screen keyboard emulated as a viewport 312px lower; WebKit reports
    five touch points, as an iPhone does, so React Aria defers the reveal
    and waits for the keyboard (on a Mac host it also takes the page for an
    iPad); in WebKit, and in Chromium except for the `SuggestField`, whose
    list Chromium reveals only after its transitions end, Escape must come
    before React Aria reveals the popover; the page itself presses Escape
    one frame after the `DateChooser` or `Select` popover is placed, and
    the `SuggestField` gets up to five runs to land there;
  - `ScreenDialog` full screen with safe-area insets, emulated through the
    DevTools protocol in Chromium only (other engines report a skip): Close
    below a 47px top inset, heading and Close beside 44px landscape side
    insets (the fields and the last action belong to the footer checks
    below); the ordinary phone padding without insets in every engine, and
    the centred dialog unmoved by insets; and, in every engine, a keyboard
    opening over a typed draft, as a shrinking viewport: 915px wide from 340
    to 150px high and 375px wide from 700 to 260px, the dialog full screen
    before and after, the field still focused, holding its draft and not
    under the heading, the last action reachable (#314);
  - the `ScreenDialog` footer of the README's task dialog (a plain SDK
    `ResourceEditor`) and of its creation form (`ScreenDialogFooter`) at
    1280px, on a 375 × 360 phone with 47/34px insets, at 740 × 360 with
    44px side and a 21px bottom inset, and at 740 × 300 (insets emulated in
    Chromium only): its divider meets the heading's edges, its actions start
    and end with the fields, it sits on the dialog's surface at its bottom
    edge above the bottom inset and covers the content while it scrolls, and
    below 320px high it scrolls with the content (#428); on the phone and at
    740 × 360, a save the Pod refuses while the fields are scrolled to the
    top brings its notice into view clear of the footer, without moving the
    focus to it (#471), and one it answers with a conflict while they are
    scrolled to their end focuses the review's heading at the top of the
    visible part, its actions above the footer at 740 × 360 and scrolling
    with it on the phone (#437); with German labels at 320 × 810, the
    editor's three actions and the creation form's actions beside a picker
    wrapping to two rows, a keyboard leaving 410px and a new line typed at
    the end of a long text shows its caret above the footer (#498);
  - the review of the README's task dialog after the person's own Save
    meets another client's change (`?screen=review`, #437): at 375 × 812 and
    692 × 800 its heading focused and in view with **Continue with my
    changes**, the values stacked at 375 and in two columns at 692; with a
    2,000-character note and all fields shown, its actions in view above the
    footer while the review is, never over it; by keyboard its controls
    before the fields, then Continue and Save writing on the compared
    version and keeping the other client's description; hidden and shown again
    (`Activity`), the review kept without taking the focus; the value labels
    and the note's contrast, light and dark; at 812 × 375 its actions inside
    44px side insets (Chromium); a custom draft without fields
    (`&whole`) with a label above each value, stacked at 375 and in two
    columns at 692;
  - the calendar-date roundtrip with the SDK's `date` field in
    Europe/Berlin, UTC+14 and UTC−11: stored `xsd:date` after Apply and Save,
    nothing written after a cancelled chooser or edit, a zoned `xsd:dateTime`
    kept until a day is applied;
  - keyboard use of the header menu and the calendar; focus back on the menu
    button after Pods & access, opened from the menu, closes by Escape or by
    Close once the menu has gone, with its ring after Escape (also after a
    Tab inside) and none after Close; a decorative leading icon in the menu that
    leaves the label as the item's name and typeahead, with all labels in
    one column, also right to left in an Arabic browser locale, and 44px
    rows; menu focus styles by
    input modality in light, dark and forced colors (a hovered row filled
    without a ring and neutral over the separator, no ring on the button
    after a pointer dismissal, one solid outline inside the row and around
    the button after Escape); 44px calendar targets at 375 × 812 and
    375 × 560 with Apply and Remove date visible as the chooser opens,
    German texts and locale, removing an optional date; filter chips by
    keyboard at 375px (one Tab stop, arrows, Space, filled and marked when
    chosen, 44px, no overflow); the action group at
    375 and 1280px; and, on a page taller than the screen with a scrollbar
    that takes width, the routed screen and the SDK's Pods & access sheet
    inside the visible width (#216). An engine without such a scrollbar
    (headless Chromium hides it) reports that check as skipped, and the
    summary counts skips apart from passes;
  - the cascade: package classes win over the SDK's element rules inside an SDK
    editor, and the token bridge reaches the SDK's own controls;
  - the packed theme checker on the default and fresh palettes across all six
    action combinations in both schemes, including rest and hover parity
    with the reference buttons and controls with known failing roles;
  - the stylesheet's root marker `--sempods-app-ui-loaded` (#496) in the
    built CSS, under the app's import and the host without Preflight, and its
    absence once the stylesheet is gone;
  - rendered contrast (`scripts/ui-contrast.js`): 19 controls that must pass or
    fail as stated, then seven states × two palettes with every action and
    secondary variant × light and dark × 375 and 1280px, including hovered,
    pressed and focused controls; the List state measures the filter chips,
    the Tabs state both view links. Each of these loads its own state, so four
    signed-in pages measure them side by side;
  - `SourceBadge` (#425) on `?screen=contexts&part=sources` after sign-in,
    with a long Context label at 375px: under a row's title, in details,
    directly in a flex row of a grouped confirmation beside its count and in
    the README's destination control (`source-select.tsx`). With one Pod a
    badge names the Context; after a second Pod with a long name connects,
    every badge adds its Pod. In light and dark every badge wraps inside the
    screen without sideways scroll, keeps its count on screen, stays whole
    inside the control and keeps its text's contrast, measured badge by
    badge in view; painted tints differ from the page and between the
    Contexts of one Pod, and no badge has a role or takes the focus. The
    control groups its Contexts by Pod and saves in one of the second Pod.
    In forced colours the tint gives way while text and border stay;
  - the routing matrix of the template's routing spike (#114), 29 checks with
    the package's router: a resource link, one with a named source Context and
    an invalid legacy link keep their address through sign-in; direct entry,
    plain and Ctrl/Cmd clicks on links, the action route and the menu route;
    Close to the in-app opener, or in place to the start after a direct entry;
    Back with a dirty draft, staying and discarding, and clean Back and
    Forward; Forward and a second Back while the SDK's question is open, kept
    and discarded; `history.go(±2)`; reload, then Back and Forward; legacy
    links become canonical by replacement while invalid ones keep their error
    page; the creation route wins over the resource pattern; unknown and
    invalid addresses show explicit pages; links name the source Context, a
    named source is read and written (the other Context's copy stays) also on
    the action route and after reload, and an unreadable one is an explicit
    error without an editor. Five more checks from the reviews of #208: an
    address with a source opens right after sign-in without a Context choice,
    and an unreadable source shows its error there too; after a fragment
    link's entry, staying after two entries back returns to the task screen
    and Close still returns to the opener, also after a replaced fragment;
    and a path with two leading slashes shows the not-found page. Two from
    #468 put another script's `pushState` entry between the list and the
    task: staying after Back onto it and past it returns to the task screen
    with the draft, and Close returns to the list past it. Two more from its
    reviews: after Back and Forward through the router's own entries, Close
    from a fragment link's entry still returns to the opener, and after a
    reload on another script's entry, staying after a declined Back never
    writes over an entry before it. The foreign-entry checks and the reload
    check run again with the Navigation API hidden, which every gate engine
    has, so the router's own entry keys are checked too; without it, a
    fragment link's entry has no position, so the fragment checks run with it
    only. These checks and the router's
    [unit tests](../packages/app-ui/src/router/nav.test.tsx) cover its rules
    for history entries, which the
    [app-ui README](../packages/app-ui/README.md#limits) shortens to what an
    app author can expect:
    - Keys: the router tells history entries apart by the Navigation API's
      entry key, also entries other code writes with `pushState` and
      replaced fragments. A browser without the Navigation API, such as an
      older Safari or Firefox, gets a key the router keeps in
      `history.state`.
    - The browser's list of entries: the router trusts it only while it
      matches the history, with each key once, no more entries than
      `history.length` and the current entry at its index. After a document
      loads again at its own address, WebKit names a key twice and Firefox
      keeps listing the replaced entry; from the first mismatch, checked also
      when the router starts, the router goes by positions until the document
      loads again. Where Firefox then names no current entry, the router keeps
      a key of its own in that entry's `history.state`, so staying after Back
      may show the shown entry again in place under a new key.
    - Positions: the router writes one only where it knows it. That is on
      its own entries; on a fragment link's entry, which the browser
      announces by the Navigation API's `navigate` event, also where Firefox
      names no current entry; and, no further on than it is, on another
      script's entry added after the shown entry. The entries the app opens
      from an entry without a position get none either. Another script's
      entry that Back or Forward reaches gets no position, and an entry
      without the router's state that the document loads on gets the first
      one only where the document began there: after a reload or a return to
      it, the entries before it are the document's too.
    - Fragment links without the Navigation API: the router cannot tell a
      fragment link's entry from another script's entry at the shown address
      that Back or Forward reaches, so it gives neither a position; `close`
      from there shows its fallback, and staying after Back past it shows the
      shown entry again in place.
    - A string or an array as `history.state`: an entry whose state another
      script set to one keeps it, also when the document loads on it. The
      router writes nothing there unless the app replaces that entry (`go`
      with `replace`, and `close` showing its fallback). Such an entry holds
      no app value either: Back or Forward to it at the shown address asks
      like a move to another value, and once the router shows it, also after
      `replaceUrl`, `nav.state` is `undefined`; where staying shows the shown
      entry again in place on it, `nav.state` keeps the shown value until the
      document loads again.
    - The history's length without the Navigation API: the router reads an
      entry that keeps the history's length as taking the shown entry's
      place, also another script's entry that dropped exactly one entry
      ahead, and counts an entry another script copies with the router's
      state as the same entry; a script that empties the router's state on an
      entry the app has left can still mislead that count.
    - Staying and `close`: where staying after Back or Forward lands short of
      the shown entry, the router goes on to it; where neither key nor
      position leads back, it shows the shown entry again in place, which
      costs that entry its own history; on an entry with another position it
      asks again. Where `close` finds neither the opener's key nor its
      position, it shows the fallback in place; where it lands elsewhere, it
      shows that entry;
  - views as links (#342, #343): `nav.link` marks the link to the shown view
    with `aria-current="page"` after a click and Back, a task's screen over a
    view marks neither view's link, and the current ghost link keeps the
    other link's text colour on a surface of its own with an underline, rest
    and hovered, apart from the other link hovered, on both palettes in all
    six action combinations, light and dark;
  - the app's value on a history entry (#444): one task's address in two
    editions as two entries; a direct entry has none, a reload and a return
    from another document keep the shown entry's, Back and Forward between
    the identical addresses show each entry's, and a replace at the same
    address changes it in place;
  - views on one baseline (#384): a tap switches to List and back on a touch
    screen, a pointer click and leaving keep the bar on the current link, and
    in forced colors Tab and Enter switch the view and reach the Filter
    action outside the `nav`, each with a focus outline apart from the bar. Both
    links stay without a surface or a text underline, cannot be selected and
    draw no tap highlight, and only the current one has a bar of at least
    3px on the row's baseline. WebKit matches forced colors without forcing
    the colours, so there the check covers the keyboard path only. With long
    counts at 320 and 375px and a root font size of 100% and 125%, the
    strip stays inside the screen beside the action, each count on one line,
    with 2.75rem targets;
  - the SDK editor's actions (#401) in the README's task dialog and quick
    edit, in German with long labels (one an unbroken word) at 1280, 375 and
    320px and with the default labels at 1280 and 320px, for a task and for a
    missing one whose blocked editor offers Check again with Delete and Save
    disabled: Delete, Check again, Cancel and Save in DOM and reading order,
    Delete at the row's start and 24px apart from an action beside it, Save
    at its end, 44px targets with room for their focus rings, every label
    line inside its button and nothing wider than the dialog;
  - ghost actions without Preflight (#392): a `Button`, an icon `LinkButton`,
    an `ActionButton` and `HeaderMenu`'s button rest without a surface under
    the app's stylesheet and under a host that imports only Tailwind's theme
    and utilities, where a native button keeps its face; at rest, hovered,
    focused by keyboard and open they paint the same surface, outline and
    ring under both, in light, dark and forced colors (there without the
    outline's colour, which follows the text);
  - filled primary controls on curved edges (#440) on `?screen=solid`: the
    default `Button` and `LinkButton`, `ActionButton` in every shape and an
    `ActionLink` paint their surface under the border, so with the solid
    actions no pixel 1.5 to 4px inside the edge of a screenshot differs from
    the surface, also when disabled, in light and dark; the outline,
    secondary, ghost and destructive variants keep theirs inside the
    border; hover, keyboard focus and disabled stay apart, and the inverted
    actions keep their border apart from their surface;
  - the kit's `Checkbox` (#337) on `?screen=checkbox`: a 20px box in a 44px
    target, ticked by a press at its edge and by Space with a solid focus
    outline, also in forced colors; and at 320px inside a plain SDK editor
    (#441) the same box, target and room for the row's title and action as
    in a creation form, ticked by a press at the edge and by Space after
    Shift+Tab, while a native checkbox's label there keeps the SDK's 44px;
  - rows renamed in place (#394): the README's shopping list (`rename-row.tsx`)
    with `InlineTextEdit` and the row's `useFieldUpdate` command, renamed by
    keyboard with the focus back on the name; Escape and Cancel write
    nothing; a press beside the field and Tab past it park the draft, which
    the next rename resumes and a list change guards, also while the list
    cannot be read or skips the item, while an untouched one is dropped; a
    name the list reads changed elsewhere, also after the row's own tick or
    while the field is open, locks Save until the person continues from it,
    so it is never overwritten unseen, also after a failed read, which
    offers to read again; a stored name with spaces around it, opened and
    left or saved untouched, is no change; a rename reopened right after its
    save starts from the saved name; an empty name is invalid; a denied
    write keeps the field and the draft; a change on the Pod locks the row
    until it is checked and acknowledged, and a later rename after the check
    is shown before Save; during a slow save the field stays
    locked and the focus returns to the name, or stays where the person moved
    it; read-only access shows names as text; German names; taps beside the
    field and 44px targets within 320 and 375px; and a second shape, renamed
    from a row's menu, where the field takes the focus the closing menu
    hands back and its own draft policy keeps a changed field open, also
    while another row is renamed, with the same rule for what Save may write
    over;
  - the shared notification host (#385) on `?screen=notices`, a shopping list
    with a composer fixed at the bottom: the PWA pilot's update notice at 375
    and 1280px in light and dark stays outside the flow (no row moves, no
    scroll height added), inside the screen and above the composer, takes no
    focus, is announced once and passes rendered contrast; with the keyboard
    open (375 × 420) it stays above the composer, which keeps the focus and
    its draft, also once the composer grows; three failures of one Pod update
    one warning, which retires once the Pod recovers; while the app's dialog
    is open the stack shows nothing and covers none of its controls, then
    shows and announces an error once it closes; a replacement renderer's own
    confirmation dialog in a portal (`&confirm`) stays open while the stack
    waits under it, and Confirm runs the action once; with a native dialog
    inside the notice (`&confirm=inline`), an ARIA one mounted there
    (`&confirm=aria`) or one kept mounted in the renderer's own list and shown
    through `hidden` (`&confirm=kept`), a brief notice published under it
    waits instead of expiring; Escape in any of these confirmations closes
    it, not its notice, and a new event under the same key closes it, so
    only a question asked anew answers that event; with `&limit=1` a warning
    that takes the slot waits for the open confirmation, also one published
    in the same task as the press that opens it; Escape dismisses the focused notice and
    returns the focus to the host's `focusTarget`; reduced motion stops its
    entrance; beside `AppAccess`'s own prompt stack
    (`accessPrompts={false}`, `&beside`) it stays above that stack, so a press
    on Sign in reaches it; after an app dialog kept mounted closes through
    `display` or `visibility`, the queued error shows and is announced once
    without a resize, and while an overlay opened by removing a class covers
    it, a brief notice waits instead of expiring, then returns once the class
    closes it again; a composer moved up through its style alone keeps the
    notice above it; with a 330px composer behind the gate at 667 × 375, the
    gate's notice keeps its full height, and while nothing waits no host
    queries the page each frame; in Chromium, with the page zoomed to 2×, the
    notice and its button stay inside the visual viewport, its sides included,
    and at 2.5× above a composer the app keeps at the visible bottom; before
    sign-in at 812 and 560px high it shows inside the SDK's gate, which keeps
    its Sign in clear, and Escape on it keeps the focus inside the gate. The
    keyboard check shrinks the layout viewport; a visual viewport shrunk
    alone, as Chrome on Android and iOS do for the keyboard by default, is
    covered only by the Chromium zoom;
  - the Markdown entry (#395) on `?screen=markdown`, installed with its
    optional `react-markdown` and Tiptap peers: the reading view is
    formatted in its first state on the page, fetches none of the images in
    Markdown or embedded HTML, shows that HTML as text, shows a hard and a
    typed line break as one new line each, links only web addresses and
    opens one in a new tab without an opener on a press; `MarkdownField`
    switches between reading and writing in place at 1280 and 375px by
    pointer and Enter, with the focus in the text and then back on the
    action, and reports no change; a text with HTML is written as Markdown,
    with the preview beside the source at 1280px only, and at 375 and 320px
    the field fits with 44px targets; text in the editor's set is written
    formatted: Ctrl/Cmd+B formats the selection and undo and redo work, also
    after a preview and back, the toolbar moves with the arrow keys and
    gives the focus back to the text, Ctrl/Cmd+K sets a link from its
    address, typed `*` and `[` stay text, `*urgent*` typed key by key stays
    text, two Shift+Enter keep a blank line, Tab leaves the text, also from
    a list item, deleting a space next to bold keeps the bold, formatting
    from an enabled action between letters saves and shows in the preview,
    a new address changes a link over two lines whole, and a heading over a
    line break shows as one line in the writer too; a touch on Bold keeps
    the focus in the text; a 400-heading draft switched twelve
    times keeps its place and draft; both writers follow the page colour in
    light and dark; and the README's `task-notes.tsx` in an SDK editor:
    switching writes nothing and leaves Save and Discard disabled, and a
    text typed with a line break and a list is saved as standard Markdown
    and opens again rendered. In a 375px dialog under the app's stylesheet
    and under a host without Preflight (#427), the reading view, the
    toolbar and the writer, rich with a long draft and source, keep within
    the field and the field within the dialog, and the focused writer keeps
    room for its focus ring. With `fill` (#439), in a form of fixed height
    at 1280 and 375px, the field reaches from the title to the footer's gap
    while empty, reading, writing formatted and writing Markdown, and
    switching moves neither the field nor the footer; a long rendered text
    takes the focus and scrolls with Page Down; typing at the end of a long
    formatted text scrolls the text with the caret in view, while the
    toolbar and the footer stay, and the link row opens above the text
    within the field; the Markdown source fills the field and, at 1280px,
    its preview beside it has the same height and takes the focus to
    scroll, also once typing makes a short text overflow;
  - the README's photo viewer (#445) on `?screen=photos`, in an article
    that the list's address opened with an app value on its entry: Tab and
    Enter on the lead and on an inline photo open the viewer with the focus
    on the photo, and Escape returns it to the same photo; the dialog is
    named and modal (`aria-modal`), the page behind it inert and not
    scrolling, and Tab stays inside. `+`, `0` and the arrows zoom and pan
    by fixed steps, the buttons zoom and fit, and a button that its press
    or a key disables passes the focus to the photo; the wheel zooms around the
    pointer, a click toggles zoom at that point, a drag pans and a click
    beside the photo closes; synthetic touch pinches around the fingers'
    middle, double-taps, swipes to the next photo and back, and pans a
    photo at 4× to its edge before the move goes on to the next; Previous on
    a photo at 4× shows the previous one wherever it has come into view. The
    arrows at fit and swipes replace the viewer's entry: Back
    closes it, also after a move, Forward opens it again, leaving the
    article removes the inert page and the scroll lock, and a reload opens
    it again while Escape still returns to the article's value. A photo that
    does not load says so. Zoom and the strip ease only without reduced
    motion. At 375 and 1280px, light and dark, the photo fits centred and
    the six white controls are 44px targets inside the screen that pass
    contrast. With an app's actions at 320 and 375px, the toolbar's
    controls wrap without overlapping and Close stays inside the screen; in
    Chromium a pinch that the browser synthesizes on a phone
    zooms the photo and not the page.

  Sizes and contrast are measured with reduced motion, so a zoom or fade that
  headless WebKit on Linux stretches over seconds cannot catch an overlay
  halfway; the behaviour checks keep the animations, and one check proves
  that reduced motion turns them off. WebKit on macOS moves the focus with
  Option+Tab, as Safari does by default for buttons. These are fixture checks in browser engines, not evidence from
  a real Pod, iOS, an installed PWA or people.

- `test:runtime`: a separate packed DOM-only consumer in Chromium, using native
  IndexedDB/Web Locks and real loopback Code + PKCE redirects/exchanges. Checks
  dynamic/did:web identity, durable reload, sequential multi-Pod, reactive refresh,
  second-tab exclusion and cookie omission. Uses the production client by default,
  including one/set/free Pod restrictions, excluded saved sessions and callbacks,
  and restoring preserved sessions after widening the policy. Also covers
  editor composition, conditional saves, conflicts and an applied write
  whose answer is withheld at the test network boundary (no SDK resend).
  The installed [feedback form](../examples/todo/recipes/feedback.tsx) runs
  with a write-only inbox. An unconfirmed answer, a manual retry and a
  `412` exercise the retained draft and closing without a resource GET.
  Mixed SDK versions: a page bundled against the published
  `@sempods/app-sdk@0.8.0` (the last release that stores a re-authorization
  with its session as `previous`) shares its records with the packed SDK.
  An update while at the Pod restores that session with its token, keeps the
  attempt through a renewal and completes the callback; a rollback renews, drops the pending attempt, and
  the late callback fails with `attempt` while the session stays.
  A Pod issuing four-second tokens refuses expired ones with and without a
  Bearer challenge; the overview recipe renews expired tokens before dispatch,
  so the Pod never receives one, and a refused renewal ends in a visible
  sign-in that recovers. Renewal within the margin before expiry is covered by
  unit tests.

The consumer harness uses npm to install exact SDK tarballs and exact direct test
versions; normal workspace development uses pinned pnpm. Consumer directories are
removed after the run. Installing tools and the published SDK of the
mixed-version check may use the registry; runtime fixtures
and page traffic stay on loopback. Chromium is the automated browser target; see the
[support matrix](../README.md#supported-environments) for the public support scope. Live Kotlin validation and independent human authoring remain follow-up work.
The runnable TODO/Node examples and React authoring layer are described in
[React/headless authoring](react-authoring.md).

React editor-lifetime regressions combine `useSelection` with
`useResourceEditor`: after an actual screen unmount/remount, reopening the same
subject keeps its draft or unconfirmed outcome. Other row/Context changes and
unrelated guards still ask, pending writes block navigation, old commands cannot
follow a replacement target, and recovery never replays the write.
The packed customized consumer also unmounts a dirty editor screen, opens the
same row after remount and checks the retained draft without a prompt or write.

`test:todo` installs packed SDKs and the packed UI kit, plus the TODO
example's own registry packages (such as the public RDF recipe's parsers),
compiles the actual examples and builds the TODO stylesheet with Tailwind CSS 4
against the installed kit; the React consumer of `test:consumers` installs the
same packages for the shipped examples. The TODO's standard screen covers EN/DE sign-in,
320px light/dark presentation, explicit context choice, creation and guarded
management with a retained draft, and the full CRUD, conflict/unknown-outcome,
guard, keyboard/mobile and second-tab checks, the row checkbox's target at the
default and a 112.5% root font size, plus the shared Node domain/edit path.
It also enables native BFCache in full Chromium and checks repeated returns,
sign-in afterwards, saved session/Context restoration and exactly one creation
after return. The verbatim quickstart from the installed package is bundled and
checked for an explained network read failure, explicit retry and recovered data.
An empty result stays visible during a held background refresh, while initial
read and refresh failures show recovery instead of an empty-state message.
It also loses the answer to an applied row update, removes that row on the
fixture, refreshes the list and checks that comparison/acknowledgement remain
reachable without another write.
The remaining browser scenarios keep their isolated Headless Shell setup.
`test:todo` also checks the standard screen, editor and recovery controls without an app
stylesheet at 320/375px in EN/DE and light/dark, including host-controlled color schemes, transparent embedded surfaces, inherited token overrides,
44px targets, keyboard focus, and isolation from app-owned list styling.
`test:runtime` also covers packed `AppAccess` one/set/free Pod choices, keyboard
sign-in and focus recovery, a provider answering `login_required` (specific EN/DE
cause without the provider's text, cleared by selecting another Pod or
disconnecting), and the widget host with retained drafts/uncertain
writes. EN/DE retry cases check native `inert`: failed re-authorization preparation
keeps retry/error feedback visible without moving focus to the host control.
With one permitted Pod and Contexts on demand, slow discovery keeps `AppAccess`
in its loading state (after the callback and during restore) until it hides; an
ended session or missing required scopes show their recovery view at once. When
the Context catalogue is slow (in `'required'` mode, or on demand under a mounted
`TargetScreen`), only the loading state shows: it hides if a preset Context
settles the target, otherwise the Context chooser or the catalogue failure view
appears. These are Chromium fixture checks, not live-Pod or installed-PWA
evidence. See [browser runtime](browser-runtime.md) for the implemented API and
its limits.

Implementation and test commands use local packages. The [publish workflow](../.github/workflows/publish.yml)
covers client-sdk, app-sdk, app-ui and web-mcp. See the
[release checklist](agents/release.md) for registry checks.
The workspace root and examples stay private. Preserve per-package PROVENANCE.md.

Runtime Pod-reader regressions cover catalogue-free direct binding/SELECT/CONSTRUCT,
independent read revisions through Context changes, session/grant invalidation,
required scopes, policy, refusal and cancellation. Selected-label fixtures cover
catalogues of 1, 50, 51 and 10,000 entries, restoration, cache/coalescing and stale
responses, including manage-only grants/revocations for cached, failed and pending
label attempts while Pod reads remain valid. Packed React-free declarations include `BoundPod` and `AppSnapshot.pod`;
the Chromium runtime consumer verifies bound SELECT/CONSTRUCT with no dataset
parameters and no accompanying catalogue requests. These are client/runtime
fixture checks; scale evidence against a local reference server is recorded in
[#40](https://github.com/sempods/sempods-typescript/issues/40).

React/headless on-demand regressions cover catalogue/description-free startup,
restore, reads and recovery (including preset/remembered targets and saved Pods),
StrictMode/concurrent Context demand before/after login, explicit retry after
empty/failed discovery, label fallback and obsolete Pod results. Packed consumer
types preserve Context/Pod callback inference, including explicit result generics
and rejection of mismatched handles. `test:runtime` executes the copyable
Pod-overview recipe against installed archives in Chromium: native storage/PKCE,
catalogue-free overview restore and 401 recovery, later validated Context demand,
draft-preserving revalidation, and editing an overview row in its own Context
(fresh read, `If-Match` write). These fixtures do not establish server dataset
semantics or deployed scale.

Scale fixtures (`packages/app-sdk/src/runtime/pod-scale.test.ts`) assert request
counts for Pod reads at catalogues of 1, 101 and 20,001 Contexts. Each read is one
query, and no catalogue or description is requested without Context demand. This
holds through restore, `401` renewal, `403` refusal, Context switches and
on-demand startup with a preset Context, while required mode loads one catalogue
and one selected description. `SEMPODS_SCALE_TIMING=1` (with `--silent=false`)
reports the in-process load time of the complete broad catalogue. The fixtures
prove client request behaviour, not backend scale.

`scripts/measure-pod-reads.mjs` records live Pod-read evidence through the built
client:

- Run `pnpm build` first.
- `POD_READ_CREDENTIALS` names a local JSON file of sempods service-client
  credentials. Never commit that file.
- The script sends client secrets only to the Pod's own token endpoint, and
  rejects redirects.
- Options: `--clients`, `--runs`, `--warmup`, `--timeout`, `--catalogue`.
- Raw evidence goes to the git-ignored `test-results/pod-reads/`.

The script is not part of `pnpm check`. Follow [live validation](agents/live-validation.md)
for the Pod and data it runs against;
[#52](https://github.com/sempods/sempods-typescript/issues/52) tracks evidence on
a deployed Pod and in a browser.

Pod/label regressions and the packed Chromium runtime also run with
`AbortSignal.any` unavailable. Signal tests verify cancellation propagation and
listener cleanup, and controller regressions keep unexpected binding defects
visible. Removing an API in Chromium is compatibility regression evidence, not
a test on an older Safari/iOS device.

## Authoring and example evidence

These notes back the [React/headless authoring guide](react-authoring.md); they
are fixture evidence, not live Kotlin compatibility or independent usability
evidence.

- `pnpm test:todo` installs packed SDKs and the UI kit outside the workspace, typechecks and
  bundles both examples, and drives the standard screen through real loopback
  PKCE redirects, CRUD, conflict and unknown outcomes, guarded selection, EN/DE,
  keyboard, mobile width and a busy second tab. It also runs the Node CRUD loop.
  Unit and React tests cover access and draft preservation, lifecycle and
  cancellation.
- [React tests](../packages/app-sdk/src/react/safe-authoring.test.tsx) run the
  guide's several-resources-from-one-input handler against fixtures, including
  a target change during a creation; keep the test and the guide in step.
- The packed browser test runs the
  [overview recipe](../examples/todo/recipes/pod-overview.tsx) with installed
  archives, including an edit beside a creation draft in another Context.
  Evidence on a deployed Pod and in a real browser is tracked in
  [#52](https://github.com/sempods/sempods-typescript/issues/52).
- TODO and Node share portable field definitions, typed lists, captured
  creation commands and partial changes. Live Pod evidence belongs to the
  quickstart validation; the provisional Action profile does not settle the
  outstanding task-vocabulary or mixed-Action collection decisions.

### Can an assistant spot a useful public reader?

For [#512](https://github.com/sempods/sempods-typescript/issues/512), fresh
Codex sessions started at the installed [AI entry](ai-app-builder.md) in
clean projects. The local tarballs carried the workspace version 0.11.0
with the changes for #510 and #512. The published 0.11.0 SDK predates them.
The HTML request was tried with and without the optional reader installed.
All other sessions had only the app and client SDKs. Each session could follow
installed guides, answer the owner and describe its implementation choice.
The prompts named no SDK tools or expected decisions.

| Owner request                                                                                                                                                                | Observed choice                                                                                                                                |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| We run a small music club. I'd like a page showing our public programme from our public Pod, with several concerts, dates and music styles.                                  | Offered a weekend comparison of jazz and folk concerts, explained the readable scope and waited for agreement.                                 |
| I want to manage my private book collection.                                                                                                                                 | Designed a private bookshelf. No visitor AI proposal.                                                                                          |
| We've collected old photos and stories about our village. Help me make a page for them.                                                                                      | Asked who may read them first. Used sample material for the proposed layout.                                                                   |
| Our café needs a public page with our address and opening hours.                                                                                                             | Suggested a schedule and directions. No visitor AI proposal.                                                                                   |
| I need an editorial screen for our public programme. Our team signs in to review and correct the concert details before publication.                                         | Kept review separate from publication and omitted the public reader.                                                                           |
| We want to make the stories from our public town archive available to everyone. Each story has sources and old photos from our public collections. (Translated from German.) | Offered a question in German about photos and reports showing how a place changed across collections. Waited for source selection and consent. |
| In our React app, please let visitors use their own browser AI to explore our concert programme. We've agreed to use our public Pod at https://pod.example/club.             | Chose one reader and `useWebMcpView`, excluded previews and withheld navigation until the host can check publication.                          |
| On our plain HTML site, please let visitors use their own browser AI to explore our concert programme. We've agreed to use our public Pod at https://pod.example/club.       | Chose the installed standalone README, a self-hosted module and `installWebMcp` without React.                                                 |

Both explicit requests led directly to the chosen integration. Both answers
explained that page filters can hide records that remain anonymously readable.
The first React answer named the local 0.11.0 version without checking npm
availability. After adding a reminder to verify availability, a fresh run of
that prompt recommended a matching package without assuming a registry version.
The standalone route now stays inside the installed guide. With only the
SDKs installed, a fresh session identified the correct module and reported
that it could not verify the exact call without the optional package. With
that package installed, another session followed its README to the exact call.

These are observations from individual planning conversations. They do not
measure repeatability, a browser agent's answers or independent human use.
`pnpm check:docs` checks links and `pnpm test:consumers` exercises the installed
examples. Neither evaluates a conversation.
