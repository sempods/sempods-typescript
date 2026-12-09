/**
 * The React-free feed recipe (#283): its page and details SELECTs evaluated
 * by the Oxigraph SPARQL engine behind a memory Pod, and decoded by the SDK's
 * own client. Oxigraph is not a Pod; no real Pod answered.
 */
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { isTransientFailure, type SelectResult } from '@sempods/client-sdk';
import { createMemoryPod, type MemoryPod } from './testing/index.js';
import {
  DETAILS_BATCH,
  MAX_DEPTH,
  MAX_DETAIL_ROWS,
  MAX_LINKS,
  PAGE_SIZE,
  appendStep,
  compareItems,
  detailsOf,
  detailsQuery,
  iriKey,
  lookupRanges,
  pageOf,
  pageQuery,
  readFeed,
  type FeedItem,
  type FeedRequest,
  type FeedStep,
} from '../../../examples/todo/recipes/feed.js';

/**
 * Oxigraph 0.5.13 ships declarations that fail `skipLibCheck: false`
 * (`UInt8Array`), so the test loads it with the few members it uses.
 */
interface OxigraphStore {
  load(input: string, options: { readonly format: string }): void;
  update(update: string): void;
  query(
    query: string,
    options: {
      readonly results_format: string;
      readonly use_default_graph_as_union: boolean;
    },
  ): unknown;
}
const { Store } = createRequire(import.meta.url)('oxigraph') as {
  readonly Store: new () => OxigraphStore;
};

const POD = 'https://pod.example/memory';
const ctx = (name: string) => `${POD}/_system/contexts/${name}`;
const S = 'https://schema.org/';
const RDF_TYPE = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type';
const XSD = 'http://www.w3.org/2001/XMLSchema#';
const art = (n: number | string) =>
  `https://news.example/a/${typeof n === 'number' ? String(n).padStart(4, '0') : n}`;
const text = (value: string, language?: string) =>
  `${JSON.stringify(value)}${language ? `@${language}` : ''}`;
const date = (value: string) =>
  `${JSON.stringify(value)}^^<${XSD}${value.includes('T') ? 'dateTime' : 'date'}>`;
const quad = (s: string, p: string, o: string, g = 'news') =>
  `${s.startsWith('_:') ? s : `<${s}>`} <${p}> ${o} <${ctx(g)}> .`;

/** An eligible article: type, date and body in one Context. */
function article(iri: string, published: string, g = 'news') {
  return [
    quad(iri, RDF_TYPE, `<${S}Article>`, g),
    quad(iri, `${S}datePublished`, date(published), g),
    quad(iri, `${S}articleBody`, text('Body'), g),
  ];
}

const isDetails = (query: string) => query.includes('SELECT DISTINCT ?item');
/** The items a details read asks for. */
const itemsOf = (query: string) =>
  new Set([...query.matchAll(/VALUES \?item \{<([^>]+)>\}/g)].map((m) => m[1]));

/** A memory Pod over Oxigraph; `answer` may replace one answer. */
function engine(quads: readonly string[] = []) {
  const store = new Store();
  if (quads.length)
    store.load(quads.join('\n'), { format: 'application/n-quads' });
  const sent: string[] = [];
  const hooks: {
    answer?: (query: string, pod: MemoryPod) => Response | undefined;
  } = {};
  const pod: MemoryPod = createMemoryPod({
    podUrl: POD,
    query: ({ query, accept }) => {
      sent.push(query);
      return (
        hooks.answer?.(query, pod) ??
        (store.query(query, {
          results_format: accept,
          use_default_graph_as_union: true,
        }) as string)
      );
    },
  });
  return {
    store,
    pod,
    sent,
    hooks,
    add: (more: readonly string[]) =>
      store.load(more.join('\n'), { format: 'application/n-quads' }),
    async step(request: Partial<FeedRequest> = {}) {
      const result = await readFeed(
        pod,
        { languages: ['en'], count: PAGE_SIZE, ...request },
        new AbortController().signal,
      );
      if (result.kind !== 'ok') throw new Error(result.kind);
      return result.body;
    },
  };
}
type Engine = ReturnType<typeof engine>;

/** Every page after `first`, as `useFeed` reads them, to the end. */
async function toTheEnd(e: Engine, request: Partial<FeedRequest> = {}) {
  let feed: FeedStep = await e.step(request);
  while (feed.next)
    feed = appendStep(
      feed.items,
      await e.step({ ...request, after: feed.next }),
    );
  return feed.items;
}
const iris = (items: readonly FeedItem[]) => items.map((item) => item.iri);

