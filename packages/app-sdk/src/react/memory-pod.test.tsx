// @vitest-environment jsdom
/**
 * A demo without a runtime (#435): `usePodLoad` with an explicit handle, such
 * as a memory Pod, needs no `SempodsProvider`; the active-Pod form still does.
 */
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import type { SparqlTerm } from '@sempods/client-sdk';
import type { BoundPod } from '../index.js';
import { LoadNotice, usePodLoad } from './index.js';
import { createMemoryPod } from '../testing/index.js';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const answer = (name: string) =>
  JSON.stringify({
    head: { vars: ['name'] },
    results: { bindings: [{ name: { type: 'literal', value: name } }] },
  });
const literal = (term: SparqlTerm | undefined) =>
  term?.type === 'literal' ? term.value : undefined;
const select = (pod: BoundPod, signal: AbortSignal) =>
  pod.sparql.select('SELECT ?name WHERE { ?s <urn:name> ?name }', { signal });

function Names({ pod }: { readonly pod: BoundPod | null }) {
  const load = usePodLoad(pod, select);
  return (
    <section>
      <output data-testid="names">
        {load.state.kind === 'ready'
          ? load.state.data.rows.map((row) => literal(row['name'])).join(', ')
          : load.state.kind}
      </output>
      <LoadNotice {...load} />
    </section>
  );
}

it('reads an explicit memory Pod without a provider, and follows its access', async () => {
  const pod = createMemoryPod({ query: () => answer('Ada') });
  render(<Names pod={pod} />);
  expect(screen.getByTestId('names').textContent).toBe('loading');
  await screen.findByText('Ada');
  pod.setReadable(false);
  await waitFor(() =>
    expect(screen.getByTestId('names').textContent).toBe('unavailable'),
  );
});

it('shows a refusal with its notice and no handle as unavailable, without a provider', async () => {
  const pod = createMemoryPod({
    query: () => new Response(null, { status: 403 }),
  });
  const { rerender } = render(<Names pod={pod} />);
  await waitFor(() =>
    expect(screen.getByTestId('names').textContent).toBe('failed'),
  );
  expect(screen.getByRole('alert')).toBeTruthy();
  rerender(<Names pod={null} />);
  expect(screen.getByTestId('names').textContent).toBe('unavailable');
});

it('still requires the provider for the active-Pod form', () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  function Active() {
    usePodLoad(select);
    return null;
  }
  expect(() => render(<Active />)).toThrow('SempodsProvider is required.');
});
