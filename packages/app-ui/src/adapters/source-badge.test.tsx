// @vitest-environment jsdom
/** A passive badge naming a row's source (#425). */
import { afterEach, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import type { ContextSource } from '@sempods/app-sdk/react';
import { SourceBadge } from './source-badge.js';

afterEach(cleanup);

const source = (
  tint: number,
  text = 'Tasks · work · Alice',
): ContextSource => ({
  iri: 'https://pod.example/alice/_system/contexts/work',
  contextIri: 'https://pod.example/alice/_system/contexts/work',
  name: 'Tasks',
  label: 'Tasks · work',
  contextLabel: 'Tasks',
  qualifier: 'work',
  writable: true,
  podLabel: 'Alice',
  podUrl: 'https://pod.example/alice',
  connectionId: 'alice',
  key: 'alice\nhttps://pod.example/alice/_system/contexts/work',
  selectable: true,
  text,
  tint,
});

it('shows the source text in a passive, wrapping badge', () => {
  render(
    <p>
      Milk <SourceBadge source={source(3)} />
    </p>,
  );
  const badge = screen.getByText('Tasks · work · Alice');
  expect(badge.tagName).toBe('SPAN');
  expect(badge.getAttribute('data-slot')).toBe('source-badge');
  expect(badge.getAttribute('role')).toBeNull();
  expect(badge.hasAttribute('tabindex')).toBe(false);
  expect(badge.getAttribute('aria-hidden')).toBeNull();
  // The text is content: the paragraph reads it.
  expect(screen.getByText(/Milk/).textContent).toBe(
    'Milk Tasks · work · Alice',
  );
  // Long names wrap instead of being cut, unlike the kit's Badge.
  expect(badge.className).toContain('whitespace-normal');
  expect(badge.className).toContain('h-auto');
  expect(badge.className).not.toContain('whitespace-nowrap');
  // In a flex row it shrinks rather than pushing a count off screen.
  expect(badge.classList.contains('shrink')).toBe(true);
  expect(badge.classList.contains('shrink-0')).toBe(false);
  expect(badge.classList.contains('min-w-0')).toBe(true);
});

it('paints each tint index with its own written-out class', () => {
  const classes = Array.from({ length: 8 }, (_, tint) => {
    const { container, unmount } = render(
      <SourceBadge source={source(tint)} />,
    );
    const badge = container.querySelector('[data-slot=source-badge]')!;
    unmount();
    expect(badge.getAttribute('data-tint')).toBe(String(tint));
    return [...badge.classList].filter((c) => c.includes('--source-tint-'));
  });
  expect(classes).toEqual(
    Array.from({ length: 8 }, (_, tint) => [`bg-(--source-tint-${tint})`]),
  );
});

it('renders nothing for an unknown source, or the placeholder', () => {
  const { container, rerender } = render(<SourceBadge source={null} />);
  expect(container.innerHTML).toBe('');
  rerender(<SourceBadge source={null} placeholder="…" />);
  const badge = screen.getByText('…');
  expect(badge.getAttribute('data-slot')).toBe('source-badge');
  expect(badge.hasAttribute('data-tint')).toBe(false);
  expect(badge.getAttribute('role')).toBeNull();
});

it('keeps an app’s class and attributes', () => {
  render(<SourceBadge source={source(0)} className="mt-1" title="Saved in" />);
  const badge = screen.getByText('Tasks · work · Alice');
  expect(badge.className).toContain('mt-1');
  expect(badge.getAttribute('title')).toBe('Saved in');
});
