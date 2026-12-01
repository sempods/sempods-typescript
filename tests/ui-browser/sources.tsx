import { useState } from 'react';
import { AppAccess, useContextSources } from '@sempods/app-sdk/react';
import { SourceBadge } from '@sempods/app-ui';
// The README's destination control, as shipped.
import { SaveIn } from './source-select';

// The four placements of SourceBadge (#425), from the SDK's own names: under
// a row's title, in its details, beside each area of a grouped confirmation
// and as the selected value of the README's destination control. Only the
// fixture's rows and counts live here.
export function SourcesGate() {
  const sources = useContextSources();
  const writable = sources.choices.filter((s) => s.writable && s.selectable);
  const [chosen, setChosen] = useState<string | null>(null);
  const value = chosen ?? writable[0]?.key ?? null;
  const first = sources.choices[0];
  return (
    <main className="grid gap-4 p-4">
      <AppAccess appName="Groceries" />
      <ul aria-label="Rows" className="grid gap-2">
        {sources.choices.map((source) => (
          <li key={source.key} className="grid gap-1">
            <span className="wrap-anywhere">Milk</span>
            <SourceBadge source={sources.of({ context: source.contextIri })} />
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
        <p className="m-0">Delete 3 done tasks?</p>
        <dl className="m-0 grid gap-1">
          {sources.choices.map((source, i) => (
            <div
              key={source.key}
              className="flex items-baseline justify-between gap-4"
            >
              <dt className="min-w-0">
                <SourceBadge source={source} />
              </dt>
              <dd className="m-0 shrink-0 tabular-nums">{i + 1}</dd>
            </div>
          ))}
        </dl>
      </section>
      <SaveIn sources={writable} value={value} onChange={setChosen} />
      <SourceBadge
        source={sources.of({ context: 'urn:unlisted' })}
        placeholder="…"
      />
    </main>
  );
}
