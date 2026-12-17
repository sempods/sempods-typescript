/**
 * The public runtime surface of each entry point, as an explicit budget: any
 * addition or removal is an API decision and must update this list (and the
 * package README). Types are reviewed with the declarations.
 */
import { expect, it } from 'vitest';

it.each([
  [
    '@sempods/app-sdk',
    () => import('./index.js'),
    [
      'RuntimeError',
      'bindCreation',
      'bindResourceEditor',
      'createAppController',
      'createBrowserRuntime',
      'createFormatters',
      'createLocale',
      'createViewLoader',
      'describeFailure',
      'englishMessages',
      'germanMessages',
      'resolveLocale',
    ],
  ],
  [
    '@sempods/app-sdk/react',
    () => import('./react/index.js'),
    [
      'AccessGate',
      'AccessNotice',
      'AccessPrompt',
      'AccessPrompts',
      'AppAccess',
      'AppStartup',
      'CallbackNotice',
      'ContextAccess',
      'LoadNotice',
      'Notices',
      'PodChooser',
      'RemoveButton',
      'ResourceEditor',
      'SdkLocaleProvider',
      'SempodsProvider',
      'TargetScreen',
      'UnresolvedNotices',
      'UpdateNotice',
      'useAccessPrompts',
      'useApp',
      'useAppState',
      'useConnections',
      'useContextEditor',
      'useContextSources',
      'useContextUpdate',
      'useContexts',
      'useCreation',
      'useDraftGuard',
      'useFieldUpdate',
      'useList',
      'useLoad',
      'useMessages',
      'useNotice',
      'useNotices',
      'usePodActions',
      'usePodContexts',
      'usePodList',
      'usePodLoad',
      'usePodLoads',
      'useResourceEditor',
      'useSdkLocale',
      'useSelection',
      'useView',
      'useWorkflowAccess',
    ],
  ],
  [
    '@sempods/app-sdk/testing',
    () => import('./testing/index.js'),
    ['createMemoryPod'],
  ],
] as const)('%s exports exactly its budget', async (_entry, load, names) => {
  expect(Object.keys(await load()).sort()).toEqual([...names]);
});
