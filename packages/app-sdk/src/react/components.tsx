import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import type {
  ResourceEditor as Editor,
  SaveOutcome,
  RemoveOutcome,
} from '@sempods/client-sdk/edit';
import {
  useStartCount,
  type FieldUpdate,
  type FieldUpdateNotice,
  type MutationOutcome,
} from './hooks.js';
import type { ContextResource, ContextUpdate } from './context-update.js';
import { useAppState, useWorkflowAccess } from './app.js';
import { useSdkLocale } from './locale.js';
import { describeFailure, type SdkMessages } from '../locale.js';
import type { SessionFact } from '../runtime/types.js';
import { shownData, type LoadState } from '../authoring/load.js';
import { knownContexts } from './access-presentation.js';
import { accessUnconfirmed } from './requested-access.js';
import { SdkStyles } from './styles.js';
import { ConfirmDialog } from './confirm.js';
import { hasFocus } from './focus.js';
import { startCount, succeeded } from '../authoring/changes.js';
import { editorTarget } from '../authoring/editor.js';
import type { WriteOnlyRecovery } from '../authoring/creation-lane.js';
import {
  Comparison,
  ReviewSection,
  type DraftValueLabels,
  type FieldLabels,
  type FieldValueLabels,
} from './comparison.js';

export type { FieldLabels, FieldValueLabels } from './comparison.js';

function Notice({
  children,
  role = 'status',
}: {
  readonly children: ReactNode;
  readonly role?: 'status' | 'alert';
}) {
  return (
    <>
      <SdkStyles />
      <p data-sempods-ui="notice" role={role}>
        {children}
      </p>
    </>
  );
}

export function UpdateNotice({
  outcome,
  onCheck,
  onAcknowledge,
  writeOnly,
  current,
  unreadable,
  checked: suppliedChecked,
  labels,
  valueLabels,
  quiet = false,
}: {
  /**
   * Shows nothing for a confirmed success (`saved`, `created`, `removed`),
   * for example when the changed row is the confirmation. Refusals,
   * conflicts, a save beside another change and unconfirmed outcomes still
   * show with their controls.
   */
  readonly quiet?: boolean;
  /** Successfully read domain data, null for observed absence; undefined until compared. */
  readonly current?: unknown;
  /** Compared: the resource is present, but the definition cannot read it. */
  readonly unreadable?: boolean;
  /**
   * Authoritative acknowledgement eligibility, supplied by mutation/creation
   * notices. When omitted, a successful local onCheck enables acknowledgement.
   */
  readonly checked?: boolean;
  /**
   * Field display names for the comparison. Values are shown as described
   * for `ResourceEditor`'s review comparison.
   */
  readonly labels?: FieldLabels;
  /** The app's names for field values, as for `ResourceEditor`. */
  readonly valueLabels?: FieldValueLabels;
  readonly onCheck?: () => Promise<boolean>;
  readonly onAcknowledge?: () => void;
  /** Recovery supplied by useCreation for an entry sent without read access. */
  readonly writeOnly?: WriteOnlyRecovery;
  readonly outcome:
    MutationOutcome<unknown> | SaveOutcome | RemoveOutcome | null | undefined;
}) {
  const m = useSdkLocale().messages.controls;
  const [comparison, setComparison] = useState({
    outcome,
    checked: false,
    checking: false,
  });
  if (comparison.outcome !== outcome)
    setComparison({ outcome, checked: false, checking: false });
  const checked =
    suppliedChecked ?? (comparison.outcome === outcome && comparison.checked);
  const checking = comparison.outcome === outcome && comparison.checking;
  if (!outcome) return null;
  if (outcome.kind === 'unconfirmed' && writeOnly) {
    const occupied = 'occupied' in outcome && outcome.occupied;
    return (
      <section data-sempods-ui="notice">
        <SdkStyles />
        <p role="alert">
          {occupied ? m.submissionOccupied : m.submissionUnconfirmed}
        </p>
        <div className="sp-sdk-actions">
          {!occupied && writeOnly.onSendAgain && (
            <button type="button" onClick={writeOnly.onSendAgain}>
              {m.sendAgain}
            </button>
          )}
          <button type="button" onClick={writeOnly.onClose}>
            {m.close}
          </button>
        </div>
      </section>
    );
  }
  if (
    quiet &&
    (outcome.kind === 'created' ||
      outcome.kind === 'removed' ||
      (outcome.kind === 'saved' &&
        !('alongside' in outcome && outcome.alongside)))
  )
    return null;
  const text =
    outcome.kind === 'saved'
      ? 'alongside' in outcome && outcome.alongside
        ? m.alongside
        : m.saved
      : outcome.kind === 'created'
        ? m.created
        : outcome.kind === 'removed'
          ? m.removed
          : outcome.kind === 'exists'
            ? m.exists
            : outcome.kind === 'unconfirmed'
              ? m.unconfirmed
              : outcome.kind === 'changed-on-pod' || outcome.kind === 'review'
                ? m.changed
                : m.notSaved;
  const uncertain =
    outcome.kind === 'unconfirmed' || outcome.kind === 'changed-on-pod';
  const success =
    outcome.kind === 'saved' ||
    outcome.kind === 'created' ||
    outcome.kind === 'removed';
  return (
    <section data-sempods-ui="notice">
      <SdkStyles />
      {/* Problems and uncertain outcomes are announced at once. */}
      <p role={success ? 'status' : 'alert'}>{text}</p>
      {uncertain && (current !== undefined || unreadable) && (
        <section aria-label={m.current}>
          <h3>{m.current}</h3>
          {unreadable ? (
            <p>{m.unreadable}</p>
          ) : current === null ? (
            <p>{m.notPresent}</p>
          ) : (
            <Comparison
              value={current}
              labels={labels}
              valueLabels={valueLabels}
            />
          )}
        </section>
      )}
      <div className="sp-sdk-actions">
        {uncertain && onCheck && (
          <button
            disabled={checking}
            onClick={async () => {
              const pending = { outcome, checked: false, checking: true };
              setComparison(pending);
              let checked = false;
              try {
                checked = await onCheck();
              } catch {
                // A failed comparison never authorizes acknowledgement.
              }
              // Only this check may settle its state; replaced outcomes/checks
              // keep their own progress and acknowledgement requirement.
              setComparison((current) =>
                current === pending
                  ? { ...pending, checked, checking: false }
                  : current,
              );
            }}
          >
            {m.compare}
          </button>
        )}
        {uncertain && onAcknowledge && (
          <button disabled={!checked || checking} onClick={onAcknowledge}>
            {m.acknowledge}
          </button>
        )}
      </div>
    </section>
  );
}
/**
 * The notices of unresolved writes whose row is not shown, for example a task
 * deleted elsewhere or filtered out, so their check and acknowledgement stay
 * reachable: `<UnresolvedNotices of={mutate} shown={list.data?.items} />`,
 * or for an overview `<UnresolvedNotices of={overview} shown={list.data?.items} />`
 * with `useContextUpdate` and `usePodList`.
 */
