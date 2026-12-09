/**
 * A bounded feed, page by page: one read for the items of a page, ordered by
 * date and IRI, and one batched read for their details (title, authors,
 * channel, image), each value with the Context it was read from.
 * React-free recipe code on public types: copy and adapt it. The vocabulary,
 * the eligibility, the publication cutoff and the time zone belong to the app.
 */
import type { BoundPod, BoundRead } from '@sempods/app-sdk';
import type {
  QueryResult,
  SelectResult,
  SparqlTerm,
} from '@sempods/client-sdk';
import { imageAddress } from './resource-cards.js';
import { exactTerm } from './rdf-values.js';

const RDF_TYPE = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type';
const S = 'https://schema.org/';

/**
 * App placeholder: the vocabulary of an item. Each entry lists alternative
 * predicates; add `http://schema.org/` forms if the data uses them.
 */
export const vocabulary = {
  /** An item has one of these types. */
  types: [`${S}Article`, `${S}NewsArticle`, `${S}BlogPosting`],
  /** The date that orders the feed; with several values, the latest counts. */
  date: `${S}datePublished`,
  /** Text of the item, the preferred first. */
  title: [`${S}headline`, `${S}name`],
  /** Links to people or organizations, and their names. */
  author: [`${S}author`],
  /** Links to the channel the item belongs to. */
  channel: [`${S}isPartOf`],
  name: [`${S}name`],
  /** Links to an image: an address, or a node with variants. */
  image: [`${S}image`],
  /** Variants of a linked image, the smaller first. */
  variants: [`${S}thumbnailUrl`, `${S}contentUrl`],
} as const;

/**
 * App placeholder: what else an item must match, with `?item`, such as a
 * non-empty body. It runs before the page limit, so pages stay full.
 */
export const eligibility = `FILTER EXISTS {
    ?item <${S}articleBody> ?body .
    FILTER(isLiteral(?body) && REGEX(STR(?body), "\\\\S"))
  }`;

/** Items per page. */
export const PAGE_SIZE = 20;
/** Items a read from the top reads at most, such as a refresh. */
export const MAX_DEPTH = 200;
/** Items per details read. */
export const DETAILS_BATCH = 20;
/** Detail rows per item besides its title; one more marks it as truncated. */
export const MAX_DETAIL_ROWS = 32;
/** Authors and channels shown per item. */
export const MAX_LINKS = 3;

/** The key and IRI of the last item shown: the next page starts after it. */
export interface Cursor {
  readonly key: string;
  readonly iri: string;
}

export interface FeedRequest {
  /** The reader's languages, preferred first, such as `['de-CH', 'en']`. */
  readonly languages: readonly string[];
  /**
   * App placeholder for the publication cutoff: only items whose key is
   * lexically lower, such as tomorrow's date in the app's time zone.
   */
  readonly before?: string | undefined;
  /** Start after this item; the top without it. */
  readonly after?: Cursor | undefined;
  /** Items to read: `PAGE_SIZE` for a next page, up to `MAX_DEPTH` from the top. */
  readonly count: number;
}

/** A literal as received, with the Context of its statement. */
export interface Text {
  readonly value: string;
  readonly language: string | undefined;
  readonly context: string;
}

/** A link to an author or a channel. */
export interface Link {
  /** The linked IRI; undefined for a blank node or a plain name. */
  readonly iri: string | undefined;
  /** The Context of the link statement. */
  readonly context: string;
  /** The name in the reader's language, with its own Context. */
  readonly name: Text | undefined;
}

export interface Picture {
  /** The address `imageAddress` allowed. */
  readonly url: string;
  /** The Context of the statement that gave the address. */
  readonly context: string;
}

export type DateTerm = Extract<SparqlTerm, { type: 'literal' }>;

export interface FeedItem {
  readonly iri: string;
  /** The sort key: the item's latest date, as text. */
  readonly key: string;
  /** The date term that gave the key, as received. */
  readonly date:
    { readonly term: DateTerm; readonly context: string } | undefined;
  readonly title: Text | undefined;
  readonly authors: readonly Link[];
  readonly channels: readonly Link[];
  readonly image: Picture | undefined;
  /** Image values the address guard refused. */
  readonly refused: number;
  /** The item has more detail rows than one read returns: authors, channels or pictures may be missing. */
  readonly truncated: boolean;
}

export interface FeedStep {
  readonly items: readonly FeedItem[];
  /** Where the next page starts; undefined at the end of the feed. */
  readonly next: Cursor | undefined;
}

