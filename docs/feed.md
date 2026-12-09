# Show a feed page by page

Use this guide when an app shows a long list of articles from one Pod, the
newest first, with a _Load more_ button: an archive, a news feed, a blog.
Each page needs two reads. The first finds the articles of the page. The
second reads their title, authors, channel and picture for the whole page at
once.

Copy and adapt the recipe:

- [`feed.ts`](../examples/todo/recipes/feed.ts): the two queries, the
  cursor, the choice of language and `readFeed`, without React.
- [`feed-view.tsx`](../examples/todo/recipes/feed-view.tsx): `useFeed`, and
  `FeedList` as a placeholder for the app's own view.

## Use it

```tsx
const feed = useFeed(runtime.bindPod(connection.id), {
  languages: ['de-CH', 'en'],
  before: tomorrow, // the app's publication cutoff
});
return <FeedList feed={feed} />;
```

- `feed.items` are the articles read so far, in feed order.
- `feed.more()` reads the next page; `feed.hasMore` says whether there is one.
- `feed.retry()` repeats a failed step, `feed.refresh()` reads from the top.
- `feed.state` is the state of the one loader behind it. Pass it to
  `LoadNotice` as `FeedList` does.

The handle may also be a memory Pod from `@sempods/app-sdk/testing`
([demo modes and tests](local-testing.md#demo-modes-and-tests-without-a-pod)).

## Adapt it

These belong to the app, and the copy names each of them:

- `vocabulary`: the types of an article, its date, and the predicates of
  title, authors, channel, names and pictures. The example uses
  `https://schema.org/`.
- `eligibility`: what else an article must match, such as a non-empty body.
  It is part of the page query, so it runs before the limit and pages stay
  full.
- `before`: the publication cutoff, as text compared with the date. The app
  computes it in its own time zone, for example the next day's date.
- `PAGE_SIZE`, `MAX_DEPTH`, `DETAILS_BATCH`, `MAX_DETAIL_ROWS` and
  `MAX_LINKS`.

## Pages and the cursor

The feed is ordered by the article's date as text, newest first, then by
its IRI in percent-encoded form (`ENCODE_FOR_URI`). Stores order other text
differently, RDF4J by UTF-16 code units and Oxigraph by code points; the
encoded IRI is ASCII, which every store and the recipe's own checks order
alike. When an article has several dates, the latest counts. When its date
is stated in several Contexts, it is still listed once.

A page read returns 21 rows for a page of 20. The 21st row only says that
there is a next page, which starts after the last article shown: the cursor
is that article's date and IRI. The query compares exactly what it sorts by,
so within one chain of pages no article shows twice and none is skipped, even
when many articles share one date. An `OFFSET` would shift as soon as
something changes.

Text order is time order only when all dates have the same form, such as all
`2026-05-01T10:00:00Z` or all `2026-05-01`. With mixed forms the order stays
complete and stable, but it is not chronological across them. A date whose
text has other characters than digits, `-`, `:`, `.`, `+`, `T` and `Z` is
left out. The recipe does not compare typed
dates: SPARQL cannot order a date-time with a time zone against one without,
and pages would lose or repeat articles at their borders. If the app needs the
exact time, it reads a few articles around the page border and sorts them
itself, as its own code.

There is no snapshot across pages. While the reader pages:

- a newer article shows only after a refresh;
- an older article shows in its place on a later page;
- an article re-dated to an older date, past the cursor, comes again on a
  later page, and the list keeps its first position;
- an article re-dated to a newer date, before the cursor, is skipped until a
  refresh;
- a deleted article stays until a refresh.

A refresh reads from the top to the depth shown, at most 200 articles: one
page read, then the details in batches of 20. The list is replaced by one
consistent chain, and positions may change.

## Details

The second read is one SELECT for the articles of a page. It reads the date
that gave the article its place, the title, the authors and their names, the
channel and its name, and a picture: a direct address, or a linked image
node's `thumbnailUrl` or `contentUrl`. Other dates of the article are not
read, so none of them can take that date's place.

- **Each article is bounded on its own**: its best title is read apart, and
  its other values are cut at 32 rows. They come in a fixed order: the date,
  the authors, the channel, then the pictures. So a long gallery is cut first,
  and the article has `truncated` set. The articles next to it are complete,
  and no number of values removes an article's title.
- **Text in the reader's language**: titles and names are chosen by the
  ranges of an [RFC 4647](https://www.rfc-editor.org/rfc/rfc4647#section-3.4)
  lookup, and each range also matches longer tags right after the tag
  itself. A range is tried whole first, also a private-use one such as
  `en-x-a`, and a shorter form never ends with a single-character subtag.
  For `['de-CH', 'en']` that is `de-CH`, then tags such as `de-CH-1996`,
  then `de`, then `de-DE` or `de-AT`, then `en`, then `en-US` or `en-GB`,
  then text without a language, then any language. The chosen literal is
  shown as it is, with its own `language`. Within a field, names in the
  reader's language come first.
- **Where each value comes from**: every value keeps the Context of its
  statement. A link and the name of what it links to keep their own, so an
  author linked in one Context can have a name from another.
- **Missing values**: an author or channel without a name has `name`
  `undefined`, a plain text author is its own name, and an article without a
  title has `title` `undefined`.
- **Pictures**: `imageAddress` from the
  [resource cards](resource-cards.md#image-previews) recipe checks each
  address. A linked variant comes before a direct value, and an image node
  that has variants is not an address itself. `refused` counts the image
  values that are no allowed address, each value once per Context, also
  when two predicates give it.

The two reads are separate so that only the visible articles are read in
detail. If the details were joined before the limit, many authors or
pictures of one article would take rows from its neighbors.

## Reads, withdrawal and refresh

The whole feed is one `usePodLoad`: every page and both reads of each run in
its cycles, with its signal. So:

- **A failed details read fails the step.** The new page is not added; no
  article shows without its details. The earlier pages stay, the status says
  that more articles could not be loaded, and _Retry_ repeats both reads of
  that page. A transient failure is repeated once first.
- **Cancel and unmount** abort whichever read runs; a late answer never
  shows. `cancel()` withdraws the list, as for every load.
- **Lost read access, a sign-out or a retired handle**, before, between or
  during the reads: the feed is `unavailable`, and every page goes in the same
  render. When access returns, the feed reads from the top.
- **Changed grants**, also between the page read and the details read: the
  loader starts again, from the top, to the depth the reader had. A page never
  combines articles read under the old grants with details read under the
  new ones. `readFeed` alone checks this too: a step whose reads answered
  under two revisions of the handle is `invalidated`.
- **A changed request**, such as other languages or another cutoff: from the
  top, to the same depth.
- **Another connection** is another handle and starts at the first page,
  or at `depth`, also when the reader comes back to the first one, whether
  the handle in between could be read or not.
- **Returning to the page**: `FeedList` refreshes with
  [`useOnReturn`](react-authoring.md#refresh-on-return) and `refreshable`. The
  list stays visible meanwhile, a failed refresh keeps it beside its notice,
  and a refusal is never asked again.

The articles live in the loader. Besides the depth the reader asked for, a
number, the hook holds the shown pages only while their next page is read.
Pass `depth` to start that deep again, for example when the reader comes
back from an article.

## Load more

_Load more_ is a button. While it reads, a `role="status"` region says so;
then it says how many articles were added, or that there are no more. A
feed without articles says so there too. Focus
moves to the heading of the first added article when the button still had
it. A failure is announced there, and the button becomes _Retry_. An app may
add a scroll trigger that calls the same `feed.more()`.

## Limits

- One Pod per feed. Merging the feeds of several Pods is the app's own code.
- Each page read sorts all eligible articles of the Pod, with the
  eligibility check on each: its cost grows with the Pod, not with the page.
- The details query has two sub-selects per article: about 1.7 KB of query
  text per article for `['de-CH', 'en']`, 20 articles per read. Each further
  language range adds about 100 bytes per article.
- A blank-node article has no IRI for the cursor and is not listed.
- At most `MAX_LINKS` authors and channels per article, and one picture.
- Evidence comes from the SDK's tests: the real SELECTs evaluated by the
  Oxigraph SPARQL engine behind a memory Pod (several Contexts, duplicated
  statements, language variants, missing names, direct and linked pictures,
  5,000 articles), and React in jsdom. Oxigraph is not a Pod, and no real Pod
  answered.