export function UnresolvedNotices<D>(
  props:
    | {
        readonly of: Pick<FieldUpdate<D>, 'unresolved' | 'for'>;
        /** The rows on screen; their notices show with them. */
        readonly shown: readonly { readonly iri: string }[] | undefined;
      }
    | {
        readonly of: Pick<ContextUpdate<D>, 'unresolved' | 'for'>;
        /**
         * The overview items on screen; their notices show with them. A row
         * bound to its own connection passes it as for `for(item)`.
         */
        readonly shown:
          | readonly {
              readonly connection?: string;
              readonly context: string;
              readonly snapshot: { readonly iri: string };
            }[]
          | undefined;
      },
) {
  // One key per resource: its IRI, or its connection, Context and IRI in an
  // overview, so the same subject in two Pods is two resources.
  const entries = (props.of.unresolved as readonly Unresolved[]).map(
    (entry) => ({ entry, key: keyOf(entry) }),
  );
  const rows = new Set(
    (props.shown ?? []).map((row) =>
      'snapshot' in row
        ? keyOf({
            ...(row.connection !== undefined
              ? { connection: row.connection }
              : {}),
            context: row.context,
            iri: row.snapshot.iri,
          })
        : row.iri,
    ),
  );
  const notice = props.of.for as (entry: Unresolved) => {
    readonly notice: FieldUpdateNotice<D>;
  };
  return (
    <>
      {entries
        .filter(({ key }) => !rows.has(key))
        .map(({ entry, key }) => (
          <UpdateNotice key={key} {...notice(entry).notice} />
        ))}
    </>
  );
}
type Unresolved = string | ContextResource;
const keyOf = (entry: Unresolved) =>
  typeof entry === 'string'
    ? entry
    : `${entry.connection ?? ''}\n${entry.context} ${entry.iri}`;
/**
 * What a read is doing when its data does not say it: loading before any
 * data, a failed refresh (its error, a note when kept data is still shown,
 * and a retry), a cancelled or unavailable read (with a retry) and list
 * entries that cannot be shown. Renders nothing for ready data otherwise.
 * Takes the result of `useList`, `useLoad`, `usePodLoad` or `usePodList`:
 * `<LoadNotice {...list} />`. For `usePodList` it also says how many of the
 * Contexts could not be read, with a retry of just those.
 */