/**
 * A page answer as a Pod gives it that compares text by UTF-16 code units,
 * as RDF4J does, for items of one key: the query's tie-break and cursor,
 * plain or through `ENCODE_FOR_URI`, evaluated in that order.
 */
function utf16Page(query: string, items: readonly string[], key: string) {
  const [, tie, limit] = /ORDER BY DESC\(\?key\) (.+) LIMIT (\d+)$/.exec(
    query,
  )!;
  const value = (text: string) =>
    tie!.startsWith('ENCODE_FOR_URI') ? iriKey(text)! : text;
  const cursor = /> (?:ENCODE_FOR_URI\()?"([^"]+)"/.exec(query)?.[1];
  const rows = items
    .filter((item) => cursor === undefined || value(item) > value(cursor))
    .sort((a, b) => (value(a) < value(b) ? -1 : 1))
    .slice(0, Number(limit));
  return new Response(
    JSON.stringify({
      head: { vars: ['item', 'key'] },
      results: {
        bindings: rows.map((item) => ({
          item: { type: 'uri', value: item },
          key: { type: 'literal', value: key },
        })),
      },
    }),
    { headers: { 'content-type': 'application/sparql-results+json' } },
  );
}

describe('queries', () => {
  it('reads a bounded page whose cursor compares what the order sorts', () => {
    const query = pageQuery({
      languages: [],
      count: PAGE_SIZE,
      before: '2026-12-10',
      after: { key: '2026-12-01', iri: art(7) },
    });
    expect(query).toContain('GROUP BY ?item');
    expect(query).toContain(
      'ORDER BY DESC(?key) ENCODE_FOR_URI(STR(?item)) LIMIT 21',
    );
    expect(query).toContain(
      `HAVING (MAX(STR(?date)) < "2026-12-10" && (MAX(STR(?date)) < "2026-12-01" || (MAX(STR(?date)) = "2026-12-01" && ENCODE_FOR_URI(STR(?item)) > ENCODE_FOR_URI("${art(7)}"))))`,
    );
    expect(pageQuery({ languages: [], count: MAX_DEPTH })).toContain(
      `LIMIT ${MAX_DEPTH + 1}`,
    );
  });

  it('refuses counts, cursors and items it cannot quote', () => {
    const page = (request: Partial<FeedRequest>) => () =>
      pageQuery({ languages: [], count: PAGE_SIZE, ...request });
    expect(page({ count: 0 })).toThrow('Not an item count');
    expect(page({ count: MAX_DEPTH + 1 })).toThrow('Not an item count');
    expect(page({ after: { key: '1" || true || "', iri: art(1) } })).toThrow(
      'Not a key',
    );
    expect(page({ after: { key: '2026', iri: 'a b' } })).toThrow('Not a key');
    expect(page({ before: 'tomorrow' })).toThrow('Not a key');
    expect(
      page({ after: { key: '2026', iri: 'https://x.example/\uD800' } }),
    ).toThrow('Not a key');
    expect(() => detailsQuery([{ key: '2026', iri: 'a b' }], [])).toThrow(
      'Not an IRI',
    );
    expect(() => detailsQuery([{ key: 'x', iri: art(1) }], [])).toThrow(
      'Not a key',
    );
    expect(() => detailsQuery([], [])).toThrow('Not a details batch');
    expect(() =>
      detailsQuery(
        Array.from({ length: DETAILS_BATCH + 1 }, (_, i) => ({
          key: '2026',
          iri: art(i),
        })),
        [],
      ),
    ).toThrow('Not a details batch');
  });

  it('gives each item its own title and its own bounded rows', () => {
    const query = detailsQuery(
      [1, 2, 1].map((n) => ({ key: '2026-01-01', iri: art(n) })),
      ['de-CH'],
    );
    expect(itemsOf(query)).toEqual(new Set([art(1), art(2)]));
    expect(query.match(/LIMIT 1\}/g)).toHaveLength(2);
    expect(
      query.match(new RegExp(`LIMIT ${MAX_DETAIL_ROWS + 1}`, 'g')),
    ).toHaveLength(2);
    expect(query).toContain('IF(?tag="de-ch",0,IF(STRSTARTS(?tag,"de-ch-"),1,');
  });

  it('expands languages in RFC 4647 lookup order', () => {
    expect(lookupRanges(['de-CH', 'en'])).toEqual(['de-ch', 'de', 'en']);
    expect(lookupRanges(['zh-Hant-TW'])).toEqual([
      'zh-hant-tw',
      'zh-hant',
      'zh',
    ]);
    // The range itself comes first; a single-character subtag never ends a
    // shorter one.
    expect(lookupRanges(['de-x-foo'])).toEqual(['de-x-foo', 'de']);
    expect(lookupRanges(['en-x-a'])).toEqual(['en-x-a', 'en']);
    expect(lookupRanges(['en-a-bbb-x-c'])).toEqual([
      'en-a-bbb-x-c',
      'en-a-bbb',
      'en',
    ]);
    expect(lookupRanges(['de', 'de-AT', '*', 'e n', ''])).toEqual([
      'de',
      'de-at',
    ]);
  });
});

