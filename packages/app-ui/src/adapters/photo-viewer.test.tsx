// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { useState } from 'react';
import { createPortal } from 'react-dom';
import { SdkLocaleProvider } from '@sempods/app-sdk/react';
import { PhotoViewer, type ViewerPhoto } from './photo-viewer.js';

afterEach(cleanup);

const photos: ViewerPhoto[] = [
  { src: 'harbour.jpg', alt: 'A harbour at dawn' },
  { src: 'market.jpg', alt: 'The market square' },
  { src: 'bridge.jpg', alt: 'An old stone bridge' },
];

// Gestures, geometry and focus return run in browsers (the UI gate's
// `photoViewer` suite); this proves the dialog's contract and its texts.
it('is a named modal dialog that starts on the shown photo', () => {
  render(<PhotoViewer photos={photos} index={1} onIndexChange={() => {}} />);
  const dialog = screen.getByRole('dialog', { name: 'Photo' });
  expect(dialog.getAttribute('aria-modal')).toBe('true');
  const photo = screen.getByRole('img', { name: 'The market square' });
  expect(document.activeElement).toBe(photo);
  expect(photo.getAttribute('aria-describedby')).toBeTruthy();
  expect(
    document.getElementById(photo.getAttribute('aria-describedby')!)
      ?.textContent,
  ).toMatch(/^Plus and minus zoom/);
  // The neighbours load beside it, unnamed.
  expect(
    [...dialog.querySelectorAll('img')].map((img) => img.getAttribute('src')),
  ).toEqual(['harbour.jpg', 'market.jpg', 'bridge.jpg']);
  expect(screen.getByText('2 of 3').getAttribute('aria-live')).toBe('polite');
  expect(screen.getByRole('status').textContent).toBe('Loading the photo …');
});

it('names its controls in the SDK provider’s language', () => {
  render(
    <SdkLocaleProvider language="de">
      <PhotoViewer
        photos={photos}
        index={0}
        aria-label="Fotoansicht"
        onIndexChange={() => {}}
        actions={<button type="button">Vorlesen</button>}
      />
    </SdkLocaleProvider>,
  );
  screen.getByRole('dialog', { name: 'Fotoansicht' });
  const names = screen
    .getAllByRole('button')
    .map((button) => button.getAttribute('aria-label') ?? button.textContent);
  expect(names).toEqual([
    'Verkleinern',
    'Vergrößern',
    'Ganzes Foto zeigen',
    'Vorlesen',
    'Schließen',
    'Vorheriges Foto',
    'Nächstes Foto',
  ]);
  screen.getByText('1 von 3');
  // Nothing to zoom out of before the photo is there, and no previous photo.
  for (const name of ['Verkleinern', 'Ganzes Foto zeigen', 'Vorheriges Foto'])
    expect(screen.getByRole('button', { name }).hasAttribute('disabled')).toBe(
      true,
    );
});

it('has no counter and no moves for one photo', () => {
  render(
    <PhotoViewer
      photos={photos.slice(0, 1)}
      index={0}
      onIndexChange={() => {}}
    />,
  );
  expect(screen.queryByText(/^\d+ of \d+$/)).toBeNull();
  for (const name of ['Previous photo', 'Next photo'])
    expect(screen.queryByRole('button', { name })).toBeNull();
});

it('asks once to close, however often Escape comes', async () => {
  const onIndexChange = vi.fn();
  render(
    <PhotoViewer photos={photos} index={0} onIndexChange={onIndexChange} />,
  );
  const photo = screen.getByRole('img', { name: 'A harbour at dawn' });
  await act(async () => {
    fireEvent.keyDown(photo, { key: 'Escape' });
    fireEvent.keyDown(photo, { key: 'Escape' });
  });
  fireEvent.click(screen.getByRole('button', { name: 'Close' }));
  expect(onIndexChange.mock.calls).toEqual([[null]]);
});

