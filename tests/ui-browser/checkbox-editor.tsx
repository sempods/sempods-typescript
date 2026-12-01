import { useEffect, useState } from 'react';
import {
  AppAccess,
  ResourceEditor,
  TargetScreen,
  useAppState,
  useContextEditor,
} from '@sempods/app-sdk/react';
import { Button, Checkbox } from '@sempods/app-ui';
import { taskFields } from './task-dialog';

/**
 * The kit's Checkbox inside and outside an SDK editor
 * (`?screen=checkbox&part=editor`, #441), after sign-in: a task row in a
 * creation form without an editor, with the title of the fixture's plumber
 * task, and the same row for that task in a plain `ResourceEditor`, its box
 * bound to the task's `done` flag, each with a planning action beside the
 * title. The editor also holds a native checkbox in its label, which keeps
 * the SDK's 44px target.
 */
export function CheckboxEditorGate() {
  const [created, setCreated] = useState(false);
  return (
    <main className="gate-main">
      <AppAccess appName="Focus" />
      <TargetScreen>
        <section aria-label="New task">
          <Row
            title="Call the plumber about the kitchen tap"
            done={created}
            onDone={setCreated}
            testId="creation"
          />
        </section>
        <section aria-label="Existing task">
          <DoneEditor />
        </section>
      </TargetScreen>
    </main>
  );
}

function DoneEditor() {
  const edit = useContextEditor(taskFields);
  const { open } = edit;
  const { changing } = useAppState();
  const [native, setNative] = useState(false);
  useEffect(() => {
    if (!changing)
      void open({
        subject: location.origin + '/alice/tasks/1',
        context: location.origin + '/alice/_system/contexts/work',
      });
  }, [changing, open]);
  return (
    <ResourceEditor
      editor={edit.editor}
      presentation="plain"
      labels={{ title: 'Title', done: 'Done' }}
    >
      {(draft, change) => (
        <div className="grid gap-3">
          <Row
            title={draft.title}
            done={draft.done}
            onDone={(done) => change({ ...draft, done })}
            testId="editing"
          />
          <label data-testid="native">
            <input
              type="checkbox"
              checked={native}
              onChange={(event) => setNative(event.target.checked)}
            />
            Remind me
          </label>
        </div>
      )}
    </ResourceEditor>
  );
}

/** A task row as a list app has it: the box, the title and an action. */
function Row({
  title,
  done,
  onDone,
  testId,
}: {
  readonly title: string;
  readonly done: boolean;
  readonly onDone: (done: boolean) => void;
  readonly testId: string;
}) {
  return (
    <div data-testid={testId} className="flex min-h-12 items-center gap-3">
      <Checkbox
        aria-label={`Done: ${title}`}
        isSelected={done}
        onChange={onDone}
      />
      <span className="min-w-0 flex-1">{title}</span>
      <Button variant="outline" className="h-11">
        Plan
      </Button>
    </div>
  );
}
