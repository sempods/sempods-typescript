// The PhotoViewer's state and gestures, free of React and the DOM: the
// component feeds it pointer, wheel and key input in stage coordinates and
// renders its snapshot.
import {
  fitView,
  isDoubleTap,
  isZoomed,
  onPhoto,
  panBy,
  placed,
  resizeView,
  swipeTarget,
  toggleZoom,
  wheelFactor,
  zoomAt,
  zoomStep,
  type PhotoView,
  type Point,
  type Size,
} from './photo-zoom.js';

/** Space between neighbouring photos in the strip. */
export const GAP = 24;
/** How far an arrow key moves a zoomed photo, as PhotoSwipe does. */
const KEY_PAN = 80;
/** The strip's ease to a neighbour. */
export const STRIP_MS = 250;
/**
 * When the strip's move counts at the latest: it counts at the end of its
 * ease, and this ends a move whose ease never ends, as in a hidden page. A
 * swipe the app has not answered by then springs back.
 */
export const STRIP_LATEST_MS = 2 * STRIP_MS;
/** A pointer that moves further than this is no tap. */
const TAP_SLOP = 6;

/** What the viewer shows. */
export interface ViewerSnapshot {
  readonly index: number;
  /** The shown photo's view; `null` is the whole photo. */
  readonly view: PhotoView | null;
  /** The strip's offset while a swipe moves it. */
  readonly offset: number;
  /** What eases into place: a zoom step, the strip, or nothing. */
  readonly ease: 'zoom' | 'strip' | null;
  readonly stage: Size;
  /** Each loaded photo's own size, by its address. */
  readonly sizes: ReadonlyMap<string, Size | 'failed'>;
}

/** What the viewer needs from its component; new on every render. */
export interface ViewerHost {
  /** The address of the photo at a position, if there is one. */
  src(index: number): string | undefined;
  readonly count: number;
  /** Asks the app to show another photo; it does by changing its index. */
  request(index: number): void;
  requestClose(): void;
  reducedMotion(): boolean;
}

type Sample = { readonly time: number; readonly x: number };

type Gesture =
  | {
      readonly kind: 'drag';
      readonly start: Point;
      last: Point;
      moved: boolean;
      /** Whether it set out sideways, so it may move the strip. */
      sideways: boolean | null;
      samples: Sample[];
    }
  | {
      readonly kind: 'pinch';
      readonly distance: number;
      readonly middle: Point;
      readonly view: PhotoView;
    };

const dragFrom = (point: Point, time: number, moved: boolean): Gesture => ({
  kind: 'drag',
  start: point,
  last: point,
  moved,
  sideways: null,
  samples: [{ time, x: point.x }],
});

/** The last 100 ms of a drag up to `time`. */
const recent = (samples: readonly Sample[], time: number) =>
  samples.filter((sample) => time - sample.time < 100);

const middleOf = (a: Point, b: Point): Point => ({
  x: (a.x + b.x) / 2,
  y: (a.y + b.y) / 2,
});

const sameView = (a: PhotoView | null, b: PhotoView | null) =>
  a === b || (!!a && !!b && a.scale === b.scale && a.x === b.x && a.y === b.y);

/** A loaded photo's own size; one loading or failed has none. */
export function loadedSize(
  sizes: ViewerSnapshot['sizes'],
  src: string | undefined,
): Size | null {
  const size = sizes.get(src ?? '');
  return size && size !== 'failed' ? size : null;
}

