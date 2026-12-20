import { afterEach, expect, it, vi } from 'vitest';
import {
  describeReadingProfile,
  type ProfileBinding,
  type ReadingProfile,
  type WebMcpView,
} from './index.js';
import { origin, setup, lifetime } from './web-mcp.helpers.test.js';

afterEach(() => vi.unstubAllGlobals());
const url = 'https://app.example/data/shapes.ttl';
const article = url + '#Article';
const schema = 'https://schema.org/';
const link = schema + 'isBasedOn';
const context = origin + '/main';
const club = 'https://example.org/club';
const terms = (en: string, de: string) => ({
  name: { en, de },
  description: { en, de },
});
const index: ReadingProfile = {
  url,
  version: '1.0.0',
  shapes: [
    {
      iri: article,
      types: [schema + 'Article', schema + 'BlogPosting'],
      ...terms('Story', 'Geschichte'),
      fields: [
        {
          path: schema + 'editor',
          ...terms('Chooses picture and day', 'Wählt Bild und Tag'),
          name: { en: 'Editor', de: 'Redaktion' },
        },
        {
          path: schema + 'contributor',
          ...terms('Hidden by the reader', 'Im Reader ausgeblendet'),
          name: { en: 'Contributor', de: 'Mitwirkende' },
        },
        {
          path: link,
          node: url + '#Source',
          ...terms('Original report', 'Originalbericht'),
        },
      ],
    },
    {
      iri: url + '#Image',
      types: [],
      ...terms('Image', 'Bild'),
      fields: [
        {
          path: link,
          node: url + '#Source',
          ...terms('Image page', 'Bildseite'),
        },
      ],
    },
    {
      iri: url + '#Source',
      types: [],
      ...terms('Source', 'Quelle'),
      fields: [
        {
          path: schema + 'author',
          ...terms('Source author hidden', 'Quellenautor ausgeblendet'),
        },
      ],
    },
  ],
};
const binding: ProfileBinding = {
  context,
  profile: 'https://app.example/app.jsonld#data',
  loadProfile: async () => index,
};
const story = {
  pod: origin,
  resource_iri: 'urn:story',
  reading_shape: article,
  language: 'de-DE',
};
function reader(profiles: ProfileBinding[] = [binding]) {
  return setup({ publicPods: [{ pod: origin, profiles }, club] });
}

it('keeps the meanings, language and next shape of the same predicate on two shapes', () => {
  const result = describeReadingProfile(
    index,
    { predicate_iri: link },
    'de-AT',
  );
  expect(result).toMatchObject({
    source: url,
    version: '1.0.0',
    languages: ['de'],
    shapes: [
      {
        shape: '#Article',
        fields: [
          {
            path: 'schema:isBasedOn',
            meaning: 'Originalbericht',
            next_shape: '#Source',
          },
        ],
      },
      {
        shape: '#Image',
        fields: [
          {
            path: 'schema:isBasedOn',
            meaning: 'Bildseite',
            next_shape: '#Source',
          },
        ],
      },
    ],
  });
  expect(
    describeReadingProfile(index, { shape_iri: article }, 'fr').languages,
  ).toEqual(['en']);
  expect(
    describeReadingProfile(index, { predicate_iri: 'urn:other' }).shapes,
  ).toEqual([]);
});

it('answers directly from the selected profile, even without a prior view call or an instance', async () => {
  const { pod, call, calls, tools } = reader();
  const onCall = vi.fn();
  await pod.register({ view: () => story, onCall }, lifetime().signal);
  expect(tools.get('describe_pod')?.annotations.untrustedContentHint).toBe(
    true,
  );
  const direct = await call('describe_pod');
  expect(onCall).toHaveBeenLastCalledWith(
    'describe_pod',
    [origin],
    true,
    [],
    'default',
  );
  expect(direct).toMatchObject({
    pods: [
      {
        pod: origin,
        ok: true,
        result: {
          context_iri: context,
          profile: binding.profile,
          source: url,
          version: index.version,
          shapes: [
            {
              shape: '#Article',
              fields: [
                {
                  path: 'schema:editor',
                  name: 'Redaktion',
                  meaning: 'Wählt Bild und Tag',
                },
                {
                  path: 'schema:contributor',
                  name: 'Mitwirkende',
                  meaning: 'Im Reader ausgeblendet',
                },
                {
                  path: 'schema:isBasedOn',
                  meaning: 'Originalbericht',
                  next_shape: '#Source',
                },
              ],
            },
          ],
        },
      },
    ],
  });
  expect(await call('describe_view')).toMatchObject({
    ...story,
    context_iri: context,
    profile_version: index.version,
    field_help: expect.stringContaining('describe_pod'),
  });
  expect(await call('describe_pod', { targets: [origin] })).toEqual(direct);
  expect(onCall).toHaveBeenLastCalledWith(
    'describe_pod',
    [origin],
    true,
    [],
    'current',
  );
  expect(
    await call('describe_pod', { targets: [origin], shape_iri: article }),
  ).toEqual(direct);
  expect(onCall).toHaveBeenLastCalledWith(
    'describe_pod',
    [origin],
    true,
    [],
    'filtered',
  );
  expect(await call('describe_pod', { predicate_iri: link })).toMatchObject({
    pods: [
      { result: { shapes: [{ shape: '#Article' }, { shape: '#Image' }] } },
      { pod: club, result: { profile: null } },
    ],
  });
  expect(
    await call('describe_pod', {
      targets: [origin],
      context_iri: ['urn:other'],
    }),
  ).toMatchObject({ pods: [{ result: { profile: null } }] });
  expect(await call('describe_pod', { targets: [] })).toEqual({ pods: [] });
  expect(await call('describe_pod', { context_iri: [] })).toHaveProperty(
    'error',
  );
  expect(
    await call('describe_pod', { overview: true, shape_iri: article }),
  ).toHaveProperty('error');
  expect(calls).not.toHaveBeenCalled();
});

