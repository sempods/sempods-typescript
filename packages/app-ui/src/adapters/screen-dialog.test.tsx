// @vitest-environment jsdom
import { createRef } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { Button } from '../components/button.js';
import { ScreenDialog, ScreenDialogFooter } from './screen-dialog.js';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

// Geometry is the UI gate's (`screenFooter` suite); this proves the contract the
// SDK's editor footer keys on: the scrolling content is the frame and
// declares its tokens, and an app's footer reads the same tokens.
it('makes its scrolling content the SDK host frame that a footer reads', () => {
  render(
    <ScreenDialog title="New task" open onRequestClose={() => {}}>
      <form aria-label="Task">
        <input aria-label="Title" />
        <ScreenDialogFooter>
          <Button variant="outline">Cancel</Button>
          <Button type="submit">Create</Button>
        </ScreenDialogFooter>
      </form>
    </ScreenDialog>,
  );
  const dialog = screen.getByRole('dialog', { name: 'New task' });
  const frame = dialog.querySelector('[data-sempods-frame]')!;
  expect(frame.parentElement).toBe(dialog);
  expect(frame.previousElementSibling?.tagName).toBe('HEADER');
  expect(frame.contains(screen.getByRole('form', { name: 'Task' }))).toBe(true);
  for (const token of [
    '--sempods-frame-left',
    '--sempods-frame-right',
    '--sempods-frame-bottom',
    '--sempods-frame-bg',
  ])
    expect(frame.className).toContain(`[${token}:`);
  const footer = dialog.querySelector('[data-slot=screen-dialog-footer]')!;
  for (const token of [
    '--sempods-frame-left',
    '--sempods-frame-right',
    '--sempods-frame-bottom',
    '--sempods-frame-bg',
  ])
    expect(footer.className).toContain(`var(${token},`);
  // DialogFooter's tinted, rounded surface gives way to the frame's; its
  // margin and padding shorthands lose to the longhands in Tailwind's order.
  expect(footer.className).not.toMatch(/(^| )(bg-muted\/50|rounded-b-xl)( |$)/);
  expect(
    [...footer.querySelectorAll('button')].map((b) => b.textContent),
  ).toEqual(['Cancel', 'Create']);
});

// The wrapped height itself is the UI gate's (`screen-footer-*-wrapped-caret`);
// this proves the footer reports its height to the frame as it changes, drops
// it when it goes, and still hands the app its element.
it('tells the frame its height and gives the app its ref', () => {
  let report = () => {};
  let observed: { target: Element; box?: string | undefined } | undefined;
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: () => void) {
        report = callback;
      }
      observe(target: Element, options?: { box?: string }) {
        observed = { target, box: options?.box };
      }
      disconnect() {}
    },
  );
  let height = 77;
  const offset = vi
    .spyOn(HTMLElement.prototype, 'offsetHeight', 'get')
    .mockImplementation(() => height);
  const ref = createRef<HTMLDivElement>();
  const shown = (footer: boolean) => (
    <ScreenDialog title="New task" open onRequestClose={() => {}}>
      <form aria-label="Task">
        <input aria-label="Title" />
        {footer && (
          <ScreenDialogFooter ref={ref}>
            <Button type="submit">Create</Button>
          </ScreenDialogFooter>
        )}
      </form>
    </ScreenDialog>
  );
  try {
    const { rerender } = render(shown(true));
    const frame = screen
      .getByRole('dialog', { name: 'New task' })
      .querySelector<HTMLElement>('[data-sempods-frame]')!;
    const footer = frame.querySelector('[data-slot=screen-dialog-footer]');
    expect(ref.current).toBe(footer);
    expect(observed).toEqual({ target: footer, box: 'border-box' });
    expect(frame.style.getPropertyValue('--sempods-frame-footer')).toBe('77px');
    height = 129;
    report();
    expect(frame.style.getPropertyValue('--sempods-frame-footer')).toBe(
      '129px',
    );
    rerender(shown(false));
    expect(frame.style.getPropertyValue('--sempods-frame-footer')).toBe('');
    expect(ref.current).toBeNull();
  } finally {
    offset.mockRestore();
  }
});
