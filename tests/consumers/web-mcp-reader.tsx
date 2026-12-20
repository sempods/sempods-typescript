import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { SdkLocaleProvider, useWebMcpView } from '@sempods/app-sdk/react';
import type { ReadingProfile } from '@sempods/web-mcp';
import { createReader } from './public-screen.js';

const podUrl = 'https://sempods.org/fundstueck';
const contextIri = podUrl + '/_system/contexts/main';
const events = 'https://sempods.org/aaltra';
const shapesUrl = 'https://app.example/shapes.ttl';
const profile: ReadingProfile = {
  url: shapesUrl,
  version: '1.0.0',
  shapes: [
    {
      iri: shapesUrl + '#Article',
      name: { en: 'Article' },
      description: {},
      types: [],
      fields: [
        {
          path: 'https://schema.org/editor',
          name: { de: 'Redaktion', en: 'Editor' },
          description: {
            de: 'Wählt das Bild aus.',
            en: 'Chooses the picture.',
          },
        },
      ],
    },
  ],
};
const reader = createReader(async () => profile);
const root = createRoot(
  document.body.appendChild(document.createElement('main')),
);
const stories = [
  { id: 'urn:one', published: 1 },
  { id: 'urn:two', published: 2 },
  { id: 'urn:withdrawn', published: 1, withdrawn: true },
  { id: 'urn:future', published: 4 },
];
type Place = {
  id?: string;
  archivePod?: string;
  language?: 'de' | 'en';
  preview?: boolean;
  context?: string;
};

function Reader({
  id,
  archivePod,
  language = 'de',
  preview,
  context = contextIri,
}: Place) {
  const event = id === 'urn:concert';
  const source = id
    ? event
      ? events
      : { podUrl, contextIri: context }
    : archivePod;
  useWebMcpView({
    reader,
    enabled: !preview,
    url: 'https://app.example/' + (id ?? 'archive'),
    ...(source && { source }),
    resource: id,
    shapesUrl,
    shape: event ? undefined : '#Article',
    async showResource({ pod, resource_iri }, signal) {
      const story = await Promise.resolve(
        stories.find((s) => s.id === resource_iri),
      );
      if (pod !== podUrl || !story || story.withdrawn || story.published > 3)
        return false;
      signal.throwIfAborted();
      go({ id: story.id, language });
      return true;
    },
    onError: () => {
      document.body.dataset.failed = 'true';
    },
  });
  return <article>{id ?? 'Archive'}</article>;
}

export function go(place: Place) {
  flushSync(() =>
    root.render(
      <StrictMode>
        <SdkLocaleProvider language={place.language ?? 'de'}>
          <Reader {...place} />
        </SdkLocaleProvider>
      </StrictMode>,
    ),
  );
}

export function dispose() {
  root.unmount();
}
