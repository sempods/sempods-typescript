import {
  lazy,
  Suspense,
  useCallback,
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentType,
} from 'react';
import { EyeIcon, PencilIcon } from 'lucide-react';
import { cn } from 'cn';
import { Button } from '../components/button.js';
import { Textarea } from '../components/textarea.js';
import { fromMarkdown, toMarkdown, type DocNode } from './document.js';
import { MarkdownView, type MarkdownViewProps } from './markdown-view.js';
import type { RichEditorProps } from './rich-editor.js';
import { useMarkdownTexts, type MarkdownFieldLabels } from './texts.js';

/** How the field shows its text: rendered, or to write in. */
export type MarkdownPresentation = 'read' | 'write';

export interface MarkdownFieldProps {
  /**
   * The field's accessible name in the app's language, e.g. `Notes`: it
   * names the field's group and its text input.
   */
  readonly label: string;
  /** The Markdown source, owned by the app; `''` for none. */
  readonly value: string;
  /**
   * Every change the person makes. Written formatted, the text arrives as
   * standard Markdown, the whole text written one way from the first change;
   * written as Markdown, it arrives exactly as typed, neither trimmed nor
   * normalized, though the browser's text input reports its line endings as
   * `\n`, including on untouched lines. Opening, switching the presentation
   * and leaving never call it.
   */
  readonly onChange: (value: string) => void;
  /**
   * How the field starts: `read` (default) shows the rendered text with an
   * edit action, or only **Add text** while there is none; `write` starts
   * writing.
   */
  readonly defaultPresentation?: MarkdownPresentation;
  /**
   * Shows the rendered text only, without an edit action; with no text the
   * field renders nothing.
   */
  readonly readOnly?: boolean;
  /** The placeholder while there is no text to write in. */
  readonly placeholder?: string;
  /** The heading level of a `#` heading in the rendered text. */
  readonly headingLevel?: MarkdownViewProps['headingLevel'];
  /** Replaces the field's own texts, which follow the SDK provider's language. */
  readonly labels?: Partial<MarkdownFieldLabels>;
  /**
   * Takes the remaining height of a flex column, such as a dialog's form,
   * instead of growing with its text: at least 12rem (`min-h-48`, which
   * `className` can replace). Its top row, with the formatting toolbar and
   * the switch between reading and writing, stays in place while the text,
   * the Markdown source, its preview beside it or the rendered text scroll
   * inside the field. Each presentation fills the same height, so switching
   * moves nothing around the field.
   */
  readonly fill?: boolean;
  readonly className?: string;
}

/** The writer for text in its set, loaded once the field may need it. */
const loadRichEditor = () => import('./rich-editor.js');

/** Where the writer cannot load, as offline: the field writes Markdown. */
function Unavailable({
  onUnavailable,
}: {
  readonly onUnavailable: () => void;
}) {
  useEffect(onUnavailable, [onUnavailable]);
  return null;
}
const RichEditor = lazy<ComponentType<RichEditorProps>>(() =>
  loadRichEditor().catch(() => ({ default: Unavailable })),
);

/** The field's width from which the preview stands beside the source. */
const WIDE_REM = 42;

/**
 * A box that scrolls its rendered text. Its padding leaves room for the
 * outline of a focused link inside, which its clip would cut; its own focus
 * shows the kit's outline, also in forced colours.
 */
const SCROLLS = 'min-h-0 overflow-y-auto p-1';

/**
 * Whether `element` has more to scroll than it shows: then it takes the
 * focus, so the keyboard can scroll it in every browser. Measured again
 * when it or its content changes size.
 */
function useScrollable(element: HTMLElement | null): boolean {
  const [scrollable, setScrollable] = useState(false);
  useLayoutEffect(() => {
    if (!element) {
      setScrollable(false);
      return;
    }
    const measure = () =>
      setScrollable(element.scrollHeight > element.clientHeight + 1);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    if (element.firstElementChild) observer.observe(element.firstElementChild);
    return () => observer.disconnect();
  }, [element]);
  return scrollable;
}

/**
 * The rich editor's document for `value`, or `null` when the text holds
 * more than it edits, or something it would not write back as it reads.
 */
function writable(value: string): DocNode | null {
  const doc = fromMarkdown(value);
  if (!doc) return null;
  const again = fromMarkdown(toMarkdown(doc));
  return JSON.stringify(again) === JSON.stringify(doc) ? doc : null;
}

/**
 * A Markdown text, controlled by the app: rendered for reading, and written
 * as it reads. Text of paragraphs, headings, bold, italic, strikethrough,
 * web links and lists is written formatted, without Markdown's characters,
 * and reported as standard Markdown; a toolbar and Ctrl or Command + B, I
 * and K format the selection. A text with anything else, such as code or a
 * quote from another app, is written as Markdown source in a text input
 * with a preview, so nothing in it is lost. One action at the field's top end switches between
 * reading and writing, so it stays in place: editing moves the focus into
 * the text, preview back to that action. The containing editor owns
 * validation, save, cancel and conflicts.
 */
