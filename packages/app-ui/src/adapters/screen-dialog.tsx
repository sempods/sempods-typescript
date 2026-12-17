import {
  useCallback,
  useEffect,
  useRef,
  type ComponentProps,
  type ReactNode,
} from 'react';
import { XIcon } from 'lucide-react';
import { Heading } from 'react-aria-components';
import { useSdkLocale } from '@sempods/app-sdk/react';
import { cn } from 'cn';
import { Button } from '../components/button.js';
import { Dialog, DialogFooter } from '../components/dialog.js';

export interface ScreenDialogProps {
  /** The heading; it also names the dialog. */
  readonly title: ReactNode;
  /** Usually derived from the route, for example a resource in the address. */
  readonly open: boolean;
  /**
   * Escape, the heading's Close button or a press beside the dialog ask to
   * close (a press in an SDK confirmation is none); the dialog closes only
   * when `open` turns false. Run the SDK's guarded close here
   * (`editor.close()`, then leave the route).
   */
  readonly onRequestClose: () => void;
  /** Defaults to the SDK's "Close" text. */
  readonly closeLabel?: string;
  /** Controls in the heading, before Close (for example a `HeaderMenu`). */
  readonly actions?: ReactNode;
  readonly className?: string;
  readonly children?: ReactNode;
}

/**
 * A routed screen as a modal: full screen below 640px wide or 480px high,
 * otherwise up to 42rem wide. Content scrolls inside it; the heading stays,
 * except below 320px high (a phone in landscape with its keyboard open),
 * where it scrolls with the content. Full screen, the heading and the
 * content keep clear of the device's safe-area insets.
 *
 * Its content is a host frame for the SDK (`data-sempods-frame`): it states
 * its padding as `--sempods-frame-left`, `--sempods-frame-right` and
 * `--sempods-frame-bottom` (the safe area included) and its surface as
 * `--sempods-frame-bg`. A plain `ResourceEditor` in it turns its actions
 * into the dialog's footer; an app's own form ends with `ScreenDialogFooter`.
 */
export function ScreenDialog({
  title,
  open,
  onRequestClose,
  closeLabel,
  actions,
  className,
  children,
}: ScreenDialogProps) {
  const { messages } = useSdkLocale();
  return (
    <Dialog
      isOpen={open}
      onOpenChange={(next) => {
        if (!next) onRequestClose();
      }}
      showCloseButton={false}
      // Full screen also on a short screen: a wide phone in landscape would
      // otherwise get a centred box without room to scroll once its
      // keyboard leaves about 150px (#314). Below 320px the heading
      // scrolls with the content: Chromium scrolls a focused field to the
      // top of the viewport, which a standing heading would cover. The
      // bare sm:max-w-2xl replaces Dialog's sm:max-w-sm; the arbitrary
      // variants sort after it.
      className={cn(
        'flex flex-col gap-0 p-0 sm:max-w-2xl [@media(width<40rem),(height<30rem)]:inset-0 [@media(width<40rem),(height<30rem)]:h-dvh [@media(width<40rem),(height<30rem)]:max-w-none [@media(width<40rem),(height<30rem)]:translate-0 [@media(width<40rem),(height<30rem)]:rounded-none [@media(width>=40rem)_and_(height>=30rem)]:max-h-[min(48rem,calc(100dvh-4rem))] [&>[data-slot=dialog]]:flex [&>[data-slot=dialog]]:min-h-0 [&>[data-slot=dialog]]:flex-1 [&>[data-slot=dialog]]:flex-col [@media(height<20rem)]:overflow-y-auto [@media(height<20rem)]:[&>[data-slot=dialog]]:min-h-auto',
        className,
      )}
    >
      {/* Full screen, the ordinary padding starts at the device's safe
          area (viewport-fit=cover): below a notch, beside it in landscape,
          above the home indicator. Without insets env() is 0. */}
      <header className="flex items-center gap-2 border-b px-4 py-2 [@media(width<40rem),(height<30rem)]:pt-[calc(0.5rem_+_env(safe-area-inset-top))] [@media(width<40rem),(height<30rem)]:pr-[calc(1rem_+_env(safe-area-inset-right))] [@media(width<40rem),(height<30rem)]:pl-[calc(1rem_+_env(safe-area-inset-left))]">
        <Heading slot="title" className="flex-1 text-lg font-medium">
          {title}
        </Heading>
        {actions}
        <Button
          variant="ghost"
          size="icon-lg"
          className="size-11"
          aria-label={closeLabel ?? messages.controls.close}
          onPress={onRequestClose}
        >
          <XIcon />
        </Button>
      </header>
      {/* The content's padding is the frame's: the tokens let a footer
          bleed to both edges and inset its buttons by the same amount. The
          bottom space is a last box rather than padding, so a footer can
          cover it and sit on the edge (a sticky one too: Chromium keeps
          sticky boxes inside the scroller's padding). With a footer, a
          focused field scrolls clear of its height, wrapped rows included,
          which the footer measures (one row until then). Centred, the
          content clips the footer to the dialog's rounded corners. */}
      <div
        data-sempods-frame=""
        className="min-h-0 flex-1 overflow-y-auto pt-4 pr-[var(--sempods-frame-right)] pl-[var(--sempods-frame-left)] after:block after:h-[var(--sempods-frame-bottom)] [--sempods-frame-bg:var(--popover)] [--sempods-frame-bottom:1.5rem] [--sempods-frame-left:1.5rem] [--sempods-frame-right:1.5rem] [@media(height<20rem)]:min-h-auto [@media(height<20rem)]:overflow-visible [@media(width<40rem),(height<30rem)]:[--sempods-frame-bottom:calc(1rem_+_env(safe-area-inset-bottom))] [@media(width<40rem),(height<30rem)]:[--sempods-frame-left:calc(1rem_+_env(safe-area-inset-left))] [@media(width<40rem),(height<30rem)]:[--sempods-frame-right:calc(1rem_+_env(safe-area-inset-right))] [@media(width>=40rem)_and_(height>=30rem)]:rounded-b-xl [@media(width>=40rem)_and_(height>=30rem)]:pt-6 has-[[data-slot=screen-dialog-footer]]:scroll-pb-[var(--sempods-frame-footer,calc(61px+var(--sempods-frame-bottom)))]"
      >
        {children}
      </div>
    </Dialog>
  );
}