describe('pages on Oxigraph', () => {
  it('lists an item once across Contexts and duplicated statements; its latest date counts', async () => {
    const e = engine([
      ...article(art('twice'), '2026-05-01T08:00:00Z', 'news'),
      ...article(art('twice'), '2026-05-01T08:00:00Z', 'archive'),
      ...article(art('redated'), '2026-04-01T08:00:00Z', 'news'),
      quad(
        art('redated'),
        `${S}datePublished`,
        date('2026-06-01T08:00:00Z'),
        'updates',
      ),
      ...article(art('old'), '2026-01-01T08:00:00Z'),
    ]);
    const { items, next } = await e.step();
    expect(items.map(({ iri, key }) => [iri, key])).toEqual([
      [art('redated'), '2026-06-01T08:00:00Z'],
      [art('twice'), '2026-05-01T08:00:00Z'],
      [art('old'), '2026-01-01T08:00:00Z'],
    ]);
    expect(next).toBeUndefined();
    // The date term that gave the key, from its own Context.
    expect(items[0]!.date).toEqual({
      term: {
        type: 'literal',
        value: '2026-06-01T08:00:00Z',
        datatype: `${XSD}dateTime`,
      },
      context: ctx('updates'),
    });
  });

  it('pages across date ties: each item once, in order, none skipped', async () => {
    const quads = Array.from({ length: 45 }, (_, i) =>
      article(art(i), `2026-03-0${1 + (i % 3)}`),
    ).flat();
    const e = engine(quads);
    const items = await toTheEnd(e);
    expect(items).toHaveLength(45);
    expect(new Set(iris(items)).size).toBe(45);
    expect([...items].sort(compareItems)).toEqual(items);
    // Three pages: the third has no sentinel row.
    expect(e.sent.filter((q) => !isDetails(q))).toHaveLength(3);
  });

  it('pages IRIs that stores order apart as text alike, each once', async () => {
    // As text, RDF4J orders `😀` (UTF-16 D83D) before a fullwidth `Ａ`
    // (FF21) and Oxigraph after it: the tie-break is the encoded IRI.
    const all = ['😀0', '😀1', '😀2', 'Ａ0', 'Ａ1', 'Ａ2', "(1)*!'"].map(art);
    const quads = all.flatMap((iri) => article(iri, '2026-01-01'));
    const order = [...all].sort((a, b) =>
      compareItems({ key: '', iri: a }, { key: '', iri: b }),
    );
    for (const utf16 of [false, true]) {
      const e = engine(quads);
      if (utf16)
        e.hooks.answer = (query) =>
          isDetails(query) ? undefined : utf16Page(query, all, '2026-01-01');
      expect(iris(await toTheEnd(e, { count: 2 }))).toEqual(order);
    }
    // Oxigraph's `ENCODE_FOR_URI` is the recipe's key.
    const result = JSON.parse(
      engine(quads).store.query(
        `SELECT ?item (ENCODE_FOR_URI(STR(?item)) AS ?key) WHERE { ?item a <${S}Article> }`,
        {
          results_format: 'application/sparql-results+json',
          use_default_graph_as_union: true,
        },
      ) as string,
    ) as {
      results: {
        bindings: { item: { value: string }; key: { value: string } }[];
      };
    };
    expect(result.results.bindings).toHaveLength(all.length);
    for (const { item, key } of result.results.bindings)
      expect(key.value).toBe(iriKey(item.value));
  });

  it('applies eligibility before the limit, so pages stay full', async () => {
    const quads = Array.from({ length: 40 }, (_, i) =>
      i % 2
        ? article(art(i), `2026-02-${String(1 + i).padStart(2, '0')}`)
        : // No body: not eligible.
          [
            quad(art(i), RDF_TYPE, `<${S}Article>`),
            quad(
              art(i),
              `${S}datePublished`,
              date(`2026-02-${String(1 + i).padStart(2, '0')}`),
            ),
          ],
    ).flat();
    const e = engine(quads);
    const first = await e.step();
    expect(first.items).toHaveLength(PAGE_SIZE);
    expect(
      first.items.every((item) => Number(item.iri.slice(-4)) % 2 === 1),
    ).toBe(true);
    expect(first.next).toBeUndefined();
  });

  it('orders mixed date forms totally and stably, by their text', async () => {
    const forms = [
      '2026-05-01',
      '2026-05-01T10:00:00Z',
      '2026-05-01T12:00:00+02:00',
      '2026-04-30T23:00:00-05:00',
      '2026-05-01T10:00:00',
    ];
    const e = engine(forms.flatMap((form, i) => article(art(i), form)));
    const items = await toTheEnd(e, { count: 2 });
    expect(items.map((item) => item.key)).toEqual([...forms].sort().reverse());
  });

  it('applies the cutoff to the latest date and leaves out dates that are no key', async () => {
    const e = engine([
      ...article(art('planned'), '2026-12-01'),
      quad(art('planned'), `${S}datePublished`, date('2027-01-01')),
      ...article(art('today'), '2026-12-09'),
      quad(art('words'), RDF_TYPE, `<${S}Article>`),
      quad(art('words'), `${S}datePublished`, text('yesterday')),
      quad(art('words'), `${S}articleBody`, text('Body')),
      quad(art('quote'), RDF_TYPE, `<${S}Article>`),
      quad(art('quote'), `${S}datePublished`, text('2026" || true || "')),
      quad(art('quote'), `${S}articleBody`, text('Body')),
    ]);
    const { items } = await e.step({ before: '2026-12-10' });
    expect(iris(items)).toEqual([art('today')]);
  });

  it('checks the order, the cursor and the cutoff again when a Pod ignores them', () => {
    const term = (value: string) => ({ type: 'literal' as const, value });
    const row = (n: number, key: string) => ({
      item: { type: 'iri' as const, value: art(n) },
      key: term(key),
    });
    const result: SelectResult = {
      variables: ['item', 'key'],
      rows: [
        row(3, '2026-01-03'),
        row(1, '2026-01-05'), // before the cursor
        row(4, '2026-01-02'),
        row(2, '2026-01-04'),
        row(2, '2026-01-04'), // twice
        row(9, '2027-01-01'), // after the cutoff
        {
          item: { type: 'blank' as const, value: 'b' },
          key: term('2026-01-01'),
        },
      ],
    };
    const page = pageOf(result, {
      languages: [],
      count: 2,
      before: '2026-12-10',
      after: { key: '2026-01-05', iri: art(1) },
    });
    expect(page.items.map((item) => item.iri)).toEqual([art(2), art(3)]);
    expect(page.next).toEqual({ key: '2026-01-03', iri: art(3) });
    // A dropped row does not end the feed: the sentinel row still counts.
    const short = pageOf(
      {
        variables: ['item', 'key'],
        rows: [
          row(1, '2026-01-03'),
          row(2, '2026-01-02'),
          {
            item: { type: 'iri' as const, value: 'https://x.example/a|b' },
            key: term('2026-01-01'),
          },
        ],
      },
      { languages: [], count: 2 },
    );
    expect(short.next).toEqual({ key: '2026-01-02', iri: art(2) });
  });
});

