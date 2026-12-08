// The PhotoViewer's geometry, free of the DOM: where a photo lies in the
// viewer's stage at a zoom level, and how a gesture moves it.

/** A width and a height in CSS pixels. */
export interface Size {
  readonly width: number;
  readonly height: number;
}

/** A point in the stage, in CSS pixels from its top-left corner. */
export interface Point {
  readonly x: number;
  readonly y: number;
}

/**
 * How a photo lies in the stage: `scale` screen pixels per photo pixel, and
 * the photo's top-left corner at (`x`, `y`).
 */
export interface PhotoView {
  readonly scale: number;
  readonly x: number;
  readonly y: number;
}

/** A photo's zoom levels in a stage, as screen pixels per photo pixel. */
export interface ZoomLevels {
  /** The whole photo, never enlarged beyond its own pixels. */
  readonly fit: number;
  /**
   * Where a click or a double-tap zooms to: the photo's own pixels, or twice
   * fit where that is more.
   */
  readonly step: number;
  /** Four screen pixels per photo pixel. */
  readonly max: number;
}

const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value));

const known = (size: Size) => size.width > 0 && size.height > 0;

export function zoomLevels(photo: Size, stage: Size): ZoomLevels {
  const fit =
    known(photo) && known(stage)
      ? Math.min(1, stage.width / photo.width, stage.height / photo.height)
      : 1;
  return { fit, step: Math.max(1, 2 * fit), max: 4 };
}

/** Centred where the photo is shorter than the stage, else edge beyond edge. */
function axis(at: number, length: number, room: number) {
  return length <= room ? (room - length) / 2 : clamp(at, room - length, 0);
}

/**
 * The view within the photo's zoom levels, with the photo centred along a
 * side where it is smaller than the stage and its edges never inside the
 * stage's along a side where it is larger.
 */
export function clampView(
  view: PhotoView,
  photo: Size,
  stage: Size,
): PhotoView {
  const levels = zoomLevels(photo, stage);
  const scale = clamp(view.scale, levels.fit, levels.max);
  return {
    scale,
    x: axis(view.x, photo.width * scale, stage.width),
    y: axis(view.y, photo.height * scale, stage.height),
  };
}

/** The whole photo, centred. */
export function fitView(photo: Size, stage: Size): PhotoView {
  return clampView({ scale: 0, x: 0, y: 0 }, photo, stage);
}

/**
 * Where a photo lies: at `view`, else whole; nowhere before its size and the
 * stage's are known.
 */
export function placed(
  photo: Size | null,
  stage: Size,
  view: PhotoView | null = null,
): PhotoView | null {
  return photo && known(stage) ? (view ?? fitView(photo, stage)) : null;
}

/** Whether the photo is larger than its fit level. */
export function isZoomed(view: PhotoView, photo: Size, stage: Size): boolean {
  return view.scale > zoomLevels(photo, stage).fit * 1.001;
}

/** Whether the photo is at its largest level. */
export function isMaxZoom(view: PhotoView, photo: Size, stage: Size): boolean {
  return view.scale >= zoomLevels(photo, stage).max * 0.999;
}

/**
 * Zooms to `scale` around `point`: the photo pixel under the point stays
 * there, or moves to `to`, unless the photo's edges would come inside the
 * stage's.
 */
export function zoomAt(
  view: PhotoView,
  scale: number,
  point: Point,
  photo: Size,
  stage: Size,
  to: Point = point,
): PhotoView {
  const levels = zoomLevels(photo, stage);
  const next = clamp(scale, levels.fit, levels.max);
  const u = (point.x - view.x) / view.scale;
  const v = (point.y - view.y) / view.scale;
  return clampView(
    { scale: next, x: to.x - u * next, y: to.y - v * next },
    photo,
    stage,
  );
}

/** The stage's centre. */
const centre = (stage: Size): Point => ({
  x: stage.width / 2,
  y: stage.height / 2,
});

