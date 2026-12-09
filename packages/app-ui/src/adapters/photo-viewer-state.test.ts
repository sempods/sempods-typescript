import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  GAP,
  PhotoViewerState,
  STRIP_LATEST_MS,
  STRIP_MS,
  type ViewerHost,
} from './photo-viewer-state.js';

const big = { width: 2400, height: 1600 };
const three = ['photo-0', 'photo-1', 'photo-2'];

/** The app's photos, by address; its requests go to `requests`. */
const host = (
  srcs: readonly string[],
  requests: (number | null)[] = [],
  reduced = false,
): ViewerHost => ({
  src: (at) => srcs[at],
  count: srcs.length,
  request: (at) => requests.push(at),
  requestClose: () => requests.push(null),
  reducedMotion: () => reduced,
});

// Three 2400 × 1600 photos on a 1200 × 600 stage: each fits at 0.375,
// 900 × 600 at (150, 0).
function viewer({ index = 0, reduced = false, sizes = [big, big, big] } = {}) {
  const requests: (number | null)[] = [];
  const state = new PhotoViewerState(index, host(three, requests, reduced));
  state.resize({ width: 1200, height: 600 });
  sizes.forEach((size, at) => state.loaded(`photo-${at}`, size));
  /** A render of the app's: its index and its photos, by address. */
  const app = (index: number, srcs: readonly string[] = three) =>
    state.sync(index, host(srcs, requests, reduced));
  return { state, requests, app };
}

const fit = { scale: 0.375, x: 150, y: 0 };
let time = 0;
const at = (ms = 16) => (time += ms);

beforeEach(() => {
  vi.useFakeTimers();
  time = 1000;
});
afterEach(() => vi.useRealTimers());

/** A press without movement. */
function tap(state: PhotoViewerState, type: string, x: number, y: number) {
  state.pointerDown(1, { x, y }, at());
  state.pointerEnd(1, type, { x, y }, at(), false);
}

/** One pointer from `from`, moved in `steps` to `to`, then lifted. */
function drag(
  state: PhotoViewerState,
  from: { x: number; y: number },
  to: { x: number; y: number },
  { steps = 10, ms = 16, lift = true } = {},
) {
  state.pointerDown(1, from, at());
  for (let i = 1; i <= steps; i++)
    state.pointerMove(
      1,
      {
        x: from.x + ((to.x - from.x) * i) / steps,
        y: from.y + ((to.y - from.y) * i) / steps,
      },
      at(ms),
    );
  if (lift) state.pointerEnd(1, 'touch', to, at(ms), false);
}

it('shows the whole photo once its size and the stage are known', () => {
  const { state } = viewer();
  expect(state.view()).toEqual(fit);
  expect(new PhotoViewerState(0, host(['photo'])).view()).toBeNull();
});

it('shows a photo by its latest load, also one that failed before', () => {
  const { state } = viewer({ sizes: [] });
  state.loaded('photo-0', 'failed');
  expect(state.view()).toBeNull();
  // Moved away and back: the image loads again, and now it comes.
  state.loaded('photo-0', big);
  expect(state.view()).toEqual(fit);
  // The same size again, from the image's other report, changes nothing.
  const snapshot = state.getSnapshot();
  state.loaded('photo-0', { ...big });
  expect(state.getSnapshot()).toBe(snapshot);
  state.loaded('photo-0', 'failed');
  expect(state.view()).toBeNull();
  // Another size: a zoom for the old one shows the new one whole.
  state.loaded('photo-0', big);
  state.key('+');
  state.loaded('photo-0', { width: 1200, height: 800 });
  expect(state.view()).toEqual({ scale: 0.75, x: 150, y: 0 });
});

describe('a mouse', () => {
  it('toggles zoom with a click on the photo, at the click', () => {
    const { state } = viewer();
    tap(state, 'mouse', 300, 300);
    // The photo pixel under the click, (400, 800), stays there at 1:1.
    expect(state.view()).toEqual({ scale: 1, x: -100, y: -500 });
    expect(state.getSnapshot().ease).toBe('zoom');
    tap(state, 'mouse', 300, 300);
    expect(state.view()).toEqual(fit);
  });

  it('closes the viewer with a click beside the photo', () => {
    const { state, requests } = viewer();
    tap(state, 'mouse', 100, 300);
    expect(requests).toEqual([null]);
  });

  it('neither zooms nor closes while the photo loads, and closes once it failed', () => {
    const { state, requests } = viewer({ sizes: [] });
    tap(state, 'mouse', 600, 300);
    expect(requests).toEqual([]);
    state.loaded('photo-0', 'failed');
    tap(state, 'mouse', 600, 300);
    expect(requests).toEqual([null]);
  });

  it('zooms with the wheel around the pointer', () => {
    const { state } = viewer();
    state.wheel(-500, 0, false, { x: 300, y: 300 });
    const view = state.view()!;
    expect(view.scale).toBeCloseTo(0.375 * Math.exp(1));
    expect((300 - view.x) / view.scale).toBeCloseTo(400);
    expect((300 - view.y) / view.scale).toBeCloseTo(800);
    expect(state.getSnapshot().ease).toBeNull();
  });
});