/**
 * The footer of an app's own form in a `ScreenDialog`, such as a creation
 * form: the last child of a form that is the dialog's last content and
 * spans its width. Its divider
 * reaches both edges of the dialog, as the heading's does, its actions line
 * up with the fields, it keeps clear of the bottom safe area, and it stays at
 * the dialog's bottom edge while the content scrolls; below 320px high, as
 * the heading does, it scrolls with the content. The actions follow
 * `DialogFooter`: one row in reading order, Cancel first and the confirming
 * action last, wrapping at the end. A field the dialog scrolls into view
 * keeps clear of its height, also when its actions wrap. A plain
 * `ResourceEditor` brings the same footer itself.
 */
export function ScreenDialogFooter({
  className,
  ref,
  ...props
}: ComponentProps<'div'>) {
  const own = useRef<HTMLDivElement>(null);
  // Its height, wrapped rows included, for the frame's scroll padding, as
  // the SDK's editor footer measures its own.
  useEffect(() => {
    const footer = own.current;
    const frame = footer?.closest<HTMLElement>('[data-sempods-frame]');
    const Observer = footer?.ownerDocument.defaultView?.ResizeObserver;
    if (!footer || !frame || !Observer) return;
    const measure = () =>
      frame.style.setProperty(
        '--sempods-frame-footer',
        `${footer.offsetHeight}px`,
      );
    measure();
    // The border box: the frame's bottom padding is part of the footer.
    const observer = new Observer(measure);
    observer.observe(footer, { box: 'border-box' });
    return () => {
      observer.disconnect();
      frame.style.removeProperty('--sempods-frame-footer');
    };
  }, []);
  // The app's own ref too, if any.
  const footerRef = useCallback(
    (node: HTMLDivElement | null) => {
      own.current = node;
      if (typeof ref !== 'function') {
        if (ref) ref.current = node;
        return;
      }
      const cleanup = ref(node);
      return () => {
        own.current = null;
        if (typeof cleanup === 'function') cleanup();
        else ref(null);
      };
    },
    [ref],
  );
  return (
    <DialogFooter
      ref={footerRef}
      data-slot="screen-dialog-footer"
      // Bleeds across the frame's padding and pads by it again; the same
      // geometry as the SDK's editor footer in a frame. The fallbacks are
      // the kit Dialog's 1rem, should it end up outside a ScreenDialog.
      className={cn(
        'sticky bottom-0 z-10 mt-6 [@media(height<20rem)]:static mr-[calc(-1*var(--sempods-frame-right,1rem))] mb-[calc(-1*var(--sempods-frame-bottom,1rem))] ml-[calc(-1*var(--sempods-frame-left,1rem))] flex-none rounded-b-none bg-[color:var(--sempods-frame-bg,var(--popover))] pt-4 pr-[var(--sempods-frame-right,1rem)] pb-[var(--sempods-frame-bottom,1rem)] pl-[var(--sempods-frame-left,1rem)]',
        className,
      )}
      {...props}
    />
  );
}
