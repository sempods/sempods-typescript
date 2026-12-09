import {
  memo,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  ImageOffIcon,
  LoaderCircleIcon,
  ScanIcon,
  XIcon,
  ZoomInIcon,
  ZoomOutIcon,
} from 'lucide-react';
import {
  Button as ButtonPrimitive,
  Dialog as DialogPrimitive,
  Modal as ModalPrimitive,
  ModalOverlay as ModalOverlayPrimitive,
  type ButtonProps as ButtonPrimitiveProps,
} from 'react-aria-components';
import { useSdkLocale } from '@sempods/app-sdk/react';
import { cn } from 'cn';
import {
  GAP,
  PhotoViewerState,
  STRIP_MS,
  loadedSize,
  type ViewerHost,
} from './photo-viewer-state.js';
import { isMaxZoom, isZoomed, placed, type Point } from './photo-zoom.js';
import { useAdapterTexts } from './texts.js';

/** A photo in the viewer. */
export interface ViewerPhoto {
  readonly src: string;
  /** The photo's text alternative; it names the photo in the viewer. */
  readonly alt: string;
}

export interface PhotoViewerProps {
  /** The photos the viewer moves between, in reading order. */
  readonly photos: readonly ViewerPhoto[];
  /** The shown photo's position in `photos`; `null` closes the viewer. */
  readonly index: number | null;
  /**
   * Asks to show another photo, or with `null` to close. The viewer moves at
   * once and follows `index` and `photos` when they change; keep the value
   * on the history entry (`nav.state`), so Back closes the viewer. It counts
   * on the app to take each move: one the app does not take, such as one a
   * leave policy refuses, leaves the viewer on the photo it moved to.
   */
  readonly onIndexChange: (index: number | null) => void;
  /** Controls in the toolbar before Close, such as the app's own actions. */
  readonly actions?: ReactNode;
  /** The dialog's name; defaults to the kit's "Photo". */
  readonly 'aria-label'?: string;
}

/**
 * A full-screen photo viewer with zoom and a gallery, on the kit's modal
 * (React Aria): the page behind is inert, Escape closes and the focus
 * returns to the control that opened it. Touch pinches and pans, a
 * double-tap toggles zoom and a swipe moves to the neighbouring photo; the
 * wheel zooms around the pointer, a click on the photo toggles zoom and a
 * click beside it closes; `+`, `-` and `0` zoom, the arrow keys pan a zoomed
 * photo and otherwise move between photos. Zoom steps and the strip ease
 * only without reduced motion.
 */
export function PhotoViewer({
  photos,
  index,
  onIndexChange,
  actions,
  'aria-label': label,
}: PhotoViewerProps) {
  const t = useAdapterTexts();
  const shown =
    index === null || !Number.isFinite(index) || photos.length === 0
      ? null
      : Math.min(Math.max(0, Math.trunc(index)), photos.length - 1);
  // One close request per opening: Escape held down, or Escape and then
  // Close, must not ask the router to go back twice while the first move
  // is under way. A request the app declines frees the next after a second.
  const closing = useRef<number | null>(null);
  useEffect(() => {
    closing.current = null;
  }, [index]);
  const requestClose = () => {
    const now = performance.now();
    if (closing.current !== null && now - closing.current < 1000) return;
    closing.current = now;
    onIndexChange(null);
  };
  return (
    <ModalOverlayPrimitive
      data-slot="photo-viewer-overlay"
      isOpen={shown !== null}
      onOpenChange={(open) => {
        if (!open) requestClose();
      }}
      // The viewer covers the screen; a click beside the photo closes it.
      isDismissable={false}
      // Dark in either theme: the browser's own parts, such as a native
      // control among the app's actions, take their dark side; the kit's
      // tokens may not (see ViewerButton). No touch gesture of the
      // browser's own, so the page never zooms.
      className="fixed inset-0 isolate z-50 touch-none bg-black [color-scheme:dark]"
    >
      <ModalPrimitive
        data-slot="photo-viewer"
        className="fixed inset-0 outline-none"
      >
        <DialogPrimitive
          aria-label={label ?? t.photo}
          className="relative h-dvh w-full text-white outline-none"
          // React Aria leaves `aria-modal` out for a WebKit bug that focuses
          // the first focusable element in an iframe; the photo comes first
          // here, which is where the focus starts anyway (#445).
          render={(props) => <section {...props} aria-modal="true" />}
        >
          {shown !== null && (
            <Viewer
              photos={photos}
              index={shown}
              request={onIndexChange}
              requestClose={requestClose}
              actions={actions}
            />
          )}
        </DialogPrimitive>
      </ModalPrimitive>
    </ModalOverlayPrimitive>
  );
}

