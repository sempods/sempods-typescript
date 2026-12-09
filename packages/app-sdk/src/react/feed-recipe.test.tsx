// @vitest-environment jsdom
/**
 * The feed recipe (#283) in React: one `usePodLoad` for the whole feed over a
 * memory Pod whose answers come from the Oxigraph engine. Load more, focus
 * and announcements, failed and repeated second reads, grant and access
 * changes between the two reads, refresh and a changed request. Fixture
 * evidence only: no real Pod answers.
 */
import { createRequire } from 'node:module';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createMemoryPod, type MemoryPod } from '../testing/index.js';
import {
  FeedList,
  useFeed,
  type Feed,
  type FeedOptions,
} from '../../../../examples/todo/recipes/feed-view.js';
import { PAGE_SIZE } from '../../../../examples/todo/recipes/feed.js';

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
const NEWS = `${POD}/_system/contexts/news`;
const S = 'https://schema.org/';
const RDF_TYPE = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type';
const XSD = 'http://www.w3.org/2001/XMLSchema#';
const art = (n: number | string) =>
  `https://news.example/a/${typeof n === 'number' ? String(n).padStart(4, '0') : n}`;

/** An article with an English and a German title, one minute apart. */
function article(n: number | string, minute: number, title = `Story ${n}`) {
  const s = `<${art(n)}>`;
  const g = `<${NEWS}>`;
  const time = `2026-01-01T${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}:00Z`;
  return [
    `${s} <${RDF_TYPE}> <${S}Article> ${g} .`,
    `${s} <${S}datePublished> "${time}"^^<${XSD}dateTime> ${g} .`,
    `${s} <${S}articleBody> "Body" ${g} .`,
    `${s} <${S}headline> "${title}"@en ${g} .`,
    `${s} <${S}headline> "Artikel ${n}"@de ${g} .`,
  ].join('\n');
}

const isDetails = (query: string) => query.includes('SELECT DISTINCT ?item');
type Sent = { readonly kind: 'page' | 'details'; readonly query: string };

let visibility: DocumentVisibilityState = 'visible';
beforeEach(() => {
  visibility = 'visible';
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => visibility,
  });
});
afterEach(() => cleanup());

/** 45 articles, newest first: `Story 44` … `Story 0`. */
function setup(initial: Partial<FeedOptions> = {}) {
  const store = new Store();
  store.load(Array.from({ length: 45 }, (_, i) => article(i, i)).join('\n'), {
    format: 'application/n-quads',
  });
  const sent: Sent[] = [];
  const signals: AbortSignal[] = [];
  const hooks: {
    /** An answer of its own, or a promise: the store answers once it settles. */
    answer?: (
      sent: Sent,
    ) => Response | Promise<Response | undefined> | undefined;
  } = {};
  const pod: MemoryPod = createMemoryPod({
    podUrl: POD,
    query: ({ query, accept, signal }) => {
      const entry: Sent = {
        kind: isDetails(query) ? 'details' : 'page',
        query,
      };
      sent.push(entry);
      signals.push(signal);
      const fromStore = () =>
        store.query(query, {
          results_format: accept,
          use_default_graph_as_union: true,
        }) as string;
      const own = hooks.answer?.(entry);
      return own instanceof Promise
        ? own.then((answer) => answer ?? fromStore())
        : (own ?? fromStore());
    },
  });
  let feed: Feed | undefined;
  function View({
    handle = pod,
    ...options
  }: Partial<FeedOptions> & { readonly handle?: MemoryPod | null }) {
    feed = useFeed(handle, { languages: ['en'], ...options });
    return <FeedList feed={feed} />;
  }
  const view = render(<View {...initial} />);
  return {
    store,
    pod,
    sent,
    signals,
    hooks,
    rerender: (
      options: Partial<FeedOptions> & { readonly handle?: MemoryPod | null },
    ) => view.rerender(<View {...options} />),
    unmount: () => view.unmount(),
    feed: () => feed!,
  };
}
type Setup = ReturnType<typeof setup>;

const titles = () =>
  screen.queryAllByRole('heading', { level: 3 }).map((h) => h.textContent);
/** The list's own status region, not a `LoadNotice` inside it. */
const status = () =>
  screen
    .getByRole('region', { name: 'Articles' })
    .querySelector(':scope > ul ~ p[role="status"]')!.textContent;
const shown = (count: number) =>
  waitFor(() => expect(titles()).toHaveLength(count));
/** What was sent since `from`, as kinds; a page read with its cursor and limit. */
const since = (t: Setup, from: number) =>
  t.sent
    .slice(from)
    .map(({ kind, query }) =>
      kind === 'details'
        ? 'details'
        : `page${query.includes('(?item)) > ') ? ' after' : ''} ${/LIMIT (\d+)$/.exec(query)![1]}`,
    );
async function loadMore() {
  const button = screen.getByRole('button', { name: 'Load more' });
  button.focus();
  fireEvent.click(button);
}