/**
 * One zoom step, around the stage's centre: twice or half the scale. A step
 * out that would end close to fit ends at fit.
 */
export function zoomStep(
  view: PhotoView,
  direction: 1 | -1,
  photo: Size,
  stage: Size,
): PhotoView {
  const { fit } = zoomLevels(photo, stage);
  const scale = direction > 0 ? view.scale * 2 : view.scale / 2;
  return zoomAt(
    view,
    direction < 0 && scale < fit * 1.25 ? fit : scale,
    centre(stage),
    photo,
    stage,
  );
}

/**
 * A click or a double-tap: from fit to the step level around the point,
 * otherwise back to fit.
 */
export function toggleZoom(
  view: PhotoView,
  point: Point,
  photo: Size,
  stage: Size,
): PhotoView {
  return isZoomed(view, photo, stage)
    ? fitView(photo, stage)
    : zoomAt(view, zoomLevels(photo, stage).step, point, photo, stage);
}

/**
 * Moves the photo by `delta`. `rest` is the horizontal part of the move that
 * the photo's edges stopped, which a swipe to the next photo takes over.
 */
export function panBy(
  view: PhotoView,
  delta: Point,
  photo: Size,
  stage: Size,
): { readonly view: PhotoView; readonly rest: number } {
  const moved = { scale: view.scale, x: view.x + delta.x, y: view.y + delta.y };
  const next = clampView(moved, photo, stage);
  return { view: next, rest: moved.x - next.x };
}

/**
 * The view after the stage changed size: fit stays fit; a zoomed photo
 * keeps its scale and the photo pixel at the stage's centre.
 */
export function resizeView(
  view: PhotoView,
  photo: Size,
  from: Size,
  to: Size,
): PhotoView {
  if (!known(from) || !isZoomed(view, photo, from)) return fitView(photo, to);
  const before = centre(from);
  const after = centre(to);
  return clampView(
    {
      scale: view.scale,
      x: view.x + after.x - before.x,
      y: view.y + after.y - before.y,
    },
    photo,
    to,
  );
}

/** The factor a wheel turn zooms by; a trackpad pinch comes as Ctrl+wheel. */
export function wheelFactor(
  deltaY: number,
  deltaMode: number,
  pinch: boolean,
  page: number,
): number {
  // Lines (Firefox's mouse wheel) and pages in pixels.
  const pixels =
    deltaMode === 1 ? deltaY * 16 : deltaMode === 2 ? deltaY * page : deltaY;
  return Math.exp(-pixels * (pinch ? 0.01 : 0.002));
}

/**
 * Where a horizontal drag of the photo strip ends: -1 the previous photo, 1
 * the next one, 0 the shown one. A fifth of the stage's width, or a flick of
 * at least 0.4 px/ms after 10 px, moves on.
 */
export function swipeTarget(
  offset: number,
  velocity: number,
  width: number,
  hasPrevious: boolean,
  hasNext: boolean,
): -1 | 0 | 1 {
  if (hasNext && (offset < -width / 5 || (offset < -10 && velocity < -0.4)))
    return 1;
  if (hasPrevious && (offset > width / 5 || (offset > 10 && velocity > 0.4)))
    return -1;
  return 0;
}

/** Two taps within 300 ms and 30 px of each other. */
export function isDoubleTap(
  previous: { readonly time: number; readonly point: Point } | null,
  time: number,
  point: Point,
): boolean {
  return (
    previous !== null &&
    time - previous.time <= 300 &&
    Math.hypot(point.x - previous.point.x, point.y - previous.point.y) <= 30
  );
}

/** Whether a stage point is on the photo. */
export function onPhoto(view: PhotoView, photo: Size, point: Point): boolean {
  return (
    point.x >= view.x &&
    point.x <= view.x + photo.width * view.scale &&
    point.y >= view.y &&
    point.y <= view.y + photo.height * view.scale
  );
}