it('asks again a second after the app kept it open', () => {
  let now = 1000;
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => now);
  try {
    const onIndexChange = vi.fn();
    render(
      <PhotoViewer photos={photos} index={0} onIndexChange={onIndexChange} />,
    );
    const close = screen.getByRole('button', { name: 'Close' });
    fireEvent.click(close);
    now = 1999;
    fireEvent.click(close);
    now = 2000;
    fireEvent.click(close);
    expect(onIndexChange.mock.calls).toEqual([[null], [null]]);
  } finally {
    clock.mockRestore();
  }
});

it('asks for the next photo and follows the app’s answer', async () => {
  function Gallery() {
    const [index, setIndex] = useState<number | null>(0);
    return (
      <>
        <p data-testid="index">{String(index)}</p>
        <PhotoViewer photos={photos} index={index} onIndexChange={setIndex} />
      </>
    );
  }
  render(<Gallery />);
  fireEvent.keyDown(screen.getByRole('img'), { key: 'ArrowRight' });
  await waitFor(() =>
    expect(screen.getByTestId('index').textContent).toBe('1'),
  );
  screen.getByRole('img', { name: 'The market square' });
  screen.getByText('2 of 3');
  fireEvent.click(screen.getByRole('button', { name: 'Close' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(screen.getByTestId('index').textContent).toBe('null');
});

it('leaves the app’s own controls their keys, also in their popovers', () => {
  render(
    <PhotoViewer
      photos={photos}
      index={0}
      onIndexChange={() => {}}
      actions={
        <>
          <input aria-label="Speed" type="range" />
          {createPortal(
            <div role="menu" aria-label="Voices" tabIndex={-1} />,
            document.body,
          )}
        </>
      }
    />,
  );
  // A key the viewer uses is not prevented: the controls get it.
  for (const control of [
    screen.getByLabelText('Speed'),
    // Outside the modal, so hidden here; React Aria keeps its own
    // popovers shown.
    document.querySelector('[aria-label=Voices]')!,
  ])
    expect(fireEvent.keyDown(control, { key: 'ArrowRight' })).toBe(true);
  expect(
    fireEvent.keyDown(screen.getByRole('img'), { key: 'ArrowRight' }),
  ).toBe(false);
});

it('shows a photo the app puts at the shown position whole', () => {
  // A 1200 × 600 stage; the market photo is 2400 × 1600, the new one 100 × 100.
  const box = vi
    .spyOn(HTMLElement.prototype, 'clientWidth', 'get')
    .mockReturnValue(1200);
  const height = vi
    .spyOn(HTMLElement.prototype, 'clientHeight', 'get')
    .mockReturnValue(600);
  const small = (img: HTMLImageElement) => img.src.endsWith('/new.jpg');
  const width = vi
    .spyOn(HTMLImageElement.prototype, 'naturalWidth', 'get')
    .mockImplementation(function (this: HTMLImageElement) {
      return small(this) ? 100 : 2400;
    });
  const natural = vi
    .spyOn(HTMLImageElement.prototype, 'naturalHeight', 'get')
    .mockImplementation(function (this: HTMLImageElement) {
      return small(this) ? 100 : 1600;
    });
  try {
    const { rerender } = render(
      <PhotoViewer photos={photos} index={1} onIndexChange={() => {}} />,
    );
    const shown = () =>
      document.querySelector<HTMLImageElement>(
        '[data-slot=photo-viewer-photo]',
      )!;
    fireEvent.load(shown());
    fireEvent.keyDown(screen.getByRole('img'), { key: '+' });
    expect(shown().style.transform).toBe(
      'translate(-300px, -300px) scale(0.75)',
    );
    const replaced = [
      photos[0]!,
      { src: 'new.jpg', alt: 'A new photo' },
      photos[2]!,
    ];
    rerender(
      <PhotoViewer photos={replaced} index={1} onIndexChange={() => {}} />,
    );
    fireEvent.load(shown());
    expect(shown().style.transform).toBe('translate(550px, 250px) scale(1)');
  } finally {
    for (const spy of [box, height, width, natural]) spy.mockRestore();
  }
});

it('shows nothing while closed', () => {
  render(<PhotoViewer photos={photos} index={null} onIndexChange={() => {}} />);
  expect(screen.queryByRole('dialog')).toBeNull();
});