describe('touch', () => {
  it('toggles zoom with a double-tap and ignores a single one', () => {
    const { state, requests } = viewer();
    tap(state, 'touch', 300, 300);
    expect(state.view()).toEqual(fit);
    tap(state, 'touch', 305, 305);
    expect(state.view()!.scale).toBe(1);
    time += 1000;
    tap(state, 'touch', 600, 300);
    expect(state.view()!.scale).toBe(1);
    expect(requests).toEqual([]);
  });

  it('pinches around the fingers and pans with them', () => {
    const { state } = viewer();
    state.pointerDown(1, { x: 500, y: 300 }, at());
    state.pointerDown(2, { x: 700, y: 300 }, at());
    // Twice the distance, the middle 50 px to the right.
    state.pointerMove(1, { x: 450, y: 300 }, at());
    state.pointerMove(2, { x: 850, y: 300 }, at());
    const view = state.view()!;
    expect(view.scale).toBeCloseTo(0.75);
    // The photo pixel first under the middle, (1200, 800), follows it.
    expect((650 - view.x) / view.scale).toBeCloseTo(1200);
    // A finger lifted: the other one pans on, and lifting it is no tap.
    state.pointerEnd(2, 'touch', { x: 850, y: 300 }, at(), false);
    state.pointerMove(1, { x: 350, y: 300 }, at());
    expect(state.view()!.x).toBeCloseTo(view.x - 100);
    state.pointerEnd(1, 'touch', { x: 350, y: 300 }, at(), false);
    expect(state.view()!.scale).toBeCloseTo(0.75);
  });

  it('pinches on with the two fingers left when a third one lifts', () => {
    const { state, requests } = viewer({ index: 1 });
    state.pointerDown(1, { x: 500, y: 300 }, at());
    state.pointerDown(2, { x: 900, y: 300 }, at());
    state.pointerDown(3, { x: 700, y: 500 }, at());
    state.pointerEnd(3, 'touch', { x: 700, y: 500 }, at(), false);
    // Twice the distance: a pinch, not a drag of 400 px.
    state.pointerMove(2, { x: 1300, y: 300 }, at());
    expect(state.view()!.scale).toBeCloseTo(0.75);
    expect(state.getSnapshot().offset).toBe(0);
    state.pointerEnd(2, 'touch', { x: 1300, y: 300 }, at(), false);
    state.pointerEnd(1, 'touch', { x: 500, y: 300 }, at(), false);
    expect(requests).toEqual([]);
  });

  it('keeps the edges after a pinch zooms out and pans at once', () => {
    const { state } = viewer();
    tap(state, 'mouse', 150, 0);
    drag(state, { x: 600, y: 300 }, { x: 600, y: -200 });
    expect(state.view()).toEqual({ scale: 1, x: 0, y: -500 });
    state.pointerDown(1, { x: 500, y: 300 }, at());
    state.pointerDown(2, { x: 700, y: 300 }, at());
    // Three quarters of the distance, the middle 100 px to the left.
    state.pointerMove(1, { x: 425, y: 300 }, at());
    state.pointerMove(2, { x: 575, y: 300 }, at());
    // Photo pixel (600, 800) would come to (50, -300): the left edge stays.
    expect(state.view()).toEqual({ scale: 0.75, x: 0, y: -300 });
  });

  it('keeps a drag that sets out upwards on the zoomed photo', () => {
    const { state, requests } = viewer();
    tap(state, 'mouse', 600, 300);
    drag(state, { x: 900, y: 300 }, { x: 300, y: 300 });
    expect(state.view()).toEqual({ scale: 1, x: -1200, y: -500 });
    // At its right edge, 450 px up and 300 px to the left: more than a
    // fifth of the stage to the side, which a sideways drag would swipe.
    drag(state, { x: 600, y: 500 }, { x: 300, y: 50 });
    expect(state.view()).toEqual({ scale: 1, x: -1200, y: -950 });
    expect(state.getSnapshot()).toMatchObject({ index: 0, offset: 0 });
    expect(state.target()).toBe(0);
    expect(requests).toEqual([]);
  });

  it('pans a zoomed photo and hands the rest past its edge to the strip', () => {
    const { state } = viewer();
    state.wheel(-10000, 0, false, { x: 600, y: 300 });
    expect(state.view()!.scale).toBe(4);
    const x = state.view()!.x;
    drag(state, { x: 600, y: 300 }, { x: 500, y: 250 }, { lift: false });
    expect(state.view()!.x).toBe(x - 100);
    expect(state.getSnapshot().offset).toBe(0);
    state.pointerEnd(1, 'touch', { x: 500, y: 250 }, at(), false);
    // At the right edge, the move goes on to the next photo.
    drag(state, { x: 600, y: 300 }, { x: -9000, y: 300 }, { lift: false });
    expect(state.view()!.x).toBe(1200 - 2400 * 4);
    expect(state.getSnapshot().offset).toBeLessThan(0);
  });
});