export class PhotoViewerState {
  #host: ViewerHost;
  #snapshot: ViewerSnapshot;
  readonly #listeners = new Set<() => void>();
  /** The viewer's last request that the app has not answered yet. */
  #asked: {
    readonly timer: ReturnType<typeof setTimeout>;
    readonly target: number;
  } | null = null;
  /** The shown photo's address: its view and a gesture belong to it. */
  #shownSrc: string | undefined;
  /** The strip's ease to a neighbour: its position and its address. */
  #settle: {
    readonly timer: ReturnType<typeof setTimeout>;
    readonly target: number;
    readonly src: string | undefined;
  } | null = null;
  readonly #pointers = new Map<number, Point>();
  #gesture: Gesture | null = null;
  #lastTap: { readonly time: number; readonly point: Point } | null = null;
  #gestureScale = 1;

  constructor(index: number, host: ViewerHost) {
    this.#host = host;
    this.#shownSrc = host.src(index);
    this.#snapshot = {
      index,
      view: null,
      offset: 0,
      ease: null,
      stage: { width: 0, height: 0 },
      sizes: new Map(),
    };
  }

  readonly subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  readonly getSnapshot = () => this.#snapshot;

  /**
   * Changes the snapshot; one that shows the same renders nothing. Another
   * photo, by its address, ends a gesture and a first tap: they belonged to
   * the photo shown before, however the viewer left it.
   */
  #set(next: Partial<ViewerSnapshot>) {
    if (next.index !== undefined) {
      const src = this.#host.src(next.index);
      if (src !== this.#shownSrc) {
        this.#gesture = null;
        this.#lastTap = null;
      }
      this.#shownSrc = src;
    }
    const was = this.#snapshot;
    const now = { ...was, ...next };
    if (
      now.index === was.index &&
      now.offset === was.offset &&
      now.ease === was.ease &&
      now.stage === was.stage &&
      now.sizes === was.sizes &&
      sameView(now.view, was.view)
    )
      return;
    this.#snapshot = now;
    for (const listener of this.#listeners) listener();
  }

  /**
   * Brings the viewer in line with the app's photos (the host) and `index`,
   * on every render: the viewer shows the app's photo, or eases there. What
   * is under way belongs to a photo by its address: the view and a gesture
   * to the shown one, the strip's ease to the neighbour it moves to.
   */
  sync(index: number, host: ViewerHost) {
    this.#host = host;
    if (host.src(this.#snapshot.index) !== this.#shownSrc) {
      // The app's photos changed under the shown one: the viewer shows what
      // the app's index names now. A request still unanswered named an old
      // position.
      this.#forget();
      return this.#show(index, host.src(index) === this.#shownSrc);
    }
    const settle = this.#settle;
    if (settle && host.src(settle.target) !== settle.src) {
      // The neighbour the strip eases to moved or is gone.
      this.#cancelStrip();
      this.#springBack();
    }
    if (index !== this.target()) this.#move(index);
  }

  /**
   * The app's index names another photo: an answer to the viewer's request
   * or a move of the app's own. The strip eases to a neighbour, back to the
   * shown photo it had not left yet, and otherwise the photo shows at once.
   */
  #move(index: number) {
    this.#forget();
    if (this.#settle && index === this.#snapshot.index) {
      this.#cancelStrip();
      return this.#springBack();
    }
    this.finishStrip();
    if (
      Math.abs(index - this.#snapshot.index) === 1 &&
      !this.#host.reducedMotion()
    ) {
      const direction = index - this.#snapshot.index;
      this.#set({
        offset: -direction * (this.#snapshot.stage.width + GAP),
        ease: 'strip',
      });
      this.#settle = {
        timer: setTimeout(() => this.finishStrip(), STRIP_LATEST_MS),
        target: index,
        src: this.#host.src(index),
      };
      return;
    }
    this.#show(index, false);
  }

  /**
   * Shows the app's photo at `index` at once. The view stays only with the
   * same photo, as a gesture does.
   */
  #show(index: number, same: boolean) {
    this.#cancelStrip();
    this.#set({
      index,
      view: same ? this.#snapshot.view : null,
      offset: 0,
      ease: null,
    });
  }

  /** The shown photo's own size, once it has loaded. */
  size(): Size | null {
    const { sizes, index } = this.#snapshot;
    return loadedSize(sizes, this.#host.src(index));
  }

  /** The shown photo's view, once its size and the stage's are known. */
  view(): PhotoView | null {
    const { stage, view } = this.#snapshot;
    return placed(this.size(), stage, view);
  }

  /** The photo the viewer shows once the strip's ease ends. */
  target(): number {
    return this.#settle?.target ?? this.#snapshot.index;
  }

  /**
   * The viewer leaves the page, or React hides it: a move under way ends at
   * the app's photo, so a viewer shown again shows it with the strip at
   * rest, and the fingers then down no longer count.
   */
  dispose() {
    this.finishStrip();
    this.#forget();
    this.#pointers.clear();
    this.#gesture = null;
    this.#set({ offset: 0, ease: null });
  }

  /**
   * The stage's size; a zoomed photo keeps its centre when it changes. A
   * move under way ends first: its ease ran for the old width.
   */
  resize(stage: Size) {
    const before = this.#snapshot.stage;
    if (stage.width === before.width && stage.height === before.height) return;
    this.finishStrip();
    const size = this.size();
    const view = this.#snapshot.view;
    this.#set({
      stage,
      view: size && view ? resizeView(view, size, before, stage) : view,
    });
  }

  /**
   * What a photo's latest load found: its own size, or that it failed. An
   * image mounted again, after a move away and back, loads it once more;
   * the shown photo then shows whole, as its view was for its old size.
   */
  loaded(src: string, size: Size | 'failed') {
    const was = this.#snapshot.sizes.get(src);
    if (
      was === size ||
      (was &&
        was !== 'failed' &&
        size !== 'failed' &&
        was.width === size.width &&
        was.height === size.height)
    )
      return;
    this.#set({
      sizes: new Map(this.#snapshot.sizes).set(src, size),
      ...(src === this.#shownSrc ? { view: null } : {}),
    });
  }

  #cancelStrip() {
    const settle = this.#settle;
    if (settle) clearTimeout(settle.timer);
    this.#settle = null;
    return settle;
  }

  /** Ends a running ease of the strip: at its end, or at once. */
  finishStrip() {
    const settle = this.#cancelStrip();
    if (settle)
      this.#set({ index: settle.target, view: null, offset: 0, ease: null });
  }

  /** Drops the last request: the app answered it, or it no longer counts. */
  #forget() {
    if (this.#asked) clearTimeout(this.#asked.timer);
    this.#asked = null;
  }

  /** The strip eases back to the shown photo. */
  #springBack() {
    if (this.#snapshot.offset !== 0) this.#set({ offset: 0, ease: 'strip' });
  }

  /**
   * Asks the app for the neighbour in `direction` of the photo the viewer
   * shows, eases to, or asked for last. The viewer moves once the app's
   * index does; a swipe's strip waits where the finger left it, and springs
   * back if the app has not answered in time.
   */
  go(direction: -1 | 1) {
    const target = (this.#asked?.target ?? this.target()) + direction;
    if (target < 0 || target >= this.#host.count) return;
    this.#forget();
    this.#asked = {
      timer: setTimeout(() => {
        this.#asked = null;
        if (!this.#settle && !this.#gesture) this.#springBack();
      }, STRIP_LATEST_MS),
      target,
    };
    this.#host.request(target);
  }

  #zoomTo(view: PhotoView, ease: boolean) {
    this.#set({ view, offset: 0, ease: ease ? 'zoom' : null });
  }

  /** One zoom step around the stage's centre. */
  step(direction: 1 | -1) {
    this.finishStrip();
    const size = this.size();
    const view = this.view();
    if (size && view)
      this.#zoomTo(zoomStep(view, direction, size, this.#snapshot.stage), true);
  }

  fit() {
    this.finishStrip();
    const size = this.size();
    if (size) this.#zoomTo(fitView(size, this.#snapshot.stage), true);
  }

  /** A key of the viewer's; whether it used it. */
  key(key: string): boolean {
    switch (key) {
      case '+':
      case '=':
        this.step(1);
        return true;
      case '-':
      case '_':
        this.step(-1);
        return true;
      case '0':
        this.fit();
        return true;
      case 'ArrowLeft':
      case 'ArrowRight':
      case 'ArrowUp':
      case 'ArrowDown': {
        this.finishStrip();
        const size = this.size();
        const view = this.view();
        const stage = this.#snapshot.stage;
        if (size && view && isZoomed(view, size, stage)) {
          const along = (minus: string, plus: string) =>
            key === minus ? KEY_PAN : key === plus ? -KEY_PAN : 0;
          const delta = {
            x: along('ArrowLeft', 'ArrowRight'),
            y: along('ArrowUp', 'ArrowDown'),
          };
          this.#zoomTo(panBy(view, delta, size, stage).view, true);
          return true;
        }
        if (key === 'ArrowLeft') this.go(-1);
        else if (key === 'ArrowRight') this.go(1);
        else return false;
        return true;
      }
      default:
        return false;
    }
  }

  /** Zooms the photo the strip arrives at, with that photo's geometry. */
  #zoomAround(scale: (view: PhotoView) => number, point: Point) {
    this.finishStrip();
    const size = this.size();
    const view = this.view();
    if (!size || !view) return;
    this.#zoomTo(
      zoomAt(view, scale(view), point, size, this.#snapshot.stage),
      false,
    );
  }

  /** A wheel turn, or a trackpad pinch as Ctrl+wheel, around the pointer. */
  wheel(deltaY: number, deltaMode: number, pinch: boolean, point: Point) {
    const factor = wheelFactor(
      deltaY,
      deltaMode,
      pinch,
      this.#snapshot.stage.height,
    );
    this.#zoomAround((view) => view.scale * factor, point);
  }

  /**
   * Safari's gesture events: a trackpad pinch. A pinch with fingers sends
   * them too, beside Pointer Events, which handle it.
   */
  gestureStart() {
    this.finishStrip();
    this.#gestureScale = this.view()?.scale ?? 1;
  }

  gestureChange(scale: number, point: Point) {
    if (this.#pointers.size > 0) return;
    this.#zoomAround(() => this.#gestureScale * scale, point);
  }

  pointerDown(id: number, point: Point, time: number) {
    this.finishStrip();
    this.#pointers.set(id, point);
    if (this.#pointers.size === 1) {
      this.#gesture = dragFrom(point, time, false);
    } else if (this.#pointers.size === 2) {
      this.#gesture = this.#pinchFrom();
      this.#springBack();
    }
  }

  /** A pinch of the first two fingers down, from where they are now. */
  #pinchFrom(): Gesture | null {
    const [a, b] = [...this.#pointers.values()] as [Point, Point];
    const view = this.view();
    return (
      view && {
        kind: 'pinch',
        distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
        middle: middleOf(a, b),
        view,
      }
    );
  }

  pointerMove(id: number, point: Point, time: number) {
    if (!this.#pointers.has(id)) return;
    this.#pointers.set(id, point);
    const gesture = this.#gesture;
    if (!gesture) return;
    if (gesture.kind === 'pinch') return this.#pinch(gesture);
    let delta = { x: point.x - gesture.last.x, y: point.y - gesture.last.y };
    if (!gesture.moved) {
      const from = gesture.start;
      if (Math.hypot(point.x - from.x, point.y - from.y) <= TAP_SLOP) return;
      gesture.moved = true;
      delta = { x: point.x - from.x, y: point.y - from.y };
    }
    gesture.sideways ??= Math.abs(delta.x) >= Math.abs(delta.y);
    gesture.last = point;
    gesture.samples = [...recent(gesture.samples, time), { time, x: point.x }];
    this.#drag(delta, gesture.sideways);
  }

  #pinch(gesture: Extract<Gesture, { kind: 'pinch' }>) {
    const size = this.size();
    if (!size) return;
    const [a, b] = [...this.#pointers.values()] as [Point, Point];
    // One move from the pinch's start: the photo pixel first under the
    // fingers' middle follows it, and the edges are kept only after that.
    const view = zoomAt(
      gesture.view,
      (gesture.view.scale * Math.hypot(a.x - b.x, a.y - b.y)) /
        gesture.distance,
      gesture.middle,
      size,
      this.#snapshot.stage,
      middleOf(a, b),
    );
    this.#zoomTo(view, false);
  }

  /**
   * A drag: a strip offset first unwinds, then a zoomed photo pans, and the
   * horizontal rest moves the strip towards a neighbour that exists. A drag
   * that set out up or down moves only the photo: its drift to the side
   * never reaches the strip.
   */
  #drag(delta: Point, sideways: boolean) {
    const { index, view: kept, stage } = this.#snapshot;
    const size = this.size();
    let view = this.view();
    let offset = this.#snapshot.offset;
    let dx = delta.x;
    if (offset !== 0) {
      const next = offset + dx;
      if (Math.sign(next) === Math.sign(offset)) {
        offset = next;
        dx = 0;
      } else {
        offset = 0;
        dx = next;
      }
    }
    if (size && view && isZoomed(view, size, stage)) {
      const panned = panBy(view, { x: dx, y: delta.y }, size, stage);
      view = panned.view;
      dx = panned.rest;
    } else view = kept;
    if (sideways) offset += dx;
    if (offset > 0 && index === 0) offset = 0;
    if (offset < 0 && index === this.#host.count - 1) offset = 0;
    this.#set({ view, offset, ease: null });
  }

  pointerEnd(
    id: number,
    type: string,
    point: Point,
    time: number,
    cancelled: boolean,
  ) {
    if (!this.#pointers.delete(id)) return;
    const gesture = this.#gesture;
    if (!gesture || gesture.kind === 'pinch') {
      // Two fingers that stay pinch on from where they are; one that stays
      // pans on, and is never a tap.
      const [rest] = [...this.#pointers.values()];
      this.#gesture =
        this.#pointers.size >= 2
          ? this.#pinchFrom()
          : rest
            ? dragFrom(rest, time, true)
            : null;
      return;
    }
    if (this.#pointers.size > 0) return;
    this.#gesture = null;
    if (cancelled) return this.#springBack();
    // An unmoved drag has had this one pointer alone.
    if (!gesture.moved) return this.#tap(type, point, time);
    const offset = this.#snapshot.offset;
    if (offset === 0) return;
    // A finger held still before it lifts is no flick.
    const samples = recent([...gesture.samples, { time, x: point.x }], time);
    const first = samples[0]!;
    const last = samples[samples.length - 1]!;
    const velocity =
      last.time > first.time
        ? (last.x - first.x) / (last.time - first.time)
        : 0;
    const index = this.#snapshot.index;
    const target = swipeTarget(
      offset,
      velocity,
      this.#snapshot.stage.width,
      index > 0,
      index < this.#host.count - 1,
    );
    if (target !== 0) this.go(target);
    else this.#springBack();
  }

  /**
   * A mouse click on the photo toggles zoom and beside it closes; while the
   * photo loads, it is neither. A touch or a pen toggles zoom with a
   * double-tap.
   */
  #tap(type: string, point: Point, time: number) {
    const size = this.size();
    const view = this.view();
    const { stage, sizes, index } = this.#snapshot;
    if (type === 'mouse') {
      if (size && view && onPhoto(view, size, point))
        this.#zoomTo(toggleZoom(view, point, size, stage), true);
      else if (sizes.has(this.#host.src(index) ?? ''))
        this.#host.requestClose();
      return;
    }
    if (isDoubleTap(this.#lastTap, time, point)) {
      this.#lastTap = null;
      if (size && view)
        this.#zoomTo(toggleZoom(view, point, size, stage), true);
    } else this.#lastTap = { time, point };
  }
}