export function LoadNotice({
  state,
  reload,
  contexts,
}: {
  readonly state: LoadState<unknown>;
  readonly reload?: () => unknown;
  /** Per-Context reads of an overview (`usePodList`). */
  readonly contexts?: readonly {
    readonly state: LoadState<unknown>;
    readonly problem: unknown;
    readonly retry: () => void;
  }[];
}) {
  const { messages: m, error, format } = useSdkLocale();
  const c = m.controls;
  const shown = shownData(state);
  const skipped =
    shown !== null &&
    typeof shown === 'object' &&
    'skipped' in shown &&
    typeof shown.skipped === 'number'
      ? shown.skipped
      : 0;
  // Contexts an overview found but could not read: the others are shown.
  const missing =
    contexts?.filter(
      (context) =>
        context.problem !== null ||
        context.state.kind === 'failed' ||
        context.state.kind === 'cancelled' ||
        context.state.kind === 'unavailable',
    ) ?? [];
  const partial =
    missing.length > 0 && shown !== undefined ? (
      <section data-sempods-ui="notice">
        <SdkStyles />
        <p role="alert">
          {m.partialRead!(missing.length, contexts!.length, format)}
        </p>
        <div className="sp-sdk-actions">
          <button onClick={() => missing.forEach((context) => context.retry())}>
            {c.retry}
          </button>
        </div>
      </section>
    ) : null;
  const unshown =
    skipped > 0 ? <Notice>{m.skipped!(skipped, format)}</Notice> : null;
  // An overview whose first reads have not all answered is still loading,
  // also when some rows show; a background refresh of shown rows is not.
  const starting =
    contexts?.some(
      (context) =>
        context.state.kind === 'loading' &&
        shownData(context.state) === undefined,
    ) ?? false;
  if (state.kind === 'loading')
    return shown === undefined ? (
      <Notice>{c.loading}</Notice>
    ) : (
      <>
        {starting && <Notice>{c.loading}</Notice>}
        {partial}
        {unshown}
      </>
    );
  if (state.kind === 'ready')
    return (
      <>
        {partial}
        {unshown}
      </>
    );
  const text =
    state.kind === 'failed'
      ? `${error(state.error)}${shown === undefined ? '' : ` ${c.stale}`}`
      : state.kind === 'cancelled'
        ? c.loadCancelled
        : c.loadUnavailable;
  return (
    <section data-sempods-ui="notice">
      <SdkStyles />
      <p role={state.kind === 'failed' ? 'alert' : 'status'}>{text}</p>
      {reload && (
        <div className="sp-sdk-actions">
          <button onClick={() => void reload()}>{c.retry}</button>
        </div>
      )}
    </section>
  );
}
/**
 * Why an ended session is unusable. An interrupted sign-in is found at startup,
 * before any draft. Next to a sign-in action, which navigates away, an expired
 * session keeps none either, and the protocol cause is shown when kept.
 */
export function endedMessage(
  session: Extract<SessionFact, { readonly kind: 'ended' }>,
  m: SdkMessages,
  signingIn = false,
  /** Its failure answers a request for named access (`accessUnconfirmed`). */
  unconfirmed = false,
) {
  if (session.restorable) return m.controls.unreachable ?? m.controls.readLost;
  if (unconfirmed && m.controls.accessUnconfirmed)
    return m.controls.accessUnconfirmed;
  if (signingIn && session.failure)
    return describeFailure(m.errors, session.failure);
  return session.problem === 'interrupted' ||
    (signingIn && session.problem === 'expired')
    ? m.controls.signInRequired
    : m.controls.readLost;
}
/**
 * Explains current access limitations. Failed sign-out retry advice belongs
 * beside the action in AppAccess or custom controls. While the page
 * leaves for a sign-in (`leaving`) nothing was lost, so it shows nothing.
 */
export function AccessNotice({
  only,
}: {
  /**
   * `write`: only say that the target is read-only, for an app that renders
   * `AppAccess`, which already explains the other states.
   */
  readonly only?: 'write';
} = {}) {
  const access = useWorkflowAccess();
  const { preset } = useAppState();
  const { messages: m, format } = useSdkLocale();
  const c = access.connection;
  if (only === 'write')
    return access.read && !access.write ? (
      <Notice>{m.controls.readOnly}</Notice>
    ) : null;
  if (!c) return <Notice>{m.controls.noTarget}</Notice>;
  if (c.session.kind === 'leaving') return null;
  // A connection reading without a token is explained like a signed-in one:
  // its access follows the catalogue (read-only, as a rule).
  if (c.reading === null)
    return (
      <Notice>
        {c.session.kind === 'ended'
          ? endedMessage(c.session, m)
          : c.session.kind === 'signed-out'
            ? m.controls.signInRequired
            : m.controls.readLost}
      </Notice>
    );
  if (c.missingRequiredScopes.length)
    return <Notice>{m.missingScopes(c.missingRequiredScopes, format)}</Notice>;
  if (c.catalogue.kind === 'failed') return <Notice>{m.catalogueError}</Notice>;
  // A reload that still has the earlier Contexts is not unknown access.
  if (!knownContexts(c.catalogue)) return <Notice>{m.cataloguePending}</Notice>;
  if (!c.selectedContext)
    return (
      <Notice>
        {preset?.podUrl === c.podUrl && preset.contextIri
          ? m.controls.presetContextUnavailable
          : m.controls.noTarget}
      </Notice>
    );
  if (!access.read) return <Notice>{m.controls.readLost}</Notice>;
  if (!access.write) return <Notice>{m.controls.readOnly}</Notice>;
  return null;
}
/**
 * The outcome of a returning sign-in that failed or was cancelled, with its
 * protocol cause when the runtime kept one: a thin view of the callback's
 * access prompt. The gate renders it; custom layouts may place it themselves
 * or render the prompt (`AccessPrompt`). It clears once the person dismisses
 * that prompt, selects another connection, disconnects or forgets one or
 * starts a sign-in (`callbackNotice`). Renders nothing otherwise.
 */