export function MarkdownField({
  label,
  value,
  onChange,
  defaultPresentation = 'read',
  readOnly = false,
  placeholder,
  headingLevel,
  labels,
  fill = false,
  className,
}: MarkdownFieldProps) {
  const t = { ...useMarkdownTexts(), ...labels };
  const [presentation, setPresentation] =
    useState<MarkdownPresentation>(defaultPresentation);
  const writing = presentation === 'write' && !readOnly;
  // Whether the person has written here: from then on the text input stays.
  const [written, setWritten] = useState(writing);
  if (writing && !written) setWritten(true);
  const root = useRef<HTMLDivElement>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const filled = value.trim() !== '';
  const preview = useDeferredValue(value);
  // Whether the field is wide enough for the preview beside the source.
  const [wide, setWide] = useState(false);
  // Where the focus goes after a switch the person made.
  const moved = useRef<'text' | 'toggle' | null>(null);
  // Whether the text is written formatted, and the value that holds for: the
  // field's own last change, or the app's value it was decided for. Any
  // other value from the app is decided again.
  const [syntax, setSyntax] = useState<{
    readonly value: string;
    /** The rich editor's document, or `null` for the Markdown writer. */
    readonly doc: DocNode | null;
  } | null>(null);
  if (written && syntax?.value !== value)
    setSyntax({ value, doc: writable(value) });
  const doc = syntax?.doc ?? null;
  // Whether the rich writer failed to load: the Markdown writer stands in.
  const [failed, setFailed] = useState(false);
  const rich = doc !== null && !failed;
  // The rich editor's focus, once it is there, and a focus asked for before.
  const focusRich = useRef<(() => void) | null>(null);
  const focusWaits = useRef(false);
  const onRichReady = useCallback((focus: () => void) => {
    focusRich.current = focus;
    if (!focusWaits.current) return;
    focusWaits.current = false;
    focus();
  }, []);
  const onRichUnavailable = useCallback(() => {
    // A focus that waited for the rich writer goes to the text input.
    if (focusWaits.current) moved.current = 'text';
    focusWaits.current = false;
    setFailed(true);
  }, []);
  // Where the rich editor's toolbar goes.
  const [slot, setSlot] = useState<HTMLDivElement | null>(null);
  // Filling, the rendered text and the preview scroll on their own.
  const [readerBox, setReaderBox] = useState<HTMLDivElement | null>(null);
  const [previewBox, setPreviewBox] = useState<HTMLDivElement | null>(null);
  const readerScrolls = useScrollable(readerBox);
  const previewScrolls = useScrollable(previewBox);

  useLayoutEffect(() => {
    const target = moved.current;
    moved.current = null;
    if (target === 'toggle') toggle.current?.focus();
    if (target !== 'text') return;
    if (!rich) textarea.current?.focus();
    else if (focusRich.current) focusRich.current();
    else focusWaits.current = true;
  }, [writing, rich]);
  // Loaded after the first paint, so pressing Edit text finds it there.
  useEffect(() => {
    if (readOnly) return;
    const load = () => void loadRichEditor().catch(() => {});
    if (typeof requestIdleCallback === 'undefined') {
      const timer = setTimeout(load, 1000);
      return () => clearTimeout(timer);
    }
    const idle = requestIdleCallback(load);
    return () => cancelIdleCallback(idle);
  }, [readOnly]);
  useLayoutEffect(() => {
    const field = root.current;
    // Only the Markdown writer shows a preview beside it.
    if (!writing || rich || !field) return;
    const measure = () => {
      const rem =
        parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
      setWide(field.getBoundingClientRect().width >= WIDE_REM * rem);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(field);
    return () => observer.disconnect();
  }, [writing, rich]);

  // The field's own change keeps the document: only a new one replaces the
  // rich editor's text (#469).
  const emit = (next: string) => {
    setSyntax((now) => now && { ...now, value: next });
    onChange(next);
  };
  const switchTo = (next: MarkdownPresentation) => {
    moved.current = next === 'write' ? 'text' : 'toggle';
    setPresentation(next);
  };

  if (readOnly && !filled) return null;
  // The preview stands beside the source.
  const beside = writing && wide && !rich;
  const switchLabel = writing ? t.preview : filled ? t.edit : t.addText;
  return (
    <div
      ref={root}
      role="group"
      aria-label={label}
      data-slot="markdown-field"
      data-presentation={writing ? 'write' : 'read'}
      className={cn(
        'grid min-w-0',
        // Filling: the top row, then the text in the rest of the height.
        fill && 'min-h-48 flex-[1_1_0] grid-rows-[auto_minmax(0,1fr)]',
        className,
      )}
    >
      <div className="flex min-h-11 items-start gap-1">
        {writing && rich ? (
          <div ref={setSlot} className="flex min-w-0 flex-1" />
        ) : (
          <span className="flex-1" />
        )}
        {!readOnly && (
          <Button
            ref={toggle}
            variant="ghost"
            className={cn(
              'h-11 text-muted-foreground hover:text-foreground',
              writing || filled ? 'w-11' : 'px-3',
            )}
            aria-label={writing || filled ? switchLabel : undefined}
            onPress={() => switchTo(writing ? 'read' : 'write')}
          >
            <span aria-hidden="true" className="contents">
              {writing ? <EyeIcon /> : <PencilIcon />}
            </span>
            {!writing && !filled && t.addText}
          </Button>
        )}
      </div>
      {/* Once written in, the text input stays mounted and is only hidden
          while reading, so the browser keeps its undo history across a
          preview. Hiding changes no display, position or overflow, which
          makes Firefox rebuild the input and drop that history: its row
          collapses to 0fr, invisible and inert. */}
      {written && (
        <div
          inert={!writing}
          style={{
            display: 'grid',
            gridTemplateRows: writing
              ? fill
                ? 'minmax(0, 1fr)'
                : '1fr'
              : '0fr',
            marginTop: writing ? '0.5rem' : 0,
            visibility: writing ? 'visible' : 'hidden',
            // Filling, it shares its cell with the rendered text.
            ...(fill && { gridArea: '2 / 1', minHeight: 0 }),
          }}
        >
          {/* Room for the focus ring, which the clip would cut. */}
          <div
            style={{
              minHeight: 0,
              overflow: 'hidden',
              padding: '0.25rem',
              margin: '-0.25rem',
              ...(fill && {
                display: 'grid',
                gridTemplateRows: 'minmax(0, 1fr)',
              }),
            }}
          >
            {rich ? (
              <Suspense
                fallback={
                  <div
                    aria-busy="true"
                    className={cn(
                      'box-border min-h-40 rounded-lg border border-input px-2.5 py-2',
                      fill && 'min-h-0 overflow-y-auto',
                    )}
                  >
                    <MarkdownView source={value} headingLevel={headingLevel} />
                  </div>
                }
              >
                <RichEditor
                  label={label}
                  value={value}
                  doc={doc}
                  placeholder={placeholder}
                  texts={t}
                  toolbar={slot}
                  onChange={emit}
                  onReady={onRichReady}
                  onUnavailable={onRichUnavailable}
                  active={writing}
                  fill={fill}
                />
              </Suspense>
            ) : (
              <div
                className={cn(
                  'grid min-w-0 gap-2',
                  fill && 'min-h-0 grid-rows-[auto_minmax(0,1fr)]',
                )}
              >
                <p className="text-sm text-muted-foreground">
                  {t.markdownOnly}
                </p>
                <div
                  className={cn('grid min-w-0 gap-4', fill && 'min-h-0')}
                  style={{
                    ...(beside && {
                      gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
                    }),
                    ...(fill && { gridTemplateRows: 'minmax(0, 1fr)' }),
                  }}
                >
                  <Textarea
                    ref={textarea}
                    aria-label={label}
                    placeholder={placeholder}
                    value={value}
                    spellCheck
                    onChange={(event) => emit(event.target.value)}
                    // Full width with its padding and border inside, also
                    // on a host without Tailwind's Preflight.
                    className={cn(
                      'box-border min-h-40 text-base leading-relaxed md:text-base',
                      // Filling, it scrolls at the height it is given.
                      fill && 'h-full min-h-0 resize-none field-sizing-fixed',
                    )}
                  />
                  {/* Wide: the preview beside the source, as it is typed;
                      only there, so a narrow field parses nothing while
                      typing. */}
                  {beside && (
                    <div
                      ref={fill ? setPreviewBox : undefined}
                      role="region"
                      aria-label={t.preview}
                      tabIndex={previewScrolls ? 0 : undefined}
                      className={cn('min-w-0 px-1', fill && SCROLLS)}
                    >
                      <MarkdownView
                        source={preview}
                        headingLevel={headingLevel}
                      />
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      )}
      {!writing &&
        filled &&
        (fill ? (
          // Filling, the rendered text scrolls in the writer's cell.
          <div
            ref={setReaderBox}
            role={readerScrolls ? 'region' : undefined}
            aria-label={readerScrolls ? label : undefined}
            tabIndex={readerScrolls ? 0 : undefined}
            className={cn('-mx-1 mt-1', SCROLLS)}
            style={{ gridArea: '2 / 1' }}
          >
            <MarkdownView source={value} headingLevel={headingLevel} />
          </div>
        ) : (
          <MarkdownView
            source={value}
            headingLevel={headingLevel}
            className="mt-2"
          />
        ))}
    </div>
  );
}