describe('swipes', () => {
  it('move to the next photo past a fifth of the width', () => {
    const { state, requests, app } = viewer();
    drag(state, { x: 900, y: 300 }, { x: 600, y: 320 }, { ms: 50 });
    // The strip waits where the finger left it until the app answers.
    expect(requests).toEqual([1]);
    expect(state.getSnapshot()).toMatchObject({
      index: 0,
      offset: -300,
      ease: null,
    });
    app(1);
    expect(state.getSnapshot()).toMatchObject({
      index: 0,
      offset: -(1200 + GAP),
      ease: 'strip',
    });
    expect(state.target()).toBe(1);
    // The ease may run late: its end counts, or the timer at the latest.
    vi.advanceTimersByTime(STRIP_MS);
    expect(state.getSnapshot().index).toBe(0);
    vi.advanceTimersByTime(STRIP_LATEST_MS - STRIP_MS);
    expect(state.getSnapshot()).toMatchObject({
      index: 1,
      view: null,
      offset: 0,
      ease: null,
    });
    expect(requests).toEqual([1]);
  });

  it('spring back when the app does not answer in time', () => {
    const { state, requests, app } = viewer();
    drag(state, { x: 900, y: 300 }, { x: 600, y: 320 }, { ms: 50 });
    expect(requests).toEqual([1]);
    app(0);
    vi.advanceTimersByTime(STRIP_LATEST_MS);
    expect(state.getSnapshot()).toMatchObject({
      index: 0,
      offset: 0,
      ease: 'strip',
    });
  });

  it('move with a flick, and at once under reduced motion', () => {
    const { state, requests, app } = viewer({ index: 1, reduced: true });
    drag(state, { x: 300, y: 300 }, { x: 340, y: 300 }, { steps: 4, ms: 10 });
    expect(requests).toEqual([0]);
    app(0);
    expect(state.getSnapshot()).toMatchObject({ index: 0, offset: 0 });
  });

  it('spring back when short, and stop at the first photo', () => {
    const { state, requests } = viewer();
    drag(state, { x: 600, y: 300 }, { x: 500, y: 300 }, { ms: 50 });
    expect(state.getSnapshot()).toMatchObject({ offset: 0, ease: 'strip' });
    drag(state, { x: 300, y: 300 }, { x: 900, y: 300 }, { lift: false });
    expect(state.getSnapshot().offset).toBe(0);
    expect(requests).toEqual([]);
  });

  it('spring back from a short drag held still before the release', () => {
    const { state, requests } = viewer();
    state.pointerDown(1, { x: 600, y: 300 }, at(0));
    state.pointerMove(1, { x: 590, y: 300 }, at(10));
    state.pointerMove(1, { x: 580, y: 300 }, at(10));
    // 1 px/ms until the finger stops; it lifts two seconds later.
    state.pointerEnd(1, 'touch', { x: 580, y: 300 }, at(2000), false);
    expect(state.getSnapshot()).toMatchObject({
      index: 0,
      offset: 0,
      ease: 'strip',
    });
    vi.advanceTimersByTime(STRIP_LATEST_MS);
    expect(requests).toEqual([]);
  });

  it('finish at once when a new touch begins', () => {
    const { state, app } = viewer();
    app(1);
    expect(state.getSnapshot().index).toBe(0);
    state.pointerDown(1, { x: 10, y: 10 }, at());
    expect(state.getSnapshot()).toMatchObject({ index: 1, offset: 0 });
  });
});