/** A date key that is safe in a query and sorts as text: digits first. */
const KEY = /^-?\d[\d:.+TZ-]*$/;

/** Whether `value` can stand in `<…>` and in `"…"` of a query. */
export function isIri(value: string): boolean {
  return (
    /^[a-z][a-z\d+.-]*:/i.test(value) && !/[\p{Cc}\s<>"{}|^`\\]/u.test(value)
  );
}
const iri = (value: string) => {
  if (!isIri(value)) throw new Error(`Not an IRI for a query: ${value}`);
  return `<${value}>`;
};
/** Keys and IRIs are checked: quoting is enough. */
const quote = (value: string) => {
  if (!KEY.test(value) && !isIri(value))
    throw new Error(`Not a key for a query: ${value}`);
  return `"${value}"`;
};
const list = (values: readonly string[]) => values.map(iri).join(' ');

/** Code point order, as SPARQL compares strings. */
export function compareText(a: string, b: string): number {
  const x = [...a];
  const y = [...b];
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const d = x[i]!.codePointAt(0)! - y[i]!.codePointAt(0)!;
    if (d !== 0) return d;
  }
  return x.length - y.length;
}

/**
 * The IRI as SPARQL's `ENCODE_FOR_URI` writes it: ASCII only, so every Pod
 * sorts it alike. Stores order other text differently: RDF4J by UTF-16 code
 * units, Oxigraph by code points. Undefined for text that is no Unicode.
 */
