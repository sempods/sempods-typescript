import assert from 'node:assert/strict';

// Use the tools registered by the installed packages, like the browser agent.
export async function checkWebMcpReader(page) {
  const stories = 'https://sempods.org/fundstueck';
  const events = 'https://sempods.org/aaltra';
  const go = (place) =>
    page.evaluate((place) => globalThis.reader.go(place), place);
  const call = (name, args = {}) =>
    page.evaluate(
      ([name, args]) =>
        globalThis.webMcpTest.tools.get(name).execute(args, {
          signal: new globalThis.AbortController().signal,
        }),
      [name, args],
    );
  const counts = () =>
    page.evaluate(() => {
      const { requests, registrations, tools } = globalThis.webMcpTest;
      return [requests.length, registrations.length, tools.size];
    });
  const content = page.locator('article');
  await page.evaluate(async () => {
    globalThis.reader = await import('/web-mcp-reader.js');
    Object.defineProperty(globalThis, 'toolManager', {
      configurable: true,
      value: undefined,
    });
    Object.defineProperty(globalThis.document, 'modelContext', {
      configurable: true,
      value: undefined,
    });
  });
  await go({ id: 'urn:one' });
  assert.equal(await content.innerText(), 'urn:one');
  assert.deepEqual(await counts(), [0, 0, 0]);
  await page.evaluate(() => {
    const test = globalThis.webMcpTest;
    Object.defineProperty(globalThis, 'toolManager', {
      configurable: true,
      value: test.manager,
    });
    test.offline = true;
  });
  await go({ id: 'urn:preview', preview: true });
  assert.equal(await content.innerText(), 'urn:preview');
  assert.deepEqual(await counts(), [0, 0, 0]);
  // A bound view of the same Pod's editorial context is not a public declaration.
  await go({
    id: 'urn:draft',
    context: stories + '/_system/contexts/editorial',
  });
  assert.equal(await content.innerText(), 'urn:draft');
  assert.deepEqual(await counts(), [0, 0, 0]);
  await go({ id: 'urn:one' });
  await page.waitForFunction(
    () => globalThis.document.body.dataset.failed === 'true',
  );
  assert.equal(await content.innerText(), 'urn:one');
  assert.deepEqual(await counts(), [2, 0, 0]);
  await go({ preview: true });
  await page.evaluate(() => {
    globalThis.webMcpTest.offline = false;
    globalThis.webMcpTest.requests.length = 0;
  });
  await go({ id: 'urn:one' });
  await page.waitForFunction(() =>
    globalThis.webMcpTest.tools.has('show_resource'),
  );
  const article = async (id, language) => {
    const { pods } = await call('describe_pod');
    assert.deepEqual(
      pods.map((p) => p.pod),
      [stories],
    );
    assert.equal(
      pods[0].result.shapes[0].fields[0].meaning,
      language === 'de' ? 'Wählt das Bild aus.' : 'Chooses the picture.',
    );
    const view = await call('describe_view');
    assert.equal(view.resource_iri, id);
    assert.equal(view.url, 'https://app.example/' + id);
    assert.equal(view.pod, stories);
    assert.equal(view.language, language);
    assert.equal(view.reading_shape, 'https://app.example/shapes.ttl#Article');
    assert.equal(view.profile_version, '1.0.0');
    assert.equal(await content.innerText(), id);
  };
  await article('urn:one', 'de');
  const cancelled = await page.evaluate(async (target) => {
    const action = globalThis.webMcpTest.tools.get('show_resource');
    const pending = action.execute(
      { target, resource_iri: 'urn:two' },
      {
        signal: new globalThis.AbortController().signal,
      },
    );
    globalThis.reader.go({});
    return pending.then(
      () => false,
      (error) => error.name === 'AbortError',
    );
  }, stories);
  assert.equal(cancelled, true);
  assert.equal(await content.innerText(), 'Archive');
  const archive = await call('describe_view');
  assert.equal(archive.url, 'https://app.example/archive');
  assert.equal(archive.resource_iri, undefined);
  assert.equal(archive.reading_shape, undefined);
  assert.equal(archive.pod, undefined);
  const overview = await call('describe_pod');
  assert.deepEqual(
    overview.pods.map((p) => p.pod),
    [stories, events],
  );
  assert.deepEqual(overview.pods[0].result.shapes[0].fields, ['schema:editor']);
  await go({ archivePod: events });
  const programme = await call('describe_view');
  assert.equal(programme.pod, events);
  assert.equal(programme.resource_iri, undefined);
  assert.equal(programme.reading_shape, undefined);
  assert.deepEqual(await call('describe_pod'), overview);
  await go({});
  assert.equal((await call('describe_view')).pod, undefined);
  const show = (resource_iri, target = stories) =>
    call('show_resource', { target, resource_iri });
  for (const iri of ['urn:missing', 'urn:withdrawn', 'urn:future']) {
    assert.ok((await show(iri)).error);
    assert.equal(await content.innerText(), 'Archive');
  }
  assert.ok((await show('urn:two', events)).error);
  assert.deepEqual(await show('urn:two'), { opening: 'urn:two' });
  await article('urn:two', 'de');
  const search = await page.evaluate((pod) => {
    const pending = globalThis.webMcpTest.tools
      .get('find')
      .execute(
        { targets: [pod], text: 'concert' },
        { signal: new globalThis.AbortController().signal },
      );
    globalThis.reader.go({ id: 'urn:two', language: 'en' });
    return pending;
  }, events);
  assert.deepEqual(search.pods, [
    { pod: events, ok: true, result: [{ name: 'Evening concert' }] },
  ]);
  await article('urn:two', 'en');
  await go({ id: 'urn:concert', language: 'en' });
  const event = await call('describe_view');
  assert.equal(event.pod, events);
  assert.equal(event.resource_iri, 'urn:concert');
  assert.equal(event.reading_shape, null);
  assert.equal(event.profile, undefined);
  const { pods } = await call('describe_pod');
  assert.deepEqual(
    pods.map((p) => p.pod),
    [events],
  );
  assert.equal(pods[0].result.profile, null);
  assert.deepEqual(await counts(), [2, 5, 5]);
  await go({ id: 'urn:preview', preview: true });
  assert.deepEqual(await counts(), [2, 5, 0]);
  await go({ id: 'urn:one' });
  await page.waitForFunction(() =>
    globalThis.webMcpTest.tools.has('show_resource'),
  );
  await article('urn:one', 'de');
  await page.evaluate(() => globalThis.reader.dispose());
  assert.deepEqual(await counts(), [2, 10, 0]);
}