describe('keys', () => {
  it('zoom in steps and back to fit', () => {
    const { state } = viewer();
    expect(state.key('+')).toBe(true);
    expect(state.view()!.scale).toBe(0.75);
    expect(state.key('=')).toBe(true);
    expect(state.view()!.scale).toBe(1.5);
    expect(state.key('-')).toBe(true);
    expect(state.view()!.scale).toBe(0.75);
    expect(state.key('0')).toBe(true);
    expect(state.view()).toEqual(fit);
  });

  it('pan a zoomed photo with the arrows', () => {
    const { state, requests } = viewer({ index: 1 });
    state.key('+');
    const { x, y } = state.view()!;
    state.key('ArrowRight');
    state.key('ArrowDown');
    expect(state.view()).toMatchObject({ x: x - 80, y: y - 80 });
    expect(requests).toEqual([]);
  });

  it('move between photos at fit', () => {
    const { state, requests, app } = viewer({ index: 1, reduced: true });
    expect(state.key('ArrowLeft')).toBe(true);
    app(0);
    expect(state.key('ArrowLeft')).toBe(true);
    expect(state.getSnapshot().index).toBe(0);
    expect(state.key('ArrowUp')).toBe(false);
    expect(state.key('a')).toBe(false);
    expect(requests).toEqual([0]);
  });
});

describe('the app’s index', () => {
  it('moves only when the app answers, asking on from its last request', () => {
    const { state, requests, app } = viewer({ reduced: true });
    state.go(1);
    state.go(1);
    expect(requests).toEqual([1, 2]);
    expect(state.getSnapshot().index).toBe(0);
    // The answer to the first request, rendered twice.
    app(1);
    app(1);
    expect(state.getSnapshot().index).toBe(1);
    app(2);
    expect(state.getSnapshot().index).toBe(2);
  });

  it('stays with the app when it declines a move or skips one', () => {
    const { state, requests, app } = viewer({ reduced: true });
    state.go(1);
    state.go(-1);
    expect(requests).toEqual([1, 0]);
    // A transition commits only the app's last index, the one it had.
    app(0);
    vi.advanceTimersByTime(STRIP_LATEST_MS);
    expect(state.getSnapshot().index).toBe(0);
    // A later move of the app's own shows, not taken for an old answer.
    app(1);
    expect(state.getSnapshot().index).toBe(1);
  });

  it('moves the viewer when the app changes it', () => {
    const { state, app } = viewer();
    state.key('+');
    app(2);
    expect(state.getSnapshot()).toMatchObject({ index: 2, view: null });
  });

  it('goes on from a move still easing when the app moves again', () => {
    const { state, app } = viewer();
    app(1);
    app(2);
    expect(state.getSnapshot()).toMatchObject({
      index: 1,
      offset: -(1200 + GAP),
      ease: 'strip',
    });
    vi.advanceTimersByTime(STRIP_LATEST_MS);
    expect(state.getSnapshot().index).toBe(2);
  });

  it('ends a pinch and a first tap once the strip arrives at its photo', () => {
    const { state, app } = viewer();
    state.pointerDown(1, { x: 500, y: 300 }, at());
    state.pointerDown(2, { x: 700, y: 300 }, at());
    state.pointerMove(2, { x: 900, y: 300 }, at());
    expect(state.view()!.scale).toBeCloseTo(0.75);
    app(1);
    state.finishStrip();
    // The fingers still down no longer move the photo that arrived.
    state.pointerMove(2, { x: 901, y: 300 }, at());
    expect(state.view()).toEqual(fit);
    state.pointerEnd(1, 'touch', { x: 500, y: 300 }, at(), false);
    state.pointerEnd(2, 'touch', { x: 901, y: 300 }, at(), false);
    // A tap on the photo before, and one on the next: no double-tap.
    tap(state, 'touch', 300, 300);
    app(2);
    state.finishStrip();
    tap(state, 'touch', 305, 305);
    expect(state.view()).toEqual(fit);
  });

  it('eases back when the app returns before the strip arrives', () => {
    const { state, app } = viewer();
    app(1);
    app(0);
    expect(state.getSnapshot()).toMatchObject({
      index: 0,
      offset: 0,
      ease: 'strip',
    });
    vi.advanceTimersByTime(STRIP_LATEST_MS);
    expect(state.getSnapshot().index).toBe(0);
  });
});

it('zooms the photo the strip arrives at by its own size', () => {
  // The next photo, 100 × 100, fits at 1: 100 × 100 at (550, 250).
  const small = { width: 100, height: 100 };
  const { state, app } = viewer({ sizes: [big, small, big] });
  app(1);
  state.wheel(-100, 0, false, { x: 600, y: 300 });
  expect(state.getSnapshot().index).toBe(1);
  const view = state.view()!;
  expect(view.scale).toBeCloseTo(Math.exp(0.2));
  expect((600 - view.x) / view.scale).toBeCloseTo(50);
  expect((300 - view.y) / view.scale).toBeCloseTo(50);
  app(0);
  state.key('+');
  expect(state.getSnapshot().index).toBe(0);
  expect(state.view()!.scale).toBe(0.75);
});