export function iriKey(iri: string): string | undefined {
  try {
    return encodeURIComponent(iri).replace(
      /[!'()*]/g,
      (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
    );
  } catch {
    return undefined;
  }
}

/** Feed order: the key descending, then the encoded IRI ascending. */
export function compareItems(a: Cursor, b: Cursor): number {
  return (
    compareText(b.key, a.key) ||
    compareText(iriKey(a.iri) ?? '', iriKey(b.iri) ?? '')
  );
}

/**
 * Language ranges in RFC 4647 lookup order: each range, then its shorter
 * forms, before the next one. `['de-CH', 'en']` gives `de-ch`, `de`, `en`.
 */
export function lookupRanges(languages: readonly string[]): string[] {
  const ranges: string[] = [];
  for (const language of languages) {
    const parts = language.toLowerCase().split('-');
    if (!parts.every((part) => /^[a-z\d]{1,8}$/.test(part))) continue;
    for (let n = parts.length; n > 0; n--) {
      // The range itself first; a shorter one never ends with a
      // single-character subtag such as `x`.
      if (n < parts.length && parts[n - 1]!.length === 1) continue;
      const range = parts.slice(0, n).join('-');
      if (!ranges.includes(range)) ranges.push(range);
    }
  }
  return ranges;
}

/** The tie-break between items of one key; see `iriKey`. */
const TIE = 'ENCODE_FOR_URI(STR(?item))';

/**
 * Page read: item IRIs and their sort keys. `GROUP BY` gives one row per
 * item, also when its date is stated in several Contexts. `HAVING` compares
 * exactly what `ORDER BY` sorts by, so the cursor never skips or repeats an
 * item. One extra row tells that there is a next page.
 */
export function pageQuery(request: FeedRequest): string {
  const count = Math.trunc(request.count);
  if (!(count >= 1 && count <= MAX_DEPTH))
    throw new Error(`Not an item count: ${request.count}`);
  const having: string[] = [];
  if (request.before !== undefined)
    having.push(`MAX(STR(?date)) < ${quote(request.before)}`);
  if (request.after) {
    const key = quote(request.after.key);
    if (iriKey(request.after.iri) === undefined)
      throw new Error(`Not a key for a query: ${request.after.iri}`);
    having.push(
      `(MAX(STR(?date)) < ${key} || (MAX(STR(?date)) = ${key} && ${TIE} > ENCODE_FOR_URI(${quote(request.after.iri)})))`,
    );
  }
  return `SELECT ?item (MAX(STR(?date)) AS ?key) WHERE {
  VALUES ?type { ${list(vocabulary.types)} }
  ?item <${RDF_TYPE}> ?type ; ${iri(vocabulary.date)} ?date .
  FILTER(isIRI(?item) && isLiteral(?date) && REGEX(STR(?date), "^-?[0-9][-0-9:.+TZ]*$"))
  ${eligibility}
} GROUP BY ?item${having.length ? `\nHAVING (${having.join(' && ')})` : ''}
ORDER BY DESC(?key) ${TIE} LIMIT ${count + 1}`;
}

/** Fields of a details row, in the order an item's rows are kept. */
const FIELDS = [
  'date',
  'title',
  'author',
  'author-name',
  'channel',
  'channel-name',
  'variant',
  'image',
] as const;
type Field = (typeof FIELDS)[number];

/**
 * Binds `?rank`, the language rank of `?value`: for each lookup range the
 * tag itself, then longer tags that start with it and `-` (`de-DE` for
 * `de`); then text without a language, then any language.
 */
function rank(ranges: readonly string[]) {
  const n = ranges.length;
  let expression = `IF(?tag="",${2 * n},${2 * n + 1})`;
  for (let i = n - 1; i >= 0; i--)
    expression = `IF(?tag="${ranges[i]}",${2 * i},IF(STRSTARTS(?tag,"${ranges[i]}-"),${2 * i + 1},${expression}))`;
  return `BIND(LCASE(LANG(?value)) AS ?tag) BIND(${expression} AS ?rank)`;
}

/**
 * Prefixed names for IRIs, so that the repeated sub-selects stay short: the
 * `PREFIX` lines, and the name to write for each IRI.
 */
function shortNames(values: readonly string[]) {
  const spaces = new Map<string, string>();
  const names = new Map<string, string>();
  for (const value of values) {
    const [, space, local] = /^(.+[/#])([a-z][\w-]*)$/i.exec(value) ?? [];
    if (!space || !local || !isIri(value)) continue;
    if (!spaces.has(space)) spaces.set(space, `v${spaces.size}`);
    names.set(value, `${spaces.get(space)}:${local}`);
  }
  return {
    prefixes: [...spaces]
      .map(([space, prefix]) => `PREFIX ${prefix}: <${space}>\n`)
      .join(''),
    name: (value: string) => names.get(value) ?? iri(value),
  };
}

/**
 * Details read for the items of one batch. Each item has two sub-selects, so
 * one item with many values never crowds out the others: its best title by
 * the reader's languages, and its other values, bounded. Those come in a
 * fixed field order (date, authors, channels, pictures) and by language
 * within a field, so a long gallery is cut first. Every row carries the
 * Context (`?g`) of its statement; a link and the name of what it links to
 * keep their own.
 */
export function detailsQuery(
  items: readonly Cursor[],
  languages: readonly string[],
): string {
  if (items.length < 1 || items.length > DETAILS_BATCH)
    throw new Error(`Not a details batch: ${items.length} items`);
  const { prefixes, name } = shortNames(Object.values(vocabulary).flat());
  const field = (key: Field) => FIELDS.indexOf(key);
  const ranks = rank(lookupRanges(languages));
  /** `VALUES` rows: each predicate with `extra` and its preference. */
  const rows = (predicates: readonly string[], extra = '') =>
    predicates.map((p, i) => `(${name(p)} ${extra}${i})`).join(' ');
  const links = (kind: 'author' | 'channel', offset: number) =>
    vocabulary[kind]
      .map((p) => `(${name(p)} ${field(kind) + offset})`)
      .join(' ');
  const title = `VALUES (?p ?pref) {${rows(vocabulary.title)}} GRAPH ?g {?item ?p ?value}
FILTER(isLiteral(?value)) BIND(${field('title')} AS ?field) ${ranks}`;
  // The names of linked nodes, ranked by language.
  const names = `{VALUES (?link ?field) {${links('author', 1)} ${links('channel', 1)}} VALUES (?p ?pref) {${rows(vocabulary.name)}} GRAPH ?origin {?item ?link ?node} GRAPH ?g {?node ?p ?value}
FILTER(isLiteral(?value)) ${ranks}}`;
  // Values that are no text: the date that gave the key, links and image
  // addresses. Other dates are never read, so they cannot take its place.
  const other = (
    key: string,
  ) => `{{GRAPH ?g {?item ${name(vocabulary.date)} ?value} FILTER(isLiteral(?value) && STR(?value) = ${quote(key)}) BIND(${field('date')} AS ?field) BIND(0 AS ?pref)}
UNION {VALUES (?link ?field ?pref) {${rows(vocabulary.author, `${field('author')} `)} ${rows(vocabulary.channel, `${field('channel')} `)}} GRAPH ?g {?item ?link ?node}}
UNION {VALUES ?link {${vocabulary.image.map(name).join(' ')}} VALUES (?p ?pref) {${rows(vocabulary.variants)}} GRAPH ?origin {?item ?link ?node} GRAPH ?g {?node ?p ?value} BIND(${field('variant')} AS ?field)}
UNION {VALUES (?p ?pref) {${rows(vocabulary.image)}} GRAPH ?g {?item ?p ?value} FILTER(!isBlank(?value)) BIND(${field('image')} AS ?field)}
BIND(0 AS ?rank)}`;
  const order =
    '?field ?rank ?pref STR(?node) STR(?g) STR(?value) LANG(?value)';
  const vars = '?item ?field ?rank ?pref ?node ?value ?g';
  const perItem = [...new Map(items.map((item) => [item.iri, item]))].map(
    ([item, { key }]) => `{SELECT ${vars} WHERE {
VALUES ?item {${iri(item)}}
${title}
} ORDER BY ${order} LIMIT 1}
UNION {SELECT DISTINCT ${vars} WHERE {
VALUES ?item {${iri(item)}}
${names}
UNION ${other(key)}
} ORDER BY ${order} LIMIT ${MAX_DETAIL_ROWS + 1}}`,
  );
  return `${prefixes}SELECT ${vars} WHERE {
${perItem.join('\nUNION ')}
} ORDER BY STR(?item) ${order}`;
}

/** The items of a page read, in feed order, and the cursor after them. */
export function pageOf(
  result: SelectResult,
  request: FeedRequest,
): { readonly items: readonly Cursor[]; readonly next: Cursor | undefined } {
  const count = Math.trunc(request.count);
  const seen = new Set<string>();
  const rows = result.rows
    .flatMap(({ item, key }) =>
      item?.type === 'iri' &&
      key?.type === 'literal' &&
      KEY.test(key.value) &&
      isIri(item.value) &&
      iriKey(item.value) !== undefined
        ? [{ key: key.value, iri: item.value }]
        : [],
    )
    // A Pod may ignore the order or the cursor: check both again.
    .filter((row) => !request.after || compareItems(request.after, row) < 0)
    .filter(
      (row) =>
        request.before === undefined ||
        compareText(row.key, request.before) < 0,
    )
    .sort(compareItems)
    .filter(({ iri }) => !seen.has(iri) && seen.add(iri));
  const items = rows.slice(0, count);
  return {
    items,
    // The sentinel row counts even if a check dropped a row.
    next: result.rows.length > count ? items.at(-1) : undefined,
  };
}

interface Row {
  readonly field: Field;
  readonly rank: number;
  /** The position of the predicate among its alternatives. */
  readonly pref: number;
  readonly node: SparqlTerm | undefined;
  readonly value: SparqlTerm | undefined;
  readonly context: string;
}

const textOf = (term: SparqlTerm | undefined, context: string) =>
  term?.type === 'literal'
    ? { value: term.value, language: term.language, context }
    : undefined;

/** A number per read, so blank nodes of two reads never meet. */
const reads = new WeakMap<SelectResult, number>();
let lastRead = 0;
const readId = (result: SelectResult) => {
  if (!reads.has(result)) reads.set(result, ++lastRead);
  return reads.get(result)!;
};

/** Links of one kind, each with its best name, in row order. */
function linksOf(
  rows: readonly Row[],
  kind: 'author' | 'channel',
  read: number,
): Link[] {
  const key = (node: SparqlTerm) =>
    node.type === 'blank' ? `${read} ${exactTerm(node)}` : exactTerm(node);
  const names = new Map<string, Text>();
  for (const row of rows)
    if (row.field === `${kind}-name` && row.node) {
      const name = textOf(row.value, row.context);
      // Rows are sorted: the first name of a node is its best.
      if (name && !names.has(key(row.node))) names.set(key(row.node), name);
    }
  const links: Link[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    if (row.field !== kind || !row.node || seen.has(key(row.node))) continue;
    seen.add(key(row.node));
    links.push({
      iri: row.node.type === 'iri' ? row.node.value : undefined,
      context: row.context,
      // A plain name instead of a node is its own name.
      name:
        row.node.type === 'literal'
          ? textOf(row.node, row.context)
          : names.get(key(row.node)),
    });
  }
  return links.slice(0, MAX_LINKS);
}

const addressOf = (term: SparqlTerm | undefined) =>
  term?.type === 'iri' || (term?.type === 'literal' && !term.language)
    ? term.value
    : undefined;

/** The first image address the guard allows, variants before direct values. */
function imageOf(rows: readonly Row[]) {
  // A node that has variants in this read is no address itself.
  const described = new Set(
    rows.flatMap((row) =>
      row.field === 'variant' && row.node?.type === 'iri'
        ? [row.node.value]
        : [],
    ),
  );
  const refused = new Set<string>();
  let image: Picture | undefined;
  for (const row of rows) {
    if (row.field !== 'variant' && row.field !== 'image') continue;
    if (row.field === 'image' && row.value?.type === 'iri')
      if (described.has(row.value.value)) continue;
    const value = addressOf(row.value);
    const url = value === undefined ? undefined : imageAddress(value);
    // A value refused under two predicates of one Context counts once.
    if (url === undefined)
      refused.add(`${row.value ? exactTerm(row.value) : ''} ${row.context}`);
    else image ??= { url, context: row.context };
  }
  return { image, refused: refused.size };
}

/** Details per item from one details read, rows checked and sorted again. */
export function detailsOf(
  result: SelectResult,
  page: readonly Cursor[],
): FeedItem[] {
  const read = readId(result);
  const byItem = new Map<string, Row[]>();
  for (const { iri } of page) byItem.set(iri, []);
  const number = (term: SparqlTerm | undefined) =>
    term?.type === 'literal' ? Number(term.value) : NaN;
  for (const row of result.rows) {
    const field = FIELDS[number(row.field)];
    const rows = row.item?.type === 'iri' && byItem.get(row.item.value);
    if (!field || !rows || row.g?.type !== 'iri') continue;
    rows.push({
      field,
      rank: number(row.rank) || 0,
      pref: number(row.pref) || 0,
      node: row.node,
      value: row.value,
      context: row.g.value,
    });
  }
  const text = (term: SparqlTerm | undefined) => (term ? exactTerm(term) : '');
  return page.map(({ iri, key }) => {
    // A Pod may ignore the order or the limits: sort and cut again.
    const sorted = byItem
      .get(iri)!
      .sort(
        (a, b) =>
          FIELDS.indexOf(a.field) - FIELDS.indexOf(b.field) ||
          a.rank - b.rank ||
          a.pref - b.pref ||
          compareText(text(a.node), text(b.node)) ||
          compareText(a.context, b.context) ||
          compareText(text(a.value), text(b.value)),
      );
    const title = sorted.find((row) => row.field === 'title');
    const all = sorted.filter((row) => row.field !== 'title');
    const rows = all.slice(0, MAX_DETAIL_ROWS);
    const date = rows.find(
      (row) =>
        row.field === 'date' &&
        row.value?.type === 'literal' &&
        row.value.value === key,
    );
    return {
      iri,
      key,
      date:
        date?.value?.type === 'literal'
          ? { term: date.value, context: date.context }
          : undefined,
      title: title && textOf(title.value, title.context),
      authors: linksOf(rows, 'author', read),
      channels: linksOf(rows, 'channel', read),
      ...imageOf(rows),
      truncated: all.length > MAX_DETAIL_ROWS,
    };
  });
}

type Read<T> = BoundRead<QueryResult<T>>;

/**
 * One step of the feed: a page read of `request.count` items, then their
 * details in batches of `DETAILS_BATCH`, one after another with the same
 * `signal`. Any read that does not return `ok` ends the step with its
 * result: no items without details. A step whose reads answered under two
 * revisions of `pod`, such as other grants, is `invalidated`.
 */
export async function readFeed(
  pod: Pick<BoundPod, 'sparql' | 'getSnapshot'>,
  request: FeedRequest,
  signal: AbortSignal,
  priority?: 'current',
): Promise<Read<FeedStep>> {
  const options = { signal, ...(priority ? { priority } : {}) };
  // Each read checks only its own revision: the step checks that every read
  // answered under the revision it started with.
  const { revision } = pod.getSnapshot();
  const select = async (query: string) => {
    const result = await pod.sparql.select(query, options);
    return result.kind === 'ok' && pod.getSnapshot().revision !== revision
      ? ({ kind: 'invalidated' } as const)
      : result;
  };
  const page = await select(pageQuery(request));
  if (page.kind !== 'ok') return page;
  const { items, next } = pageOf(page.body, request);
  const details: FeedItem[] = [];
  for (let start = 0; start < items.length; start += DETAILS_BATCH) {
    const batch = items.slice(start, start + DETAILS_BATCH);
    const result = await select(detailsQuery(batch, request.languages));
    if (result.kind !== 'ok') return result;
    details.push(...detailsOf(result.body, batch));
  }
  return { kind: 'ok', body: { items: details, next } };
}

/**
 * Adds a next page to the items shown. An item that is shown already keeps
 * its first position: it was re-dated past the cursor.
 */
export function appendStep(
  shown: readonly FeedItem[],
  step: FeedStep,
): FeedStep {
  const known = new Set(shown.map((item) => item.iri));
  return {
    items: [...shown, ...step.items.filter((item) => !known.has(item.iri))],
    next: step.next,
  };
}
