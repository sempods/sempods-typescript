import { afterEach, expect, it, vi } from 'vitest';
import { createWebMcp, installWebMcp } from './index.js';
import {
  source,
  origin,
  view,
  setup,
  names,
  lookup,
  lifetime,
  response,
} from './web-mcp.helpers.test.js';
afterEach(() => vi.unstubAllGlobals());

it('registers only six anonymous reads and the current view, reusing live schemas and results', async () => {
  const { pod, tools, call, post } = setup();
  const screen = lifetime();
  await pod.register({ view }, screen.signal);
  expect([...tools.keys()]).toEqual([...names, 'describe_view', 'list_pods']);
  expect(
    [...tools.values()].every(
      (t) => t.annotations.readOnlyHint && t.annotations.untrustedContentHint,
    ),
  ).toBe(true);
  expect(tools.get('find')).toMatchObject({ inputSchema: lookup });
  expect(tools.get('find')?.inputSchema.properties.targets).toMatchObject({
    type: 'array',
  });
  expect(await call('describe_view')).toMatchObject({
    ...view(),
    pod: origin,
    source,
  });
  expect(await call('find', { text: 'a' })).toEqual({
    pods: [{ pod: source.pod, ok: true, result: [{ '@id': 'urn:public' }] }],
  });
  const requests = post.mock.calls.map(([url, init]) => {
    expect(url).toBe(source.mcp);
    expect(init).toMatchObject({
      method: 'POST',
      credentials: 'omit',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
    });
    const headers = new Headers(init.headers);
    expect(headers.has('authorization')).toBe(false);
    const message = JSON.parse(String(init.body));
    expect(headers.get('MCP-Protocol-Version')).toBe(
      message.method === 'initialize' ? null : '2025-11-25',
    );
    return message;
  });
  expect(requests.map((r) => r.method)).toEqual([
    'initialize',
    'notifications/initialized',
    'tools/list',
    'tools/call',
  ]);
  expect(requests[1]).not.toHaveProperty('id');
  expect(requests[3].params).toEqual({
    name: 'find',
    arguments: { text: 'a' },
  });
  screen.abort();
  expect(tools.size).toBe(0);
  await pod.register({ view: () => ({ language: 'en' }) }, lifetime().signal);
  expect(await call('describe_view')).toMatchObject({ language: 'en', source });
  expect(post).toHaveBeenCalledTimes(4);
});

it('does not contact the Pod without WebMCP, or register tools after discovery fails', async () => {
  const { pod, post, registerTool } = setup();
  vi.stubGlobal('document', {});
  expect(await pod.register({ view }, lifetime().signal)).toBe(false);
  expect(post).not.toHaveBeenCalled();
  vi.stubGlobal('document', { modelContext: { registerTool } });
  post.mockResolvedValueOnce(new Response(null, { status: 401 }));
  await expect(pod.register({ view }, lifetime().signal)).rejects.toThrow(
    /unavailable/,
  );
  expect(post).toHaveBeenCalledTimes(1);
  expect(registerTool).not.toHaveBeenCalled();
});

it('lets the host distinguish discovery and registration failures from unsupported browsers and disposal', async () => {
  const { post, registerTool } = setup();
  const options = { publicPods: [origin] };
  const offline = new TypeError('Failed to fetch');
  post.mockRejectedValueOnce(offline);
  const failed = installWebMcp(options);
  expect(await failed.ready).toBe(false);
  expect(failed.error?.cause).toBe(offline);

  const conflict = new Error('Already registered');
  registerTool.mockImplementationOnce(() => {
    throw conflict;
  });
  const duplicate = installWebMcp(options);
  expect(await duplicate.ready).toBe(false);
  expect(duplicate.error).toBe(conflict);

  vi.stubGlobal('document', {});
  const unsupported = installWebMcp(options);
  expect(await unsupported.ready).toBe(false);
  expect(unsupported.error).toBeUndefined();
});