it('appends the next page, moves focus to its first item and announces it', async () => {
  const t = setup();
  await shown(PAGE_SIZE);
  expect(titles()[0]).toBe('Story 44');
  expect(since(t, 0)).toEqual(['page 21', 'details']);

  await loadMore();
  expect(status()).toBe('Loading more articles…');
  // The shown items stay while the next page loads.
  expect(titles()).toHaveLength(PAGE_SIZE);
  await shown(40);
  expect(status()).toBe('20 more articles.');
  expect(document.activeElement?.textContent).toBe('Story 24');
  expect(since(t, 2)).toEqual(['page after 21', 'details']);

  await loadMore();
  await shown(45);
  expect(status()).toBe('5 more articles. No more articles.');
  expect(document.activeElement?.textContent).toBe('Story 4');
  expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();
});

it('keeps focus where the reader moved it while the page loads', async () => {
  const t = setup();
  await shown(PAGE_SIZE);
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  t.hooks.answer = ({ kind }) => {
    if (kind !== 'details') return undefined;
    delete t.hooks.answer;
    return held.then(() => undefined);
  };
  await loadMore();
  await waitFor(() => expect(t.sent.at(-1)?.kind).toBe('details'));
  const first = screen.getAllByRole('heading', { level: 3 })[0]!;
  first.focus();
  release();
  await shown(40);
  expect(document.activeElement).toBe(first);
  expect(status()).toBe('20 more articles.');
});

it('starts at the depth the app passes, such as where the reader left', async () => {
  const t = setup({ depth: 40 });
  await shown(40);
  expect(since(t, 0)).toEqual(['page 41', 'details', 'details']);
});

it('keeps the shown pages when the details read fails, and retries both reads of that step only', async () => {
  const t = setup();
  await shown(PAGE_SIZE);
  t.hooks.answer = ({ kind }) =>
    kind === 'details' ? new Response(null, { status: 403 }) : undefined;
  await loadMore();
  await waitFor(() =>
    expect(status()).toBe('More articles could not be loaded.'),
  );
  // No item of the failed page shows without its details.
  expect(titles()).toHaveLength(PAGE_SIZE);
  // A refusal is not asked again on return.
  const before = t.sent.length;
  act(() => {
    visibility = 'hidden';
    document.dispatchEvent(new Event('visibilitychange'));
    visibility = 'visible';
    document.dispatchEvent(new Event('visibilitychange'));
  });
  expect(t.sent).toHaveLength(before);

  delete t.hooks.answer;
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  await shown(40);
  expect(since(t, before)).toEqual(['page after 21', 'details']);
  expect(titles()[PAGE_SIZE]).toBe('Story 24');
});

it('repeats a transient details failure once, continuing the same page', async () => {
  const t = setup();
  await shown(PAGE_SIZE);
  let failures = 1;
  t.hooks.answer = ({ kind }) =>
    kind === 'details' && failures-- > 0
      ? new Response(null, { status: 503 })
      : undefined;
  const before = t.sent.length;
  await loadMore();
  await waitFor(() => expect(titles()).toHaveLength(40), { timeout: 4000 });
  expect(since(t, before)).toEqual([
    'page after 21',
    'details',
    'page after 21',
    'details',
  ]);
});

it('reads from the top under the new grants when they change between the page and the details read', async () => {
  const t = setup();
  await shown(PAGE_SIZE);
  t.hooks.answer = ({ kind }) => {
    if (kind !== 'details') return undefined;
    delete t.hooks.answer;
    // What the new grants show differs from what the old ones showed.
    t.store.update(`DELETE { GRAPH ?g { ?s <${S}headline> ?t } }
      INSERT { GRAPH ?g { ?s <${S}headline> ?new } }
      WHERE { GRAPH ?g { ?s <${S}headline> ?t } FILTER(LANG(?t) = "en")
        BIND(STRLANG(CONCAT("New ", STR(?t)), "en") AS ?new) }`);
    t.pod.changeGrants();
    return undefined;
  };
  const before = t.sent.length;
  await loadMore();
  await waitFor(() => expect(titles()).toHaveLength(40));
  // Every item shown was read under the new grants, the first page too.
  expect(titles().every((title) => title?.startsWith('New Story'))).toBe(true);
  expect(since(t, before)).toEqual([
    'page after 21',
    'details',
    'page 41',
    'details',
    'details',
  ]);
});

it('withdraws every page when read access is lost between the reads, and reads from the top when it returns', async () => {
  const t = setup();
  await shown(PAGE_SIZE);
  await loadMore();
  await shown(40);
  t.hooks.answer = ({ kind }) => {
    if (kind === 'details') {
      delete t.hooks.answer;
      t.pod.setReadable(false);
    }
    return undefined;
  };
  await loadMore();
  await waitFor(() => expect(titles()).toHaveLength(0));
  expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();
  const before = t.sent.length;
  act(() => t.pod.setReadable(true));
  // The depth the reader asked for, from the top: nothing was kept.
  await shown(45);
  expect(since(t, before)).toEqual([
    'page 61',
    'details',
    'details',
    'details',
  ]);
});

