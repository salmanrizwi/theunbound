import React, { useEffect, useState } from 'react';
import { RefreshCw, LogIn, LifeBuoy, WifiOff } from 'lucide-react';

export const BRANDED_BG_COLOR = '#00C6A6';
export const BRANDED_LOGO_PATH = '/assets/aistudio/White_Icon_3e4467d7.jpg';

export interface BrandedLoadingScreenProps {
  /** Real current operation stage (never a fabricated percentage). */
  stageLabel?: string;
  /** Optional secondary hint when a valid operation runs on a slow network. */
  secondaryHint?: string;
  /** Threshold in ms before showing a gentle slow-connection notice (default 4500ms). */
  slowNoticeAfterMs?: number;
  /** Optional retry callback surfaced if loading exceeds slowNoticeAfterMs. */
  onRetry?: () => void;
  /** Optional return to login callback surfaced on prolonged stalls. */
  onReturnToLogin?: () => void;
  /** Compact mode renders inside a workspace container rather than full viewport. */
  compact?: boolean;
}

const BrandLogoMark: React.FC<{ sizePx?: number; animated?: boolean }> = ({
  sizePx = 88,
  animated = true
}) => {
  const [imgFailed, setImgFailed] = useState(false);

  return (
    <div
      className={`relative flex items-center justify-center rounded-3xl overflow-hidden select-none shadow-lg shadow-black/10 ${
        animated ? 'theunbound-brand-breathe' : ''
      }`}
      style={{
        width: sizePx,
        height: sizePx,
        backgroundColor: BRANDED_BG_COLOR
      }}
    >
      {!imgFailed ? (
        <img
          src={BRANDED_LOGO_PATH}
          alt="TheUnbound"
          width={sizePx}
          height={sizePx}
          decoding="sync"
          loading="eager"
          fetchPriority="high"
          onError={() => setImgFailed(true)}
          className="w-full h-full object-cover pointer-events-none select-none"
        />
      ) : (
        <span
          aria-hidden="true"
          className="text-white font-black text-4xl tracking-tight leading-none"
        >
          un
        </span>
      )}
    </div>
  );
};