it('drops the article shape on an unprofiled event and returns to an overview on an archive', async () => {
  const { pod, call } = reader();
  let active: WebMcpView = story;
  await pod.register({ view: () => active }, lifetime().signal);
  const overview = await call('describe_pod', { overview: true });
  expect(overview).toMatchObject({
    pods: [
      {
        result: {
          shapes: [
            {
              fields: [
                'schema:editor',
                'schema:contributor',
                'schema:isBasedOn',
              ],
            },
            { shape: '#Image' },
            { shape: '#Source' },
          ],
        },
      },
      { result: { profile: null } },
    ],
  });
  const event = await call('describe_pod', { targets: [club] });
  active = { pod: club, resource_iri: 'urn:concert', reading_shape: null };
  expect(await call('describe_view')).not.toHaveProperty('field_help');
  expect(await call('describe_pod')).toEqual(event);
  expect(event).toMatchObject({
    pods: [{ pod: club, result: { profile: null } }],
  });
  active = { language: 'de-DE' };
  expect(await call('describe_pod')).toEqual(overview);
});

it('preserves competing interpretations until the host supplies the profile', async () => {
  const other = {
    ...binding,
    profile: 'urn:alternate',
    loadProfile: async () => ({ ...index, version: '2.0.0' }),
  };
  const { pod, call } = reader([binding, other]);
  let active: WebMcpView = story;
  await pod.register({ view: () => active }, lifetime().signal);
  expect(await call('describe_view')).not.toHaveProperty('profile_version');
  expect(await call('describe_pod')).toMatchObject({
    pods: [
      {
        result: {
          profiles: [
            { profile: binding.profile, version: '1.0.0' },
            { profile: other.profile, version: '2.0.0' },
          ],
        },
      },
    ],
  });
  active = { ...story, profile: other.profile };
  expect(await call('describe_view')).toMatchObject({
    profile_version: '2.0.0',
  });
  expect(await call('describe_pod')).toMatchObject({
    pods: [{ result: { profile: other.profile } }],
  });
});

it('reports failed local profile loads separately and keeps public reads available', async () => {
  const broken = {
    ...binding,
    profile: 'urn:offline',
    loadProfile: async () => {
      throw new Error('offline');
    },
  };
  const { pod, call } = reader([broken]);
  await pod.register({ view: () => story }, lifetime().signal);
  expect(await call('describe_view')).not.toHaveProperty('field_help');
  expect(await call('describe_pod')).toMatchObject({
    partial: true,
    failed_pods: [origin],
  });
  expect(
    await call('find', { targets: [club], text: 'concert' }),
  ).toMatchObject({ pods: [{ ok: true }] });
  const mixed = reader([binding, broken]);
  await mixed.pod.register({ view: () => story }, lifetime().signal);
  expect(await mixed.call('describe_pod')).toMatchObject({
    pods: [
      {
        result: {
          partial: true,
          profiles: [
            { profile: binding.profile },
            { profile: broken.profile, error: expect.any(String) },
          ],
        },
      },
    ],
  });
});

it('normalizes the same host base for profile selection and direct resource reads', async () => {
  const base = origin + '/';
  const { pod, call, post } = setup({
    publicPods: [{ pod: base, profiles: [binding] }],
  });
  await pod.register(
    { view: () => ({ ...story, pod: base }) },
    lifetime().signal,
  );
  expect(await call('describe_view')).toMatchObject({
    pod: origin,
    reading_shape: article,
    profile_version: index.version,
  });
  expect(await call('describe_pod')).toMatchObject({
    pods: [{ pod: origin, result: { shapes: [{ shape: '#Article' }] } }],
  });
  await pod.getResource(
    { pod: base, resource_iri: 'urn:story' },
    lifetime().signal,
  );
  expect(post.mock.calls.at(-1)?.[0]).toBe(origin + '/_system/mcp');
});

it('honours an explicit second context without carrying over the active profile', async () => {
  const other = {
    ...binding,
    context: 'urn:context:b',
    profile: 'urn:profile:b',
  };
  const { pod, call } = reader([binding, other]);
  await pod.register(
    {
      view: () => ({
        ...story,
        context_iri: context,
        profile: binding.profile,
      }),
    },
    lifetime().signal,
  );
  expect(await call('describe_pod', { context_iri: [context] })).toEqual(
    await call('describe_pod'),
  );
  const scope = { targets: [origin], context_iri: [other.context] };
  expect(await call('describe_pod', scope)).toMatchObject({
    pods: [{ result: { context_iri: other.context, profile: other.profile } }],
  });
  const source = await call('describe_pod', {
    ...scope,
    shape_iri: url + '#Source',
  });
  expect(source).toMatchObject({
    pods: [
      {
        result: {
          shapes: [
            {
              shape: '#Source',
              fields: [
                { path: 'schema:author', meaning: 'Quellenautor ausgeblendet' },
              ],
            },
          ],
        },
      },
    ],
  });
  expect(JSON.stringify(await call('describe_pod'))).not.toContain(
    'Quellenautor',
  );
});