describe('details on Oxigraph', () => {
  const titled = (titles: readonly string[]) => [
    ...article(art(1), '2026-01-01'),
    ...titles.map((title) => quad(art(1), `${S}headline`, title)),
  ];

  it('chooses text by RFC 4647 lookup and keeps the literal as received', async () => {
    const e = engine(
      titled([
        text('Grüezi', 'de-CH'),
        text('Hallo', 'de'),
        text('Hello', 'en'),
        text('Plain'),
        text('Bonjour', 'fr'),
      ]),
    );
    const title = async (languages: string[]) =>
      (await e.step({ languages })).items[0]!.title;
    expect(await title(['de-CH', 'en'])).toEqual({
      value: 'Grüezi',
      language: expect.stringMatching(/^de-ch$/i),
      context: ctx('news'),
    });
    expect((await title(['de-AT', 'en']))?.value).toBe('Hallo');
    expect((await title(['en-GB']))?.value).toBe('Hello');
    expect((await title(['it']))?.value).toBe('Plain');
    // A private-use tag is a range of its own before its shorter forms.
    const privateUse = engine(
      titled([text('Hello', 'en'), text('Hello, team', 'en-x-a')]),
    );
    expect(
      (await privateUse.step({ languages: ['en-x-a'] })).items[0]!.title?.value,
    ).toBe('Hello, team');
  });

  it('lets a range match longer tags right after the tag itself', async () => {
    const title = async (titles: readonly string[], languages: string[]) =>
      (await engine(titled(titles)).step({ languages })).items[0]!.title?.value;
    // A longer tag of the range comes before text without a language…
    expect(await title([text('Plain'), text('Howdy', 'en-US')], ['en'])).toBe(
      'Howdy',
    );
    // …and before the next range, also through a shorter form of a range.
    expect(
      await title(
        [text('Hello', 'en'), text('Hallo', 'de-DE')],
        ['de-CH', 'en'],
      ),
    ).toBe('Hallo');
    expect(
      await title([text('Hallo', 'de'), text('Howdy', 'en-US')], ['en', 'de']),
    ).toBe('Howdy');
    // The tag itself comes first, then a longer tag of the same range.
    expect(
      await title(
        [text('Hallo', 'de-DE'), text('Grüezi', 'de-CH'), text('Moin', 'de')],
        ['de'],
      ),
    ).toBe('Moin');
    expect(
      await title(
        [text('Hallo', 'de'), text('Servus', 'de-AT-1996')],
        ['de-AT'],
      ),
    ).toBe('Servus');
    // A range never matches a tag that only starts with the same letters.
    expect(await title([text('Plain'), text('Deutsch?', 'del')], ['de'])).toBe(
      'Plain',
    );
    // Names of linked nodes are chosen the same way.
    const e = engine([
      ...article(art(1), '2026-01-01'),
      quad(art(1), `${S}author`, `<https://people.example/ada>`),
      quad('https://people.example/ada', `${S}name`, text('Ada')),
      quad('https://people.example/ada', `${S}name`, text('Ada L.', 'en-GB')),
    ]);
    const { items } = await e.step({ languages: ['en'] });
    expect(items[0]!.authors[0]!.name?.value).toBe('Ada L.');
  });

  it('falls back to any language deterministically, and the preferred predicate within one', async () => {
    const e = engine([
      ...titled([text('Hola', 'es'), text('Bonjour', 'fr')]),
      quad(art(1), `${S}name`, text('Name', 'fr')),
      ...article(art(2), '2026-01-02'),
      quad(art(2), `${S}name`, text('Name auf Deutsch', 'de')),
      quad(art(2), `${S}headline`, text('Headline in English', 'en')),
      quad(art(2), `${S}headline`, text('Überschrift', 'de')),
    ]);
    const { items } = await e.step({ languages: ['it'] });
    const byIri = new Map(items.map((item) => [item.iri, item]));
    // No Italian and no untagged title: any, by Context and text.
    expect(byIri.get(art(1))!.title?.value).toBe('Bonjour');
    const german = await e.step({ languages: ['de'] });
    // In the reader's language, the headline is preferred over the name.
    expect(german.items.find((item) => item.iri === art(2))!.title?.value).toBe(
      'Überschrift',
    );
  });

  it('keeps the Context of a link apart from the Context of its name', async () => {
    const e = engine([
      ...article(art(1), '2026-01-03'),
      quad(art(1), `${S}author`, `<https://people.example/ada>`, 'news'),
      quad(
        'https://people.example/ada',
        `${S}name`,
        text('Ada', 'en'),
        'people',
      ),
      quad(
        'https://people.example/ada',
        `${S}name`,
        text('Ada (de)', 'de'),
        'people',
      ),
      quad(art(1), `${S}author`, '_:anon', 'news'),
      quad('_:anon', `${S}name`, text('Anonymous'), 'people'),
      quad(
        art(1),
        `${S}isPartOf`,
        `<https://news.example/channel/tech>`,
        'news',
      ),
      ...article(art(2), '2026-01-02'),
      // Missing labels: an author and a channel without a name.
      quad(art(2), `${S}author`, `<https://people.example/grace>`, 'news'),
      quad(art(2), `${S}isPartOf`, `<https://news.example/channel/x>`, 'news'),
      ...article(art(3), '2026-01-01'),
      // A plain name instead of a node.
      quad(art(3), `${S}author`, text('Desk'), 'news'),
    ]);
    const { items } = await e.step({ languages: ['en'] });
    const [first, second, third] = items;
    // Named nodes first, then blank ones; each with its best name.
    expect(first!.authors).toEqual([
      {
        iri: 'https://people.example/ada',
        context: ctx('news'),
        name: { value: 'Ada', language: 'en', context: ctx('people') },
      },
      {
        iri: undefined,
        context: ctx('news'),
        name: {
          value: 'Anonymous',
          language: undefined,
          context: ctx('people'),
        },
      },
    ]);
    expect(first!.channels).toEqual([
      {
        iri: 'https://news.example/channel/tech',
        context: ctx('news'),
        name: undefined,
      },
    ]);
    expect(first!.title).toBeUndefined();
    expect(second!.authors).toEqual([
      {
        iri: 'https://people.example/grace',
        context: ctx('news'),
        name: undefined,
      },
    ]);
    expect(third!.authors).toEqual([
      {
        iri: undefined,
        context: ctx('news'),
        name: { value: 'Desk', language: undefined, context: ctx('news') },
      },
    ]);
  });

  it('prefers linked image variants to direct values and counts refused addresses', async () => {
    const e = engine([
      ...article(art(1), '2026-01-05'),
      quad(art(1), `${S}image`, '_:picture', 'news'),
      quad(
        '_:picture',
        `${S}contentUrl`,
        `<https://img.example/full.jpg>`,
        'media',
      ),
      quad(
        '_:picture',
        `${S}thumbnailUrl`,
        `<https://img.example/small.jpg>`,
        'media',
      ),
      ...article(art(2), '2026-01-04'),
      quad(art(2), `${S}image`, `<https://img.example/direct.jpg>`),
      ...article(art(3), '2026-01-03'),
      quad(art(3), `${S}image`, `<http://img.example/plain.jpg>`),
      quad(art(3), `${S}image`, `<https://127.0.0.1/x.jpg>`),
      quad(art(3), `${S}image`, `<https://localhost/x.jpg>`),
      ...article(art(4), '2026-01-02'),
      // An image node with a variant is no address itself.
      quad(art(4), `${S}image`, `<https://img.example/node>`),
      quad(
        'https://img.example/node',
        `${S}contentUrl`,
        text('https://img.example/node.jpg'),
        'media',
      ),
      ...article(art(5), '2026-01-01'),
      quad(art(5), `${S}image`, text('https://img.example/literal.jpg')),
      ...article(art(6), '2025-12-31'),
      // One refused address under two predicates of one Context counts once.
      quad(art(6), `${S}image`, '_:same', 'news'),
      quad(
        '_:same',
        `${S}contentUrl`,
        `<http://img.example/same.jpg>`,
        'media',
      ),
      quad(
        '_:same',
        `${S}thumbnailUrl`,
        `<http://img.example/same.jpg>`,
        'media',
      ),
    ]);
    const { items } = await e.step();
    expect(items.map(({ image, refused }) => [image, refused])).toEqual([
      [{ url: 'https://img.example/small.jpg', context: ctx('media') }, 0],
      [{ url: 'https://img.example/direct.jpg', context: ctx('news') }, 0],
      [undefined, 3],
      [{ url: 'https://img.example/node.jpg', context: ctx('media') }, 0],
      [{ url: 'https://img.example/literal.jpg', context: ctx('news') }, 0],
      [undefined, 1],
    ]);
  });

  it('keeps the date that gave the key, however many other dates the item has', async () => {
    const e = engine([
      ...article(art(1), '2029-01-01'),
      ...Array.from({ length: MAX_DETAIL_ROWS + 8 }, (_, i) =>
        quad(art(1), `${S}datePublished`, date(`${1950 + i}-01-01`)),
      ),
    ]);
    const [item] = (await e.step()).items;
    expect(item!.key).toBe('2029-01-01');
    expect(item!.date).toEqual({
      term: expect.objectContaining({ value: '2029-01-01' }),
      context: ctx('news'),
    });
    expect(item!.truncated).toBe(false);
  });

  it('bounds each item on its own: many values never cut its title or its neighbors', async () => {
    const pad = (i: number) => String(i).padStart(3, '0');
    const e = engine([
      ...article(art(1), '2026-01-03'),
      quad(art(1), `${S}headline`, text('Plain title')),
      ...Array.from({ length: 40 }, (_, i) =>
        quad(art(1), `${S}author`, `<https://people.example/p${pad(i)}>`),
      ),
      ...article(art(2), '2026-01-02'),
      quad(art(2), `${S}headline`, text('Gallery', 'en')),
      ...Array.from({ length: 100 }, (_, i) =>
        quad(art(2), `${S}headline`, text(`Title ${i}`, `x-v${pad(i)}`)),
      ),
      ...Array.from({ length: 40 }, (_, i) =>
        quad(art(2), `${S}image`, `<https://img.example/${pad(i)}.jpg>`),
      ),
      quad(art(2), `${S}author`, `<https://people.example/ada>`),
      quad('https://people.example/ada', `${S}name`, text('Ada', 'en')),
      ...article(art(3), '2026-01-01'),
      quad(art(3), `${S}headline`, text('Neighbor', 'en')),
      quad(art(3), `${S}image`, `<https://img.example/n.jpg>`),
    ]);
    const [authors, gallery, neighbor] = (
      await e.step({ languages: ['de-CH', 'en'] })
    ).items;
    // An untagged title after forty authors.
    expect(authors!.title?.value).toBe('Plain title');
    expect(authors!.date?.term.value).toBe('2026-01-03');
    expect(authors!.authors).toHaveLength(MAX_LINKS);
    expect(authors!.truncated).toBe(true);
    // A title in the second language beside a hundred others and a gallery.
    expect(gallery!.title?.value).toBe('Gallery');
    // Fields keep their order: the author before the pictures, which are cut.
    expect(gallery!.authors[0]!.name?.value).toBe('Ada');
    expect(gallery!.image?.url).toBe('https://img.example/000.jpg');
    expect(gallery!.truncated).toBe(true);
    expect(neighbor).toMatchObject({
      title: { value: 'Neighbor' },
      image: { url: 'https://img.example/n.jpg' },
      truncated: false,
    });
  });
});