it('never continues a next page whose read did not start, such as after lost access', async () => {
  const t = setup();
  await shown(PAGE_SIZE);
  const feed = t.feed();
  act(() => {
    t.pod.setReadable(false);
    // Called before the list renders the withdrawal.
    feed.more();
  });
  expect(titles()).toHaveLength(0);
  const before = t.sent.length;
  act(() => t.pod.setReadable(true));
  await shown(40);
  expect(since(t, before)).toEqual(['page 41', 'details', 'details']);
});

it('never continues pages read under other grants', async () => {
  const t = setup();
  await shown(PAGE_SIZE);
  const feed = t.feed();
  const before = t.sent.length;
  act(() => {
    t.pod.changeGrants();
    // Called with the pages of the old grants, before the list renders.
    feed.more();
  });
  await shown(40);
  expect(since(t, before)).toEqual(['page 41', 'details', 'details']);
});

it('announces no next page while the loader reads from the top by itself', async () => {
  const t = setup();
  await shown(PAGE_SIZE);
  await loadMore();
  await shown(40);
  act(() => t.pod.changeGrants());
  expect(titles()).toHaveLength(0);
  expect(status()).toBe('');
  await shown(40);
});

it('withdraws the items on cancel; a retry reads from the top to the depth', async () => {
  const t = setup();
  await shown(PAGE_SIZE);
  await loadMore();
  await shown(40);
  act(() => t.feed().cancel());
  expect(titles()).toHaveLength(0);
  const before = t.sent.length;
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  await shown(40);
  expect(since(t, before)).toEqual(['page 41', 'details', 'details']);
});

it('shows nothing more from a retired handle', async () => {
  const t = setup();
  await shown(PAGE_SIZE);
  t.hooks.answer = ({ kind }) => {
    if (kind === 'details') t.pod.retire();
    return undefined;
  };
  await loadMore();
  await waitFor(() => expect(titles()).toHaveLength(0));
  const before = t.sent.length;
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  await waitFor(() => expect(t.feed().state.kind).toBe('unavailable'));
  expect(t.sent).toHaveLength(before);
});

it('refreshes on return from the top to the depth shown, keeping the list meanwhile', async () => {
  const t = setup();
  await shown(PAGE_SIZE);
  await loadMore();
  await shown(40);
  t.store.load(article('new', 600, 'Breaking'), {
    format: 'application/n-quads',
  });
  const before = t.sent.length;
  act(() => {
    visibility = 'hidden';
    document.dispatchEvent(new Event('visibilitychange'));
    visibility = 'visible';
    document.dispatchEvent(new Event('visibilitychange'));
  });
  expect(titles()).toHaveLength(40);
  await waitFor(() => expect(titles()[0]).toBe('Breaking'));
  expect(titles()).toHaveLength(40);
  expect(since(t, before)).toEqual(['page 41', 'details', 'details']);
});

it('reads a changed request from the top at the depth the reader had', async () => {
  const t = setup();
  await shown(PAGE_SIZE);
  await loadMore();
  await shown(40);
  const before = t.sent.length;
  t.rerender({ languages: ['de'] });
  await waitFor(() => expect(titles()[0]).toBe('Artikel 44'));
  expect(titles()).toHaveLength(40);
  expect(since(t, before)).toEqual(['page 41', 'details', 'details']);
});

it.each([
  ['a readable one', true],
  ['an unreadable one', false],
  ['none', undefined],
] as const)(
  'starts another handle at the first page, also back after %s in between',
  async (_, readable) => {
    const t = setup();
    await shown(PAGE_SIZE);
    await loadMore();
    await shown(40);
    const before = t.sent.length;
    const other = createMemoryPod({
      podUrl: POD,
      query: ({ query, accept }) => {
        t.sent.push({ kind: isDetails(query) ? 'details' : 'page', query });
        return t.store.query(query, {
          results_format: accept,
          use_default_graph_as_union: true,
        }) as string;
      },
    });
    if (readable === false) other.setReadable(false);
    t.rerender({ handle: readable === undefined ? null : other });
    if (readable) {
      await shown(PAGE_SIZE);
      expect(since(t, before)).toEqual(['page 21', 'details']);
    } else {
      await shown(0);
      expect(since(t, before)).toEqual([]);
    }
    // Back on the first handle without paging in between: the first page.
    const back = t.sent.length;
    t.rerender({ handle: t.pod });
    await waitFor(() => expect(since(t, back)).toEqual(['page 21', 'details']));
    await shown(PAGE_SIZE);
  },
);

it('announces a feed without articles', async () => {
  setup({ before: '2025-01-01' });
  await waitFor(() => expect(status()).toBe('No articles.'));
  expect(titles()).toEqual([]);
  expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();
});

it('aborts a running read on unmount, so a late answer shows nowhere', async () => {
  const t = setup();
  await shown(PAGE_SIZE);
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  t.hooks.answer = ({ kind }) =>
    kind === 'details'
      ? held.then(() => new Response(null, { status: 403 }))
      : undefined;
  await loadMore();
  await waitFor(() => expect(t.sent.at(-1)?.kind).toBe('details'));
  t.unmount();
  expect(t.signals.at(-1)!.aborted).toBe(true);
  release();
  await held;
});
