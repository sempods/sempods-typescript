import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import type { LoadState } from '@sempods/app-sdk';
import { isTransientFailure } from '@sempods/client-sdk';
import { LoadNotice, useLoad } from '@sempods/app-sdk/react';

/**
 * Whether a refresh on return may read again: ready data, or a failure that
 * may pass when asked again (`isTransientFailure`). Never a refusal, which
 * waits for the person's retry or a grant change; never a cancelled,
 * unavailable or running load (a running read answers already).
 */
export function refreshable(state: LoadState<unknown>) {
  return (
    state.kind === 'ready' ||
    (state.kind === 'failed' && isTransientFailure(state.error))
  );
}

/**
 * Calls `refresh` when the person comes back to the page: the tab becomes
 * visible again, or the browser restores the page from its back/forward
 * cache. With `interval` (ms) it also calls it periodically, but only while
 * the page is visible: a hidden tab sends nothing. The latest `refresh` is
 * called, so an inline callback that reads the current states neither
 * registers again nor restarts the interval; unmount removes everything.
 */
export function useOnReturn(
  refresh: () => void,
  { interval }: { readonly interval?: number } = {},
) {
  const latest = useRef(refresh);
  useLayoutEffect(() => {
    latest.current = refresh;
  });
  useEffect(() => {
    const call = () => latest.current();
    let timer: ReturnType<typeof setInterval> | undefined;
    const stop = () => {
      clearInterval(timer);
      timer = undefined;
    };
    const start = () => {
      stop();
      if (interval !== undefined && interval > 0)
        timer = setInterval(call, interval);
    };
    const onVisibility = () => {
      if (document.visibilityState !== 'visible') return stop();
      call();
      start();
    };
    // A page restored from the back/forward cache is a return too, whether
    // or not the browser also reports a visibility change.
    const onPageShow = (event: PageTransitionEvent) => {
      if (!event.persisted || document.visibilityState !== 'visible') return;
      call();
      start();
    };
    if (document.visibilityState === 'visible') start();
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pageshow', onPageShow);
    return () => {
      stop();
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pageshow', onPageShow);
    };
  }, [interval]);
}

/**
 * Revalidates a `useLoad` or `usePodLoad` result on return, through the
 * loader's own `reload`: with `retain: true` the data stays on screen while
 * it reads, and a failed refresh keeps it as `previous` beside its notice;
 * with `retry` a transient failure is repeated first. Returns that overlap
 * (a restore can report both events) read once: a refresh is skipped while
 * one of the same target runs. A refusal is never asked again.
 */
export function useForegroundRefresh(
  load: {
    readonly state: LoadState<unknown>;
    reload(): Promise<unknown>;
  },
  options: { readonly interval?: number } = {},
) {
  const state = useRef(load.state);
  useLayoutEffect(() => {
    state.current = load.state;
  });
  // The reload whose refresh still runs; another target's may start.
  const running = useRef<(() => Promise<unknown>) | null>(null);
  const { reload } = load;
  const refresh = useCallback(() => {
    if (running.current === reload || !refreshable(state.current)) return;
    running.current = reload;
    void reload().finally(() => {
      if (running.current === reload) running.current = null;
    });
  }, [reload]);
  useOnReturn(refresh, options);
}

type Story = { readonly title: string };

/**
 * A feed that stays open for hours: it reads again when the person comes
 * back to it, and every five minutes while it is visible. Pass the app's own
 * Context read. Comparing records, scheduling and announcing a new story stay
 * in the app.
 */
export function Feed({
  readFeed,
}: {
  readonly readFeed: Parameters<typeof useLoad<readonly Story[]>>[0];
}) {
  const feed = useLoad(readFeed, { retain: true, retry: { transient: 1 } });
  useForegroundRefresh(feed, { interval: 5 * 60_000 });
  return (
    <section aria-label="Feed">
      <LoadNotice {...feed} />
      <ul>
        {feed.data?.map((story) => (
          <li key={story.title}>{story.title}</li>
        ))}
      </ul>
    </section>
  );
}
