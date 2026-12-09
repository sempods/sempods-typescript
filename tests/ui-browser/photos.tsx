// The README's photo viewer (photo-viewer.tsx, #445) on `?screen=photos`:
// an article with a lead photo and three inline photos, the last of which
// fails to load. The page starts at the list's address with a button that
// opens the article with an app value of its own on the entry, so the
// checks can leave the article while the viewer is open and see that value
// kept. The photos are drawn here at known sizes, so the checks can tell
// photo pixels from screen pixels. With `&toolbar=actions`, the page is the
// viewer alone, open, with an app's actions in its toolbar.
import { useEffect, useState } from 'react';
import { Button, PhotoViewer, useNav, type ViewerPhoto } from '@sempods/app-ui';
import { places } from './places';
import { Article } from './photo-viewer';

/** A gradient with a grid every 200 photo pixels, as an object URL. */
async function drawn(width: number, height: number, hue: number) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const g = canvas.getContext('2d')!;
  const gradient = g.createLinearGradient(0, 0, width, height);
  gradient.addColorStop(0, `hsl(${hue} 55% 30%)`);
  gradient.addColorStop(1, `hsl(${hue + 50} 55% 70%)`);
  g.fillStyle = gradient;
  g.fillRect(0, 0, width, height);
  g.strokeStyle = 'rgb(255 255 255 / 0.6)';
  g.lineWidth = 4;
  for (let x = 0; x <= width; x += 200) g.strokeRect(x, 0, 0, height);
  for (let y = 0; y <= height; y += 200) g.strokeRect(0, y, width, 0);
  const blob = await new Promise<Blob>((done) =>
    canvas.toBlob((b) => done(b!), 'image/jpeg', 0.9),
  );
  return URL.createObjectURL(blob);
}

const paragraphs = [
  'The harbour wakes before the town does.',
  'By nine the market square is full.',
  'The old bridge has carried carts for four hundred years.',
];

/** A read-aloud button and a volume slider, as an app might add them. */
function AppActions() {
  return (
    <>
      <button
        type="button"
        style={{ minHeight: 44, padding: '0 12px', color: 'white' }}
      >
        Read aloud
      </button>
      <input type="range" aria-label="Volume" style={{ width: 128 }} />
    </>
  );
}

export function PhotosGate() {
  const nav = useNav(places);
  const [actions] = useState(
    () => new URLSearchParams(location.search).get('toolbar') === 'actions',
  );
  const [index, setIndex] = useState<number | null>(0);
  const [photos, setPhotos] = useState<ViewerPhoto[] | null>(null);
  useEffect(() => {
    void Promise.all([
      drawn(2400, 1600, 200),
      drawn(1200, 1800, 30),
      drawn(600, 400, 120),
    ]).then(([harbour, market, bridge]) =>
      setPhotos([
        { src: harbour!, alt: 'A harbour at dawn' },
        { src: market!, alt: 'The market square' },
        { src: bridge!, alt: 'An old stone bridge' },
        { src: '/missing-photo.png', alt: 'A photo that is missing' },
      ]),
    );
  }, []);
  if (actions)
    return photos ? (
      <PhotoViewer
        photos={photos}
        index={index}
        onIndexChange={setIndex}
        actions={<AppActions />}
      />
    ) : null;
  return (
    <main className="gate-main">
      <p id="photos-place">{nav.place.kind}</p>
      <p id="photos-state">{JSON.stringify(nav.state ?? null)}</p>
      {nav.place.kind !== 'zen' ? (
        <Button
          onPress={() => nav.go({ kind: 'zen' }, { state: { edition: 2 } })}
        >
          Read the article
        </Button>
      ) : photos ? (
        <Article
          nav={nav}
          title="A morning in the old town"
          photos={photos}
          paragraphs={paragraphs}
        />
      ) : (
        <p>Drawing the photos …</p>
      )}
    </main>
  );
}