/**
 * A control on the viewer's black: white, whatever the theme, since a build
 * can resolve the theme's light-dark() tokens at the root, where a dark
 * colour-scheme here would not reach them. No data-slot, so the kit's focus
 * layer leaves the white outline to it.
 */
function ViewerButton({
  className,
  ...props
}: Omit<ButtonPrimitiveProps, 'className'> & { readonly className?: string }) {
  return (
    <ButtonPrimitive
      {...props}
      className={cn(
        'inline-flex size-11 shrink-0 items-center justify-center rounded-full text-white outline-none select-none data-[disabled]:opacity-40 data-[focus-visible]:outline-2 data-[focus-visible]:outline-solid data-[focus-visible]:outline-offset-2 data-[focus-visible]:outline-white data-[hovered]:bg-white/15 data-[pressed]:bg-white/25 [&_svg]:pointer-events-none [&_svg]:size-5 [&_svg]:shrink-0',
        className,
      )}
    />
  );
}

const reducedMotion = () =>
  typeof matchMedia === 'function' &&
  matchMedia('(prefers-reduced-motion: reduce)').matches;

/** A client point in an element's own coordinates. */
function pointIn(
  el: Element,
  event: { readonly clientX: number; readonly clientY: number },
): Point {
  const rect = el.getBoundingClientRect();
  return { x: event.clientX - rect.left, y: event.clientY - rect.top };
}

