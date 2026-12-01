import { useState } from 'react';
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
} from '@sempods/app-sdk/react';
import { ActionButton, Checkbox, Input, SourceBadge } from '@sempods/app-ui';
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
/** What the view shows: every area, or one by its exact Pod and Context. */
export type Area =
  'all' | { readonly podUrl: string; readonly context: string };

/**
 * A view-only area filter over a combined task overview (#443): a header
 * choice of **All areas** or one readable Context of any connected Pod.
 *
 * - **View only**: the filter is the app's own state. It never selects a
 *   Context or a Pod, so the SDK's write target stays as it is until an
 *   operation needs one; `useContextSources` names the areas without taking
 *   `AppAccess`'s chooser.
 * - **Options** come from the catalogues, not from the rows: empty and
 *   read-only Contexts are listed too, grouped by Pod. Every option's text
 *   is `source.text`, so equal labels on two Pods read apart.
 * - **One predicate** narrows every list of the view, its counts and its
 *   bulk action to the visible rows. A filtered area that goes away returns
 *   the view to All, with a status line, never to another area.
 * - **Links** name a task's source exactly (Pod address, Context, task) and
 *   resolve only to that source.
 * - **Creating** asks for a concrete writable destination: the filter's area
 *   when it is writable, else a choice. On another connection, `select`
 *   (`useApp().selectTarget`) first makes that Pod and Context the active
 *   target, guarded, as the one explicit operation that moves it.
 *
 * `rows` are the overview's rows, for example `usePodList` items or rows of
 * several connected Pods read per connection. Place inside a
 * `SempodsProvider` with `contextSelection="on-demand"`.
 */
export function AreaOverview({ rows }: { readonly rows: readonly AreaRow[] }) {
  const sources = useContextSources();
  const overview = useContextUpdate(taskFields);
  const [area, setArea] = useState<Area>('all');
  const chosen =
    area === 'all'
      ? null
      : (sources.choices.find(
          (s) => s.podUrl === area.podUrl && s.contextIri === area.context,
        ) ?? null);
  // A filtered area that can no longer be read shows every area again.
  const gone = area !== 'all' && !chosen;
  const visible = rows.filter((row) => {
    if (!chosen) return true;
    const source = sources.of(row);
    return source?.key === chosen.key;
  });
  const open = visible.filter((row) => !overview.for(row).data.done);
  const done = visible.filter((row) => overview.for(row).data.done);
  return (
    <section aria-label="Tasks">
      <AreaChoice
        sources={sources}
        value={gone ? null : chosen}
        onChange={setArea}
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
      <NewTask sources={sources} chosen={gone ? null : chosen} />
    </section>
  );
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
  const byKey = new Map(sources.choices.map((s) => [s.key, s]));
  return (
    <label className="grid gap-1.5">
      Area
      <select
        className="min-h-11"
        value={value?.key ?? 'all'}
        onChange={(event) => {
          const source = byKey.get(event.target.value);
          onChange(
            source
              ? { podUrl: source.podUrl, context: source.contextIri }
              : 'all',
          );
        }}
      >
        <option value="all">All areas</option>
        {sources.pods.map((pod) => (
          <optgroup key={pod.connectionId} label={pod.label}>
            {sources.choices
              .filter((s) => s.connectionId === pod.connectionId)
              .map((source) => (
                <option key={source.key} value={source.key}>
                  {source.writable ? source.text : `${source.text} (read only)`}
                </option>
              ))}
          </optgroup>
        ))}
      </select>
    </label>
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
        return (
          <li
            key={`${item.connection ?? ''}\n${item.context} ${item.snapshot.iri}`}
          >
            <div className="flex min-h-11 items-center gap-3">
              <Checkbox
                aria-label={row.data.title}
                isSelected={row.data.done}
                isDisabled={!row.canMutate}
                onChange={(isDone) => void row.update({ done: isDone })}
              />
              <span className="grid min-w-0 gap-1">
                {source ? (
                  <a href={taskLink(source, item.snapshot.iri)}>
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
          <dl className="m-0 grid gap-1">
            {asking.areas.map(({ source, count }) => (
              <div
                key={source.key}
                className="flex items-baseline justify-between gap-4"
              >
                <dt className="min-w-0">
                  <SourceBadge source={source} />
                </dt>
                <dd className="m-0 shrink-0 tabular-nums">{count}</dd>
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
  const writable = sources.choices.filter((s) => s.writable && s.selectable);
  const [picked, setPicked] = useState<string | null>(null);
  const fixed = chosen?.writable && chosen.selectable ? chosen : null;
  const destination =
    fixed ?? writable.find((source) => source.key === picked) ?? null;
  const [switchFailed, setSwitchFailed] = useState(false);
  return (
    <section aria-label="New task">
      {fixed ? (
        <p className="m-0">
          Save in <SourceBadge source={fixed} />
        </p>
      ) : (
        <label className="grid gap-1.5">
          Save in
          <select
            className="min-h-11"
            value={destination?.key ?? ''}
            onChange={(event) => setPicked(event.target.value || null)}
          >
            <option value="">Choose an area</option>
            {writable.map((source) => (
              <option key={source.key} value={source.key}>
                {source.text}
              </option>
            ))}
          </select>
        </label>
      )}
      {destination && destination.connectionId === activeId ? (
        <TaskForm key={destination.key} destination={destination} />
      ) : destination ? (
        <>
          {/* Another Pod: creating there makes it the active target first. */}
          <ActionButton
            variant="secondary"
            onPress={() => {
              setSwitchFailed(false);
              void app
                .selectTarget(destination)
                .then((r) => setSwitchFailed(r.kind !== 'selected'));
            }}
          >
            {`Add in ${destination.text}`}
          </ActionButton>
          {switchFailed && (
            <p role="status">That area could not be opened for adding.</p>
          )}
        </>
      ) : null}
    </section>
  );
}

function TaskForm({ destination }: { readonly destination: ContextSource }) {
  const creation = useCreation(taskFields, {
    initial: emptyTask,
    collection: 'tasks',
    context: destination.contextIri,
  });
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

/**
 * The source a link names, among the connected Pods, or why it cannot be
 * shown: no such Pod is connected, or that Pod does not list the Context.
 * A link never falls back to another area.
 */
export function linkedSource(
  sources: ContextSourceList,
  search: string,
):
  | { readonly source: ContextSource; readonly task: string }
  | { readonly problem: 'invalid' | 'not-connected' | 'unreadable' } {
  const params = new URLSearchParams(search);
  const pod = params.get('pod');
  const context = params.get('context');
  const task = params.get('task');
  if (!pod || !context || !task) return { problem: 'invalid' };
  const group = sources.pods.find((p) => p.podUrl === pod);
  if (!group) return { problem: 'not-connected' };
  const source = sources.of({ connection: group.connectionId, context });
  return source ? { source, task } : { problem: 'unreadable' };
}