it('drops an obsolete discovery without caching a partial catalogue', async () => {
  const { pod, post, registerTool } = setup();
  const screen = lifetime();
  const pending = pod.register({ view }, screen.signal);
  screen.abort();
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  expect(post).toHaveBeenCalledTimes(1);
  expect(registerTool).not.toHaveBeenCalled();
  expect(await pod.register({ view }, lifetime().signal)).toBe(true);
});

it('refuses undeclared arguments and distinguishes failures from empty results', async () => {
  const { pod, call, calls } = setup();
  await pod.register({ view }, lifetime().signal);
  for (const args of [
    { text: 'a', pod: 'https://elsewhere.org' },
    {},
    { text: 'a', name: 'authorize' },
  ])
    expect(await call('find', args)).toHaveProperty('error');
  expect(calls).not.toHaveBeenCalled();
  calls.mockResolvedValueOnce(response([]));
  expect(await call('find', { text: 'a' })).toEqual({
    pods: [{ pod: source.pod, ok: true, result: [] }],
  });
});

it('preserves useful Pod refusals and keeps unclassified or internal details private', async () => {
  const { pod, call, calls } = setup();
  await pod.register({}, lifetime().signal);
  for (const [tool, args, text, message] of [
    [
      'sparql_select',
      { query: 'SELECT ?s WHERE { ?s ?p }' },
      'Error (400):\nEncountered "}" at\u0000line 1, column 25',
      'Error (400): Encountered "}" at line 1, column 25',
    ],
    [
      'get_resource',
      { resource_iri: 'urn:missing' },
      'Error (404): Not found',
      'Error (404): Not found',
    ],
    [
      'get_resource',
      { resource_iri: 'relative' },
      'Error: resource_iri must be an absolute IRI: relative',
      'Error: resource_iri must be an absolute IRI: relative',
    ],
    [
      'find',
      { text: 'x' },
      'Error (400): ' + '🌍'.repeat(600),
      'Error (400): ' + '🌍'.repeat(487),
    ],
  ] as const) {
    calls.mockResolvedValueOnce({
      isError: true,
      content: [{ type: 'text', text }],
    });
    expect(await call(tool, args)).toEqual({
      partial: true,
      failed_pods: [origin],
      pods: [
        { pod: origin, ok: false, error: { kind: 'tool_error', message } },
      ],
    });
  }
  for (const text of [
    'private details',
    'Error: connection refused at private host',
    'Error (500): private details',
    '',
  ]) {
    calls.mockResolvedValueOnce({
      isError: true,
      content: [{ type: 'text', text }],
    });
    expect(await call('find', { text: 'x' })).toMatchObject({
      pods: [
        {
          ok: false,
          error: {
            kind: 'tool_error',
            message: 'Public read failed. Check the query or resource IRI.',
          },
        },
      ],
    });
  }
});

it('only navigates through the host and never resolves input as a link', async () => {
  const { pod, tools, call, calls } = setup();
  const show = vi.fn(
    async ({ resource_iri }: { resource_iri: string }) =>
      resource_iri === 'urn:there',
  );
  await pod.register({ view, show }, lifetime().signal);
  expect(tools.get('show_resource')?.annotations.readOnlyHint).toBe(false);
  expect(
    await call('show_resource', { resource_iri: 'urn:there', preview: true }),
  ).toHaveProperty('error');
  expect(show).not.toHaveBeenCalled();
  expect(
    await call('show_resource', { resource_iri: 'https://example.org/other' }),
  ).toHaveProperty('error');
  expect(await call('show_resource', { resource_iri: 'urn:there' })).toEqual({
    opening: 'urn:there',
  });
  expect(calls).not.toHaveBeenCalled();
});

it('cancels reads on registration teardown and removes tools after partial registration failure', async () => {
  const { pod, tools, call, calls, registerTool } = setup();
  const screen = lifetime();
  await pod.register({ view }, screen.signal);
  const pending = call('find', { text: 'x' });
  screen.abort();
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  expect(calls.mock.calls[0]![0].aborted).toBe(true);
  expect(tools.size).toBe(0);
  registerTool.mockImplementationOnce(() => {
    throw new Error('Conflict');
  });
  await expect(pod.register({ view }, lifetime().signal)).rejects.toThrow(
    /Conflict/,
  );
  expect(tools.size).toBe(0);
});

