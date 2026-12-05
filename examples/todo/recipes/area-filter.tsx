import { useCallback, useEffect, useId, useState, type ReactNode } from 'react';
import {
  UnresolvedNotices,
  UpdateNotice,
  useApp,
  useAppState,
  useContextSources,
  useContextUpdate,
  useCreation,
  useSdkLocale,
  type ContextSource,
  type ContextSourceList,
  type ContextUpdate,
  type ContextUpdateItem,
  type PodContextGroup,
} from '@sempods/app-sdk/react';
import {
  ActionButton,
  Checkbox,
  Input,
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
  SourceBadge,
} from '@sempods/app-ui';
import { emptyTask, taskFields, type Task } from '../src/domain.js';
import {
  ConfirmRemoval,
  doneTasks,
  summary,
  useRemoveRows,
  type Remove,
} from './remove-rows.js';

/** A row as the app read it: its Context, and its connection unless the active one. */
export type AreaRow = ContextUpdateItem<Task>;
/** What the view shows: every area, or one source by its `key`. */
export type Area = 'all' | string;

/**
 * A view-only area filter over a combined task overview (#443): a header
 * choice of **All areas** or one readable Context of any connected Pod.
 *
 * - **View only**: the filter is the app's own state. It never selects a
 *   Context or a Pod, so the SDK's write target stays as it is until an
 *   operation needs one; `useContextSources` names the areas without taking
 *   `AppAccess`'s chooser.
 * - **Options** come from the catalogues, not from the rows: empty and
 *   read-only Contexts are listed too, grouped by Pod once there are
 *   several. Every option's text is `source.text`, so equal labels on two
 *   Pods read apart. A source is identified by its `key` (connection and
 *   Context), so two connections to one Pod stay apart too.
 * - **One predicate** narrows every list of the view, its counts and its
 *   bulk action to the visible rows. A filtered area that goes away sets the
 *   view back to All, with a status line, never to another area.
 * - **Links** name a task's source exactly (Pod address, Context, task) and
 *   resolve only to that source (`linkedSource`).
 * - **Creating** asks for a concrete writable destination: the filter's area
 *   when it is writable, else a choice. On another connection,
 *   `useApp().selectTarget` first makes that Pod and Context the active
 *   target, guarded, as the one explicit operation that moves it.
 *
 * `rows` are the overview's rows, for example `usePodList` items or rows of
 * several connected Pods read per connection. Place inside a
 * `SempodsProvider` with `contextSelection="on-demand"`.
 */
export function AreaOverview({ rows }: { readonly rows: readonly AreaRow[] }) {
  const sources = useContextSources();
  const overview = useContextUpdate(taskFields);
  const { activeId } = useAppState();
  const [area, setArea] = useState<Area>('all');
  const [gone, setGone] = useState(false);
  const chosen =
    area === 'all'
      ? null
      : (sources.choices.find((s) => s.key === area) ?? null);
  // A filtered area that can no longer be read shows every area again, and
  // stays on All if it comes back.
  if (area !== 'all' && !chosen) {
    setArea('all');
    setGone(true);
  }
  // A row leaves the lists, their counts and the bulk action once its area
  // can no longer be read: a catalogue read now no longer lists it, or its
  // connection stopped reading. While that is not known yet (the catalogue
  // is unread, reading or failed), All areas keeps the row; it shows a badge
  // only while a kept listing still names its source.
  const visible = rows.filter((row) => {
    const source = sources.of(row);
    if (chosen) return source?.key === chosen.key;
    if (source) return true;
    const group = sources.pods.find(
      (pod) => pod.connectionId === (row.connection ?? activeId),
    );
    return group !== undefined && !settled(group.status);
  });
  const open = visible.filter((row) => !overview.for(row).data.done);
  const done = visible.filter((row) => overview.for(row).data.done);
  return (
    <section aria-label="Tasks">
      <AreaChoice
        sources={sources}
        value={chosen}
        onChange={(next) => {
          setGone(false);
          setArea(next);
        }}
      />
      {gone && (
        <p role="status">That area is no longer available; showing all.</p>
      )}
      <h2>Open ({open.length})</h2>
      <TaskRows
        rows={open}
        overview={overview}
        sources={sources}
        withSource={!chosen}
      />
      <h2>Done ({done.length})</h2>
      <TaskRows
        rows={done}
        overview={overview}
        sources={sources}
        withSource={!chosen}
      />
      {/* Notices of rows the filter hides stay reachable. */}
      <UnresolvedNotices of={overview} shown={visible} />
      <ClearDone rows={done} overview={overview} sources={sources} />
      <NewTask sources={sources} chosen={chosen} />
    </section>
  );
}