describe('details from a Pod that ignores the order or the limit', () => {
  it('sorts and cuts each item again', () => {
    const literal = (value: string, language?: string) => ({
      type: 'literal' as const,
      value,
      ...(language ? { language } : {}),
    });
    const row = (
      field: number,
      rank: number,
      value: string,
      language = '',
    ) => ({
      item: { type: 'iri' as const, value: art(1) },
      field: literal(String(field)),
      rank: literal(String(rank)),
      pref: literal('0'),
      value: literal(value, language),
      g: { type: 'iri' as const, value: ctx('news') },
    });
    const rows = [
      ...Array.from({ length: MAX_DETAIL_ROWS + 5 }, (_, i) =>
        row(7, 0, `https://img.example/${String(i).padStart(2, '0')}.jpg`),
      ),
      row(1, 3, 'Other', 'fr'),
      row(1, 0, 'Wanted', 'en'),
      // Not an item of the page.
      {
        ...row(1, 0, 'Stranger', 'en'),
        item: { type: 'iri' as const, value: art(9) },
      },
    ];
    const [item] = detailsOf({ variables: [], rows }, [
      { key: '2026-01-01', iri: art(1) },
    ]);
    expect(item!.title?.value).toBe('Wanted');
    expect(item!.image?.url).toBe('https://img.example/00.jpg');
    expect(item!.truncated).toBe(true);
  });
});

