import { useEffect, useId, useState, type RefObject } from 'react';
import type { EditState, Review, TextVariant } from '@sempods/client-sdk/edit';
import { hasFocus } from './focus.js';
import { useSdkLocale } from './locale.js';

/**
 * A comparison must never make two different values look equal: show every
 * digit of the shortest exact form (as `String` does), with the locale's
 * separators. Exponent forms and non-finite values stay as `String` shows them,
 * and so does a number with more fraction digits than the engine formats (at
 * most 20 before ES2023).
 */
function exactNumber(value: number, locale: string): string {
  const plain = String(value);
  if (!Number.isFinite(value) || /e/i.test(plain)) return plain;
  const digits = plain.split('.')[1]?.length ?? 0;
  try {
    return new Intl.NumberFormat(locale, {
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    }).format(value);
  } catch {
    return plain;
  }
}
/** Display names for draft fields; a missing name shows the field key. */
export type FieldLabels = { readonly [field: string]: string | undefined };
/**
 * Display names for a field's values, by field and exact string value, for
 * example `{ status: { open: 'Open' } }`; an unlisted value shows as it is.
 */
export type FieldValueLabels = {
  readonly [field: string]: ValueLabels | undefined;
};
type ValueLabels = { readonly [value: string]: string | undefined };
/** Names for one field's string values, or those of its list items. */
export type DraftValueLabels<V> = [NonNullable<V>] extends [string]
  ? { readonly [S in NonNullable<V>]?: string }
  : NonNullable<V> extends readonly (infer I)[]
    ? DraftValueLabels<I>
    : never;
/**
 * A `TextVariant` from `@sempods/client-sdk/edit`, recognised by its exact
 * shape, so apps keep it in their drafts as read.
 */
function isTextVariant(value: object): value is TextVariant {
  const v = value as Record<string, unknown>;
  return (
    Object.keys(v).length === 4 &&
    (v.language === null || typeof v.language === 'string') &&
    (v.value === null || typeof v.value === 'string') &&
    Array.isArray(v.values) &&
    v.values.every((item) => typeof item === 'string') &&
    typeof v.ambiguous === 'boolean'
  );
}
/**
 * One compared value. Missing (`undefined`, `null`, no items, a variant
 * without values) and empty text read differently; a text variant keeps its
 * language and shows every value of a conflict; other structures show their
 * parts instead of `[object Object]`.
 */
