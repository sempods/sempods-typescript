import { describe, expect, it } from 'vitest';
import {
  anonymous,
  createPod,
  isTransientFailure,
  SdkError,
  type PodFetch,
} from './index.js';

const podUrl = 'https://pod.example/alice';

/** What one SELECT through the client throws (or returns) for an answer. */
async function failureOf(answer: PodFetch) {
  const pod = createPod(podUrl, { auth: anonymous(), fetch: answer });
  try {
    return await pod.sparql.select('SELECT * WHERE { ?s ?p ?o }');
  } catch (error) {
    return error;
  }
}
const status =
  (code: number): PodFetch =>
  async () =>
    new Response(null, { status: code });

describe('isTransientFailure', () => {
  it('is true for a read that got no answer', async () => {
    const error = await failureOf(async () => {
      throw new TypeError('Failed to fetch');
    });
    expect(error).toBeInstanceOf(SdkError);
    expect(isTransientFailure(error)).toBe(true);
  });

  it.each([408, 429, 500, 502, 503, 504])(
    'is true for an answered %i',
    async (code) => {
      const error = await failureOf(status(code));
      expect(error).toBeInstanceOf(SdkError);
      expect(isTransientFailure(error)).toBe(true);
    },
  );

  it.each([400, 404, 409, 501, 505, 507])(
    'is false for an answered %i',
    async (code) => {
      const error = await failureOf(status(code));
      expect(error).toBeInstanceOf(SdkError);
      expect(isTransientFailure(error)).toBe(false);
    },
  );

  it('is false for refusals and cancellation, which are results', async () => {
    const refused = await failureOf(status(403));
    expect(refused).toEqual({ kind: 'refused', status: 403 });
    expect(isTransientFailure(refused)).toBe(false);
    const controller = new AbortController();
    controller.abort();
    const pod = createPod(podUrl, { auth: anonymous(), fetch: status(503) });
    const cancelled = await pod.sparql.select('SELECT * WHERE { ?s ?p ?o }', {
      signal: controller.signal,
    });
    expect(cancelled).toEqual({ kind: 'cancelled' });
    expect(isTransientFailure(cancelled)).toBe(false);
  });

  it('is false for other failures and for values that are no SdkError', () => {
    const failure = (reason: ConstructorParameters<typeof SdkError>[0]) =>
      new SdkError(reason, 'test');
    expect(
      isTransientFailure(failure({ code: 'transport', problem: 'cancelled' })),
    ).toBe(false);
    expect(
      isTransientFailure(failure({ code: 'response', problem: 'body' })),
    ).toBe(false);
    expect(isTransientFailure(failure({ code: 'authentication' }))).toBe(false);
    expect(
      isTransientFailure(
        failure({
          code: 'discovery',
          stage: 'resource',
          problem: 'network',
        }),
      ),
    ).toBe(false);
    expect(isTransientFailure(new TypeError('Failed to fetch'))).toBe(false);
    expect(isTransientFailure({ code: 'http', status: 503 })).toBe(false);
    expect(isTransientFailure(undefined)).toBe(false);
  });
});
