import { useState } from 'react';
import { AppAccess, useApp, useContextSources } from '@sempods/app-sdk/react';
import { SourceBadge } from '@sempods/app-ui';
// The README's destination control, as shipped.
import { SaveIn } from './source-select';

// A long Pod name for the second Pod, so badges wrap with the Pod added.
const podNames = {
  [location.origin + '/alice']: 'Privat',
  [location.origin + '/bob']: 'Familie Mustermann-Schmidt aus der Gartenstraße',
};

// The four placements of SourceBadge (#425), from the SDK's own names: under
// a row's title, in its details, beside each area of a grouped confirmation
// (directly in a flex row with its count) and as the selected value of the
// README's destination control. Only the fixture's rows and counts live here.
export function SourcesGate() {
  const actions = useApp();
  const sources = useContextSources({ podNames });
  const writable = sources.choices.filter((s) => s.writable && s.selectable);
  const [chosen, setChosen] = useState<string | null>(null);
  const value = chosen ?? writable[0]?.key ?? null;
  const first = sources.choices[0];
  return (
    <main className="grid gap-4 p-4">
      <AppAccess appName="Groceries" />
      <button onClick={() => void actions.connect(location.origin + '/bob')}>
        Connect second Pod
      </button>
      <ul aria-label="Rows" className="grid gap-2">
        {sources.choices.map((source) => (
          <li
            key={source.key}
            className="grid gap-1"
            data-connection={source.connectionId}
          >
            <span className="wrap-anywhere">Milk</span>
            <SourceBadge
              source={sources.of({
                connection: source.connectionId,
                context: source.contextIri,
              })}
            />
          </li>
        ))}
      </ul>
      {first && (
        <dl aria-label="Details" className="grid gap-1">
          <dt>Saved in</dt>
          <dd className="m-0">
            <SourceBadge source={first} />
          </dd>
        </dl>
      )}
      <section aria-label="Confirmation" className="grid gap-1">
        <p className="m-0">Delete the done tasks?</p>
        <ul className="m-0 grid gap-1 p-0">
          {sources.choices.map((source, i) => (
            <li
              key={source.key}
              className="flex items-baseline justify-between gap-4"
            >
              <SourceBadge source={source} />
              <span className="shrink-0 tabular-nums" data-count>
                {i + 1}
              </span>
            </li>
          ))}
        </ul>
      </section>
      <SaveIn sources={writable} value={value} onChange={setChosen} />
      <SourceBadge
        source={sources.of({ context: 'urn:unlisted' })}
        placeholder="…"
      />
    </main>
  );
}
