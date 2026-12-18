import { vi } from 'vitest';
import { createWebMcp, type WebMcpConfig } from './index.js';
import type { Definition } from './schema.js';
type Tool = Definition & {
  annotations: { readOnlyHint: boolean; untrustedContentHint: boolean };
  naturalLanguageProperties?: {
    description: string;
    inputSchema: object;
    outputSchema: object;
  };
  execute(
    args: Record<string, unknown>,
    options: { signal: AbortSignal },
  ): Promise<object>;
};
export const origin = 'https://example.org/pod';
export const source = {
  pod: origin,
  mcp: origin + '/_system/mcp',
  access: 'public',
  profiles: [],
};
export const names = [
  'list_contexts',
  'find',
  'get_resource',
  'get_property_values',
  'sparql_select',
  'sparql_graph',
];
export const lookup = {
  type: 'object',
  properties: { text: { type: 'string' } },
  required: ['text'],
  additionalProperties: false,
};
export const view = () => ({ language: 'de', resource_iri: 'urn:here' });
export const lifetime = () => new AbortController();
export const response = (value: object) => ({
  content: [{ type: 'text', text: JSON.stringify(value) }],
});

export function setup(
  config: WebMcpConfig = { publicPods: [origin] },
  findSchema: (url: string) => object = () => lookup,
) {
  const calls = vi
    .fn<(signal: AbortSignal) => Promise<object>>()
    .mockResolvedValue(response([{ '@id': 'urn:public' }]));
  const post = vi.fn(async (_url: string, init: RequestInit) => {
    const { method, id } = JSON.parse(String(init.body));
    const reply = (result: object) =>
      Response.json({ jsonrpc: '2.0', id, result });
    switch (method) {
      case 'initialize':
        return reply({ protocolVersion: '2025-11-25' });
      case 'notifications/initialized':
        return new Response(null, { status: 202 });
      case 'tools/list':
        return reply({
          tools: [
            ...names,
            'authorize',
            'update_resource',
            'custom_tool',
            'show_resource',
          ].map((name) => ({
            name,
            description: 'From the Pod',
            inputSchema:
              name === 'find'
                ? findSchema(_url)
                : {
                    type: 'object',
                    properties:
                      name === 'get_resource'
                        ? { resource_iri: { type: 'string' } }
                        : {},
                    required: name === 'get_resource' ? ['resource_iri'] : [],
                    additionalProperties: false,
                  },
          })),
        });
      case 'tools/call':
        return reply(await calls(init.signal!));
      default:
        throw new Error('Unexpected request.');
    }
  });
  const tools = new Map<string, Tool>();
  const registerTool = vi.fn(
    (tool: Tool, { signal }: { signal: AbortSignal }) => {
      tools.set(tool.name, tool);
      signal.addEventListener('abort', () => tools.delete(tool.name));
    },
  );
  vi.stubGlobal('document', { modelContext: { registerTool } });
  vi.stubGlobal('fetch', post);
  const call = (name: string, args = {}, signal = lifetime().signal) =>
    tools.get(name)!.execute(args, { signal });
  return { pod: createWebMcp(config), tools, post, calls, registerTool, call };
}