export function CallbackNotice() {
  const state = useAppState();
  const { messages } = useSdkLocale();
  const interaction = state.startup?.interaction;
  if (!state.callbackNotice) return null;
  // A declined re-authorization changed nothing: a status, not an error.
  if (interaction === 'cancelled' && state.startup?.resumed)
    return (
      <Notice>
        {messages.controls.sharingUnchanged ??
          messages.controls.signInCancelled}
      </Notice>
    );
  const { failure, attemptConnectionId } = state.startup ?? {};
  return (
    <Notice role="alert">
      {interaction === 'cancelled'
        ? messages.controls.signInCancelled
        : messages.controls.accessUnconfirmed &&
            accessUnconfirmed(state, attemptConnectionId, failure)
          ? messages.controls.accessUnconfirmed
          : failure
            ? describeFailure(messages.errors, failure)
            : messages.controls.failure}
    </Notice>
  );
}
/**
 * The element a key went to inside `own`, or null when the key belongs to
 * an active IME composition, a handler that already took it, or a nested
 * dialog or portal (a date chooser, the SDK's own confirmations), which
 * handle their keys first.
 */
function ownKey(
  event: KeyboardEvent,
  own: HTMLElement | null,
): HTMLElement | null {
  if (event.nativeEvent.isComposing || event.defaultPrevented) return null;
  const target = event.target as HTMLElement;
  const nested = target.closest(
    'dialog, [role="dialog"], [role="alertdialog"], [popover]',
  );
  if (!own?.contains(target) || (nested && own.contains(nested))) return null;
  return target;
}

/**
 * Focuses the first control in `roots` that Tab reaches, skipping hidden and
 * inert ones, an explicit negative `tabindex` and any whose focus the engine
 * refuses (not rendered); false if none took it. An editing host reports
 * tabIndex -1 without the attribute, yet Tab reaches it.
 */
function focusFirst(...roots: readonly (HTMLElement | null)[]): boolean {
  for (const root of roots) {
    const controls = root?.querySelectorAll<HTMLElement>(
      'input, select, textarea, button, a[href], [tabindex], [contenteditable]:not([contenteditable="false"])',
    );
    for (const control of controls ?? []) {
      if (
        (control.hasAttribute('tabindex') && control.tabIndex < 0) ||
        control.matches(':disabled') ||
        (control instanceof HTMLInputElement && control.type === 'hidden') ||
        control.closest('[hidden], [inert]')
      )
        continue;
      control.focus();
      if (hasFocus(control)) return true;
    }
  }
  return false;
}

/** Default save/delete/review UI; children supply only domain fields.
 * Delete asks first in a modal dialog, like the leave confirmation: only its
 * Delete sends one conditional DELETE of the version shown. Any later editor state (an edit, a read, another
 * subject) withdraws the question; cancel or Escape keeps draft and target.
 * The actions read Delete, Check again (while blocked), Cancel or Discard
 * changes, then Save, in DOM order as the SDK's confirmations.
 * A conflicting or unconfirmed write opens a review before the fields
 * (`data-sempods-ui="review"`), named by its heading: the fields that differ,
 * all fields on demand, then Check current version, Use the pod's version
 * and Continue with my changes, which stay in view while the review is.
 * After the person's own Save or Delete its heading scrolls to the top and
 * takes the focus, reading the explanation; any other review, also one whose
 * heading did not take the focus, is announced instead and takes none.
 * Continue moves the focus to Save, Use the pod's version to the first
 * field.
 * Success feedback retires with any later editor state and, for an editor from
 * `useResourceEditor`, when another write on the same target starts.
 * Inline scoped --sempods-* styles cover controls and comparisons without changing
 * draft/review lifetime. Host app content outside this editor is not styled.
 */
