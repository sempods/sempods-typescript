import { Activity, useEffect, useState } from 'react';
import {
  AppAccess,
  ResourceEditor,
  TargetScreen,
} from '@sempods/app-sdk/react';
import type {
  EditState,
  ResourceEditor as Editor,
} from '@sempods/client-sdk/edit';
import { TaskDialog } from './task-dialog';

/**
 * The README's task dialog for the fixture's plumber task in the work
 * Context (`?screen=review`, #437), after sign-in, held in an `Activity` as a
 * router or a tab keeps a screen it does not show. The checks hide and show
 * it through `window.reviewGate`, so a draft and its review come back as
 * they were left: a reopened draft. With `&whole`, the review of a custom
 * definition whose draft is one value, without fields.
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
  if (new URLSearchParams(location.search).has('whole'))
    return (
      <main className="gate-main">
        <ResourceEditor editor={wholeValue}>{() => null}</ResourceEditor>
      </main>
    );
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

const wholeState: EditState<string> = {
  phase: 'review',
  draft: 'Call the plumber',
  dirty: true,
  valid: true,
  canSave: false,
  canRemove: false,
  canDiscard: true,
  problem: null,
  review: {
    kind: 'changed-on-pod',
    intent: 'save',
    mine: 'Call the plumber',
    current: 'Call the plumber today',
  },
};
/** An editor held in its review; its commands change nothing. */
const wholeValue: Editor<string> = {
  iri: 'urn:gate:whole',
  state: wholeState,
  loaded: Promise.resolve(wholeState),
  subscribe: () => () => {},
  change: () => {},
  save: async () => ({ kind: 'not-saved', reason: 'not-ready' }),
  remove: async () => ({ kind: 'not-removed', reason: 'not-ready' }),
  discard: () => {},
  refresh: async () => {},
  continueFromCurrent: () => {},
  setAccess: () => {},
  dispose: () => {},
};
