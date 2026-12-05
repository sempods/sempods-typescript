import { Activity, useEffect, useState } from 'react';
import { AppAccess, TargetScreen } from '@sempods/app-sdk/react';
import { TaskDialog } from './task-dialog';

/**
 * The README's task dialog for the fixture's plumber task in the work
 * Context (`?screen=review`, #437), after sign-in, held in an `Activity` as a
 * router or a tab keeps a screen it does not show. The checks hide and show
 * it through `window.reviewGate`, so a draft and its review come back as
 * they were left: a reopened draft.
 */
export function ReviewGate() {
  const [shown, setShown] = useState(true);
  useEffect(() => {
    Object.assign(window, {
      reviewGate: {
        hide: () => setShown(false),
        show: () => setShown(true),
      },
    });
  }, []);
  return (
    <main className="gate-main">
      <AppAccess appName="Focus" />
      <TargetScreen>
        <Activity mode={shown ? 'visible' : 'hidden'}>
          <TaskDialog
            subject={location.origin + '/alice/tasks/1'}
            context={location.origin + '/alice/_system/contexts/work'}
            leave={() => setShown(false)}
          />
        </Activity>
      </TargetScreen>
    </main>
  );
}
