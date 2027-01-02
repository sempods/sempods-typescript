import {
  newSubjectIri,
  prepareCreation,
  type Creation,
  type FieldDefinition,
} from '@sempods/client-sdk/edit';
import { changed, started } from './changes.js';
import type { BoundView } from '../runtime/view.js';

/** Choose a generated resource in a collection or one exact subject IRI. */
export type CreationTarget =
  | { readonly collection: string; readonly iri?: never }
  | { readonly iri: string; readonly collection?: never };

/** Internal: also reject ambiguous/missing addresses from JavaScript callers. */
export function creationAddress(
  options: CreationTarget,
): readonly ['collection' | 'iri', string] {
  if (typeof options.collection === 'string' && options.iri === undefined)
    return ['collection', options.collection];
  if (typeof options.iri === 'string' && options.collection === undefined)
    return ['iri', options.iri];
  throw new TypeError('Creation needs exactly one of collection or iri.');
}
/** Internal: allocate only when capturing a new command, never while rendering. */
export function creationIri(view: BoundView, options: CreationTarget): string {
  const [mode, address] = creationAddress(options);
  return mode === 'iri' ? address : newSubjectIri(view, address);
}

/**
 * One creation in a bound target, usable without React; the headless
 * counterpart of `useCreation`. Bind an explicit Context with
 * `runtime.bindContext(connectionId, contextIri)`. It captures a fresh IRI in
 * `collection` (or the exact `iri`) and the draft once, as `prepareCreation`
 * does; `run()` counts
 * as a write on that Context, so lists of the same Context read again after a
 * confirmed creation and earlier success feedback there retires. Without
 * read access it never reads back. A 412 returns `unconfirmed` with
 * `occupied: true`. Do not send again without checking that address.
 */
export function bindCreation<D>(
  view: BoundView,
  definition: FieldDefinition<D>,
  draft: D,
  options: CreationTarget,
): Creation {
  const creation = prepareCreation(
    view,
    creationIri(view, options),
    definition,
    draft,
  );
  return Object.freeze({
    iri: creation.iri,
    run: async (runOptions?: Parameters<Creation['run']>[0]) => {
      started(view);
      // Decide before dispatch, even if the view gains read access mid-write.
      const outcome = await creation.run(
        view.getSnapshot().read
          ? runOptions
          : {
              readBack: false,
              ...(runOptions?.signal ? { signal: runOptions.signal } : {}),
            },
      );
      if (outcome.kind === 'created') changed(view);
      return outcome;
    },
  });
}