const second = 'https://example.org/other';
it('matches only explicitly declared sources, contexts and profiles before discovery', () => {
  const { pod, post } = setup({
    publicPods: [
      {
        pod: origin,
        profiles: [
          {
            context: 'urn:main',
            profile: 'urn:reader',
            loadProfile: async () => {
              throw new Error('Unnecessary load');
            },
          },
        ],
      },
      second,
    ],
  });
  expect(pod.hasSource()).toBe(false);
  expect(pod.hasSource(origin + '/', 'urn:main', 'urn:reader')).toBe(true);
  expect(pod.hasSource(origin, 'urn:private')).toBe(false);
  expect(pod.hasSource(origin, 'urn:main', 'urn:other')).toBe(false);
  expect(pod.hasSource(second)).toBe(true);
  expect(pod.hasSource(second, 'urn:main')).toBe(false);
  expect(pod.hasSource('invalid')).toBe(false);
  expect(pod.hasSource('https://elsewhere.example')).toBe(false);
  expect(createWebMcp({ publicPods: [origin] }).hasSource()).toBe(true);
  expect(post).not.toHaveBeenCalled();
});

it('keeps an independent search running when a previously accepted route commits', async () => {
  const { pod, calls, call, registerTool } = setup({
    publicPods: [origin, second],
  });
  let screen = lifetime();
  await pod.register(
    { viewSignal: () => screen.signal, show: () => true },
    lifetime().signal,
  );
  const count = registerTool.mock.calls.length;
  expect(
    await call('show_resource', { target: origin, resource_iri: 'urn:next' }),
  ).toEqual({ opening: 'urn:next' });
  const pending = call('find', { text: 'concert', targets: [second] });
  screen.abort();
  screen = lifetime();
  expect(await pending).toEqual({
    pods: [{ pod: second, ok: true, result: [{ '@id': 'urn:public' }] }],
  });
  expect(calls.mock.calls[0]![0].aborted).toBe(false);
  expect(registerTool).toHaveBeenCalledTimes(count);

  const request = lifetime();
  const cancelled = call(
    'find',
    { text: 'b', targets: [second] },
    request.signal,
  );
  request.abort();
  await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' });
  expect(calls.mock.calls[1]![0].aborted).toBe(true);
});

it.each(['describe_view', 'describe_pod'])(
  'drops a pending %s result when the screen changes',
  async (name) => {
    const { pod, call } = setup({ publicPods: [origin], describePod: true });
    const screen = lifetime();
    await pod.register(
      { view, viewSignal: () => screen.signal },
      lifetime().signal,
    );
    const pending = call(name);
    screen.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  },
);

it('routes only to configured sources, including empty targets and single-host navigation', async () => {
  const { pod, call, post, calls } = setup({ publicPods: [source, second] });
  const show = vi.fn(async () => true);
  await pod.register({ view, show }, lifetime().signal);
  expect(await call('list_pods')).toEqual({
    pods: [
      source,
      {
        pod: second,
        access: 'public',
        mcp: second + '/_system/mcp',
        profiles: [],
      },
    ],
  });
  for (const targets of [null, 1, [1], ['']])
    expect(await call('find', { targets, text: 'a' })).toHaveProperty('error');
  expect(await call('find', { targets: [], text: 'a' })).toEqual({ pods: [] });
  expect(
    await call('find', { targets: ['https://unlisted.org'], text: 'a' }),
  ).toMatchObject({ partial: true });
  expect(calls).not.toHaveBeenCalled();
  await call('find', { targets: [second], text: 'x' });
  expect(post.mock.calls.at(-1)?.[0]).toBe(second + '/_system/mcp');
  expect(
    JSON.parse(String(post.mock.calls.at(-1)?.[1].body)).params.arguments,
  ).toEqual({ text: 'x' });
  for (const args of [{}, { target: 'https://unknown.org' }])
    expect(
      await call('show_resource', { ...args, resource_iri: 'urn:other' }),
    ).toHaveProperty('error');
  expect(show).not.toHaveBeenCalled();
  await call('show_resource', { target: second, resource_iri: 'urn:other' });
  expect(show).toHaveBeenCalledWith(
    { pod: second, resource_iri: 'urn:other' },
    expect.any(AbortSignal),
  );
});