/**
 * Whether a connection's status settles that a Context it does not list is
 * gone: its catalogue was read now, or it no longer reads at all.
 */
function settled(status: PodContextGroup['status']) {
  return status === 'ready' || status === 'signed-out' || status === 'ended';
}

/** The header choice; it only filters. */
function AreaChoice({
  sources,
  value,
  onChange,
}: {
  readonly sources: ContextSourceList;
  readonly value: ContextSource | null;
  readonly onChange: (area: Area) => void;
}) {
  const { messages: m } = useSdkLocale();
  return (
    <SourceSelect
      label="Area"
      sources={sources.choices}
      groups={sources.pods.length > 1}
      all="All areas"
      value={value?.key ?? 'all'}
      onChange={onChange}
      note={(source) => (source.writable ? null : (m.controls.canRead ?? null))}
    />
  );
}

/**
 * A choice among sources whose value shows the chosen source's badge, as
 * app-ui's destination control (its README's `source-select.tsx`): the
 * control and its options wrap a long name instead of widening the page, so
 * the Pod that tells equal labels apart stays in view.
 */
function SourceSelect({
  label,
  sources,
  groups,
  all,
  placeholder,
  value,
  onChange,
  note = () => null,
}: {
  readonly label: string;
  readonly sources: readonly ContextSource[];
  /** Group the options by Pod, as `ContextSwitch` does. */
  readonly groups: boolean;
  /** A first option, with the key `'all'`, that is no source. */
  readonly all?: string;
  readonly placeholder?: string;
  readonly value: string | null;
  readonly onChange: (key: string) => void;
  /** A mark after a source's name, in its option and as the value. */
  readonly note?: (source: ContextSource) => string | null;
}) {
  const id = useId();
  const text = (source: ContextSource) => {
    const mark = note(source);
    return mark ? `${source.text} · ${mark}` : source.text;
  };
  const item = (source: ContextSource) => (
    <SelectItem
      key={source.key}
      id={source.key}
      textValue={text(source)}
      className="*:first:min-w-0 *:first:shrink *:first:whitespace-normal *:first:wrap-anywhere"
    >
      {text(source)}
    </SelectItem>
  );
  const pods = [...new Set(sources.map((source) => source.connectionId))];
  const chosen = sources.find((source) => source.key === value) ?? null;
  return (
    <div className="grid min-w-0 gap-1.5">
      <span id={id}>{label}</span>
      <Select
        aria-labelledby={id}
        className="w-full min-w-0"
        placeholder={placeholder}
        value={value}
        onChange={(key) => {
          if (key !== null) onChange(String(key));
        }}
      >
        <SelectTrigger className="min-h-11 whitespace-normal data-[size=default]:h-auto *:data-[slot=select-value]:line-clamp-none">
          <SelectValue>
            {({ defaultChildren }) =>
              chosen ? (
                <span className="flex min-w-0 flex-wrap items-center gap-1.5">
                  <SourceBadge source={chosen} />
                  {note(chosen) && (
                    <span className="text-muted-foreground">
                      {note(chosen)}
                    </span>
                  )}
                </span>
              ) : (
                defaultChildren
              )
            }
          </SelectValue>
        </SelectTrigger>
        <SelectContent>
          {all !== undefined && <SelectItem id="all">{all}</SelectItem>}
          {groups
            ? pods.map((pod) => {
                const own = sources.filter((s) => s.connectionId === pod);
                return (
                  <SelectGroup key={pod}>
                    <SelectLabel>{own[0]?.podLabel}</SelectLabel>
                    {own.map(item)}
                  </SelectGroup>
                );
              })
            : sources.map(item)}
        </SelectContent>
      </Select>
    </div>
  );
}

