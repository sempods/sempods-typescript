# @sempods/client-sdk

Portable browser/Node protocol primitives. Current supported exports:

- `.`: `createPod`, Pod and Context SELECT/CONSTRUCT, Find, context reads/writes, `bearer`/`anonymous`, `PodAuth`,
  `decodeCatalogue`, `isContextIri`, `isTransientFailure`, result/failure and transport types. Membership never implies
  context access.
- `./oauth`: `discoverPod`, `createClientRegistry`, `prepareAuthorization`,
  `exchangeAuthorization`, `refreshAuthorization`, `grantsCover` and
  `OAuthError`. Supports dynamic and did:web app identities, requested/granted
  scopes, [named Context access](#named-context-access) and token-claim
  continuity. Discovery sends no credentials; exchanges use the bound token endpoint.
- `./oauth/host`: helpers for session coordinators that persist and resume OAuth
  state (stored-credential parsing, refresh continuity, callback and binding
  validation, scope and access lists, callback-URL and did:web checks). app-sdk uses them;
  ordinary apps and scripts do not need them.
- `./edit`: conservative editing on top of a context view (see below).

`isContextIri(iri, podUrl)` checks whether a context IRI has the canonical registry
path of the given canonical Pod URL. It reuses the catalogue decoder's lexical
rules (including raw Unicode); it neither checks existence nor proves access.
`createPod` validates the Pod URL without sending a request.

Each entry's runtime exports are an explicit budget, checked by a test: adding
or removing one is a deliberate API change.

```ts
import { discoverPod } from '@sempods/client-sdk/oauth';

const facts = await discoverPod('https://pods.example/alice');
console.log(facts.endpoints.authorization);
```

## Portable OAuth steps

```ts
import {
  createClientRegistry,
  discoverPod,
  prepareAuthorization,
} from '@sempods/client-sdk/oauth';

const pod = await discoverPod('https://pods.example/alice');
const client = await createClientRegistry().resolve(pod, {
  kind: 'did-web',
  clientId: 'did:web:app.example',
  redirectUri: 'https://app.example/oauth/callback',
});
const { attempt, url } = await prepareAuthorization({
  pod,
  client,
  scopes: [],
});
// The host owns retaining attempt, opening url and handling the callback.
```

Without a `prompt` the Pod may reuse an existing grant and answer at once;
`prepareAuthorization(binding, { prompt: 'consent' })` asks it to show its
consent page anyway, so the person can change what the app may access.
`{ prompt: 'none' }` asks it to show nothing: it answers with a code only when
the person is signed in there and the app's grant stands, otherwise with
`login_required`, `consent_required` or `interaction_required`. The host must
not send it again on that answer without the person's action, or it loops.

### Named Context access

An ordinary sign-in lets the person choose what the app may use, and each new
choice replaces the one before. An app that knows what it needs can name it
instead. The Pod then asks about exactly that and keeps every other grant:

```ts
import {
  exchangeAuthorization,
  grantsCover,
  prepareAuthorization,
  type ContextAccess,
  type OAuthBinding,
} from '@sempods/client-sdk/oauth';

export async function askToReadNotes(
  { pod, client }: OAuthBinding,
  signIn: (url: string) => Promise<URL>, // opens url, returns the callback
) {
  if (!pod.supportsNamedAccess) return undefined; // offer an ordinary sign-in
  const access: readonly ContextAccess[] = [
    { identifier: `${pod.podUrl}/_system/contexts/notes`, actions: ['read'] },
  ];
  const { attempt, url } = await prepareAuthorization(
    { pod, client },
    { access },
  );
  const result = await exchangeAuthorization(attempt, await signIn(url));
  return { result, granted: grantsCover(result.reportedGrants, access) };
}
```

- **What to name.** A Context's IRI with `read`, `write`, their `**` forms or
  `manage**`, or the Pod's `{pod}/_system/contexts` with `read**` or `manage**`
  for all its Contexts. `**` includes everything below, also later Contexts.
  Each right stands on its own: `write` includes no reading, `manage**` neither
  reading nor writing. Ask for `read` when the app only reads; that takes away
  no `write` the app was granted earlier.
- **Older Pods.** Without `supportsNamedAccess`, `prepareAuthorization` refuses
  `access` as `configuration` with `field: 'authorization_details_types_supported'`.
  It never falls back by itself, because an ordinary consent replaces all grants
  of the app. Facts stored by 0.11.0 lack the field; discover the Pod again.
- **What was granted.** The person may approve less, so compare the answer.
  `reportedGrants` lists all grants of the app when the Pod answered; every
  exchange and refresh replaces it. `[]` means none. Absent means unknown: the
  Pod sent no report or a malformed one, and the tokens are valid all the same.
  The two cases are not told apart, nor are an older Pod and one with a
  malformed type list in its metadata.
- **`grantsCover` compares lists.** It says whether that report covers `access`,
  not whether the Pod still allows it: grants change at any time, also on
  another device, and the Pod decides on every request. Which Contexts exist
  and what the app may do there now is in the catalogue. Only `manage**` on
  `{pod}/_system/contexts` covers administering the whole Pod.
- **Refresh.** Pass the scopes granted last as `binding.scopes`, not those of
  the attempt, or a refresh may widen them again. The SDK adds no access to a
  token request.
- **Private names.** The Context IRIs stand in the authorization URL, which the
  browser, its history and server logs may keep. `state` and PKCE do not protect
  them from being changed on the way either
  ([RFC 9396 §12](https://www.rfc-editor.org/rfc/rfc9396.html#section-12)).
- **Storage.** `attempt.access` keeps what was asked over the redirect; validate
  a stored one with `accessList(value, podUrl)` from `./oauth/host`.
  `parseStoredCredentials` leaves the report out, since it would be outdated.

`OAuthBinding` contains only Pod, client and scope facts. Preparation returns
state and PKCE verifier; code/refresh exchanges capture a detached binding before
awaiting, so caller mutations cannot change validation of the reply.
In `./oauth/host`, `validateOAuthBinding` performs structural validation, not
rediscovery or freshness checks, and `parseStoredCredentials` validates portable
token/claim/receipt evidence;
it imposes no browser record format. Browser connection IDs, durable acceptance,
attempt expiry and return navigation belong to app-sdk. Node hosts supply their
own interaction and attempt-lifetime policy; the client does not start either.

Token answers are accepted only from the bound token endpoint (no redirect, no
other URL), as a Bearer token without an ID token, with issuer, client, subject
and scopes matching the binding. Their `iat` is never compared with the local
clock, because Pods and devices drift: a token must be internally plausible
(`exp > iat`, `expires_in` within `exp - iat`) and not yet expired. An
`invalid_client` answer, also behind a Bearer challenge, is reported as
`invalid-client` so hosts can drop the registration; other refusals are
`exchange`. A `claims` failure names `field: 'sub'` for a missing or malformed
subject and `field: 'continuity'` for a valid token that does not continue the
session (changed subject, reused refresh token, widened scopes).
`validateAuthorizationCallback` classifies an error answer bound to the attempt
by its code, as documented on `OAuthProblem`; the provider's free-text
description is dropped. Its `error_uri`, such as a link to the provider's own
login page, is kept as `reason.providerLink` only when it is one absolute URL
on the issuer's origin without user information. A forged or malformed callback is `callback`. Callback URLs may not carry authorization-response parameters
(`code`, `state`, `iss`, `error`, `error_description`, `error_uri`, `response`).

## Reading across the Pod

`pod.sparql.select()` and `pod.sparql.construct()` query the caller's readable
Pod dataset without fetching a catalogue or selecting a Context. The server
enforces access. The SDK sends the query unchanged, without adding dataset
parameters or making per-Context requests. Query-level dataset clauses remain
subject to server authorization.

```ts
import type { Pod } from '@sempods/client-sdk';

export async function overview(pod: Pod, signal: AbortSignal) {
  const result = await pod.sparql.select(
    `
    PREFIX schema: <https://schema.org/>
    SELECT ?task ?title ?context WHERE {
      GRAPH ?context { ?task a schema:Action ; schema:name ?title }
    }
  `,
    { signal },
  );
  if (result.kind !== 'ok') return result;
  for (const row of result.body.rows) {
    if (row['title']?.type === 'literal' && row['context']?.type === 'iri') {
      console.log(row['title'].value, row['context'].value);
    }
  }
  return result;
}
```

The exported `SelectResult` and `SparqlTerm` types preserve projected names,
solution order, repeated rows and RDF lexical values. Unbound variables are
absent, so every binding needs a guard. Known terms decode to `iri`, `blank` or
`literal`; literals retain optional `language` or `datatype`. A missing
`datatype` means `xsd:string`, or `rdf:langString` with `language` (RDF 1.1); the
SDK reports the term as received and does not fill one in. Blank-node labels
are local to one result document. Unsupported term types retain their opaque
JSON in `term` with `type: 'unsupported'`. This also applies to extensions
on known term types, such as a literal's `its:dir`: known fields are validated
first, then the entire term is retained opaquely. Only the outer `term` object is
frozen; nested extension values remain opaque JSON. Known terms receive lexical checks, not full BCP47/RFC 3987 validation.
Language tags follow the [xsd:language lexical form](https://www.w3.org/TR/xmlschema11-2/#language):
an ASCII-letter primary subtag and alphanumeric following subtags, each 1–8
characters. Singleton/extension grammar, registry membership and normalization
are outside the decoder; a bare `x` therefore passes this lexical check.
IRI terms and literal datatypes require a scheme, a nonempty remainder and no
U+0000–U+0020 characters, other whitespace or forbidden IRIREF delimiters (angle brackets, quotes, braces, pipe,
backslash, caret or backtick). Component grammar and percent escapes are not
validated, so `https://[invalid]/` and `urn:x%GG` pass the lexical boundary.
Unicode, URNs and received lexical values are preserved. Header variable names
must be nonempty and unique; an empty variable list is still accepted. Invalid structure or known
terms that fail these checks reject with `response/body`. SELECT requires `application/sparql-results+json`.

Headers are preserved even when no rows match. The SDK does not parse queries
to validate projected names: an empty header with empty bindings is accepted
structurally, without proving it is correct for that query. See the
[SPARQL Results JSON format](https://www.w3.org/TR/sparql11-results-json/#select-results).

`GRAPH ?context` requests named-graph provenance explicitly; ordinary patterns
use the Pod's default graph. CONSTRUCT returns expanded JSON-LD nodes without
automatic provenance. Editing a query result requires an explicit Context and
a fresh Context-bound resource read with its applicable ETag.

This surface is portable client-sdk functionality. app-sdk supplies independent
`BoundPod` readers and `usePodLoad`; provider/controller `contextSelection: 'on-demand'`
defers catalogue discovery until a Context flow is requested. The compatibility
default is `'required'`. See
[React Pod overviews](https://github.com/sempods/sempods-typescript/blob/v0.11.0/docs/react-authoring.md#pod-overviews-with-contexts-on-demand).

### Finding resources

`pod.find(text, options)` uses the Pod's Find primitive: text in, the matching
resources out, grouped by the Context each statement came from.
`pod.findFlat(text, options)` asks for the same search as one graph without
Contexts, the Pod's default form. The Pod decides how it matches; there is no
mode, rank or cursor.

```ts
import type { Pod } from '@sempods/client-sdk';

export async function search(pod: Pod, text: string, signal: AbortSignal) {
  const result = await pod.find(text, {
    types: ['https://schema.org/Article'],
    limit: 20,
    signal,
  });
  if (result.kind !== 'ok') return result;
  for (const { context, nodes, observations } of result.body) {
    for (const node of nodes) console.log(node['@id'], 'in', context);
    for (const { links, text } of observations)
      console.log(
        links.map((link) => link.hit),
        'matched',
        text,
      );
  }
  return result;
}
```

- Without `contexts`, the Pod searches every Context the caller may read. With
  `contexts`, it searches only those Contexts of this Pod and silently drops
  the unreadable ones. `[]` asks for no Context: the SDK sends it as given,
  and any statement in the answer rejects with `response/body`.
- `types` keeps hits with one of these `rdf:type` IRIs, matched exactly; the
  Pod filters before it applies `limit`. Omitted or `[]` accepts any type.
  `limit` bounds the distinct hit IRIs, not the statements or observations.
- Nothing found, or nothing readable, is `ok` with an empty body, not
  `refused`. Find has no `not-found`.
- `find` needs named graphs, `[{ "@id": <context>, "@graph": [<node>…] }]` or
  one such object; `@graph` may also hold a single node. Graph membership
  follows the RDF the document encodes. A statement outside a named group,
  also in a group without a Context name or in a graph nested in a node,
  rejects with `response/body`, and so does a group that names no Context of
  this Pod or one outside `contexts`. `findFlat` needs one graph without
  graph names and rejects a named graph, also a nested one. A serialization
  without statements, such as `{}`, is an empty answer in both forms.
- The SDK reads the answer, expanded JSON-LD as the Pod sends it, by the RDF
  it encodes, so every serialization of the same statements gives the same
  result: embedded or separate nodes, `@reverse`, `@set`, `@list`,
  `@included`, `@nest`, single values or arrays. A relative reference
  resolves against the Find URL with the URL parser, which also
  percent-encodes characters an IRI may keep. A local `@context` that could change
  a key or value rejects with `response/body` rather than being misread;
  `null`, `{}` and lists of them are accepted. Invalid JSON-LD, such as a
  value object with an `@id` or a non-string `@language`, rejects the same
  way, and so does what JSON-LD would only drop: a free-floating value or a
  language tag outside the `xsd:language` lexical form. That form is the
  only language-tag check; full BCP 47 well-formedness is not checked, so
  `en-a` is accepted. Keys that expansion drops, such as `note` without a
  colon or `@future`, are dropped before an object's shape is checked. A form the SDK cannot represent, such as a set or
  an array inside a list or a graph inside `@nest`, rejects too. Absolute IRIs
  are taken as given. `nodes` are the Pod's data in one canonical form: one flattened node
  object per subject and group, `@type` an array of IRIs, every other
  property an array of `{"@id"}`, `{"@value"}` or `{"@list"}` objects. Blank
  nodes of pod data get labels unique to the answer. A hit's type and label
  are optional: a hit can be a node with only `@id`. There is no marker that
  separates a hit from its expansion.
- The Pod may describe how it found a hit: a blank node linked with
  `sps:findResult`, with an excerpt (`schema:text`), a 1-based position
  (`schema:position`) or an engine (`sps:engine`). The SDK moves these
  observations out of `nodes` into typed `observations`; ignore them if you
  need no more than the hits. `position` keeps positive integers given as
  numbers or XSD integer literals; every value stays in `details`. An observation carries each link and its
  statements per Context, with statements that name it from the other side
  under `@reverse`. One that is repeated or split across groups is the same
  object in each group. Its `id` is a blank-node label unique to the answer,
  by which `details` name another observation; the Pod's own label is not
  kept, so observations of two answers or two Pods never merge. A Context
  records where the Pod placed the statement, not where the search matched. A stored `sps:findResult` to an
  IRI stays in `nodes` and its source Context.
- The request is always `POST`; `find` adds `include_contexts`. An
  authentication resend repeats the body unchanged, and the SDK never retries
  it without the downscope.

## Reading and writing one context

A host supplies the context view and authentication; the
[Node example](https://github.com/sempods/sempods-typescript/blob/v0.11.0/examples/node-script/README.md)
shows that setup. This helper replaces all `schema:name` values with one
untagged string at the version it reads. JSON Merge Patch replaces an array
wholesale, so names in other languages or with other datatypes are removed too.
Use the field-editing helpers below to preserve those values.

```ts
import type { ContextView } from '@sempods/client-sdk';

export async function renameTask(
  tasks: ContextView,
  taskIri: string,
  title: string,
) {
  const read = await tasks.subjects.get(taskIri);
  if (read.kind !== 'ok') return read;

  return tasks.subjects.patch(
    taskIri,
    {
      'https://schema.org/name': [
        {
          '@value': title,
          '@type': 'http://www.w3.org/2001/XMLSchema#string',
        },
      ],
    },
    { ifMatch: read.etag },
  );
}
```

Handle the returned outcome: `precondition-failed` means the resource changed
between read and write; reread and decide. `uncertain` means the answer does not
establish whether the write happened. For form editing, use the helpers below.

Supported operations:

| Operation                                     | Request                                                                                             | Results                                                                                                                          |
| --------------------------------------------- | --------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `pod.catalogue()`                             | `GET {pod}/_system/contexts`                                                                        | `ok` (decoded catalogue) · `refused` · `cancelled` · `stopped`                                                                   |
| `pod.contextDescription(contextIri)`          | `GET {contextIri}` (a context IRI of this Pod, SPS-CTX-031/032)                                     | `ok` (`public`, optional `label`, `description`, `created`) · `refused` · `cancelled` · `stopped`                                |
| `view.subjects.get(iri)`                      | `GET {pod}/_system/resources/{b64url(iri)}?context=`                                                | `ok` (body + strong ETag) · `not-found` · `refused` · `cancelled` · `stopped`                                                    |
| `view.subjects.put(iri, body, condition)`     | `PUT` with `If-None-Match: *`, `If-Match` or explicit `{ overwrite: true }`                         | `applied` (`status` 200/201/204, `location` on 201) · `precondition-failed` · `not-found` · `refused` · `not-sent` · `uncertain` |
| `view.subjects.patch(iri, change, condition)` | `PATCH` JSON Merge Patch                                                                            | `applied` (200/204) · same as above                                                                                              |
| `view.subjects.delete(iri, condition)`        | `DELETE`                                                                                            | `applied` (204/200) · same as above                                                                                              |
| `view.values.get(iri, predicate)`             | `GET {pod}/_system/resources/{b64url(iri)}/{b64url(predicate)}?context=`                            | `ok` (value objects + strong slot ETag) · `not-found` (no value here) · `refused` · `cancelled` · `stopped`                      |
| `view.values.add(iri, predicate, value, c)`   | `POST` one value object to that slot route                                                          | `applied` (201 `created`, 200 `already_present`; slot `etag`, `location` of an added IRI) · same as above                        |
| `view.values.replace(iri, predicate, vs, c)`  | `PUT` a value array to that slot route; `[]` clears                                                 | `applied` (204/200, slot `etag`) · same as above                                                                                 |
| `view.values.clear(iri, predicate, c)`        | `DELETE` that slot route                                                                            | `applied` (`cleared` or `already_empty`, slot `etag`) · same as above                                                            |
| `view.values.remove(iri, predicate, t, c)`    | `DELETE {pod}/_system/resources/{b64url(iri)}/{b64url(predicate)}/{b64url(t)}?context=`             | `applied` (`removed` or `already_absent`, slot `etag`) · same as above                                                           |
| `pod.sparql.select(query)`                    | `POST {pod}/_system/sparql/query`, accepts SPARQL Results JSON; no SDK-added dataset parameters     | `ok` (`SelectResult`) · `refused` · `cancelled` · `stopped`                                                                      |
| `pod.sparql.construct(query)`                 | Same route, accepts JSON-LD; no SDK-added dataset parameters                                        | `ok` (expanded JSON-LD nodes) · `refused` · `cancelled` · `stopped`                                                              |
| `view.sparql.construct(query)`                | `POST {pod}/_system/sparql/query` with `default-graph-uri` and `named-graph-uri` = the view context | `ok` (expanded JSON-LD nodes) · `refused` · `cancelled` · `stopped`                                                              |
| `view.sparql.select(query)`                   | Same route and dataset parameters, accepts SPARQL Results JSON                                      | `ok` (`SelectResult`) · `refused` · `cancelled` · `stopped`                                                                      |
| `pod.find(text, options)`                     | `POST {pod}/_system/find` (JSON body, `include_contexts: true`); accepts JSON-LD                    | `ok` (`FindGraph` per source Context) · `refused` · `cancelled` · `stopped`                                                      |
| `pod.findFlat(text, options)`                 | Same route and body without `include_contexts`; accepts JSON-LD                                     | `ok` (`FlatFindGraph`) · `refused` · `cancelled` · `stopped`                                                                     |

### Querying one Context

`view.sparql.select()` and `view.sparql.construct()` ask the Pod to evaluate
the query against the view's Context only. Every dispatch, including an
authentication retry, sets `default-graph-uri` and `named-graph-uri` to that
Context; the query text is sent unchanged. A Pod that does not support this
downscope may answer `400`; the call then rejects with `http`, and the SDK
never retries the query unscoped. Whether a Pod may instead ignore the
parameters is still open (SPS-SPARQL-011,
[sempods-spec#129](https://github.com/sempods/sempods-spec/issues/129)); the
SDK cannot tell that from the answer. An empty result is a valid `ok`. SELECT results decode as described under
[Reading across the Pod](#reading-across-the-pod).

```ts
import type { ContextView } from '@sempods/client-sdk';

export async function openTasks(tasks: ContextView, signal: AbortSignal) {
  return tasks.sparql.select(
    `
    PREFIX schema: <https://schema.org/>
    SELECT ?task ?title WHERE { ?task a schema:Action ; schema:name ?title }
  `,
    { signal },
  );
}
```

A view covers one Context. To query several Contexts of one Pod, query each
view, or write a Pod query whose own text limits the graphs, for example
`GRAPH ?g { … } VALUES ?g { <context-a> <context-b> }`. Only the server's
dataset parameters bound a query; a `VALUES` restriction holds only for query
text the app wrote itself. Text from elsewhere, such as an agent, can still
reach beyond it, for example through `FROM`, `SERVICE` or another graph pattern.

### One value at a time

`view.values` reads and writes the values of one predicate of a subject in the
view's Context, its slot (SPS-CRUD-041–054, -059). Use it where a caller does
not know the vocabulary in advance, such as an agent's tools. Adding or
removing one value needs no read first, sends no other value and does not
conflict with another value's change unless the write carries a condition.

```ts
import type { ContextView, WriteResult } from '@sempods/client-sdk';

const knows = 'http://xmlns.com/foaf/0.1/knows';

export function addFriend(
  people: ContextView,
  person: string,
  friend: string,
): Promise<WriteResult> {
  // Adding a value that is already there changes nothing (SPS-CRUD-045).
  return people.values.add(
    person,
    knows,
    { '@id': friend },
    { overwrite: true },
  );
}

export async function removeNickname(
  people: ContextView,
  person: string,
  nickname: string,
) {
  const nick = 'http://xmlns.com/foaf/0.1/nick';
  const read = await people.values.get(person, nick);
  if (read.kind !== 'ok') return read;
  const rest = read.body.filter((value) => value['@value'] !== nickname);
  return people.values.replace(person, nick, rest, { ifMatch: read.etag });
}
```

- **Conditions name the slot.** An `ifMatch` tag is the slot's tag in this
  Context, from `values.get` or from the `etag` an `applied` value write
  returns (SPS-CRUD-052), so writes can follow each other without a read.
  `remove` takes it too: a value has no tag of its own (SPS-CRUD-059).
  `{ ifNoneMatch: '*' }` means the predicate has no value here, whatever else
  the subject holds (SPS-CRUD-053). `{ overwrite: true }` sends no condition;
  `add`, `clear` and `remove` are idempotent, so that is safe for them.
- **Outcomes.** `add`, `clear` and `remove` report what the Pod did as
  `outcome`: `created` or `already_present`, `cleared` or `already_empty`,
  `removed` or `already_absent` (SPS-CRUD-044). A `201` names an added IRI's
  edge as `location`. When the Pod answers no readable outcome (a `204`, a
  body that does not fit the operation, or one still incomplete after 5
  seconds), the write is still `applied`, without `outcome`; the same holds
  for a missing or weak `etag`.
- **Literals have no edge.** `remove` takes an IRI value only (SPS-CRUD-042,
  -048). Remove a literal as `removeNickname` does: `get`, filter, `replace`
  at the read version.
- **Reads.** `values.get` answers an unordered array of `{"@id"}` and
  `{"@value"}` objects (SPS-CRUD-046) with the slot's strong ETag; a missing
  or weak one, or a body that is not an array of objects, rejects like
  `subjects.get`. No value in this Context is `not-found`, the same as an
  unreadable or unknown Context (SPS-CRUD-017); so is an empty array without
  a tag. After `not-found`, write with `{ ifNoneMatch: '*' }`.
- **Unknown outcomes.** `uncertain`, `not-sent` and the other results mean
  what they mean for `subjects`; the SDK never resends. An `uncertain` `add`,
  `clear` or `remove` without a condition can be sent again, because it is
  idempotent (SPS-CRUD-045). With a condition, the first attempt may have
  changed the tag, so a resend can be `precondition-failed` by its own earlier
  write: reread first, as for an `uncertain` `replace`.

### JSON-LD read bodies

The SDK returns JSON-LD bodies as the Pod answered them. It does not compact,
frame, reorder or otherwise normalize them; it only checks the outer structure.
Find is the exception: it reads its answer as RDF and returns normalized
nodes ([finding resources](#finding-resources)).
Values are typed `unknown`, so check each one before using it.

`subjects.get` accepts only a JSON object; an array or other JSON rejects with
`response/body`. The SDK never requests `include_contexts`, so a conforming Pod
answers one merged node for the resource (SPS-CRUD-021/023), not `@graph`: its
`@id` is the resource IRI, `@type` carries its `rdf:type` values, predicate keys
are absolute IRIs and every value is an array of `{"@id"}` or `{"@value"}`
objects. The SDK does not check `@id` or the value objects.

```json
{
  "@id": "https://pods.example/alice/tasks/1",
  "@type": ["https://schema.org/Action"],
  "https://schema.org/actionStatus": [
    { "@id": "https://schema.org/ActiveActionStatus" }
  ]
}
```

The body holds only statements whose subject is the resource (SPS-CRUD-020).
A blank node it points to is not described in the same body, and SPS-CRUD-023
does not define how that value is written; the SDK passes it through. A blank
node cannot be read on its own, because `subjects.get` takes absolute IRIs only
and rejects `_:b0` with `invalid-argument`. Reach blank nodes through a CONSTRUCT
that follows the reference.

A CONSTRUCT `ok` body is always a top-level array of node objects; a single
object or `{"@graph": [...]}` rejects with `response/body`. SPS-SPARQL-016
requires JSON-LD but not the canonical resource shape, so the representation
of each node depends on the Pod. The standard RDF-to-JSON-LD serialization
writes `rdf:type` as `@type` by default, but an `rdf:type` predicate key is
valid JSON-LD too and the SDK does not convert it. A generic reader checks both:

```json
[
  {
    "@id": "https://pods.example/alice/tasks/1",
    "@type": ["https://schema.org/Action"]
  },
  {
    "@id": "https://pods.example/alice/tasks/2",
    "http://www.w3.org/1999/02/22-rdf-syntax-ns#type": [
      { "@id": "https://schema.org/Action" }
    ]
  }
]
```

JSON-LD blank-node identifiers start with `_:`, and their labels are local to
one response. The [editing helpers](#editing-safely-edit) skip such nodes.

A literal is a `@value` object with an optional `@language` or a datatype IRI
in `@type`. A string `@value` without either is an `xsd:string` (RDF 1.1); a
Pod may also send that datatype explicitly. Language tags and lexical values
stay as answered, without case normalization or conversion to numbers or dates:

```json
{
  "https://schema.org/name": [
    { "@value": "Buy milk" },
    { "@value": "Milch kaufen", "@language": "de-CH" }
  ],
  "https://schema.org/startTime": [
    {
      "@value": "2026-10-05T09:30:00Z",
      "@type": "http://www.w3.org/2001/XMLSchema#dateTime"
    }
  ]
}
```

### Deliberately not covered yet

Checked against the sempods specification revision recorded in
[PROVENANCE.md](PROVENANCE.md#specification-compatibility).

The client is a supported subset, not the whole protocol. Not implemented, and
not silently emulated:

| Capability                                                         | Spec                                 | Use instead / status                                                                  |
| ------------------------------------------------------------------ | ------------------------------------ | ------------------------------------------------------------------------------------- |
| LOD addresses (`{pod}/{path}`)                                     | SPS-CRUD-001–004, §4                 | The system route serves the same resource (SPS-CRUD-002)                              |
| Union or multi-context CRUD reads (no or repeated `?context=`)     | SPS-CRUD-014–017                     | Use Pod SPARQL for cross-Context queries; CRUD stays Context-bound                    |
| `include_contexts`, N-Quads, `HEAD`, `OPTIONS`, `Link: rel="edit"` | SPS-CRUD-022, -026, -040, -057, -058 | JSON-LD only; no provenance per value, also not on a slot read                        |
| SPARQL ASK                                                         | `sparql.md`                          | Pod or Context SELECT/CONSTRUCT                                                       |
| Find answers as N-Quads                                            | SPS-FIND-020                         | `find` and `findFlat` ask for JSON-LD                                                 |
| Context management, grants, media, MCP, OIDC modules               | `modules/*`, `grants.md`             | Out of scope for the client                                                           |
| Conditional catalogue reads (`If-None-Match`)                      | SPS-CTX-035                          | Every catalogue read is fresh (`cache: 'no-store'`); nothing is reused across callers |

Protocol facts the client preserves: JSON-LD read bodies are returned as
answered, except Find's normalized nodes; SELECT decodes wire terms without changing their lexical values, language
tags or datatype IRIs; writes return the answered
status and a pod-local `Location` for a creation; resource writes return no
entity tag (SPS-CRUD-030), value writes the slot's (SPS-CRUD-052); conflicts
are explicit results. A 404 or a missing catalogue
entry never redirects a request to another context. Creation locations must match
that subject's system route, with no query or the request's context query and no
nonempty fragment. Relative locations resolve against the request URL; bare `?`,
`#` and `?#` delimiters are removed from accepted locations. An invalid location
is omitted without changing the confirmed write outcome.

The catalogue is validated against the grant model: context IRIs are canonical
paths in the pod's registry (SPS-CTX-004/010/013, never normalized), and every listed context has at least one
right (SPS-CTX-034). Reading, writing and managing are independent rights. For example, a context that the app only
manages has `manageable: true` and `readable: false`. Check `readable` before you offer a context for reading. The
rights describe this response only; the Pod authorizes every request. Hidden and absent
contexts look the same: missing from the catalogue, `not-found` on access.

Rules the client enforces:

- Every write names exactly one context and carries a condition or an explicit
  overwrite. A write is `not-sent` when nothing was dispatched (safe to retry)
  and `uncertain` when it may have reached the Pod (lost answer, cancellation
  after dispatch, 5xx, an unexpected non-error status such as 202, untrusted
  answer): read again, never resend automatically. Other answered 4xx reject
  with `SdkError` (not applied). Only strong entity tags count as versions;
  `If-Match: *` is refused (use the explicit overwrite instead).
- Reads: refusals and cancellation are results; network failures, unexpected
  statuses and invalid answers reject with `SdkError`.
- At most one resend, only after an answered Bearer 401 and only with a
  different credential from the `PodAuth` owner; a stopped or failed renewal
  keeps `refused 401`. `bearer(token)` never renews; `anonymous()` sends no
  credential. Custom owners keep one stable `AuthCredential` object per
  accepted credential.
- Requests go only to constructed endpoints of the canonical pod, with
  `credentials: 'omit'`, `redirect: 'error'`, no referrer and no cache; an
  answer from another URL is not trusted.
- Failures are structured (`SdkError.reason`, `sdkFailure(cause)`); messages
  and causes are diagnostics, not UI text. `isTransientFailure(cause)` says
  whether a thrown read failure may pass when sent again: no answer, or
  `408`, `429`, `500`, `502`, `503`, `504`. Refusals are results and never
  transient; a write's unknown outcome is never sent again.

## Editing safely (`./edit`)

The app describes its fields once; the editor owns the version, the draft and
conflict recovery. It works with a client `ContextView` and with an app-sdk
`BoundView` (`ResourceSource` is the shared boundary).

These helpers show creation, a snapshot-based row action and a one-shot edit.
`addTask` returns the captured creation command with its outcome; retain it for
recovery instead of calling `addTask` again after an unconfirmed answer.
`listTasks` loads supported rows; pass an original row snapshot from that result
to `completeTask` with the same context view. Completing a row does not reload
the list. For a known IRI without a snapshot, use an editor as below.
A browser form normally keeps its editor alive for the screen's lifetime;
`renameWithEditor` returns the outcome and editor state for inspection, then
disposes the editor. Keep it alive if the caller needs to continue recovery
through the editor's review actions.

```ts
import type { ContextView } from '@sempods/client-sdk';
import type { Snapshot } from '@sempods/client-sdk/edit';
import {
  createResourceEditor,
  fields,
  flag,
  listSubjects,
  newSubjectIri,
  prepareCreation,
  text,
  updateFields,
  type DraftOf,
} from '@sempods/client-sdk/edit';

const task = fields(
  {
    // trim: stored without outer whitespace, in creation and update alike
    title: text('https://schema.org/name', { language: 'en', trim: true }),
    note: text('https://schema.org/description', {
      language: 'en',
      optional: true, // absent reads as null; null removes it again
    }),
    done: flag('https://example.org/status', {
      on: 'https://example.org/Done',
      off: 'https://example.org/Open',
    }),
  },
  { type: 'https://schema.org/Action' }, // lists and creation use it
);

// The draft type of a definition: { title: string; note: string | null; done: boolean }
type Task = DraftOf<typeof task>;

export async function addTask(tasks: ContextView, title: string) {
  const iri = newSubjectIri(tasks, 'tasks');
  const creation = prepareCreation(tasks, iri, task, {
    title,
    note: null,
    done: false,
  });

  // Keep this command if recovery requires checking or retrying the same IRI.
  return { iri, creation, outcome: await creation.run() };
}

export function listTasks(tasks: ContextView) {
  return listSubjects(tasks, task);
}

export function completeTask(tasks: ContextView, item: Snapshot<Task>) {
  // Pass the original snapshot, including evidence of the fields that were read.
  return updateFields(tasks, item, task, { done: true });
}

export async function renameWithEditor(
  tasks: ContextView,
  taskIri: string,
  title: string,
) {
  const editor = createResourceEditor(tasks, taskIri, task);
  try {
    const opened = await editor.loaded;
    if (opened.phase !== 'ready') return opened;

    editor.change({ title });
    const outcome = await editor.save(); // saved, review or not-saved
    return { outcome, state: editor.state }; // Retain draft and review evidence.
  } finally {
    editor.dispose();
  }
}
```

- Fields: `text` (one value in a fixed language or untagged; other languages,
  typed literals and IRIs are preserved; `optional: true` distinguishes absent
  `null` from an empty literal; by default an empty or whitespace-only value
  makes the draft invalid, and values are stored as typed), `flag` (two IRIs,
  anything else is a mapping error), `iri` and `dateTime` (one `xsd:dateTime`
  literal as its lexical string, such as `2026-10-05T09:30:00+02:00`; a value
  without an explicit time zone, `Z` or `±hh:mm`, makes the draft invalid; it is
  stored unchanged, so the offset survives; untyped strings, other datatypes and
  IRIs are preserved; `optional: true` as for `text`) and `date` (one calendar
  day as an `xsd:date` lexical string, such as `2026-10-05`, never an invented
  midnight instant; `2026-10` or `2026-02-30` makes the draft invalid; other
  values, `xsd:dateTime` included, are preserved). `date(predicate, {
orDateTime: true })` owns one value that is either a day or a zoned
  `xsd:dateTime`, written with the datatype its lexical form names (a `T`
  makes it an instant), so a planning date may carry a time. Fields writing the
  same terms are rejected; `text`, `dateTime` and a plain `date` may share a
  predicate, a `date` with `orDateTime` and a `dateTime` may not.
  Predicates, `fields({ type })`, `flag` IRIs and `iri` values must be absolute
  IRIs without whitespace, U+0000–U+0020, angle brackets, quotes, braces, pipe,
  caret, backslash or backtick, because they are embedded in SPARQL and Turtle:
  definitions throw `TypeError`, and such an `iri` value makes the draft invalid.
  `EditDefinition` (`read`/`patch`/`valid`) is the escape hatch for other
  mappings. `isFieldDefinition(definition)` tells whether a definition was
  created by `fields()` (copies and look-alikes are not).
- `fields(spec, { timestamps: { created, modified } })` lets creation,
  `updateFields` and editor saves maintain device-clock instants outside the
  draft; `timestampsOf(snapshot)` reads them. A `saved` outcome of
  `updateFields` carries the instant it wrote as `modified`.
- `classifyDate(value)` tells what a stored lexical form names, without
  `Date`: `{ kind: 'day', year, month, day, timeZone? }` for an `xsd:date` on
  a real day (a stored time zone is reported, not applied),
  `{ kind: 'instant', year, month, day, timeZone, epochMilliseconds }` for an
  `xsd:dateTime` with a time zone, or `{ kind: 'unsupported' }`. `date` and
  `dateTime` accept exactly these forms, and display code uses it to decide
  what it can show, as app-sdk's `format.dateOnly` and `format.dateTime` do.
- **Different fields both survive.** Saving is conditional on the version that
  was read. If someone else changed only _other_ fields meanwhile (a 412 whose
  current version still holds exactly the terms of the fields you changed), a
  `fields()` editor rebases once onto that version and reports
  `{ kind: 'saved', alongside: true }`; `refresh()` moves a dirty draft along
  the same way, and `updateFields` retries once. The same field changed by both
  sides, the escape hatch and any lost answer always go to review.
- A real conflict becomes review `changed-on-pod`; a lost answer becomes review
  `unconfirmed` (`desiredObserved` is not proof). Nothing is ever resent:
  `continueFromCurrent()` keeps the draft on the compared version, `discard()`
  takes it. For a `fields()` editor, continuing keeps only the fields the
  person changed and takes the compared values for the rest; `review.edited`
  names the kept fields, following edits made during review. It is absent
  when continuing keeps the whole draft (other definitions, no base after a
  read loss, or an absent compared version), so a comparison can show what the
  next save would write.
- Failed snapshot updates/deletions and creations expose `problem: EditProblem`
  alongside `reason === problem.kind`: refusals retain their 401/403 status,
  mapping failures their predicate, and SDK failures their structured code.
  Editor save/delete outcomes keep their details in `editor.state.problem`.
- Typing continues while saving; only the submitted draft counts as saved.
  Losing read access (`setAccess`) clears server data but keeps the draft and
  any open review of a write; after it returns, `refresh()` adopts the current
  version silently when the draft is unchanged. If access is revoked or the
  editor disposed before the first save or delete is dispatched (for example
  from the subscriber's first `saving` notification), it ends with `not-ready`;
  once dispatched, the actual write outcome is kept.
  A `refresh()` requested while a
  read or write is in flight runs once afterwards, so it is never lost. Reads
  that are cancelled, stopped or invalidated by
  the runtime are `problem: { kind: 'unavailable', reason }`, never absence.
- `remove()` and `removeSnapshot()` delete only the version the person saw;
  from a list that needs the subject's whole description (for example
  `CONSTRUCT { ?s ?p ?o }`), otherwise the result is `changed-on-pod` with a
  fresh snapshot to confirm. Snapshots and commands are private copies.
  Graph comparison accepts equivalent `@type` strings and full `rdf:type`
  IRI objects; conflicting aliases or unsupported type terms stay conservative.
  Type values must be absolute IRIs; matching blank-node labels such as `_:b`
  cannot authorize snapshot deletion.
  Every unknown predicate and language value still participates.
- `listSubjects(view, definition)` lists all subjects of the definition's type
  in the view's context as snapshots (the query's own outcomes pass through;
  unfitting subjects, values the definition does not accept and blank nodes,
  none of which a later write could address, are counted in `skipped`, and
  the first 100 explained in `skippedRecords`: `iri` or `null`, a `reason`
  and the failing field names, no values). `newSubjectIri(view, 'tasks')`
  makes a fresh IRI under the Pod.
- `prepareCreation(source, iri, definition, draft)` derives the body (type
  included) from a `fields()` definition; `prepareCreation(source, iri, body)`
  takes a raw body. Either captures one IRI and body. Only the
  Pod's answer confirms `created`. A lost answer or a taken IRI (`412`, which a
  browser's own resend of an applied creation also causes) is `unconfirmed`.
  By default a `412` triggers a comparison GET. Even a matching resource
  (`desiredObserved`) cannot prove which request created it. Without read
  access, use `creation.run({ readBack: false })`. A `412` then returns
  `{ kind: 'unconfirmed', occupied: true }` without a GET. Stop there.
  Even a same-IRI retry after a lost answer can repeat processing if the
  recipient already removed the entry.
  For several resources from one input, prepare one creation per item
  and `await` each `run()` before the next. Stop at the first result that is
  not `created` and leave the rest unsent; an `unconfirmed` item is retried
  only through its own creation, never under a new IRI.
- Not implemented yet: a `fields()` field for preferred-language text (use the
  recipe below), `texts`, and merging two changes to the same field.

### Show and edit a preferred language variant

`text()` edits one fixed language. To show whichever variant an app prefers
(untagged, then German, then English, …) and edit exactly that one, compose a
conservative `EditDefinition` from `selectTextVariant`, `editTextVariant` and
`patchTextVariant`. The app owns the order; statement order never decides.
Tags compare case-insensitively (`DE` is `de`), regional tags stay distinct
(`de-*` ranks them, lexically within the range) and `'*'` takes any other tag.

```ts
import {
  editTextVariant,
  patchTextVariant,
  selectTextVariant,
  type EditDefinition,
  type LanguageOrder,
  type TextVariant,
} from '@sempods/client-sdk/edit';

const NAME = 'https://schema.org/name';
const DESCRIPTION = 'https://schema.org/description';
// The first `null` or plain tag is where a first value is written.
const order: LanguageOrder = [null, 'de', 'de-*', 'en', 'en-*', '*'];

export interface Labelled {
  readonly name: TextVariant;
  readonly description: TextVariant;
}

export const labelled: EditDefinition<Labelled> = {
  read: (resource) => ({
    name: selectTextVariant(resource, NAME, order),
    description: selectTextVariant(resource, DESCRIPTION, order),
  }),
  // An untouched variant patches nothing, so editing the name never rewrites
  // the description, even while it holds two values in one language.
  patch: (resource, draft) => ({
    ...patchTextVariant(resource, NAME, draft.name),
    ...patchTextVariant(resource, DESCRIPTION, draft.description),
  }),
  valid: (draft) => !draft.name.ambiguous && Boolean(draft.name.value?.trim()),
};

/** An input's change: one value in the selected language, the rest kept. */
export function renamed(draft: Labelled, name: string): Labelled {
  return { ...draft, name: editTextVariant(draft.name, name) };
}
```

`variant.language` is the selected tag in lower case (`null`: untagged).
Several values in it, also under case-equivalent tags, set `ambiguous` and list
all `values` to show; only an explicit `editTextVariant` replaces them all. A
written value carries the lower-case tag; every other language, typed literal
and IRI stays as it is. A language literal that also states its implied
datatype `rdf:langString` (as a SPARQL SELECT projection may report it) counts
like the plain form: it is selected, and an edit replaces it with one plain
value, while an unedited one keeps its `@type`. `rdf:langString` without a
language, or any other datatype, is never selected. Like every custom
definition it saves against the whole version that was read and never rebases.
After a confirmed save an untouched draft follows the saved version, so
removing the selected value shows the next variant in the order; typing made
while saving stays.

## Scope and support

Discovered support is not a granted scope or context right. HTTPS is required;
`development: 'loopback-http'` permits explicit local fixture/development use only.
Imports do not start requests. Protocol errors expose structured reasons; messages
and causes are diagnostics, not user interface text.

The package has no React, app-sdk or browser-session dependency. oauth4webapi is an
installed dependency but is imported only by `./oauth`. ESM/declaration artifacts
are checked from Node-only and DOM-only consumers.
Browser acceptance, persistence and navigation live in app-sdk; OAuth primitives
here remain browser/Node portable. Licensed under Apache-2.0 (see LICENSE and
NOTICE).

Supported: Node 24.15 or newer (ESM only) and current browsers. See
[supported environments](https://github.com/sempods/sempods-typescript/blob/v0.11.0/README.md#supported-environments).

[Provenance](PROVENANCE.md) records the source revision and adaptations.
