// Direct anonymous sempods MCP. One client per explicitly configured Pod.
import manifest from '../package.json' with { type: 'json' };
import {
  isRecord,
  readSchema,
  validate,
  ReadError,
  type Args,
  type Definition,
} from './schema.js';
const reads: Record<string, string> = {
  list_contexts: 'List the named graphs visible to an anonymous reader.',
  find: 'Search for words in literal text. All words must occur in the same value. Hits include linked resources.',
  get_resource:
    'Read one resource by its exact IRI as JSON-LD including outgoing links.',
  get_property_values:
    'Read values of a predicate on a subject. Use full IRIs.',
  sparql_select:
    'Run a read-only SPARQL SELECT or ASK. ORDER BY and LIMIT apply per Pod. SERVICE is unavailable.',
  sparql_graph:
    'Read a graph with SPARQL CONSTRUCT or DESCRIBE. SERVICE is unavailable.',
};
const protocol = '2025-11-25';

// The direct endpoint uses isError for both correctable refusals and internal
// exceptions. Only show client errors and recognised argument diagnostics.
export class ToolError extends ReadError {}

function toolMessage(item: unknown) {
  const fallback = 'Public read failed. Check the query or resource IRI.';
  if (!isRecord(item) || item.type !== 'text' || typeof item.text !== 'string')
    return fallback;
  const message = item.text.replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim();
  const refusal = /^Error \(4\d\d\): .+/;
  const invalidArgument =
    /^Error: (?:argument '[\w-]+' must |(?:unknown|missing (?:or blank )?required) argument: |[\w-]+ must be an absolute IRI: )/;
  if (!refusal.test(message) && !invalidArgument.test(message)) return fallback;
  // Count Unicode code points so the limit cannot split a surrogate pair.
  return message.match(/^.{1,500}/u)![0];
}

export function anonymousPod(pod: string) {
  let sequence = 0;
  let catalogue: Definition[] | undefined;

  // The direct sempods endpoint uses stateless JSON responses. Never borrow
  // a signed-in browser session, follow a redirect or accept a caller's URL.
  async function rpc<T>(
    method: string,
    params: Args,
    signal: AbortSignal,
  ): Promise<T> {
    signal.throwIfAborted();
    const id = method === 'notifications/initialized' ? undefined : ++sequence;
    const response = await fetch(pod + '/_system/mcp', {
      method: 'POST',
      credentials: 'omit',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
      headers: {
        Accept: 'application/json, text/event-stream',
        'Content-Type': 'application/json',
        ...(method === 'initialize'
          ? {}
          : { 'MCP-Protocol-Version': protocol }),
      },
      body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
    });
    if (!response.ok) throw new ReadError('Public Pod unavailable.');
    if (id === undefined) {
      if (response.status !== 202)
        throw new Error('Pod refused initialization.');
      return undefined as T;
    }
    const reply = (await response.json()) as {
      jsonrpc: string;
      id: number;
      result?: T;
      error?: unknown;
    };
    if (
      reply.jsonrpc !== '2.0' ||
      reply.id !== id ||
      !reply.result ||
      reply.error
    )
      throw new ReadError(
        'Pod rejected the request. Check the tool arguments.',
      );
    return reply.result;
  }

  async function discover(signal: AbortSignal) {
    if (catalogue) return catalogue;
    const server = await rpc<{ protocolVersion: string }>(
      'initialize',
      {
        protocolVersion: protocol,
        capabilities: {},
        clientInfo: { name: manifest.name, version: manifest.version },
      },
      signal,
    );
    if (server.protocolVersion !== protocol)
      throw new Error('Unsupported MCP version.');
    await rpc<void>('notifications/initialized', {}, signal);
    const { tools } = await rpc<{ tools: unknown }>('tools/list', {}, signal);
    signal.throwIfAborted();
    if (!Array.isArray(tools))
      throw new ReadError('Invalid public Pod catalogue.');
    const accepted: Definition[] = [];
    for (const tool of tools) {
      if (
        !isRecord(tool) ||
        typeof tool.name !== 'string' ||
        !Object.hasOwn(reads, tool.name)
      )
        continue;
      const inputSchema = readSchema(tool.inputSchema);
      if (inputSchema)
        accepted.push({
          name: tool.name,
          description: reads[tool.name]!,
          inputSchema,
        });
    }
    if (!accepted.length) throw new ReadError('No supported public tools.');
    catalogue = accepted;
    return catalogue;
  }

  async function read(name: string, args: Args, signal: AbortSignal) {
    const tool = (catalogue ?? (await discover(signal))).find(
      (t) => t.name === name,
    );
    if (!tool) throw new ReadError('This Pod does not offer that read.');
    validate(tool.inputSchema, args);
    // Forward arguments unchanged. The Pod enforces its advertised schema.
    const result = await rpc<{
      isError?: boolean;
      content: { type: string; text: string }[];
    }>('tools/call', { name, arguments: args }, signal);
    signal.throwIfAborted();
    const item = result.content?.[0];
    if (result.isError === true) throw new ToolError(toolMessage(item));
    if (result.isError || item?.type !== 'text')
      throw new ReadError(
        'Public read failed. Check the query or resource IRI.',
      );
    const data: unknown = JSON.parse(item.text);
    if (!isRecord(data) && !Array.isArray(data))
      throw new ReadError('Invalid public read result.');
    return data;
  }

  return { discover, read };
}