it('preserves successful results and attributes incomplete reads to the failed Pod', async () => {
  const { pod, call, calls } = setup({ publicPods: [source, second] });
  const onCall = vi.fn();
  await pod.register({ view, onCall }, lifetime().signal);
  calls.mockRejectedValueOnce(new Error('private details'));
  expect(await call('find', { text: 'x' })).toEqual({
    pods: [
      {
        pod: source.pod,
        ok: false,
        error: { kind: 'pod_error', message: 'Public resource unavailable.' },
      },
      { pod: second, ok: true, result: [{ '@id': 'urn:public' }] },
    ],
    failed_pods: [source.pod],
    partial: true,
  });
  expect(onCall).toHaveBeenCalledWith(
    'find',
    [source.pod, second],
    false,
    [source.pod],
    undefined,
  );
});

it('allows a healthy source to register even if the other catalogue fails, then retries discovery', async () => {
  const { pod, post, call } = setup({ publicPods: [source, second] });
  post.mockRejectedValueOnce(new Error('offline'));
  expect(await pod.register({ view }, lifetime().signal)).toBe(true);
  expect(await call('find', { text: 'a' })).toMatchObject({
    pods: [
      { pod: source.pod, ok: true },
      { pod: second, ok: true },
    ],
  });
  expect(
    post.mock.calls.filter(
      ([url, init]) =>
        url === source.mcp &&
        JSON.parse(String(init.body)).method === 'initialize',
    ),
  ).toHaveLength(2);
});

it('gives the ToolManager draft agent-visible schemas and aborts even a pending installation', async () => {
  const { tools, registerTool } = setup();
  vi.stubGlobal('document', {});
  vi.stubGlobal('toolManager', { registerTool });
  const first = installWebMcp({ publicPods: [origin] });
  first.dispose();
  expect(await first.ready).toBe(false);
  expect(first.error).toBeUndefined();
  expect(tools.size).toBe(0);
  const site = installWebMcp({ publicPods: [origin] });
  expect(await site.ready).toBe(true);
  expect(site.error).toBeUndefined();
  expect(tools.get('find')?.naturalLanguageProperties).toMatchObject({
    inputSchema: {
      properties: { ...lookup.properties, targets: { type: 'array' } },
    },
    description: expect.stringContaining('Search'),
    outputSchema: { type: 'object' },
    annotations: { untrustedContentHint: true, readOnlyHint: true },
  });
  site.dispose();
  expect(tools.size).toBe(0);
});

it('projects only supported optional inputs and refuses unsupported required inputs or reserved routing keys', async () => {
  const properties = {
    ...lookup.properties,
    filter: { type: 'object' },
    weight: { type: 'number' },
  };
  const { pod, tools, call, calls } = setup(undefined, () => ({
    ...lookup,
    properties,
  }));
  await pod.register({}, lifetime().signal);
  expect(Object.keys(tools.get('find')!.inputSchema.properties)).toEqual([
    'text',
    'targets',
  ]);
  expect(await call('find', { text: 'x', filter: {} })).toHaveProperty('error');
  expect(calls).not.toHaveBeenCalled();
  expect(await call('find', { text: 'x' })).toMatchObject({
    pods: [{ ok: true }],
  });

  for (const schema of [
    { ...lookup, properties, required: ['text', 'filter'] },
    { ...lookup, properties: { ...properties, targets: { type: 'object' } } },
    { ...lookup, properties, additionalProperties: true },
  ]) {
    const invalid = setup(undefined, () => schema);
    await invalid.pod.register({}, lifetime().signal);
    expect(invalid.tools.has('find')).toBe(false);
    expect(invalid.tools.has('get_resource')).toBe(true);
  }
});

