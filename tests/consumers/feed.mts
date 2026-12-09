import assert from 'node:assert/strict';
import { createMemoryPod } from '@sempods/app-sdk/testing';
// The React-free feed recipe, copied from the installed package.
import { PAGE_SIZE, appendStep, readFeed, type FeedRequest } from './feed.js';

const pod = 'https://pod.example/memory';
const news = `${pod}/_system/contexts/news`;
const people = `${pod}/_system/contexts/people`;
const article = (n: number) => `https://news.example/a/${n}`;
const uri = (value: string) => ({ type: 'uri', value });
const literal = (value: string, lang?: string) =>
  lang
    ? { type: 'literal', value, 'xml:lang': lang }
    : { type: 'literal', value };
const json = (vars: string[], bindings: unknown[]) =>
  JSON.stringify({ head: { vars }, results: { bindings } });
const key = (n: number) =>
  `2026-01-01T00:00:${String(59 - n).padStart(2, '0')}Z`;

// 25 articles. A page read answers 21 rows for a page of 20; a details read
// answers a title in two languages and an author named in another Context.
const sent: string[] = [];
const memory = createMemoryPod({
  podUrl: pod,
  query: ({ query }) => {
    sent.push(query);
    if (!query.includes('SELECT DISTINCT ?item')) {
      const after = /> ENCODE_FOR_URI\("([^"]+)"\)/.exec(query)?.[1];
      const from = after ? Number(after.split('/').at(-1)) + 1 : 0;
      const rows = Array.from({ length: 25 }, (_, n) => n)
        .slice(from, from + PAGE_SIZE + 1)
        .map((n) => ({ item: uri(article(n)), key: literal(key(n)) }));
      return json(['item', 'key'], rows);
    }
    // Each item is named twice: its title and its other values.
    const items = new Set(
      [...query.matchAll(/VALUES \?item \{<([^>]+)>\}/g)].map(
        (match) => match[1]!,
      ),
    );
    return json(
      ['item', 'field', 'rank', 'pref', 'node', 'value', 'g'],
      [...items].flatMap((item) => [
        {
          item: uri(item),
          field: literal('1'),
          rank: literal('0'),
          pref: literal('0'),
          value: literal(`Titel ${item}`, 'de'),
          g: uri(news),
        },
        {
          item: uri(item),
          field: literal('1'),
          rank: literal('2'),
          pref: literal('0'),
          value: literal(`Title ${item}`, 'en'),
          g: uri(news),
        },
        {
          item: uri(item),
          field: literal('2'),
          rank: literal('0'),
          pref: literal('0'),
          node: uri('https://people.example/ada'),
          g: uri(news),
        },
        {
          item: uri(item),
          field: literal('3'),
          rank: literal('0'),
          pref: literal('0'),
          node: uri('https://people.example/ada'),
          value: literal('Ada'),
          g: uri(people),
        },
      ]),
    );
  },
});

const request: FeedRequest = { languages: ['de'], count: PAGE_SIZE };
const signal = new AbortController().signal;
const first = await readFeed(memory, request, signal);
if (first.kind !== 'ok') throw new Error(first.kind);
assert.equal(first.body.items.length, PAGE_SIZE);
assert.deepEqual(first.body.next, { key: key(19), iri: article(19) });
const item = first.body.items[0]!;
assert.deepEqual(item.title, {
  value: `Titel ${article(0)}`,
  language: 'de',
  context: news,
});
assert.deepEqual(item.authors, [
  {
    iri: 'https://people.example/ada',
    context: news,
    name: { value: 'Ada', language: undefined, context: people },
  },
]);

const second = await readFeed(
  memory,
  { ...request, after: first.body.next },
  signal,
);
if (second.kind !== 'ok') throw new Error(second.kind);
const feed = appendStep(first.body.items, second.body);
assert.equal(feed.items.length, 25);
assert.equal(feed.next, undefined);
// Two steps: a page read and one details read each.
assert.equal(sent.length, 4);
console.log('feed recipe: 25 articles in two steps, each with its details');
