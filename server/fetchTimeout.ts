/**
 * Bounded timeout wrapper for server-side outbound HTTP / Firestore REST requests.
 * Prevents slow or stalled upstream dependencies (XE, Google APIs, Firestore REST, Sendy)
 * from holding Node/Express handlers open indefinitely.
 */

export async function fetchWithTimeout(
  url: string | URL,
  options: RequestInit & { timeoutMs?: number; operationLabel?: string } = {}
): Promise<Response> {
  const {
    timeoutMs = 10000,
    operationLabel = 'Upstream request',
    signal: callerSignal,
    ...fetchInit
  } = options;

  const controller = new AbortController();
  let timedOut = false;

  const onCallerAbort = () => {
    controller.abort(callerSignal?.reason);
  };

  if (callerSignal) {
    if (callerSignal.aborted) {
      controller.abort(callerSignal.reason);
    } else {
      callerSignal.addEventListener('abort', onCallerAbort, { once: true });
    }
  }

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new Error(`${operationLabel} timed out after ${timeoutMs}ms`));
  }, timeoutMs);

  try {
    return await fetch(url, {
      ...fetchInit,
      signal: controller.signal,
    });
  } catch (err: any) {
    if (timedOut) {
      const timeoutError = new Error(`${operationLabel} timed out after ${Math.round(timeoutMs / 1000)}s.`);
      timeoutError.name = 'TimeoutError';
      throw timeoutError;
    }
    throw err;
  } finally {
    clearTimeout(timer);
    if (callerSignal) {
      callerSignal.removeEventListener('abort', onCallerAbort);
    }
  }
}