function Shown({
  value,
  seen = [],
  names,
}: {
  readonly value: unknown;
  readonly seen?: readonly object[];
  /** The app's names for this string value, or for a list's string items. */
  readonly names?: ValueLabels | undefined;
}) {
  const { messages, locale, timeZone } = useSdkLocale();
  const m = messages.controls;
  const none = <span className="sp-sdk-none">{m.noValue ?? '—'}</span>;
  const text = (v: string, language?: string | null) =>
    v === '' ? (
      <span className="sp-sdk-none">{m.emptyText ?? '""'}</span>
    ) : (
      <span lang={language ?? undefined}>{v}</span>
    );
  if (value === undefined || value === null) return none;
  const named =
    typeof value === 'string' && names && Object.hasOwn(names, value)
      ? names[value]
      : undefined;
  if (named !== undefined) return <span>{named}</span>;
  if (typeof value === 'string') return text(value);
  if (typeof value === 'boolean') return <>{value ? m.yes : m.no}</>;
  if (typeof value === 'number') return <>{exactNumber(value, locale)}</>;
  if (typeof value !== 'object') return <>{String(value)}</>;
  if (value instanceof Date) {
    // The locale's form only where it loses nothing: whole seconds, a
    // four-digit year, and the zone's offset, so the hour repeated when the
    // clocks go back cannot make two instants look alike. Otherwise ISO.
    const time = value.valueOf();
    const year = Number.isFinite(time) ? value.getUTCFullYear() : 0;
    return (
      <>
        {!Number.isFinite(time)
          ? String(value)
          : time % 1000 === 0 && year > 1000 && year < 9999
            ? new Intl.DateTimeFormat(locale, {
                dateStyle: 'medium',
                timeStyle: 'long',
                timeZone,
              }).format(value)
            : value.toISOString()}
      </>
    );
  }
  // A cycle cannot be shown; stop where it repeats.
  if (seen.includes(value)) return <>…</>;
  const inner = [...seen, value];
  if (isTextVariant(value)) {
    const tag = value.language !== null && (
      <span className="sp-sdk-tag"> · {value.language}</span>
    );
    if (value.values.length <= 1)
      return (
        <>
          {value.values.length === 0
            ? none
            : text(value.values[0]!, value.language)}
          {tag}
        </>
      );
    return (
      <>
        <span className="sp-sdk-conflict">
          {m.severalValues ?? '!'}
          {tag}
        </span>
        <ul>
          {value.values.map((v, i) => (
            <li key={i}>{text(v, value.language)}</li>
          ))}
        </ul>
      </>
    );
  }
  if (Array.isArray(value))
    return value.length === 0 ? (
      none
    ) : (
      <ul>
        {value.map((item, i) => (
          <li key={i}>
            <Shown value={item} seen={inner} names={names} />
          </li>
        ))}
      </ul>
    );
  const entries = Object.entries(value);
  return entries.length === 0 ? (
    none
  ) : (
    <dl>
      {entries.map(([key, v]) => (
        <div key={key}>
          <dt>{key}</dt>
          <dd>
            <Shown value={v} seen={inner} />
          </dd>
        </div>
      ))}
    </dl>
  );
}
/** One side's fields, as `UpdateNotice` shows the current version. */
export function Comparison({
  value,
  labels,
  valueLabels,
}: {
  readonly value: unknown;
  readonly labels?: FieldLabels | undefined;
  readonly valueLabels?: FieldValueLabels | undefined;
}) {
  const m = useSdkLocale().messages.controls;
  if (value === undefined) return <span>—</span>;
  if (value === null) return <p>{m.notPresent}</p>;
  if (!isRecord(value))
    return (
      <div>
        <Shown value={value} />
      </div>
    );
  return (
    <dl data-sempods-ui="comparison">
      {Object.keys(value).map((key) => (
        <div key={key}>
          <dt>{labels?.[key] ?? key}</dt>
          <dd>
            <Shown value={value[key]} names={valueLabels?.[key]} />
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** A value with fields: an object that is not a list or a date. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    !(value instanceof Date)
  );
}
/** What `Shown` reads as "No value". */
function nothing(value: unknown): boolean {
  if (value === undefined || value === null) return true;
  if (typeof value !== 'object' || value instanceof Date) return false;
  if (Array.isArray(value)) return value.length === 0;
  if (isTextVariant(value))
    return value.values.length === 0 && value.language === null;
  return Object.keys(value).length === 0;
}
/**
 * Whether two values read the same in a comparison, by `Shown`'s rules: no
 * value (missing, `null`, no items, an empty record, an untagged text variant
 * without values) is one value and differs from empty text; a text variant
 * compares its language and values; a date its instant; a number exactly.
 * Anything not shown to be equal differs: an extra row is safe, a hidden
 * difference is not.
 */
export function sameShown(
  a: unknown,
  b: unknown,
  seen: readonly object[] = [],
): boolean {
  if (Object.is(a, b)) return true;
  if (nothing(a) || nothing(b)) return nothing(a) && nothing(b);
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b) return false;
  if (seen.includes(a) || seen.includes(b)) return false;
  const inner = [...seen, a, b];
  if (a instanceof Date || b instanceof Date)
    return (
      a instanceof Date &&
      b instanceof Date &&
      Object.is(a.valueOf(), b.valueOf())
    );
  if (isTextVariant(a) || isTextVariant(b))
    return (
      isTextVariant(a) &&
      isTextVariant(b) &&
      a.language === b.language &&
      a.values.length === b.values.length &&
      a.values.every((value, i) => value === b.values[i])
    );
  if (Array.isArray(a) || Array.isArray(b))
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((item, i) => sameShown(item, b[i], inner))
    );
  const keys = Object.keys(a);
  const other = b as Record<string, unknown>;
  return (
    keys.length === Object.keys(b).length &&
    keys.every(
      (key) =>
        Object.hasOwn(b, key) &&
        sameShown((a as Record<string, unknown>)[key], other[key], inner),
    )
  );
}

/**
 * The rows of a review: every field of both sides in draft order, and the
 * ones that differ, the fields continuing keeps first. A draft without
 * fields (a custom definition) is one row, `null`.
 */
function compared(
  mine: unknown,
  current: unknown,
  edited: readonly string[] | undefined,
): {
  readonly all: readonly (string | null)[];
  readonly differing: readonly (string | null)[];
} {
  if (!isRecord(mine) || !isRecord(current))
    return { all: [null], differing: sameShown(mine, current) ? [] : [null] };
  const all = [...new Set([...Object.keys(mine), ...Object.keys(current)])];
  const differing = all.filter((key) => !sameShown(mine[key], current[key]));
  return {
    all,
    differing: edited
      ? [
          ...differing.filter((key) => edited.includes(key)),
          ...differing.filter((key) => !edited.includes(key)),
        ]
      : differing,
  };
}
/** One field's two values, labelled per value so both layouts read alike. */
function Pair({
  mine,
  current,
  names,
}: {
  readonly mine: unknown;
  readonly current: unknown;
  readonly names: ValueLabels | undefined;
}) {
  const m = useSdkLocale().messages.controls;
  return (
    <dl className="sp-sdk-pair">
      <div>
        <dt>{m.mine}</dt>
        <dd>
          <Shown value={mine} names={names} />
        </dd>
      </div>
      <div>
        <dt>{m.current}</dt>
        <dd>
          <Shown value={current} names={names} />
        </dd>
      </div>
    </dl>
  );
}

/** Rows of fields with both values; the column titles show in two columns. */
function Rows({
  keys,
  caption,
  mine,
  current,
  edited,
  labels,
  valueLabels,
}: {
  readonly keys: readonly string[];
  readonly caption?: string | undefined;
  readonly mine: Record<string, unknown>;
  readonly current: Record<string, unknown>;
  readonly edited: readonly string[] | undefined;
  readonly labels: FieldLabels | undefined;
  readonly valueLabels: FieldValueLabels | undefined;
}) {
  const m = useSdkLocale().messages.controls;
  return (
    <>
      <div className="sp-sdk-columns" data-caption={caption ? '' : undefined}>
        <span>{caption}</span>
        {/* Each value has its own label; these only title the columns. */}
        <span aria-hidden="true">{m.mine}</span>
        <span aria-hidden="true">{m.current}</span>
      </div>
      <dl data-sempods-ui="comparison">
        {keys.map((key) => (
          <div key={key}>
            <dt>{labels?.[key] ?? key}</dt>
            <dd>
              <Pair
                mine={mine[key]}
                current={current[key]}
                names={valueLabels?.[key]}
              />
              {/* Continuing keeps only the edited fields of the draft. */}
              {edited &&
                !edited.includes(key) &&
                !sameShown(mine[key], current[key]) && (
                  <p className="sp-sdk-note">
                    {m.keepsCurrent ?? `${m.continueMine}: ${m.current}`}
                  </p>
                )}
            </dd>
          </div>
        ))}
      </dl>
    </>
  );
}

/** A number per editor: another editor's review gets an alert of its own. */
const editorKeys = new WeakMap<object, number>();
let editorCount = 0;
function editorKey(editor: object): number {
  let key = editorKeys.get(editor);
  if (key === undefined) editorKeys.set(editor, (key = ++editorCount));
  return key;
}

/**
 * `ResourceEditor`'s review: a heading that names the decision, what the
 * comparison shows, the fields that differ (the full comparison on demand)
 * and the recovery actions, Continue last. The rows are fixed per compared
 * version; their values follow the draft. Nothing here writes: Continue,
 * the pod's version and checking again are the editor's own commands.
 *
 * Its explanation is an alert unless the heading read it: only the text the
 * heading had when it took the focus stays quiet, and only while that editor
 * is shown and the review stays visible.
 */
export function ReviewSection<D>({
  state,
  review,
  editor,
  waiting,
  section,
  heading,
  labels,
  valueLabels,
  onCheck,
  onTake,
  onContinue,
}: {
  readonly state: EditState<D>;
  /** The state's review. */
  readonly review: Review<D>;
  /** The editor shown: another one's review is announced. */
  readonly editor: object;
  /**
   * The person's own save or delete is still to move the focus to the
   * heading: nothing is announced before it tried.
   */
  readonly waiting: boolean;
  readonly section: RefObject<HTMLElement | null>;
  readonly heading: RefObject<HTMLHeadingElement | null>;
  readonly labels: FieldLabels | undefined;
  readonly valueLabels: FieldValueLabels | undefined;
  readonly onCheck: () => void;
  readonly onTake: () => void;
  readonly onContinue: () => void;
}) {
  const m = useSdkLocale().messages.controls;
  const id = useId();
  const { current } = review;
  const read = current !== undefined && current !== null;
  // The differing rows of this compared version, kept while the person
  // edits, so a row never moves away under the cursor. Object.is: a whole
  // value of NaN is the same compared version on every render.
  const [fixed, setFixed] = useState<{
    readonly current: unknown;
    readonly differing: readonly (string | null)[];
  } | null>(null);
  // What the comparison shows now: the texts and actions follow it.
  const live = read ? compared(state.draft, current, review.edited) : null;
  let differing = fixed?.differing ?? [];
  if (live && (fixed === null || !Object.is(fixed.current, current))) {
    differing = live.differing;
    setFixed({ current, differing });
  }
  const differs = !!live && live.differing.length > 0;
  // The pod shows what the unconfirmed write submitted; the draft may have
  // changed since.
  const observed = review.kind === 'unconfirmed' && review.desiredObserved;
  // A catalog without the 0.10.0 texts falls back to the earlier ones.
  const kind = review.kind === 'unconfirmed' ? m.unconfirmed : m.changed;
  const title =
    current === null
      ? (m.reviewAbsent ?? m.notPresent)
      : review.kind === 'unconfirmed'
        ? (m.reviewUnconfirmed ?? kind)
        : review.intent === 'remove'
          ? (m.reviewRemoveChanged ?? kind)
          : (m.reviewChanged ?? kind);
  const text =
    current === undefined
      ? (m.currentUnknown ?? kind)
      : current === null
        ? m.notPresent
        : observed
          ? (m.matchesDraft ?? kind)
          : review.kind === 'unconfirmed'
            ? kind
            : // A newer version whose shown fields match the draft.
              differs
              ? kind
              : (m.noVisibleDifference ?? kind);
  // Continuing or taking the pod's version changes something.
  const choice = observed || review.kind !== 'unconfirmed' ? differs : read;
  const hint = choice && m.continueHint;
  // The text the heading read as its description when it took the focus,
  // until it first changes: from then on every text (a check, typing, the
  // first text again) and another editor is announced.
  const [heard, setHeard] = useState<{
    readonly editor: object;
    readonly text: string;
  } | null>(null);
  if (heard && (heard.editor !== editor || heard.text !== text)) setHeard(null);
  // Hidden (`<Activity>`), the heading lost the focus it read the text with:
  // shown again, the review is announced.
  useEffect(() => {
    if (!hasFocus(heading.current)) setHeard(null);
  }, [heading]);
  const quiet = waiting || (heard?.editor === editor && heard.text === text);
  const whole = read && (!isRecord(state.draft) || !isRecord(current));
  const rows = (keys: readonly (string | null)[], caption?: string) =>
    whole ? (
      <Pair mine={state.draft} current={current} names={undefined} />
    ) : (
      <Rows
        keys={keys as readonly string[]}
        caption={caption}
        mine={state.draft as Record<string, unknown>}
        current={current as Record<string, unknown>}
        edited={review.edited}
        labels={labels}
        valueLabels={valueLabels}
      />
    );
  const saving = state.phase === 'saving';
  return (
    <section
      ref={section}
      data-sempods-ui="review"
      aria-labelledby={`${id}-heading`}
    >
      {/* Describes the heading, which takes the focus of the person's own
          step: the review's region passes no description to it. */}
      <h3
        ref={heading}
        id={`${id}-heading`}
        tabIndex={-1}
        aria-describedby={hint ? `${id}-text ${id}-hint` : `${id}-text`}
        onFocus={() => setHeard({ editor, text })}
      >
        {title}
      </h3>
      {/* Announced unless the heading read it; a new element, so a review
          that its heading does not read after all, whose text changes later,
          or of another editor, is announced. */}
      <p
        key={quiet ? 'focused' : `alert-${editorKey(editor)}`}
        id={`${id}-text`}
        role={quiet ? undefined : 'alert'}
      >
        {text}
      </p>
      {hint && <p id={`${id}-hint`}>{hint}</p>}
      {read &&
        (whole
          ? rows([null])
          : differing.length > 0 && rows(differing, m.differing))}
      {live && !whole && (
        <details open={differing.length === 0 || undefined}>
          <summary>{m.allFields ?? `${m.mine} · ${m.current}`}</summary>
          {rows(live.all)}
        </details>
      )}
      {/* As the SDK's confirmations: checking first, Continue last. */}
      <div className="sp-sdk-actions">
        <button
          className={current === undefined ? 'sp-sdk-primary' : undefined}
          disabled={saving}
          onClick={onCheck}
        >
          {m.compare}
        </button>
        {read && (!observed || differs) && (
          <button disabled={!state.canDiscard} onClick={onTake}>
            {m.takeCurrent ?? m.discard}
          </button>
        )}
        <button
          className={current === undefined ? undefined : 'sp-sdk-primary'}
          disabled={saving || current === undefined}
          onClick={onContinue}
        >
          {current === null ? m.acknowledge : m.continueMine}
        </button>
      </div>
    </section>
  );
}