function TaskRows({
  rows,
  overview,
  sources,
  withSource,
}: {
  readonly rows: readonly AreaRow[];
  readonly overview: ContextUpdate<Task>;
  readonly sources: ContextSourceList;
  readonly withSource: boolean;
}) {
  const { messages: m } = useSdkLocale();
  return (
    <ul>
      {rows.map((item) => {
        const row = overview.for(item);
        const source = sources.of(item);
        // In All areas the same title can be in two areas: name it.
        const name =
          withSource && source
            ? `${row.data.title} · ${source.text}`
            : row.data.title;
        return (
          <li
            key={`${item.connection ?? ''}\n${item.context} ${item.snapshot.iri}`}
          >
            <div className="flex min-h-11 items-center gap-3">
              <Checkbox
                aria-label={name}
                isSelected={row.data.done}
                isDisabled={!row.canMutate}
                onChange={(isDone) => void row.update({ done: isDone })}
              />
              <span className="grid min-w-0 gap-1">
                {source ? (
                  <a
                    href={taskLink(source, item.snapshot.iri)}
                    aria-label={name}
                  >
                    {row.data.title}
                  </a>
                ) : (
                  row.data.title
                )}
                {/* One area shown: the header names it already. */}
                {withSource && <SourceBadge source={source} />}
              </span>
            </div>
            {row.problem && (
              <p role="status">{m.contextProblems![row.problem]}</p>
            )}
            <UpdateNotice {...row.notice} />
          </li>
        );
      })}
    </ul>
  );
}

/** Deletes the visible done tasks after one question, grouped by area. */
function ClearDone({
  rows,
  overview,
  sources,
}: {
  readonly rows: readonly AreaRow[];
  readonly overview: ContextUpdate<Task>;
  readonly sources: ContextSourceList;
}) {
  const { format } = useSdkLocale();
  const { removal, running, run, result } = useRemoveRows();
  const [asking, setAsking] = useState<{
    readonly rows: readonly Remove[];
    readonly areas: readonly {
      readonly source: ContextSource;
      readonly count: number;
    }[];
    readonly readOnly: number;
  } | null>(null);
  const writable = rows.filter((row) => sources.of(row)?.writable === true);
  const deletable = writable.filter((row) => overview.for(row).canMutate);
  const capture = () => {
    const counts = new Map<string, { source: ContextSource; count: number }>();
    for (const row of deletable) {
      const source = sources.of(row)!;
      const entry = counts.get(source.key) ?? { source, count: 0 };
      counts.set(source.key, { source, count: entry.count + 1 });
    }
    return {
      rows: deletable.map((row) => overview.for(row).remove),
      areas: [...counts.values()],
      readOnly: rows.length - writable.length,
    };
  };
  // The question goes once an area it names can no longer be read.
  const listed = new Set(sources.choices.map((s) => s.key));
  if (asking && !asking.areas.every(({ source }) => listed.has(source.key)))
    setAsking(null);
  return (
    <>
      <ActionButton
        variant="secondary"
        isDisabled={deletable.length === 0 && !running}
        isPending={running}
        onPress={() => setAsking(capture())}
      >
        Clear done tasks
      </ActionButton>
      {asking && (
        <ConfirmRemoval
          question={`Delete ${doneTasks(asking.rows.length)}?`}
          onClose={() => setAsking(null)}
          onDelete={() => void run(asking.rows)}
        >
          {/* Many areas scroll here, so Cancel and Delete stay on screen. */}
          <dl
            className="m-0 grid max-h-[40dvh] gap-1 overflow-y-auto rounded-md outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
            tabIndex={0}
          >
            {asking.areas.map(({ source, count }) => (
              <div
                key={source.key}
                className="flex items-baseline justify-between gap-4"
              >
                <dt className="min-w-0">
                  <SourceBadge source={source} />
                </dt>
                <dd className="m-0 shrink-0 tabular-nums">
                  {format.number(count)}
                </dd>
              </div>
            ))}
          </dl>
          {asking.readOnly > 0 && (
            <p className="m-0 text-muted-foreground">
              {asking.readOnly === 1
                ? '1 read-only task is kept.'
                : `${asking.readOnly} read-only tasks are kept.`}
            </p>
          )}
        </ConfirmRemoval>
      )}
      {removal && (
        <p
          ref={result}
          tabIndex={-1}
          role={removal.phase === 'stopped' ? 'alert' : 'status'}
        >
          {summary(removal, { ended: 'An area or its access changed.' })}
        </p>
      )}
    </>
  );
}