describe('the app’s photos changing', () => {
  // The viewer on the middle one of three photos, at the app's index 1.
  const changes = [
    ['the same photos', three, 1],
    ['the next one gone', ['photo-0', 'photo-1'], 1],
    ['the shown one replaced', ['photo-0', 'new', 'photo-2'], 1],
    ['one put before it', ['new', ...three], 2],
    ['the shown one gone', ['photo-0', 'photo-2'], 1],
  ] as const;
  // What is under way, the app's index after each change where it is not
  // the middle photo's, and what the viewer shows then, by address; `*`
  // keeps the zoom.
  type Start = (state: PhotoViewerState, app: (index: number) => void) => void;
  const cases: [string, Start, readonly number[] | null, string[]][] = [
    [
      'nothing',
      () => {},
      null,
      ['photo-1', 'photo-1', 'new', 'photo-1', 'photo-2'],
    ],
    [
      'a zoom',
      (state) => state.key('+'),
      null,
      ['photo-1*', 'photo-1*', 'new', 'photo-1*', 'photo-2'],
    ],
    [
      // The app moved on to the third photo, and keeps it where it stays.
      'the strip’s ease to the next photo',
      (_, app) => app(2),
      [2, 1, 2, 3, 1],
      ['photo-2', 'photo-1', 'photo-2', 'photo-2', 'photo-2'],
    ],
    [
      'a request the app has not answered',
      (state) => state.go(1),
      null,
      ['photo-1', 'photo-1', 'new', 'photo-1', 'photo-2'],
    ],
    [
      'a pinch',
      (state) => {
        state.pointerDown(1, { x: 500, y: 300 }, at());
        state.pointerDown(2, { x: 700, y: 300 }, at());
        state.pointerMove(2, { x: 800, y: 300 }, at());
      },
      null,
      ['photo-1*', 'photo-1*', 'new', 'photo-1*', 'photo-2'],
    ],
  ];
  for (const [label, start, indexes, shows] of cases)
    it(`keeps ${label} with its photo`, () => {
      changes.forEach(([change, srcs, middle], column) => {
        const cell = `${label}, ${change}`;
        const index = indexes?.[column] ?? middle;
        const { state, requests, app } = viewer({ index: 1 });
        state.loaded('new', big);
        start(state, (at) => app(at));
        const asked = requests.length;
        app(index, srcs);
        vi.advanceTimersByTime(STRIP_LATEST_MS);
        // A finger still down moves on: a pinch belongs to its photo.
        state.pointerMove(2, { x: 900, y: 300 }, at());
        const shown = state.getSnapshot();
        expect(`${srcs[shown.index]}${shown.view ? '*' : ''}`, cell).toBe(
          shows[column],
        );
        expect(shown.offset, cell).toBe(0);
        // The viewer shows the app's photo, and asks for no other.
        expect(shown.index, cell).toBe(index);
        expect(requests.slice(asked), cell).toEqual([]);
      });
    });

  it('takes the app’s index after a change, also its answer to an older move', () => {
    const { state, requests, app } = viewer({ index: 1, reduced: true });
    state.loaded('new', big);
    state.go(1);
    expect(requests).toEqual([2]);
    app(1, ['photo-0', 'photo-1']);
    expect(state.getSnapshot().index).toBe(1);
    app(2, ['photo-0', 'photo-1', 'new']);
    expect(state.getSnapshot().index).toBe(2);
    expect(state.size()).toEqual(big);
  });
});

it('ends a move under way when the stage changes size', () => {
  const { state, app } = viewer();
  app(1);
  state.resize({ width: 600, height: 600 });
  expect(state.getSnapshot()).toMatchObject({ index: 1, offset: 0 });
});

it('keeps a zoomed photo at the centre when the stage changes size', () => {
  const { state } = viewer();
  state.key('+');
  state.resize({ width: 600, height: 600 });
  const view = state.view()!;
  expect(view.scale).toBe(0.75);
  expect((300 - view.x) / view.scale).toBeCloseTo(1200);
});

it('leaves a pinch with fingers to Pointer Events in Safari', () => {
  const { state } = viewer();
  state.gestureStart();
  state.gestureChange(2, { x: 600, y: 300 });
  expect(state.view()!.scale).toBe(0.75);
  state.pointerDown(1, { x: 500, y: 300 }, at());
  state.gestureChange(4, { x: 600, y: 300 });
  expect(state.view()!.scale).toBe(0.75);
});