export function ResourceEditor<D, U = D>({
  editor,
  children,
  onChanged,
  labels,
  valueLabels,
  quiet = false,
  onClose,
  presentation,
}: {
  /** As for `UpdateNotice`: no message for a confirmed save or delete. */
  readonly quiet?: boolean;
  /**
   * An editor that opens in place, for example in a list row: Cancel
   * discards and closes, and a confirmed save or delete closes it, as the
   * changed row is the confirmation. Escape in the fields or on the
   * editor's buttons closes too, but asks first
   * ("Discard unsaved changes?") when the draft has changes, like closing
   * the row or an enclosing app dialog; it never reaches that dialog, and a
   * nested dialog or popover inside the fields keeps its own Escape.
   * Refusals, conflicts and unconfirmed answers keep it open. Pass the
   * guarded selection reset, `() => select(null)`.
   */
  readonly onClose?: () => unknown;
  /**
   * How the editor is framed; it does not change what Cancel, Escape, save or
   * delete do. `'card'` is the quiet tinted card, the default with `onClose`.
   * `'plain'` has no frame and a fixed spacing: the fieldset's direct
   * children stack 12px apart, SDK inputs keep no trailing margin and the
   * actions start 24px below, for a routed screen or an app dialog that
   * already frames the form. Inside a host frame (`data-sempods-frame`, such
   * as app-ui's `ScreenDialog` content) the actions are the frame's footer:
   * a sticky row at its bottom edge whose divider spans the frame's padding
   * (`--sempods-frame-left`, `--sempods-frame-right`,
   * `--sempods-frame-bottom`, on `--sempods-frame-bg`) and whose actions
   * line up with the fields; below 20rem high it scrolls with the content.
   * There each save or delete outcome, a problem, and a review that a read
   * opens scroll into view without taking the focus; the review's actions
   * stay above the footer.
   * Omitted without `onClose`: the editor is unframed with the shared field
   * spacing, as before.
   */
  readonly presentation?: 'card' | 'plain';
  readonly editor: Editor<D, U> | null;
  readonly children: (draft: D, change: (draft: U) => void) => ReactNode;
  readonly onChanged?: () => void;
  /**
   * Field display names for the review comparison: the fields that differ,
   * then on demand every field of the draft and of the current version, each
   * draft value beside the current one. Values are localized; a
   * `TextVariant` from `@sempods/client-sdk/edit` shows its language tag and,
   * for several values in one language, each of them; no value (missing,
   * `null`, empty list) reads apart from empty text; lists and nested objects
   * show their parts. Keep such structured values in the draft as read.
   */
  readonly labels?: { readonly [K in keyof D]?: string };
  /**
   * The app's names for enumerated values in the comparison, by field and
   * exact string value, also for the string items of a list:
   * `{ status: { open: 'Open', done: 'Done' } }`, as the form's own select
   * shows them. The draft keeps its codes; an unlisted value shows as it is.
   */
  readonly valueLabels?: { readonly [K in keyof D]?: DraftValueLabels<D[K]> };
}) {
  const m = useSdkLocale().messages.controls;
  const [feedback, setFeedback] = useState<{
    editor: Editor<D, U>;
    state: Editor<D>['state'];
    outcome: SaveOutcome | RemoveOutcome;
    /** The target's start count at this operation's own start. */
    start: number;
  } | null>(null);
  // The editor state the person was asked about; any newer state withdraws it.
  const [confirming, setConfirming] = useState<Editor<D>['state'] | null>(null);
  // Likewise for Escape with unsaved changes: discard only after a yes.
  const [closing, setClosing] = useState<Editor<D>['state'] | null>(null);
  const section = useRef<HTMLElement>(null);
  const fieldset = useRef<HTMLFieldSetElement>(null);
  const removeButton = useRef<HTMLButtonElement>(null);
  const saveButton = useRef<HTMLButtonElement>(null);
  const actions = useRef<HTMLDivElement>(null);
  const view = editor ? editorTarget(editor) : undefined;
  const starts = useStartCount(view);
  const asking =
    confirming !== null && confirming === editor?.state && confirming.canRemove;
  const askingClose = closing !== null && closing === editor?.state;
  // Each save or delete outcome with a notice, so pressing Save again brings
  // its message back into view even when it reads the same.
  const [outcomes, setOutcomes] = useState(0);
  const problemAlert = useRef<HTMLParagraphElement>(null);
  const reviewSection = useRef<HTMLElement>(null);
  const reviewHeading = useRef<HTMLHeadingElement>(null);
  // The editor whose own save or delete is in flight, and then (`done`)
  // until the next focus step ran, normally the one to the review it
  // opened: such a review waits for its heading, unannounced. Any other
  // review, and one whose heading did not take the focus after all, is
  // announced (see ReviewSection).
  const [acting, setActing] = useState<{
    readonly editor: Editor<D, U>;
    readonly done: boolean;
  } | null>(null);
  // Where the person's own step moves the focus, once, after the render
  // that shows its target, if that editor is still the one shown; `shown`
  // brings a review it opened without the focus into a host frame's view.
  const [focusing, setFocusing] = useState<{
    readonly to: 'review' | 'save' | 'field' | 'shown';
    readonly editor: Editor<D, U>;
  } | null>(null);
  // Continuing is announced until the next editor state.
  const [continued, setContinued] = useState<Editor<D>['state'] | null>(null);
  const ready = !!editor && editor.state.phase !== 'loading';
  const problemKind = editor?.state.problem?.kind;
  const reviewKind = editor?.state.review?.kind;
  const shown = useRef({ editor, outcomes, problemKind, reviewKind, focusing });
  // Set while effects are disconnected (`<Activity mode="hidden">`, an
  // unmount): a message that arrived meanwhile shows as it is on reveal.
  const disconnected = useRef(false);
  useEffect(
    () => () => {
      disconnected.current = true;
    },
    [],
  );
  // The person's own step moves the focus: a review that their Save or
  // Delete opened to its heading, scrolled to the top of its scroll
  // container; Continue to Save (or the first field while Save is
  // unavailable), the pod's version to the first field. A review their step
  // opened without being its outcome comes into a host frame's view.
  // In a host frame the plain editor's actions stay at its bottom edge while
  // the fields scroll, so a message that appears (an outcome after a Save
  // pressed mid-scroll, a review a read opened, a lost read) could stay below
  // the visible part or under the actions: the newest one scrolls into view,
  // gently unless motion is reduced, and the focus stays where it is. Only a
  // new outcome or a change of kind scrolls; typing during a review or
  // comparing again does not.
  useEffect(() => {
    const before = shown.current;
    shown.current = { editor, outcomes, problemKind, reviewKind, focusing };
    const revealed = disconnected.current;
    disconnected.current = false;
    const root = section.current;
    const step = focusing !== before.focusing ? focusing : null;
    // A finished save or delete stops waiting once a focus step ran: the
    // one to its review, or any step that replaced it before it ran (a
    // Continue in the same batch). Its review is announced unless the
    // heading took the focus.
    const ended = () => setActing((a) => (a?.done ? null : a));
    // A reveal, or another editor, shows what it kept, as on a first render:
    // it takes no focus and scrolls nothing. A review whose heading was to
    // take the focus is announced instead.
    if (
      revealed ||
      before.editor !== editor ||
      (step && step.editor !== editor) ||
      !ready ||
      !root
    ) {
      if (step) ended();
      return;
    }
    const still = root.ownerDocument.defaultView?.matchMedia?.(
      '(prefers-reduced-motion: reduce)',
    ).matches;
    // `container` keeps outer documents still where supported; an engine
    // without scrollIntoView (a test DOM) shows the message where it is.
    const scroll = (
      target: Element | null | undefined,
      block: 'start' | 'nearest',
    ) => {
      const options: ScrollIntoViewOptions & {
        container?: 'all' | 'nearest';
      } = { block, behavior: still ? 'auto' : 'smooth', container: 'nearest' };
      target?.scrollIntoView?.(options);
    };
    const framed =
      presentation === 'plain' && !!root.closest('[data-sempods-frame]');
    if (step) {
      if (step.to === 'review') {
        const heading = reviewHeading.current;
        heading?.focus({ preventScroll: true });
        if (hasFocus(heading)) scroll(heading, 'start');
        // Announced instead, and still brought into a host frame's view.
        else if (framed) scroll(reviewSection.current, 'nearest');
      } else if (step.to === 'shown') {
        // Before the step's outcome notice: the review is the newer message.
        if (framed) scroll(reviewSection.current, 'nearest');
      } else {
        const save = saveButton.current;
        if (step.to === 'save' && save && !save.disabled) save.focus();
        else focusFirst(fieldset.current, actions.current);
      }
      ended();
      return;
    }
    if (!framed) return;
    scroll(
      outcomes !== before.outcomes
        ? root.querySelector(':scope > [data-sempods-ui="notice"]')
        : reviewKind &&
            reviewKind !== before.reviewKind &&
            acting?.editor !== editor
          ? reviewSection.current
          : problemKind && problemKind !== before.problemKind
            ? problemAlert.current
            : null,
      'nearest',
    );
  }, [
    editor,
    ready,
    presentation,
    outcomes,
    problemKind,
    reviewKind,
    focusing,
    acting,
  ]);
  // In a host frame the plain editor's actions are the frame's footer, which
  // wraps to more rows when they do not fit: its height. The frame keeps a
  // focused field clear of it (`--sempods-frame-footer`), and the review's
  // actions stick above it (`--sp-footer`).
  useEffect(() => {
    const root = section.current;
    const row = actions.current;
    const frame = root?.closest<HTMLElement>('[data-sempods-frame]');
    const Observer = root?.ownerDocument.defaultView?.ResizeObserver;
    if (!ready || presentation !== 'plain') return;
    if (!root || !row || !frame || !Observer) return;
    const measure = () => {
      const height = `${row.offsetHeight}px`;
      root.style.setProperty('--sp-footer', height);
      frame.style.setProperty('--sempods-frame-footer', height);
    };
    measure();
    // The border box: the frame's bottom padding is part of the footer.
    const observer = new Observer(measure);
    observer.observe(row, { box: 'border-box' });
    return () => {
      observer.disconnect();
      root.style.removeProperty('--sp-footer');
      frame.style.removeProperty('--sempods-frame-footer');
    };
  }, [presentation, ready]);
  if (!editor || editor.state.phase === 'loading')
    return <Notice>{m.loading}</Notice>;
  const state = editor.state;
  const act = async (action: () => Promise<SaveOutcome | RemoveOutcome>) => {
    setActing({ editor, done: false });
    let result: SaveOutcome | RemoveOutcome | undefined;
    let start: number;
    try {
      // A bound editor counts its own start synchronously in `action()`.
      const pending = action();
      start = view ? startCount(view) : 0;
      result = await pending;
    } finally {
      // Unless the review is the outcome, whose heading is to take the
      // focus, the step ends, also when the command throws: a review that
      // opened meanwhile (a read after the write found a newer version) is
      // announced. Another editor may be shown, and acting, by now.
      setActing((a) =>
        a?.editor !== editor
          ? a
          : result?.kind === 'review'
            ? { editor, done: true }
            : null,
      );
    }
    if (result.kind === 'review') {
      // The person's own decision: its heading takes the focus.
      setFocusing({ to: 'review', editor });
    } else {
      setOutcomes((n) => n + 1);
      // Such a review comes into a host frame's view instead of the notice.
      if (editor.state.review) setFocusing({ to: 'shown', editor });
    }
    // Review owns its own feedback. Success must not describe edits made
    // while saving; any later editor state also retires this feedback.
    setFeedback(
      result.kind === 'review' ||
        (result.kind === 'saved' && editor.state.dirty)
        ? null
        : { editor, state: editor.state, outcome: result, start },
    );
    if (succeeded(result)) onChanged?.();
    // Edits made while saving stay open (closing would ask about them).
    if (
      result.kind === 'removed' ||
      (result.kind === 'saved' && !editor.state.dirty)
    )
      onClose?.();
  };
  // Continue: the draft builds on the compared version; Save stores it.
  const resume = () => {
    const read = state.review?.current != null;
    editor.continueFromCurrent();
    if (editor.state.review) return;
    if (read && editor.state.dirty) setContinued(editor.state);
    setFocusing({ to: 'save', editor });
  };
  // The pod's version: the review's discard adopts the compared version.
  const take = () => {
    editor.discard();
    if (!editor.state.review) setFocusing({ to: 'field', editor });
  };
  const save = () => {
    if (editor.state.canSave) void act(() => editor.save());
  };
  // An explicit Cancel is the decision to discard; switching rows still asks.
  const cancel = () => {
    if (editor.state.canDiscard) editor.discard();
    void onClose?.();
  };
  return (
    <section
      ref={section}
      // Escape closes an editor in place from any of its controls, asking
      // first about unsaved changes, as closing its row or an app dialog does.
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || !onClose) return;
        if (!ownKey(event, section.current)) return;
        // Also keeps an enclosing app dialog from closing on this key.
        event.preventDefault();
        event.stopPropagation();
        if (state.dirty) setClosing(state);
        else cancel();
      }}
      data-sempods-ui="editor"
      // In place (a list row): a quiet card, see SdkStyles.
      data-inline={
        (presentation ?? (onClose ? 'card' : undefined)) === 'card'
          ? ''
          : undefined
      }
      data-presentation={presentation === 'plain' ? 'plain' : undefined}
    >
      <SdkStyles />
      {/* The decision comes first, in reading and tab order. Its alert is a
          direct child of this review section. */}
      {state.review ? (
        <ReviewSection
          state={state}
          review={state.review}
          editor={editor}
          waiting={acting?.editor === editor}
          section={reviewSection}
          heading={reviewHeading}
          labels={labels as FieldLabels | undefined}
          valueLabels={valueLabels as FieldValueLabels | undefined}
          onCheck={() => void editor.refresh()}
          onTake={take}
          onContinue={resume}
        />
      ) : (
        continued === state && m.continued && <p role="status">{m.continued}</p>
      )}
      {state.draft !== null && state.phase !== 'deleted' && (
        <fieldset
          ref={fieldset}
          style={{ border: 0, padding: 0, margin: 0 }}
          onKeyDown={(event) => {
            // Enter in a text field saves.
            if (event.key !== 'Enter') return;
            const field = ownKey(event, fieldset.current);
            if (
              field instanceof HTMLInputElement &&
              !['checkbox', 'radio', 'button', 'submit'].includes(field.type)
            ) {
              event.preventDefault();
              save();
            }
          }}
        >
          {children(state.draft, editor.change)}
        </fieldset>
      )}
      {state.problem && (
        <p ref={problemAlert} role="alert">
          {state.problem.kind === 'refused' ||
          state.problem.kind === 'unavailable'
            ? m.readLost
            : m.failure}
        </p>
      )}
      {/* Reading order as the confirmations: the independent Remove first and
          set apart, recovery next, then Cancel or Discard and Save last. */}
      <div ref={actions} className="sp-sdk-actions">
        <button
          ref={removeButton}
          className="sp-sdk-apart"
          disabled={!state.canRemove}
          onClick={() => setConfirming(state)}
        >
          {m.remove}
        </button>
        {state.phase === 'blocked' && (
          <button onClick={() => void editor.refresh()}>{m.refresh}</button>
        )}
        {onClose ? (
          <button onClick={cancel}>{m.cancel}</button>
        ) : (
          <button disabled={!state.canDiscard} onClick={() => editor.discard()}>
            {m.discard}
          </button>
        )}
        <button
          ref={saveButton}
          className="sp-sdk-primary"
          disabled={!state.canSave}
          onClick={save}
        >
          {m.save}
        </button>
      </div>
      {/* Only the dialog's Delete sends one conditional DELETE. */}
      <ConfirmDialog
        open={asking}
        ui="remove"
        returnFocus={removeButton}
        cancel={m.cancel}
        confirm={m.remove}
        onCancel={() => setConfirming(null)}
        onConfirm={() => {
          // Withdrawn first: a second press cannot send another DELETE.
          setConfirming(null);
          if (editor.state === confirming) void act(() => editor.remove());
        }}
      >
        <p>{m.confirmRemove ?? m.remove}</p>
      </ConfirmDialog>
      <ConfirmDialog
        open={askingClose}
        ui="leave"
        title={m.leaveTitle}
        cancel={m.stay}
        confirm={m.leave}
        onCancel={() => setClosing(null)}
        onConfirm={() => {
          setClosing(null);
          if (editor.state === closing) cancel();
        }}
      >
        <p>{m.leaveBody}</p>
      </ConfirmDialog>
      {!state.review && (
        <UpdateNotice
          quiet={quiet}
          outcome={
            feedback?.editor === editor &&
            feedback.state === state &&
            // Another write started on the target since this one retires it.
            !(succeeded(feedback.outcome) && feedback.start !== starts)
              ? feedback.outcome
              : null
          }
        />
      )}
    </section>
  );
}

