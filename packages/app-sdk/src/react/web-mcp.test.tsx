// @vitest-environment jsdom
import { StrictMode, Suspense, startTransition } from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { deferred } from '../runtime/fixture.test.js';
import { useWebMcpView, type WebMcpViewOptions } from './index.js';

afterEach(cleanup);

function reader() {
  return {
    hasSource: vi.fn(() => true),
    register: vi
      .fn<NonNullable<WebMcpViewOptions['reader']>['register']>()
      .mockResolvedValue(true),
  };
}
const url = 'https://app.example/read';
const selection = {
  pod: 'https://example.org/pod',
  resource_iri: 'urn:second',
};
function Screen(props: WebMcpViewOptions) {
  useWebMcpView(props);
  return <article>{props.resource ?? 'Archive'}</article>;
}

it('skips missing declarations, unavailable views, inactive screens and immediate cleanup', async () => {
  const client = reader();
  const app = render(<Screen url={url} resource="urn:one" />);
  expect(screen.getByText('urn:one')).toBeTruthy();
  const props = { url, reader: client, resource: 'urn:one' };
  app.rerender(<Screen {...props} source={null} />);
  await Promise.resolve();
  app.rerender(<Screen {...props} enabled={false} />);
  await Promise.resolve();
  client.hasSource.mockReturnValueOnce(false);
  app.rerender(<Screen {...props} source={selection.pod} />);
  await Promise.resolve();
  app.rerender(<Screen {...props} />);
  app.unmount();
  await Promise.resolve();
  expect(client.register).not.toHaveBeenCalled();
});

it('keeps one setup across Strict Mode and rerenders and uses the committed callback', async () => {
  const client = reader();
  const setup = deferred<boolean>();
  client.register.mockReturnValueOnce(setup.promise);
  const first = vi.fn(() => false);
  const latest = vi.fn(() => true);
  const props = {
    url,
    reader: client,
    resource: 'urn:one',
    shape: '#Article',
    shapesUrl: 'https://app.example/shapes.ttl',
  };
  const app = render(<Screen {...props} showResource={first} />, {
    wrapper: StrictMode,
  });
  await Promise.resolve();
  const [page, lifetime] = client.register.mock.calls[0]!;
  const initial = page.viewSignal();
  app.rerender(<Screen {...props} showResource={latest} />);
  expect(page.viewSignal()).toBe(initial);
  app.rerender(<Screen {...props} resource="urn:next" showResource={latest} />);
  setup.resolve(true);
  await setup.promise;
  expect(client.register).toHaveBeenCalledTimes(1);
  expect(initial.aborted).toBe(true);
  expect(page.view()).toMatchObject({
    resource_iri: 'urn:next',
    reading_shape: props.shapesUrl + '#Article',
  });
  expect(page.show!(selection, page.viewSignal())).toBe(true);
  expect(first).not.toHaveBeenCalled();
  expect(latest).toHaveBeenCalledWith(selection, page.viewSignal());
  app.rerender(<Screen {...props} />);
  expect(lifetime.aborted).toBe(true);
  await Promise.resolve();
  expect(client.register.mock.calls[1]![0].show).toBeUndefined();
  app.unmount();
  expect(client.register.mock.calls[1]![1].aborted).toBe(true);
});

it('keeps the declared Pod on an archive and clears it on a cross-Pod archive', async () => {
  const client = reader();
  const props = { url, reader: client, language: 'de' };
  const app = render(
    <Screen
      {...props}
      source={selection.pod}
      resource="urn:one"
      shape="urn:Article"
    />,
  );
  await Promise.resolve();
  const [page] = client.register.mock.calls[0]!;
  const events = 'https://example.org/events';
  app.rerender(<Screen {...props} source={events} />);
  expect(page.view()).toStrictEqual({ url, language: 'de', pod: events });
  app.rerender(<Screen {...props} />);
  expect(page.view()).toStrictEqual({ url, language: 'de' });
});

it('resolves only local fragments against the published document and honors the page language', async () => {
  const client = reader();
  const props = { url, reader: client, resource: 'urn:one', language: 'nl' };
  const app = render(<Screen {...props} shape="#Article" />);
  await Promise.resolve();
  const [page] = client.register.mock.calls[0]!;
  expect(page.view()).toMatchObject({ reading_shape: null, language: 'nl' });
  app.rerender(
    <Screen {...props} shape="urn:article" shapesUrl="https://app.example/" />,
  );
  expect(page.view().reading_shape).toBe('urn:article');
});

it('does not publish the view or handler of a suspended render', async () => {
  const client = reader();
  const waiting = deferred<void>();
  function Reader({ pending }: { pending: boolean }) {
    useWebMcpView({
      url,
      reader: client,
      resource: pending ? 'urn:hidden' : 'urn:public',
      showResource: () => !pending,
    });
    if (pending) throw waiting.promise;
    return <p>Published</p>;
  }
  const app = render(<Reader pending={false} />, { wrapper: Suspense });
  await Promise.resolve();
  const [page] = client.register.mock.calls[0]!;
  const signal = page.viewSignal();
  await act(async () =>
    startTransition(() => app.rerender(<Reader pending />)),
  );
  expect(page.view().resource_iri).toBe('urn:public');
  expect(page.show!(selection, signal)).toBe(true);
  expect(signal.aborted).toBe(false);
});

it('isolates registration failure, retries on reactivation and ignores late setup errors', async () => {
  const client = reader();
  const late = deferred<boolean>();
  const failure = new Error('Conflict');
  client.register
    .mockRejectedValueOnce(failure)
    .mockReturnValueOnce(late.promise);
  const onError = vi.fn();
  const props = { url, reader: client, onError };
  const app = render(<Screen {...props} />);
  await vi.waitFor(() => expect(onError).toHaveBeenCalledWith(failure));
  expect(client.register.mock.calls[0]![1].aborted).toBe(true);
  expect(screen.getByText('Archive')).toBeTruthy();
  app.rerender(<Screen {...props} enabled={false} />);
  app.rerender(<Screen {...props} />);
  await Promise.resolve();
  const [page, signal] = client.register.mock.calls[1]!;
  app.unmount();
  expect(page.viewSignal().aborted).toBe(true);
  expect(signal.aborted).toBe(true);
  late.reject(new Error('After unmount'));
  await Promise.resolve();
  expect(onError).toHaveBeenCalledTimes(1);
});
