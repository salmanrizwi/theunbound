import React, { Component, ErrorInfo, ReactNode } from 'react';
import { BrandedErrorScreen } from './BrandedLoader';

interface Props {
  children: ReactNode;
  fallbackTitle?: string;
  fallbackSubtitle?: string;
  /** When true, Retry clears the error state in-place without reloading the page (preserves unsaved work). */
  scoped?: boolean;
  onRetry?: () => void;
  onReturnToLogin?: () => void;
  onContactSupport?: () => void;
}

interface State {
  hasError: boolean;
  error: Error | null;
  errorInfo: ErrorInfo | null;
}

const CHUNK_RELOAD_STORAGE_KEY = 'theunbound_chunk_reload_at';
const CHUNK_RELOAD_COOLDOWN_MS = 15000;

function isStaleModuleGraphError(error: Error | null): boolean {
  const message = (error?.message || '').toLowerCase();
  return (
    message.includes("reading 'usestate'") ||
    message.includes("reading 'useeffect'") ||
    message.includes("reading 'useref'") ||
    message.includes("reading 'usecontext'") ||
    message.includes("reading 'usememo'") ||
    message.includes("reading 'usecallback'") ||
    message.includes('invalid hook call') ||
    message.includes('outdated optimize dep') ||
    message.includes('failed to fetch dynamically imported module') ||
    message.includes('importing a module script failed')
  );
}

export class GlobalErrorBoundary extends Component<Props, State> {
  public state: State = {
    hasError: false,
    error: null,
    errorInfo: null
  };

  public static getDerivedStateFromError(error: Error): State {
    return { hasError: true, error, errorInfo: null };
  }

  public componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error('[GlobalErrorBoundary] Caught unexpected component error:', error, errorInfo);
    if (typeof window !== 'undefined' && isStaleModuleGraphError(error)) {
      try {
        const now = Date.now();
        const lastReloadRaw = window.sessionStorage?.getItem(CHUNK_RELOAD_STORAGE_KEY);
        const lastReloadAt = lastReloadRaw ? Number(lastReloadRaw) : 0;
        if (!lastReloadAt || Number.isNaN(lastReloadAt) || now - lastReloadAt > CHUNK_RELOAD_COOLDOWN_MS) {
          window.sessionStorage?.setItem(CHUNK_RELOAD_STORAGE_KEY, String(now));
          window.location.reload();
          return;
        }
      } catch {
        // Ignore storage errors and show fallback UI
      }
    }
    this.setState({ errorInfo });
  }

  private handleReset = () => {
    this.setState({ hasError: false, error: null, errorInfo: null });
    if (this.props.onRetry) {
      this.props.onRetry();
      return;
    }
    if (this.props.scoped) {
      return;
    }
    if (typeof window !== 'undefined') {
      try {
        window.sessionStorage?.removeItem(CHUNK_RELOAD_STORAGE_KEY);
      } catch {
        // Ignore storage errors
      }
      window.location.reload();
    }
  };

  private handleReturnToLogin = () => {
    this.setState({ hasError: false, error: null, errorInfo: null });
    if (this.props.onReturnToLogin) {
      this.props.onReturnToLogin();
      return;
    }
    if (typeof window !== 'undefined') {
      try {
        window.sessionStorage?.removeItem(CHUNK_RELOAD_STORAGE_KEY);
      } catch {
        // Ignore storage errors
      }
      window.location.href = '/';
    }
  };

  public render() {
    if (this.state.hasError) {
      const sanitizedDetail =
        this.state.error?.name === 'NetworkTimeoutError' ||
        this.state.error?.message?.toLowerCase().includes('timed out')
          ? 'The network connection timed out while loading this section.'
          : undefined;

      return (
        <BrandedErrorScreen
          compact={Boolean(this.props.scoped)}
          title={this.props.fallbackTitle || "We couldn't load your workspace."}
          subtitle={
            this.props.fallbackSubtitle ||
            'Something interrupted the connection. Please try again.'
          }
          detailMessage={sanitizedDetail}
          onRetry={this.handleReset}
          onReturnToLogin={this.handleReturnToLogin}
          onContactSupport={this.props.onContactSupport}
        />
      );
    }

    return this.props.children;
  }
}