describe('readFeed on a memory Pod', () => {
  const thirty = Array.from({ length: 30 }, (_, i) =>
    article(art(i), `2026-01-${String(1 + i).padStart(2, '0')}`),
  ).flat();

  it('reads one page and then its details in batches, one after another', async () => {
    const e = engine(
      Array.from({ length: 45 }, (_, i) =>
        article(art(i), `2026-01-01T00:00:${String(i).padStart(2, '0')}Z`),
      ).flat(),
    );
    const step = await e.step({ count: 45 });
    expect(step.items).toHaveLength(45);
    expect(step.next).toBeUndefined();
    expect(e.sent.map((q) => (isDetails(q) ? 'details' : 'page'))).toEqual([
      'page',
      'details',
      'details',
      'details',
    ]);
    expect(e.sent.filter(isDetails).map((q) => itemsOf(q).size)).toEqual([
      20, 20, 5,
    ]);
  });

  it('ends the step without items when the details read fails', async () => {
    const e = engine(thirty);
    e.hooks.answer = (query) =>
      isDetails(query) ? new Response(null, { status: 403 }) : undefined;
    const signal = new AbortController().signal;
    const request = { languages: [], count: PAGE_SIZE };
    expect(await readFeed(e.pod, request, signal)).toEqual({
      kind: 'refused',
      status: 403,
    });
    // A transient failure throws, so that a loader may repeat the step.
    e.hooks.answer = (query) =>
      isDetails(query) ? new Response(null, { status: 503 }) : undefined;
    const error = await readFeed(e.pod, request, signal).catch((e) => e);
    expect(isTransientFailure(error)).toBe(true);
  });

  it.each([
    ['changed grants', (pod: MemoryPod) => pod.changeGrants()],
    ['lost read access', (pod: MemoryPod) => pod.setReadable(false)],
    ['a retired handle', (pod: MemoryPod) => pod.retire()],
  ])(
    'discards the step after %s between the page and the details read',
    async (_, change) => {
      const e = engine(thirty);
      e.hooks.answer = (query, pod) => {
        if (isDetails(query)) change(pod);
        return undefined;
      };
      const result = await readFeed(
        e.pod,
        { languages: [], count: PAGE_SIZE },
        new AbortController().signal,
      );
      expect(result).toEqual({ kind: 'invalidated' });
    },
  );

  it('discards a step whose reads each answered under another revision', async () => {
    const e = engine(thirty);
    // The grants change after the page read answered and before the details
    // read starts: each read alone is valid under its own revision.
    const pod = {
      getSnapshot: () => e.pod.getSnapshot(),
      sparql: {
        ...e.pod.sparql,
        async select(query: string, options?: { signal?: AbortSignal }) {
          const result = await e.pod.sparql.select(query, options);
          if (!isDetails(query)) e.pod.changeGrants();
          return result;
        },
      },
    };
    const result = await readFeed(
      pod,
      { languages: [], count: PAGE_SIZE },
      new AbortController().signal,
    );
    expect(result).toEqual({ kind: 'invalidated' });
    expect(e.sent.filter(isDetails)).toHaveLength(0);
  });

  it('pages while items are inserted, re-dated and deleted, and a refresh reads them from the top', async () => {
    const e = engine(thirty);
    const first = await e.step();
    expect(first.items[0]!.iri).toBe(art(29));
    expect(first.next).toEqual({ key: '2026-01-11', iri: art(10) });
    e.store.update(`
      DELETE DATA { GRAPH <${ctx('news')}> {
        <${art(29)}> <${S}datePublished> "2026-01-30"^^<${XSD}date> .
        <${art(25)}> <${RDF_TYPE}> <${S}Article> .
        <${art(5)}> <${S}datePublished> "2026-01-06"^^<${XSD}date> .
      } };
      INSERT DATA { GRAPH <${ctx('news')}> {
        <${art(29)}> <${S}datePublished> "2026-01-05T12:00:00Z"^^<${XSD}dateTime> .
        <${art(5)}> <${S}datePublished> "2026-02-01"^^<${XSD}date> .
      } }`);
    e.add([
      ...article(art('newest'), '2026-03-01'),
      ...article(art('older'), '2026-01-08T12:00:00Z'),
    ]);
    const feed = appendStep(first.items, await e.step({ after: first.next }));
    // A newer item waits for a refresh; an older one shows in its place.
    expect(iris(feed.items)).not.toContain(art('newest'));
    expect(iris(feed.items)).toContain(art('older'));
    // Re-dated past the cursor: it comes again and keeps its first position.
    expect(iris(feed.items).filter((iri) => iri === art(29))).toHaveLength(1);
    expect(feed.items[0]!.iri).toBe(art(29));
    // Re-dated before the cursor: skipped until a refresh.
    expect(iris(feed.items)).not.toContain(art(5));
    // Deleted after it was shown: it stays until a refresh.
    expect(iris(feed.items)).toContain(art(25));
    expect(feed.items).toHaveLength(30);

    const refreshed = await e.step({ count: feed.items.length });
    expect(refreshed.items.slice(0, 2).map((item) => item.iri)).toEqual([
      art('newest'),
      art(5),
    ]);
    expect(iris(refreshed.items)).not.toContain(art(25));
    expect(refreshed.items.findIndex((item) => item.iri === art(29))).toBe(
      refreshed.items.findIndex((item) => item.key === '2026-01-05T12:00:00Z'),
    );
    expect([...refreshed.items].sort(compareItems)).toEqual(refreshed.items);
  });

  it('pages through 5,000 articles to the end: each once, in order, every read bounded', async () => {
    const quads: string[] = [];
    for (let i = 0; i < 5000; i++) {
      // Ties: ten articles share each minute.
      const minute = Math.floor(i / 10);
      const day = String(1 + Math.floor(minute / 1440)).padStart(2, '0');
      const hh = String(Math.floor((minute % 1440) / 60)).padStart(2, '0');
      const mm = String(minute % 60).padStart(2, '0');
      quads.push(...article(art(i), `2026-01-${day}T${hh}:${mm}:00Z`));
      quads.push(quad(art(i), `${S}headline`, text(`Article ${i}`, 'en')));
      if (i % 7 === 0)
        quads.push(
          ...article(art(i), `2026-01-${day}T${hh}:${mm}:00Z`, 'copy'),
        );
    }
    const e = engine(quads);
    const items = await toTheEnd(e);
    expect(items).toHaveLength(5000);
    expect(new Set(iris(items)).size).toBe(5000);
    expect([...items].sort(compareItems)).toEqual(items);
    expect(
      items.every(
        (item) => item.title?.value === `Article ${Number(item.iri.slice(-4))}`,
      ),
    ).toBe(true);
    const pages = e.sent.filter((q) => !isDetails(q));
    expect(pages).toHaveLength(250);
    expect(pages.every((q) => q.endsWith(`LIMIT ${PAGE_SIZE + 1}`))).toBe(true);
    expect(
      e.sent.filter(isDetails).every((q) => itemsOf(q).size <= DETAILS_BATCH),
    ).toBe(true);

    // A read from the top to the deepest depth: one page read and ten batches.
    e.sent.length = 0;
    const deep = await e.step({ count: MAX_DEPTH });
    expect(deep.items).toEqual(items.slice(0, MAX_DEPTH));
    expect(e.sent).toHaveLength(1 + MAX_DEPTH / DETAILS_BATCH);
  }, 120_000);
});