function Viewer({
  photos,
  index,
  request,
  requestClose,
  actions,
}: {
  readonly photos: readonly ViewerPhoto[];
  readonly index: number;
  readonly request: (index: number) => void;
  readonly requestClose: () => void;
  readonly actions: ReactNode;
}) {
  const t = useAdapterTexts();
  const hint = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const actionsRef = useRef<HTMLDivElement>(null);
  const host: ViewerHost = {
    src: (at) => photos[at]?.src,
    count: photos.length,
    request,
    requestClose,
    reducedMotion,
  };
  const [state] = useState(() => new PhotoViewerState(index, host));
  // This render's photos and index, before the browser paints and before
  // any input or the strip's timer reaches the viewer.
  useLayoutEffect(() => {
    state.sync(index, host);
  });
  const snapshot = useSyncExternalStore(state.subscribe, state.getSnapshot);
  useEffect(() => () => state.dispose(), [state]);

  const stagePoint = (event: { clientX: number; clientY: number }) =>
    pointIn(stageRef.current!, event);

  // The stage's size, and the focus on the photo, so the keys work at once
  // (React Aria remembered the opener before this runs and returns the
  // focus to it).
  useLayoutEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    stage.focus({ preventScroll: true });
    const measure = () =>
      state.resize({ width: stage.clientWidth, height: stage.clientHeight });
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(stage);
    return () => observer.disconnect();
  }, [state]);

  // Native listeners on the whole viewer, the toolbar too, so the page never
  // zooms or scrolls instead: the wheel and a trackpad pinch (Ctrl+wheel;
  // gesture events in Safari). Over the app's own controls they zoom
  // nothing, and only a pinch is held back.
  useEffect(() => {
    const root = rootRef.current;
    const stage = stageRef.current;
    if (!root || !stage) return;
    const own = (event: Event) =>
      !actionsRef.current?.contains(event.target as Node);
    const onWheel = (event: WheelEvent) => {
      if (!own(event)) {
        if (event.ctrlKey) event.preventDefault();
        return;
      }
      event.preventDefault();
      state.wheel(
        event.deltaY,
        event.deltaMode,
        event.ctrlKey,
        pointIn(stage, event),
      );
    };
    const onGestureStart = (event: Event) => {
      event.preventDefault();
      if (own(event)) state.gestureStart();
    };
    const onGestureChange = (event: Event) => {
      event.preventDefault();
      const pinch = event as Event & {
        scale: number;
        clientX: number;
        clientY: number;
      };
      if (own(event)) state.gestureChange(pinch.scale, pointIn(stage, pinch));
    };
    const prevent = (event: Event) => event.preventDefault();
    root.addEventListener('wheel', onWheel, { passive: false });
    root.addEventListener('gesturestart', onGestureStart);
    root.addEventListener('gesturechange', onGestureChange);
    root.addEventListener('gestureend', prevent);
    return () => {
      root.removeEventListener('wheel', onWheel);
      root.removeEventListener('gesturestart', onGestureStart);
      root.removeEventListener('gesturechange', onGestureChange);
      root.removeEventListener('gestureend', prevent);
    };
  }, [state]);

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // A pointer the browser does not know as active, such as a synthetic
      // one, cannot be captured.
    }
    state.pointerDown(event.pointerId, stagePoint(event), event.timeStamp);
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) =>
    state.pointerMove(event.pointerId, stagePoint(event), event.timeStamp);
  const onPointerEnd = (event: PointerEvent<HTMLDivElement>) =>
    state.pointerEnd(
      event.pointerId,
      event.pointerType,
      stagePoint(event),
      event.timeStamp,
      event.type === 'pointercancel',
    );

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const target = event.target as Node;
    // The app's own controls keep their keys, also in a popover of theirs:
    // React passes its keys through the portal to here.
    if (
      !event.currentTarget.contains(target) ||
      actionsRef.current?.contains(target)
    )
      return;
    if (state.key(event.key)) event.preventDefault();
  };

  // From this render's photos: the state's host is still the last one's.
  const { stage, sizes } = snapshot;
  const src = photos[snapshot.index]?.src;
  const status = sizes.get(src ?? '');
  const size = loadedSize(sizes, src);
  const view = placed(size, stage, snapshot.view);
  const zoomed = !!(size && view && isZoomed(view, size, stage));
  const canZoomIn = !!(size && view && !isMaxZoom(view, size, stage));
  // One image per address, so a photo keeps its image when the app's list
  // changes around it; a repeated address by its place.
  const slides = [-1, 0, 1].flatMap((place) => {
    const photo = photos[snapshot.index + place];
    return photo ? [{ place, photo }] : [];
  });
  return (
    <div ref={rootRef} className="absolute inset-0" onKeyDown={onKeyDown}>
      {/* The photo comes first, for the focus and for aria-modal. Its area
          keeps clear of the safe-area insets. */}
      <div
        ref={stageRef}
        role="img"
        aria-label={photos[snapshot.index]?.alt}
        aria-describedby={hint}
        tabIndex={0}
        dir="ltr"
        // No data-slot, so the kit's focus layer leaves it the white outline.
        data-photo-viewer="stage"
        data-zoomed={zoomed}
        className="absolute inset-[env(safe-area-inset-top)_env(safe-area-inset-right)_env(safe-area-inset-bottom)_env(safe-area-inset-left)] cursor-zoom-in touch-none overflow-hidden outline-none select-none focus-visible:outline-2 focus-visible:outline-solid focus-visible:-outline-offset-2 focus-visible:outline-white data-[zoomed=true]:cursor-grab"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerEnd}
        onPointerCancel={onPointerEnd}
      >
        <div
          data-slot="photo-viewer-strip"
          // The move counts once the ease has ended, however long it ran.
          onTransitionEnd={(event) => {
            if (event.target === event.currentTarget) state.finishStrip();
          }}
          className={cn(
            'absolute inset-0',
            snapshot.ease === 'strip' &&
              'motion-safe:transition-transform motion-safe:duration-(--strip-ms) motion-safe:ease-out',
          )}
          style={
            {
              transform: `translateX(${snapshot.offset}px)`,
              '--strip-ms': `${STRIP_MS}ms`,
            } as CSSProperties
          }
        >
          {slides.map(({ place, photo }, i) => {
            const known = loadedSize(sizes, photo.src);
            const lies = place === 0 ? view : placed(known, stage);
            // A picture the browser reports without a size cannot be
            // placed: it shows as one that failed.
            const measure = (img: HTMLImageElement) =>
              state.loaded(
                photo.src,
                img.naturalWidth && img.naturalHeight
                  ? { width: img.naturalWidth, height: img.naturalHeight }
                  : 'failed',
              );
            const repeated = slides
              .slice(0, i)
              .some((slide) => slide.photo.src === photo.src);
            return (
              // Each slide clips its photo: a zoomed one moving away must not
              // cover the neighbour easing in.
              <div
                key={repeated ? `${photo.src} ${place}` : photo.src}
                className="absolute inset-0 overflow-hidden"
                style={{
                  transform: `translateX(${place * (stage.width + GAP)}px)`,
                }}
              >
                <img
                  // A photo from the cache may have loaded before React
                  // listens.
                  ref={(img) => {
                    if (img?.complete && img.naturalWidth) measure(img);
                  }}
                  src={photo.src}
                  alt=""
                  draggable={false}
                  data-slot={place === 0 ? 'photo-viewer-photo' : undefined}
                  onLoad={(event) => measure(event.currentTarget)}
                  onError={() => state.loaded(photo.src, 'failed')}
                  className={cn(
                    'absolute top-0 left-0 max-w-none origin-top-left select-none',
                    place === 0 &&
                      snapshot.ease === 'zoom' &&
                      'motion-safe:transition-transform motion-safe:duration-200 motion-safe:ease-out',
                  )}
                  style={
                    lies && known
                      ? {
                          width: known.width,
                          height: known.height,
                          transform: `translate(${lies.x}px, ${lies.y}px) scale(${lies.scale})`,
                        }
                      : { visibility: 'hidden' }
                  }
                />
              </div>
            );
          })}
        </div>
      </div>
      <p id={hint} hidden>
        {t.photoHint}
      </p>
      {status === undefined && (
        <div
          role="status"
          className="pointer-events-none absolute inset-0 grid place-items-center"
        >
          <LoaderCircleIcon
            aria-hidden="true"
            className="size-8 animate-spin motion-reduce:animate-none"
          />
          <span className="sr-only">{t.photoLoading}</span>
        </div>
      )}
      {status === 'failed' && (
        <div
          role="alert"
          className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-2 p-4 text-center"
        >
          <ImageOffIcon aria-hidden="true" className="size-8" />
          <p>{t.photoFailed}</p>
        </div>
      )}
      <ViewerControls
        state={state}
        stageRef={stageRef}
        actionsRef={actionsRef}
        index={snapshot.index}
        count={photos.length}
        zoomed={zoomed}
        canZoomIn={canZoomIn}
        actions={actions}
        requestClose={requestClose}
      />
    </div>
  );
}

