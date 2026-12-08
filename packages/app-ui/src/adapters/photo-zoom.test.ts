import { describe, expect, it } from 'vitest';
import {
  clampView,
  fitView,
  isDoubleTap,
  isMaxZoom,
  isZoomed,
  onPhoto,
  panBy,
  resizeView,
  swipeTarget,
  toggleZoom,
  wheelFactor,
  zoomAt,
  zoomLevels,
  zoomStep,
} from './photo-zoom.js';

// A 2400 × 1600 photo on a 1200 × 600 stage fits by its height at 0.375:
// 900 × 600, centred at (150, 0).
const photo = { width: 2400, height: 1600 };
const stage = { width: 1200, height: 600 };
const fit = { scale: 0.375, x: 150, y: 0 };

describe('zoom levels', () => {
  it('fits the whole photo and zooms to its own pixels or twice fit', () => {
    expect(zoomLevels(photo, stage)).toEqual({ fit: 0.375, step: 1, max: 4 });
    expect(zoomLevels(photo, { width: 4000, height: 3000 })).toEqual({
      fit: 1,
      step: 2,
      max: 4,
    });
    // Close to its own size, a click zooms to twice fit.
    expect(zoomLevels(photo, { width: 1800, height: 1500 }).step).toBe(1.5);
  });

  it('never enlarges a small photo to fit', () => {
    expect(fitView({ width: 300, height: 200 }, stage)).toEqual({
      scale: 1,
      x: 450,
      y: 200,
    });
  });

  it('waits for both sizes', () => {
    expect(zoomLevels({ width: 0, height: 0 }, stage).fit).toBe(1);
    expect(zoomLevels(photo, { width: 0, height: 0 }).fit).toBe(1);
  });
});

it('centres the whole photo', () => {
  expect(fitView(photo, stage)).toEqual(fit);
  expect(isZoomed(fit, photo, stage)).toBe(false);
});

describe('zooming around a point', () => {
  it('keeps the photo pixel under the point in place', () => {
    const point = { x: 400, y: 200 };
    const before = {
      u: (400 - fit.x) / fit.scale,
      v: (200 - fit.y) / fit.scale,
    };
    const view = zoomAt(fit, 1, point, photo, stage);
    expect(view.scale).toBe(1);
    expect((point.x - view.x) / view.scale).toBeCloseTo(before.u);
    expect((point.y - view.y) / view.scale).toBeCloseTo(before.v);
    expect(isZoomed(view, photo, stage)).toBe(true);
  });

  it('stays between fit and four screen pixels per photo pixel', () => {
    expect(zoomAt(fit, 0.1, { x: 0, y: 0 }, photo, stage)).toEqual(fit);
    const max = zoomAt(fit, 99, { x: 600, y: 300 }, photo, stage);
    expect(max.scale).toBe(4);
    expect(isMaxZoom(max, photo, stage)).toBe(true);
  });

  it('keeps the edges outside the stage near a corner', () => {
    const view = zoomAt(fit, 1, { x: 150, y: 0 }, photo, stage);
    expect(view).toEqual({ scale: 1, x: 0, y: 0 });
  });
});

describe('zoom steps', () => {
  it('doubles and halves around the centre, ending at fit', () => {
    const twice = zoomStep(fit, 1, photo, stage);
    expect(twice.scale).toBe(0.75);
    // The stage's centre shows the photo's centre.
    expect((600 - twice.x) / twice.scale).toBeCloseTo(1200);
    expect((300 - twice.y) / twice.scale).toBeCloseTo(800);
    expect(zoomStep(twice, -1, photo, stage)).toEqual(fit);
    // Just above fit, a step out ends at fit.
    expect(zoomStep({ ...fit, scale: 0.8 }, -1, photo, stage).scale).toBe(
      0.375,
    );
  });

  it('toggles between fit and the step level at the point', () => {
    const zoomed = toggleZoom(fit, { x: 300, y: 300 }, photo, stage);
    expect(zoomed.scale).toBe(1);
    expect(toggleZoom(zoomed, { x: 300, y: 300 }, photo, stage)).toEqual(fit);
  });
});