/**
 * A delete button that asks first, with the dialog and texts of
 * `ResourceEditor`'s Delete: only the dialog's Delete calls `onRemove`, once,
 * as it was when the question opened. A row read again meanwhile does not
 * change what is removed, so a conditional delete of the version shown reports
 * a newer one as a conflict.
 * Pass the hook's check and command, for example
 * `disabled={!row.canMutate}` and `onRemove={row.remove}` for `row = mutate.for(item)`;
 * the outcome shows where the hook's notice is. A button that becomes disabled
 * while asking withdraws the question. Without children it is a quiet trash
 * icon (the kit's `DeleteIcon`, 1rem) with a 44px target, named Delete or
 * `label`; children replace the icon, `className` overrides its look.
 * `question` says what is deleted where the name alone does not, for example
 * the same title in two Contexts; it is captured with `onRemove`.
 */
export function RemoveButton({
  onRemove,
  disabled = false,
  label,
  question,
  className,
  children,
}: {
  readonly onRemove: () => unknown;
  readonly disabled?: boolean;
  /** Accessible name and tooltip, for example `Delete: ${title}`; the icon defaults to Delete. */
  readonly label?: string;
  /**
   * The dialog's question instead of the SDK's `confirmRemove`, for example
   * `Delete “${title}” from ${area}? This cannot be undone.`
   */
  readonly question?: string;
  readonly className?: string;
  /** The button's content instead of the trash icon, for example a text. */
  readonly children?: ReactNode;
}) {
  const m = useSdkLocale().messages.controls;
  // The action asked about, captured when the question opens.
  const [asking, setAsking] = useState<{
    readonly remove: () => unknown;
    readonly question: string | undefined;
  } | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  // Withdrawn for good: enabled again later, it does not reopen.
  if (asking && disabled) setAsking(null);
  // The icon shows for absent content (`undefined` or `null`), and then needs a name.
  const content = children ?? null;
  const name = label ?? (content === null ? m.remove : undefined);
  return (
    <>
      <SdkStyles />
      <button
        ref={button}
        type="button"
        data-sempods-ui="remove-button"
        className={className}
        aria-label={name}
        title={name}
        disabled={disabled}
        onClick={() => setAsking({ remove: onRemove, question })}
      >
        {content ?? trash}
      </button>
      <ConfirmDialog
        open={asking !== null}
        ui="remove"
        returnFocus={button}
        cancel={m.cancel}
        confirm={m.remove}
        onCancel={() => setAsking(null)}
        onConfirm={() => {
          // Withdrawn first: a second press cannot remove again.
          setAsking(null);
          if (asking) void asking.remove();
        }}
      >
        <p>{asking?.question ?? m.confirmRemove ?? m.remove}</p>
      </ConfirmDialog>
    </>
  );
}

// The kit's `DeleteIcon`, Lucide's `Trash2` (ISC; derived from Feather, MIT;
// see NOTICE), copied so the SDK needs no icon package: the same outline and
// 1rem, so it follows the root font size; an icon among children keeps its
// own size. app-ui's tests keep the two equal.
const trash = (
  <svg
    width="1rem"
    height="1rem"
    viewBox="0 0 24 24"
    aria-hidden="true"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <path d="M10 11v6" />
    <path d="M14 11v6" />
    <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" />
    <path d="M3 6h18" />
    <path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
  </svg>
);