/**
 * The toolbar and the moves. Apart from the photo, so a pan or a pinch, which
 * changes neither, does not render them again.
 */
const ViewerControls = memo(function ViewerControls({
  state,
  stageRef,
  actionsRef,
  index,
  count,
  zoomed,
  canZoomIn,
  actions,
  requestClose,
}: {
  readonly state: PhotoViewerState;
  readonly stageRef: RefObject<HTMLDivElement | null>;
  readonly actionsRef: RefObject<HTMLDivElement | null>;
  readonly index: number;
  readonly count: number;
  readonly zoomed: boolean;
  readonly canZoomIn: boolean;
  readonly actions: ReactNode;
  readonly requestClose: () => void;
}) {
  const t = useAdapterTexts();
  const { messages } = useSdkLocale();
  // A control that its own press disables hands the focus to the photo,
  // before the render that disables it, so the focus stays in the viewer.
  // It asks the state after the move: a move first ends the strip's ease.
  const press = (action: () => void, disablesItself: () => boolean) => () => {
    action();
    if (disablesItself()) stageRef.current?.focus({ preventScroll: true });
  };
  return (
    <>
      <div
        data-slot="photo-viewer-toolbar"
        className="absolute inset-x-0 top-0 flex items-start gap-1 bg-black/60 pt-[max(0.25rem,env(safe-area-inset-top))] pr-[max(0.25rem,env(safe-area-inset-right))] pb-1 pl-[max(0.25rem,env(safe-area-inset-left))]"
      >
        {count > 1 && (
          <span
            data-slot="photo-viewer-count"
            aria-live="polite"
            aria-atomic="true"
            className="flex h-11 shrink-0 items-center px-3 text-sm tabular-nums"
          >
            {t.photoCount
              .replace('{index}', String(index + 1))
              .replace('{count}', String(count))}
          </span>
        )}
        {/* Close keeps its place at the end; the rest wraps before it. */}
        <div className="ms-auto flex min-w-0 flex-wrap items-center justify-end gap-1">
          <ViewerButton
            aria-label={t.zoomOut}
            isDisabled={!zoomed}
            onPress={press(
              () => state.step(-1),
              () => !state.zoom().zoomed,
            )}
          >
            <ZoomOutIcon />
          </ViewerButton>
          <ViewerButton
            aria-label={t.zoomIn}
            isDisabled={!canZoomIn}
            onPress={press(
              () => state.step(1),
              () => state.zoom().atMax,
            )}
          >
            <ZoomInIcon />
          </ViewerButton>
          <ViewerButton
            aria-label={t.zoomFit}
            isDisabled={!zoomed}
            onPress={press(
              () => state.fit(),
              () => true,
            )}
          >
            <ScanIcon />
          </ViewerButton>
          {actions && (
            <div
              ref={actionsRef}
              className="flex min-w-0 flex-wrap items-center justify-end gap-1"
            >
              {actions}
            </div>
          )}
        </div>
        <ViewerButton
          aria-label={messages.controls.close}
          onPress={requestClose}
        >
          <XIcon />
        </ViewerButton>
      </div>
      {count > 1 && (
        <>
          <ViewerButton
            className="absolute top-[calc(50%-1.375rem)] left-[max(0.5rem,env(safe-area-inset-left))] bg-black/50"
            aria-label={t.previousPhoto}
            isDisabled={index === 0}
            onPress={press(
              () => state.go(-1),
              () => state.target() === 0,
            )}
          >
            <ChevronLeftIcon />
          </ViewerButton>
          <ViewerButton
            className="absolute top-[calc(50%-1.375rem)] right-[max(0.5rem,env(safe-area-inset-right))] bg-black/50"
            aria-label={t.nextPhoto}
            isDisabled={index === count - 1}
            onPress={press(
              () => state.go(1),
              () => state.target() === count - 1,
            )}
          >
            <ChevronRightIcon />
          </ViewerButton>
        </>
      )}
    </>
  );
});
