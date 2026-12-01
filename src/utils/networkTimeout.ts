/**
 * Bounded network & async timeout utilities to permanently prevent
 * infinite loading spinners on slow, unstable, or stalled connections.
 */

export class NetworkTimeoutError extends Error {
  public readonly isTimeout = true;
  public readonly timeoutMs: number;

  constructor(message: string, timeoutMs: number) {
    super(message);
    this.name = 'NetworkTimeoutError';
    this.timeoutMs = timeoutMs;
  }
}

export function isTimeoutOrAbortError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const anyErr = err as { name?: string; isTimeout?: boolean; message?: string };
  return (
    anyErr.isTimeout === true ||
    anyErr.name === 'NetworkTimeoutError' ||
    anyErr.name === 'AbortError' ||
    anyErr.name === 'TimeoutError' ||
    (typeof anyErr.message === 'string' && anyErr.message.toLowerCase().includes('timed out'))
  );
}

/**
 * Wraps any Promise with a strict upper time bound and cleans up its timer
 * immediately when settled so no dangling timers leak memory.
 */
export function withBoundedTimeout<T>(
  promiseOrFn: Promise<T> | (() => Promise<T>),
  timeoutMs: number,
  timeoutMessage = 'Request timed out. Please check your connection and try again.'
): Promise<T> {
  const promise = typeof promiseOrFn === 'function' ? promiseOrFn() : promiseOrFn;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return promise;
  }
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new NetworkTimeoutError(timeoutMessage, timeoutMs));
    }, timeoutMs);

    promise.then(
      (val) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

export interface FetchWithTimeoutInit extends RequestInit {
  timeoutMs?: number;
  operationLabel?: string;
}

/**
 * Drop-in fetch wrapper enforcing an AbortController timeout across all browsers
 * (including older Safari 14 / Chrome 87 / Firefox 78 where AbortSignal.timeout is unavailable).
 */
export async function fetchWithTimeout(
  input: RequestInfo | URL,
  init: FetchWithTimeoutInit = {},
  timeoutMsArg?: number
): Promise<Response> {
  const {
    timeoutMs: initTimeoutMs,
    operationLabel = 'Network request',
    signal: externalSignal,
    ...fetchInit
  } = init;
  const timeoutMs = timeoutMsArg ?? initTimeoutMs ?? 12000;

  if (typeof AbortController === 'undefined') {
    return withBoundedTimeout(
      fetch(input, fetchInit),
      timeoutMs,
      `${operationLabel} timed out after ${Math.round(timeoutMs / 1000)}s`
    );
  }

  const controller = new AbortController();

  const onExternalAbort = () => {
    try {
      controller.abort((externalSignal as any)?.reason);
    } catch {
      controller.abort();
    }
  };

  if (externalSignal) {
    if (externalSignal.aborted) {
      onExternalAbort();
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  let didTimeout = false;
  const timer = setTimeout(() => {
    didTimeout = true;
    try {
      controller.abort(new NetworkTimeoutError(`${operationLabel} timed out after ${Math.round(timeoutMs / 1000)}s`, timeoutMs));
    } catch {
      controller.abort();
    }
  }, timeoutMs);

  try {
    return await fetch(input, {
      ...fetchInit,
      signal: controller.signal
    });
  } catch (err: any) {
    if (didTimeout) {
      throw new NetworkTimeoutError(
        `${operationLabel} timed out after ${Math.round(timeoutMs / 1000)}s. Please check your connection and retry.`,
        timeoutMs
      );
    }
    throw err;
  } finally {
    clearTimeout(timer);
    if (externalSignal) {
      try {
        externalSignal.removeEventListener('abort', onExternalAbort);
      } catch {
        // ignore
      }
    }
  }
}
