import React from 'react';
import { withBoundedTimeout, isTimeoutOrAbortError } from './networkTimeout';

const CHUNK_RELOAD_STORAGE_KEY = 'theunbound_chunk_reload_at';
const CHUNK_RELOAD_COOLDOWN_MS = 15000;
export const CHUNK_IMPORT_TIMEOUT_MS = 18000;

export function isDynamicImportFetchError(err: unknown): boolean {
  if (isTimeoutOrAbortError(err)) return true;
  const message = err instanceof Error ? err.message : String(err || '');
  const lower = message.toLowerCase();
  return (
    lower.includes('failed to fetch dynamically imported module') ||
    lower.includes('importing a module script failed') ||
    lower.includes('error loading dynamically imported module') ||
    lower.includes('loading chunk') ||
    lower.includes('loading css chunk') ||
    lower.includes('outdated optimize dep') ||
    lower.includes('dynamically imported module') ||
    lower.includes('timed out')
  );
}

/**
 * Resilient lazy loader with bounded per-attempt timeout so a stalled network
 * or slow connection never traps React <Suspense> in an endless loading state.
 */
export function lazyWithRetry<T extends React.ComponentType<any>>(
  factory: () => Promise<{ default: T }>,
  options: { timeoutMs?: number } = {}
): React.LazyExoticComponent<T> {
  const timeoutMs = options.timeoutMs ?? CHUNK_IMPORT_TIMEOUT_MS;

  return React.lazy(async () => {
    const delays = [300, 750];
    let lastError: unknown;

    for (let attempt = 0; attempt <= delays.length; attempt++) {
      try {
        const mod = await withBoundedTimeout(
          factory(),
          timeoutMs,
          'Module download timed out. Please check your connection and retry.'
        );
        if (typeof window !== 'undefined' && window.sessionStorage) {
          try {
            window.sessionStorage.removeItem(CHUNK_RELOAD_STORAGE_KEY);
          } catch {
            // Ignore storage errors
          }
        }
        return mod;
      } catch (err) {
        lastError = err;
        if (attempt < delays.length) {
          console.warn(`[LazyLoad] Retrying dynamic module import (attempt ${attempt + 1}/${delays.length}):`, err);
          await new Promise(resolve => setTimeout(resolve, delays[attempt]));
        }
      }
    }

    if (typeof window !== 'undefined' && isDynamicImportFetchError(lastError) && !isTimeoutOrAbortError(lastError)) {
      try {
        const now = Date.now();
        const lastReloadRaw = window.sessionStorage?.getItem(CHUNK_RELOAD_STORAGE_KEY);
        const lastReloadAt = lastReloadRaw ? Number(lastReloadRaw) : 0;

        if (!lastReloadAt || Number.isNaN(lastReloadAt) || now - lastReloadAt > CHUNK_RELOAD_COOLDOWN_MS) {
          window.sessionStorage?.setItem(CHUNK_RELOAD_STORAGE_KEY, String(now));
          console.warn('[LazyLoad] Dynamic module stale or unavailable; reloading page to refresh module graph.');
          window.location.reload();
          // Bounded safety valve even if browser blocks or cancels reload
          await new Promise((resolve) => setTimeout(resolve, 4000));
        }
      } catch {
        // Ignore sessionStorage errors and fall through to throw
      }
    }

    throw lastError instanceof Error
      ? lastError
      : new Error('We could not load this module. Please check your connection and try again.');
  });
}
