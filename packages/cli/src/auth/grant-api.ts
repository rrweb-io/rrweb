import { parseExactHttpOrigin, parseNonEmptyString } from './config.js';

export interface GrantApi {
  revokeCurrent(input: {
    readonly apiOrigin: string;
    readonly accessToken: string;
  }): Promise<'revoked' | 'indeterminate'>;
}

export type CreateGrantApiInput = Readonly<{
  readonly fetch: typeof globalThis.fetch;
  readonly operationTimeoutMs: number;
  readonly userAgent?: string;
}>;

const MAX_TIMEOUT_MS = 2_147_483_647;
const RESPONSE_CLEANUP_TIMEOUT_MS = 100;
const REQUEST_TIMEOUT = Symbol('grant-api-request-timeout');

function ownDataValue(value: unknown, key: string): unknown {
  if (typeof value !== 'object' || value === null) throw new Error('invalid');
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  if (
    descriptor === undefined ||
    !descriptor.enumerable ||
    !Object.hasOwn(descriptor, 'value')
  ) {
    throw new Error('invalid');
  }
  return descriptor.value;
}

async function discardResponse(response: Response): Promise<void> {
  let cleanupTimer: ReturnType<typeof setTimeout> | undefined;
  try {
    const cancellation = response.body?.cancel();
    if (cancellation === undefined) return;
    await Promise.race([
      cancellation,
      new Promise<void>((resolve) => {
        cleanupTimer = setTimeout(resolve, RESPONSE_CLEANUP_TIMEOUT_MS);
      }),
    ]);
  } catch {
    // Cleanup is best-effort and its error is never surfaced.
  } finally {
    if (cleanupTimer !== undefined) clearTimeout(cleanupTimer);
  }
}

export function createGrantApi(input: CreateGrantApiInput): GrantApi {
  let fetchImplementation: typeof globalThis.fetch;
  let operationTimeoutMs: number;
  let userAgent: string | undefined;
  try {
    fetchImplementation = ownDataValue(
      input,
      'fetch',
    ) as typeof globalThis.fetch;
    operationTimeoutMs = ownDataValue(input, 'operationTimeoutMs') as number;
    userAgent = Object.hasOwn(input, 'userAgent')
      ? (ownDataValue(input, 'userAgent') as string | undefined)
      : undefined;
    if (
      typeof fetchImplementation !== 'function' ||
      !Number.isSafeInteger(operationTimeoutMs) ||
      operationTimeoutMs <= 0 ||
      operationTimeoutMs > MAX_TIMEOUT_MS
    ) {
      throw new Error('invalid');
    }
  } catch {
    throw new TypeError('Grant API configuration is invalid.');
  }

  return Object.freeze({
    async revokeCurrent(value: {
      readonly apiOrigin: string;
      readonly accessToken: string;
    }) {
      let apiOrigin: string;
      let accessToken: string;
      try {
        apiOrigin = parseExactHttpOrigin(
          ownDataValue(value, 'apiOrigin'),
          'apiOrigin',
        );
        accessToken = parseNonEmptyString(
          ownDataValue(value, 'accessToken'),
          'accessToken',
        );
      } catch {
        return 'indeterminate';
      }

      const controller = new AbortController();
      let resolveTimeout!: (value: typeof REQUEST_TIMEOUT) => void;
      const timeout = new Promise<typeof REQUEST_TIMEOUT>((resolve) => {
        resolveTimeout = resolve;
      });
      const timer = setTimeout(() => {
        controller.abort();
        resolveTimeout(REQUEST_TIMEOUT);
      }, operationTimeoutMs);
      let response: Response | undefined;
      try {
        const request = Promise.resolve().then(() =>
          fetchImplementation(`${apiOrigin}/oauth/grants/current`, {
            method: 'DELETE',
            headers: {
              Authorization: `Bearer ${accessToken}`,
              ...(userAgent === undefined ? {} : { 'User-Agent': userAgent }),
            },
            redirect: 'manual',
            signal: controller.signal,
          }),
        );
        const settled = await Promise.race([request, timeout]);
        if (settled === REQUEST_TIMEOUT) {
          void request.then(
            async (lateResponse) => {
              if (lateResponse instanceof Response) {
                await discardResponse(lateResponse);
              }
            },
            () => undefined,
          );
          return 'indeterminate';
        }
        response = settled;
        if (!(response instanceof Response)) return 'indeterminate';
        if (response.status === 204) {
          await discardResponse(response);
          return 'revoked';
        }
        await discardResponse(response);
        return 'indeterminate';
      } catch {
        if (response !== undefined) await discardResponse(response);
        return 'indeterminate';
      } finally {
        clearTimeout(timer);
      }
    },
  });
}