/**
 * Creates in a concrete writable destination: the filter's area when it is
 * writable, else the one chosen here. Nothing falls back to another area.
 * Once a task is typed, its destination is held: a filter change, a reload
 * or lost write access never moves it or discards the draft, and the
 * creation itself keeps it from being sent while the area cannot take it.
 */
function NewTask({
  sources,
  chosen,
}: {
  readonly sources: ContextSourceList;
  readonly chosen: ContextSource | null;
}) {
  const app = useApp();
  const { activeId } = useAppState();
  const writable = sources.choices.filter((s) => s.writable);
  const [picked, setPicked] = useState<string | null>(null);
  // While a task is typed, its destination is held as a value: neither the
  // filter nor the catalogue moves it (a reload, lost write access, the
  // area unlisted), so the view never discards a draft. The creation itself
  // keeps it from being sent while the area cannot take it.
  const [draftKey, setDraftKey] = useState<string | null>(null);
  const [held, setHeld] = useState<ContextSource | null>(null);
  const onDraft = useCallback(
    (key: string, typed: boolean) =>
      setDraftKey((current) =>
        typed ? key : current === key ? null : current,
      ),
    [],
  );
  const listed = draftKey
    ? (sources.choices.find((source) => source.key === draftKey) ?? null)
    : null;
  // The latest listing of the held area, for its name.
  if (listed && listed !== held) setHeld(listed);
  const kept = draftKey && held?.key === draftKey ? (listed ?? held) : null;
  const find = (key: string | null) =>
    writable.find((source) => source.key === key) ?? null;
  // A new destination must be writable and selectable now; one picked
  // earlier stays while its catalogue reloads.
  const fixed = kept ?? (chosen?.writable && chosen.selectable ? chosen : null);
  const destination = fixed ?? find(picked);
  const offered = writable.filter(
    (source) => source.selectable || source.key === picked,
  );
  // Selecting another Pod's area: pending, or why it did not happen.
  const [opening, setOpening] = useState<{
    readonly key: string;
    readonly failed: boolean;
  } | null>(null);
  const attempt = opening?.key === destination?.key ? opening : null;
  return (
    <section aria-label="New task">
      {fixed ? (
        <>
          <p className="m-0">
            Save in <SourceBadge source={fixed} />
          </p>
          {kept && !listed?.writable && (
            <p role="status">
              This area cannot take new tasks right now; the task waits here.
            </p>
          )}
        </>
      ) : (
        <SourceSelect
          label="Save in"
          sources={offered}
          groups={sources.pods.length > 1}
          placeholder="Choose an area"
          value={destination?.key ?? null}
          onChange={setPicked}
        />
      )}
      {destination && destination.connectionId === activeId ? (
        <TaskForm
          key={destination.key}
          destination={destination}
          onDraft={onDraft}
        />
      ) : destination ? (
        <>
          {/* Another Pod: creating there makes it the active target first,
              under the leave policy. */}
          {/* A long destination wraps the label and grows the button
              rather than widening the page. */}
          <ActionButton
            variant="secondary"
            className="h-auto min-h-14 max-w-full shrink py-3 whitespace-normal wrap-anywhere"
            isDisabled={!destination.selectable}
            isPending={attempt !== null && !attempt.failed}
            onPress={() => {
              const key = destination.key;
              setOpening({ key, failed: false });
              void app.selectTarget(destination).then(
                (result) =>
                  // Declined: the person chose to stay; nothing to report.
                  setOpening(
                    result.kind === 'selected' || result.kind === 'declined'
                      ? null
                      : { key, failed: true },
                  ),
                () => setOpening({ key, failed: true }),
              );
            }}
          >
            {`Add in ${destination.text}`}
          </ActionButton>
          {!destination.selectable && (
            <p role="status">That area is not available right now.</p>
          )}
          {attempt?.failed && (
            <p role="status">That area could not be opened for adding.</p>
          )}
        </>
      ) : null}
    </section>
  );
}