describe('panning', () => {
  const zoomed = { scale: 1, x: -600, y: -500 };

  it('moves the photo within its edges', () => {
    expect(panBy(zoomed, { x: 100, y: -100 }, photo, stage)).toEqual({
      view: { scale: 1, x: -500, y: -600 },
      rest: 0,
    });
  });

  it('hands the horizontal move past an edge on', () => {
    expect(panBy(zoomed, { x: 700, y: 0 }, photo, stage)).toEqual({
      view: { scale: 1, x: 0, y: -500 },
      rest: 100,
    });
    expect(panBy(zoomed, { x: -700, y: 9999 }, photo, stage)).toEqual({
      view: { scale: 1, x: -1200, y: 0 },
      rest: -100,
    });
  });

  it('keeps a photo at fit where it is', () => {
    expect(panBy(fit, { x: 50, y: 50 }, photo, stage)).toEqual({
      view: fit,
      rest: 50,
    });
  });

  it('keeps a side smaller than the stage centred', () => {
    const wide = { scale: 0.375, x: -999, y: 77 };
    expect(clampView(wide, photo, stage)).toEqual(fit);
  });
});

describe('a new stage size', () => {
  it('fits again at fit', () => {
    const phone = { width: 375, height: 812 };
    expect(resizeView(fit, photo, stage, phone)).toEqual(fitView(photo, phone));
  });

  it('keeps a zoomed photo at the centre', () => {
    const zoomed = { scale: 1, x: -600, y: -500 };
    const view = resizeView(zoomed, photo, stage, { width: 1000, height: 500 });
    expect(view.scale).toBe(1);
    // The photo pixel at the centre: (1200, 800) before and after.
    expect(500 - view.x).toBe(1200);
    expect(250 - view.y).toBe(800);
  });

  it('fits once the stage is first measured', () => {
    expect(
      resizeView(
        { scale: 1, x: 0, y: 0 },
        photo,
        { width: 0, height: 0 },
        stage,
      ),
    ).toEqual(fit);
  });
});

it('zooms in when the wheel turns towards the person', () => {
  expect(wheelFactor(-100, 0, false, 600)).toBeGreaterThan(1);
  expect(wheelFactor(100, 0, false, 600)).toBeLessThan(1);
  // Lines and pages count in pixels; a pinch zooms faster per pixel.
  expect(wheelFactor(3, 1, false, 600)).toBeCloseTo(
    wheelFactor(48, 0, false, 600),
  );
  expect(wheelFactor(1, 2, false, 600)).toBeCloseTo(
    wheelFactor(600, 0, false, 600),
  );
  expect(wheelFactor(-10, 0, true, 600)).toBeCloseTo(
    wheelFactor(-50, 0, false, 600),
  );
});

describe('swipes', () => {
  it('move on after a fifth of the width or a flick', () => {
    expect(swipeTarget(-250, 0, 1200, true, true)).toBe(1);
    expect(swipeTarget(250, 0, 1200, true, true)).toBe(-1);
    expect(swipeTarget(-200, 0, 1200, true, true)).toBe(0);
    expect(swipeTarget(-20, -0.5, 1200, true, true)).toBe(1);
    expect(swipeTarget(20, 0.5, 1200, true, true)).toBe(-1);
    expect(swipeTarget(-5, -2, 1200, true, true)).toBe(0);
  });

  it('stay at the first and the last photo', () => {
    expect(swipeTarget(-600, -1, 1200, true, false)).toBe(0);
    expect(swipeTarget(600, 1, 1200, false, true)).toBe(0);
  });
});

it('recognises a double-tap within 300 ms and 30 px', () => {
  const first = { time: 1000, point: { x: 100, y: 100 } };
  expect(isDoubleTap(null, 1100, { x: 100, y: 100 })).toBe(false);
  expect(isDoubleTap(first, 1300, { x: 120, y: 120 })).toBe(true);
  expect(isDoubleTap(first, 1301, { x: 100, y: 100 })).toBe(false);
  expect(isDoubleTap(first, 1100, { x: 140, y: 100 })).toBe(false);
});

it('tells a point on the photo from one beside it', () => {
  expect(onPhoto(fit, photo, { x: 160, y: 300 })).toBe(true);
  expect(onPhoto(fit, photo, { x: 140, y: 300 })).toBe(false);
  expect(onPhoto(fit, photo, { x: 1060, y: 300 })).toBe(false);
});
