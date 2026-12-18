# Documentation map

## Start an app

- **New app, including with a coding assistant:** start in
  [sempods-apps-template](https://github.com/sempods/sempods-apps-template).
  Its workflow reads the SDK's [AI app-builder guide](ai-app-builder.md).
  A short description of the app is enough to start a useful first draft.
- **SDK in an existing React app:** follow the
  [complete quickstart](quickstart.md).
- **Understand the data model:** [Build your app](build-your-app.md) explains
  Pods, Contexts and field mapping. Read it when those concepts become relevant.

The [hackathon checklist](hackathon.md) helps after setup. The guides below are
references for the task at hand, not prerequisites to read in order.

## Find a reference

- [web-mcp](../packages/web-mcp/README.md) exposes anonymous Pod reads and a selected reading profile to a browser agent.
- [client-sdk](../packages/client-sdk/README.md): portable Pod requests, OAuth and editing.
- [app-sdk](../packages/app-sdk/README.md): browser sessions, headless authoring and optional React.
- [app-ui](../packages/app-ui/README.md): shadcn/ui components on React Aria, SDK-aware
  adapters, a router over the app's address model and the theme contract for
  Tailwind CSS 4.
- [React/headless authoring](react-authoring.md), [widgets](widgets.md) and
  [browser runtime](browser-runtime.md).
- [Pod overviews with Contexts on-demand](react-authoring.md#pod-overviews-with-contexts-on-demand)
  and the copyable [overview](../examples/todo/recipes/pod-overview.tsx),
  [one-click](../examples/todo/recipes/overview-toggle.tsx) and
  [task-with-note](../examples/todo/recipes/task-with-note.tsx) recipes.
- [Refresh on return](react-authoring.md#refresh-on-return): the
  [foreground refresh](../examples/todo/recipes/foreground-refresh.tsx) recipe
  for custom reads that stay open for hours.
- [RDF values](rdf-values.md): readable text, exact terms, dates and web
  addresses for values a SPARQL read returns.
- [Creation and modification times](timestamps.md): instants the standard
  writes maintain, and lists ordered by them.
- [Resource cards](resource-cards.md): cards with pictures and dates from
  every connected Pod, with the source of each value and bounded reads.
- [Neighborhood](neighborhood.md): the statements around a resource, page by
  page, with a few examples of other predicates.
- [Feed](feed.md): articles of one Pod, newest first, page by page, with
  their title, authors, channel and picture read for a whole page at once.
- [Public RDF](public-rdf.md): one explicit, credential-free lookup of an IRI's
  own RDF document, kept apart from Pod data.
- [TODO example](../examples/todo/README.md) and
  [Node example](../examples/node-script/README.md).

- [Local testing](local-testing.md), [deployment](deployment.md),
  [PWA](pwa.md) and [migration/recovery](migration.md).

- [0.11.0 release notes](releases/0.11.0.md), the
  [0.10.0 release notes](releases/0.10.0.md), the
  [0.9.0 release notes](releases/0.9.0.md), the
  [0.8.0 release notes](releases/0.8.0.md), the
  [0.7.0 release notes](releases/0.7.0.md) and the earlier
  [0.6.0 release notes and template adoption](releases/0.6.0.md).

## Understand and maintain the SDK

- [Vision](vision.md), [architecture decisions](decisions.md),
  [contributing](contributing.md) and [development checks](development.md).
- Accepted, partly implemented (remembered Pods, resilient renewal): [access and sessions across devices](proposals/access-and-sessions.md).
- [client-sdk](../packages/client-sdk/README.md) and its
  [provenance](../packages/client-sdk/PROVENANCE.md).
- [app-sdk](../packages/app-sdk/README.md) and its
  [provenance](../packages/app-sdk/PROVENANCE.md).
- [app-ui](../packages/app-ui/README.md) and its
  [provenance](../packages/app-ui/PROVENANCE.md).
- [Agent instruction map](agents/ai-instructions.md),
  [documentation strategy](agents/documentation-strategy.md),
  [issue work](agents/issue-work.md), [doc review](agents/doc-review.md),
  [test review](agents/test-review.md), [release](agents/release.md) and [live validation](agents/live-validation.md).

The [root agent map](../AGENTS.md) and [documentation scope](AGENTS.md) explain
which instructions govern a change. Public plans live in
[GitHub issues](https://github.com/sempods/sempods-typescript/issues).