export const BrandedLoadingScreen: React.FC<BrandedLoadingScreenProps> = ({
  stageLabel = 'Restoring secure session...',
  secondaryHint,
  slowNoticeAfterMs = 4500,
  onRetry,
  onReturnToLogin,
  compact = false
}) => {
  const [isSlow, setIsSlow] = useState(false);
  const [isOffline, setIsOffline] = useState(
    typeof navigator !== 'undefined' ? navigator.onLine === false : false
  );

  useEffect(() => {
    const timer = window.setTimeout(() => setIsSlow(true), slowNoticeAfterMs);
    const handleOnline = () => setIsOffline(false);
    const handleOffline = () => setIsOffline(true);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, [slowNoticeAfterMs]);

  return (
    <div
      role="status"
      aria-live="polite"
      aria-busy="true"
      className={`${
        compact ? 'min-h-[360px] rounded-2xl' : 'min-h-screen min-h-[100dvh]'
      } w-full flex flex-col items-center justify-center p-6 text-white selection:bg-white/25 selection:text-white`}
      style={{ backgroundColor: BRANDED_BG_COLOR }}
    >
      <div className="flex flex-col items-center text-center max-w-sm space-y-5">
        <BrandLogoMark sizePx={compact ? 72 : 96} animated />

        <div className="space-y-1.5">
          <p className="text-sm font-extrabold tracking-wide text-white">
            {stageLabel}
          </p>
          {secondaryHint && !isSlow && !isOffline && (
            <p className="text-xs font-medium text-white/85">{secondaryHint}</p>
          )}
          {isOffline && (
            <p className="inline-flex items-center gap-1.5 text-xs font-semibold text-white bg-slate-950/20 px-3 py-1.5 rounded-full">
              <WifiOff className="w-3.5 h-3.5 shrink-0" />
              <span>Offline detected. Waiting for connection...</span>
            </p>
          )}
          {isSlow && !isOffline && (
            <p className="text-xs font-medium text-white/90 leading-relaxed">
              Connection is taking longer than usual. Please hold on or retry below.
            </p>
          )}
        </div>

        {(isSlow || isOffline) && (onRetry || onReturnToLogin) && (
          <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
            {onRetry && (
              <button
                type="button"
                onClick={onRetry}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-white text-slate-900 hover:bg-slate-100 text-xs font-bold shadow-sm transition-colors cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Retry</span>
              </button>
            )}
            {onReturnToLogin && (
              <button
                type="button"
                onClick={onReturnToLogin}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-slate-950/20 hover:bg-slate-950/30 text-white border border-white/25 text-xs font-bold transition-colors cursor-pointer"
              >
                <LogIn className="w-3.5 h-3.5" />
                <span>Return to Login</span>
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
};

export interface BrandedErrorScreenProps {
  title?: string;
  subtitle?: string;
  detailMessage?: string;
  onRetry?: () => void;
  onReturnToLogin?: () => void;
  onContactSupport?: () => void;
  compact?: boolean;
}

export const BrandedErrorScreen: React.FC<BrandedErrorScreenProps> = ({
  title = "We couldn't load your workspace.",
  subtitle = 'Something interrupted the connection. Please try again.',
  detailMessage,
  onRetry,
  onReturnToLogin,
  onContactSupport,
  compact = false
}) => {
  const handleRetry = () => {
    if (onRetry) {
      onRetry();
      return;
    }
    if (typeof window !== 'undefined') {
      window.location.reload();
    }
  };

  const handleReturnToLogin = () => {
    if (onReturnToLogin) {
      onReturnToLogin();
      return;
    }
    if (typeof window !== 'undefined') {
      window.location.href = '/';
    }
  };

  const handleContactSupport = () => {
    if (onContactSupport) {
      onContactSupport();
      return;
    }
    if (typeof window !== 'undefined') {
      window.location.href = 'mailto:business@theunbound.in?subject=TheUnbound%20Workspace%20Loading%20Support';
    }
  };

  return (
    <div
      role="alert"
      className={`${
        compact ? 'min-h-[380px] rounded-2xl' : 'min-h-screen min-h-[100dvh]'
      } w-full flex flex-col items-center justify-center p-5 sm:p-8`}
      style={{ backgroundColor: BRANDED_BG_COLOR }}
    >
      <div className="w-full max-w-md bg-white rounded-3xl shadow-2xl border border-white/40 p-7 sm:p-8 text-center space-y-5">
        <div className="flex justify-center">
          <BrandLogoMark sizePx={72} animated={false} />
        </div>

        <div className="space-y-2">
          <h1 className="text-xl sm:text-2xl font-black text-slate-900 tracking-tight">
            {title}
          </h1>
          <p className="text-sm text-slate-600 leading-relaxed">
            {subtitle}
          </p>
          {detailMessage && (
            <p className="text-xs text-slate-500 bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 mt-2">
              {detailMessage}
            </p>
          )}
        </div>

        <div className="flex flex-col gap-2.5 pt-1">
          <button
            type="button"
            onClick={handleRetry}
            className="w-full inline-flex items-center justify-center gap-2 px-5 py-3 rounded-xl text-slate-950 font-black text-sm shadow-sm transition-colors cursor-pointer"
            style={{ backgroundColor: BRANDED_BG_COLOR }}
          >
            <RefreshCw className="w-4 h-4" />
            <span>Retry</span>
          </button>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <button
              type="button"
              onClick={handleReturnToLogin}
              className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 font-bold text-xs transition-colors cursor-pointer"
            >
              <LogIn className="w-3.5 h-3.5" />
              <span>Return to Login</span>
            </button>

            <button
              type="button"
              onClick={handleContactSupport}
              className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 font-bold text-xs transition-colors cursor-pointer"
            >
              <LifeBuoy className="w-3.5 h-3.5" />
              <span>Contact Support</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

/**
 * Lightweight inline branded loader for lazy-loaded portal modules and routes.
 * Includes an automatic slow-connection escape notice so users are never trapped.
 */
export const InlineBrandedModuleLoader: React.FC<{
  label?: string;
  onRetry?: () => void;
}> = ({ label = 'Loading module...', onRetry }) => {
  const [tookLong, setTookLong] = useState(false);

  useEffect(() => {
    const t = window.setTimeout(() => setTookLong(true), 6000);
    return () => window.clearTimeout(t);
  }, []);

  return (
    <div
      role="status"
      aria-live="polite"
      className="w-full min-h-[340px] flex flex-col items-center justify-center p-8 space-y-4"
    >
      <BrandLogoMark sizePx={56} animated />
      <div className="text-center space-y-1.5">
        <p className="text-xs font-bold uppercase tracking-wider text-slate-700">{label}</p>
        {tookLong && (
          <div className="space-y-2 pt-1">
            <p className="text-xs text-slate-500">
              Taking longer than expected on this connection.
            </p>
            <button
              type="button"
              onClick={() => (onRetry ? onRetry() : window.location.reload())}
              className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg text-slate-950 font-bold text-xs shadow-xs cursor-pointer"
              style={{ backgroundColor: BRANDED_BG_COLOR }}
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Retry</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