function TaskForm({
  destination,
  onDraft,
}: {
  readonly destination: ContextSource;
  /** Whether a task is typed for this destination, so it stays. */
  readonly onDraft: (key: string, typed: boolean) => void;
}) {
  const creation = useCreation(taskFields, {
    initial: emptyTask,
    collection: 'tasks',
    context: destination.contextIri,
  });
  const typed = creation.draft.title !== '';
  const { key } = destination;
  useEffect(() => onDraft(key, typed), [onDraft, key, typed]);
  // A form that goes keeps no destination.
  useEffect(() => () => onDraft(key, false), [onDraft, key]);
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void creation.create();
      }}
    >
      <label className="grid gap-1.5">
        Title
        <Input
          className="h-11"
          value={creation.draft.title}
          disabled={!creation.canEdit}
          onChange={(event) => creation.change({ title: event.target.value })}
        />
      </label>
      <ActionButton type="submit" isDisabled={!creation.canCreate}>
        Add task
      </ActionButton>
      <UpdateNotice {...creation.notice} />
    </form>
  );
}

/** A link to one task names its source exactly, never by a label. */
export function taskLink(source: ContextSource, task: string) {
  return `?${new URLSearchParams({
    pod: source.podUrl,
    context: source.contextIri,
    task,
  })}`;
}

/** Why a link's task cannot be shown here. */
export type LinkProblem =
  /** The link lacks its Pod, Context or task. */
  | 'invalid'
  /** That Pod is still restoring, reading its Contexts or signing in: wait. */
  | 'pending'
  /** That Pod's Contexts could not be read; its retry may help. */
  | 'failed'
  /** No connection to that Pod reads it now. */
  | 'not-connected'
  /** That Pod does not list the Context for this app. */
  | 'unreadable';

/**
 * The source a link names, among every connection to its Pod, or why it
 * cannot be shown. A link never falls back to another area or Pod.
 */
export function linkedSource(
  sources: ContextSourceList,
  search: string,
):
  | { readonly source: ContextSource; readonly task: string }
  | { readonly problem: LinkProblem } {
  const params = new URLSearchParams(search);
  const pod = params.get('pod');
  const context = params.get('context');
  const task = params.get('task');
  if (!pod || !context || !task) return { problem: 'invalid' };
  const groups = sources.pods.filter((p) => p.podUrl === pod);
  // Only a catalogue read now confirms a link. One kept from an earlier
  // read, while it reloads or after its reload failed, may no longer list
  // the Context, so such a connection answers by its status below.
  for (const group of groups.filter((g) => g.status === 'ready')) {
    const source = sources.of({ connection: group.connectionId, context });
    if (source) return { source, task };
  }
  const status = (...kinds: PodContextGroup['status'][]) =>
    groups.some((g) => kinds.includes(g.status));
  if (status('restoring', 'unknown', 'loading', 'leaving'))
    return { problem: 'pending' };
  // A connection that failed to list its Contexts might list this one.
  if (status('failed')) return { problem: 'failed' };
  if (status('ready')) return { problem: 'unreadable' };
  return { problem: 'not-connected' };
}

/**
 * A link's task, or why it cannot be shown, in the app's words. `children`
 * is the app's focused-task view: it gets the exact source and task IRI, and
 * reads that task itself, for example with `useContextEditor` and the
 * source's `connectionId` and `contextIri`, saying so when it is gone.
 */
export function LinkedTask({
  sources,
  search,
  children,
}: {
  readonly sources: ContextSourceList;
  readonly search: string;
  readonly children: (linked: {
    readonly source: ContextSource;
    readonly task: string;
  }) => ReactNode;
}) {
  const linked = linkedSource(sources, search);
  if ('source' in linked) return children(linked);
  return (
    <p role="status">
      {
        {
          invalid: 'This link does not name a task.',
          pending: 'Opening the linked task …',
          failed: 'The areas of the Pod this link names could not be read.',
          'not-connected': 'Connect the Pod this link names to open its task.',
          unreadable: 'This app cannot read the area this link names.',
        }[linked.problem]
      }
    </p>
  );
}
