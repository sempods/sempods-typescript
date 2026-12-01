// @vitest-environment jsdom
import { afterEach, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { Button } from '../components/button.js';
import { ScreenDialog, ScreenDialogFooter } from './screen-dialog.js';

afterEach(cleanup);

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