it('advertises all supported fields and only shared requirements in either Pod order', async () => {
  for (const publicPods of [
    [origin, second],
    [second, origin],
  ]) {
    const { pod, tools, call, calls, post } = setup({ publicPods }, (url) =>
      url === source.mcp
        ? lookup
        : {
            ...lookup,
            properties: {
              ...lookup.properties,
              limit: { type: 'integer', maximum: 5 },
            },
            required: ['text', 'limit'],
          },
    );
    await pod.register({}, lifetime().signal);
    expect(tools.get('find')!.inputSchema).toMatchObject({
      required: ['text'],
      additionalProperties: false,
      properties: { limit: { type: 'integer', maximum: 5 } },
    });
    expect(
      await call('find', { targets: [second], text: 'x', limit: 4 }),
    ).toMatchObject({ pods: [{ pod: second, ok: true }] });
    expect(
      JSON.parse(String(post.mock.calls.at(-1)![1].body)).params.arguments,
    ).toEqual({ text: 'x', limit: 4 });
    expect(await call('find', { targets: [origin], text: 'x' })).toMatchObject({
      pods: [{ pod: origin, ok: true }],
    });
    expect(await call('find', { text: 'x', limit: 3 })).toMatchObject({
      partial: true,
      failed_pods: [origin],
    });
    expect(await call('find', { text: 'x' })).toMatchObject({
      partial: true,
      failed_pods: [second],
    });
    expect(await call('find', { limit: 5 })).toHaveProperty('error');
    expect(calls).toHaveBeenCalledTimes(4);
  }
});

it('accepts different field types at the page and validates each destination before dispatch', async () => {
  const { pod, call, calls } = setup({ publicPods: [origin, second] }, (url) =>
    url === source.mcp
      ? lookup
      : {
          ...lookup,
          properties: { text: { type: 'integer' } },
        },
  );
  await pod.register({}, lifetime().signal);
  expect(await call('find', { text: 'x' })).toMatchObject({
    partial: true,
    failed_pods: [second],
  });
  expect(calls).toHaveBeenCalledTimes(1);
  expect(await call('find', { targets: [second], text: 2 })).toMatchObject({
    pods: [{ pod: second, ok: true }],
  });
  expect(await call('find', { text: false })).toHaveProperty('error');
  expect(calls).toHaveBeenCalledTimes(2);
});

it('requires distinct HTTPS Pod bases and exposes only declared metadata', async () => {
  for (const entry of [
    'http://example.org',
    'https://user@example.org',
    'https://example.org/p?a=1',
    'https://example.org/p#f',
  ])
    expect(() => createWebMcp({ publicPods: [entry] })).toThrow();
  expect(() => createWebMcp({ publicPods: [origin, origin + '/'] })).toThrow();
  const host = { pod: origin, privateState: 'unrelated', mcp: second };
  const { pod, post, call } = setup({ publicPods: [host] });
  await pod.register({}, lifetime().signal);
  expect(JSON.stringify(await call('list_pods'))).not.toContain('unrelated');
  expect(post.mock.calls.every(([url]) => url === source.mcp)).toBe(true);
  await expect(
    pod.getResource(
      { pod: second, resource_iri: 'urn:here' },
      lifetime().signal,
    ),
  ).rejects.toThrow('Unknown Pod');
});

it('refuses mismatched protocol versions and invalid RPC responses before registration', async () => {
  const { post, pod, registerTool } = setup();
  for (const message of [
    { id: 1, result: { protocolVersion: 'other' } },
    { id: 0, result: { protocolVersion: '2025-11-25' } },
  ]) {
    post.mockResolvedValueOnce(Response.json({ jsonrpc: '2.0', ...message }));
    await expect(pod.register({}, lifetime().signal)).rejects.toThrow(
      'unavailable',
    );
  }
  expect(registerTool).not.toHaveBeenCalled();
  expect(post).toHaveBeenCalledTimes(2);
});
