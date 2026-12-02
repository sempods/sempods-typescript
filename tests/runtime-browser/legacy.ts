// The page of an app still on a published SDK (#393): bundled against
// `@sempods/app-sdk@0.8.0`, the last release that stores a re-authorization as
// `authorizing` with its session as `previous`. Its runtime options equal
// consumer.ts in the same mode, so both share one namespace and its records.
import {
  createBrowserRuntime,
  type BrowserRuntime,
  type StartupReport,
} from '@sempods/app-sdk';
declare global {
  interface Window {
    legacy: { runtime: BrowserRuntime; report?: StartupReport };
  }
}
const mode = new URL(location.href).searchParams.get('identity')!;
const runtime = createBrowserRuntime({
  identity: {
    kind: 'dynamic',
    name: 'Wire fixture',
    redirectUri: location.origin + '/callback?identity=' + mode,
  },
  scopes: { required: ['tasks'], optional: ['ai'] },
  returnTo: '/app?identity=' + mode,
  development: 'loopback-http',
});
window.legacy = { runtime };
// The released SDK leases its storage alone: a page that leaves lets go.
window.addEventListener('pagehide', () => runtime.dispose());
window.legacy.report = await runtime.initialize();
document.querySelector('#alice')!.addEventListener('click', () => {
  void runtime.connect(location.origin + '/alice');
});
document.querySelector('#login')!.addEventListener('click', () => {
  void runtime.beginAuthorization(runtime.getSnapshot().at(-1)!.id);
});
document.body.dataset.ready = 'true';
