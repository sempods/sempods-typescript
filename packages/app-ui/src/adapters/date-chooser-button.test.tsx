// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { SdkLocaleProvider } from '@sempods/app-sdk/react';
import { DateChooser } from './date-chooser.js';

afterEach(cleanup);

/** The button text for a stored value, in German and Berlin time. */
function shown(value: string | null): string {
  render(
    <SdkLocaleProvider locale="de-DE" timeZone="Europe/Berlin">
      <DateChooser label="Start" value={value} onChange={() => {}} optional />
    </SdkLocaleProvider>,
  );
  return screen.getByRole('button', { name: /^Start: / }).textContent ?? '';
}

it.each([
  ['2026-10-29', '29.10.2026'],
  ['2026-10-29Z', '29.10.2026'],
  ['2026-10-29+14:00', '29.10.2026'],
  // A zoned date-time is shown in the provider's zone.
  ['2026-10-30T09:30:00+02:00', '30.10.2026, 08:30'],
  ['2026-10-30T09:30:00Z', '30.10.2026, 10:30'],
  ['2026-10-30T09:30:00.250-01:00', '30.10.2026, 11:30'],
  ['2026-10-30T24:00:00Z', '31.10.2026, 01:00'],
  ['0050-03-01', '01.03.0050'],
  ['0050-03-01T12:00:00Z', '01.03.0050, 12:53'],
])('shows %s as %s', (value, text) => {
  expect(shown(value)).toBe(text);
});

it.each([
  // Not rolled over to 2 March or 1 May.
  ['2026-02-30'],
  ['2026-04-31'],
  ['2026-02-29'],
  ['2026-02-30T09:30:00Z'],
  // Without a zone, the time would be read in the device's zone.
  ['2026-10-30T09:30:00'],
  // Without seconds, which the SDK's date field rejects.
  ['2026-10-30T09:30+02:00'],
  ['2026-10-30T09:30:00+15:00'],
  ['2026-10-30T24:00:00.5Z'],
  // A year the formatters cannot show reliably.
  ['12026-10-29'],
  ['-0001-10-29'],
  ['2026-10'],
  ['tomorrow'],
  // Forms the SDK's date field refuses (#268).
  ['2026-10-29+99:99'],
  ['2026-10-29Tgarbage'],
  ['0000-01-01'],
  // Year 10000 in Berlin.
  ['9999-12-31T23:30:00Z'],
  // A written year the chooser cannot open on, though Berlin's is 9999 / 0001.
  ['10000-01-01T00:00:00+14:00'],
  ['0000-12-31T23:30:00-02:00'],
])('shows %s as stored', (value) => {
  expect(shown(value)).toBe(value);
});

it('shows no value with its label', () => {
  expect(shown(null)).toBe('Kein Datum');
});

it('applies a preset of its DateChoice and closes', () => {
  const onChange = vi.fn();
  render(
    <SdkLocaleProvider locale="en-GB">
      <DateChooser
        label="Start"
        value="2026-11-25"
        onChange={onChange}
        presets={[
          { label: 'Today', day: '2026-11-19' },
          { label: 'Tomorrow', day: '2026-11-20' },
        ]}
        min="2026-11-20"
      />
    </SdkLocaleProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: /^Start: / }));
  expect(
    screen.getByRole('button', { name: 'Today' }).hasAttribute('disabled'),
  ).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Tomorrow' }));
  expect(onChange).toHaveBeenCalledExactlyOnceWith('2026-11-20');
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('names its trigger a dialog popup (#469)', () => {
  render(
    <SdkLocaleProvider locale="en-GB" timeZone="Europe/Berlin">
      <DateChooser label="Start" value={null} onChange={() => {}} optional />
    </SdkLocaleProvider>,
  );
  // As a popup trigger the kit Button keeps still while pressed; the gate's
  // date-chooser-still-while-pressed checks the geometry.
  expect(
    screen
      .getByRole('button', { name: /^Start: / })
      .getAttribute('aria-haspopup'),
  ).toBe('dialog');
});
