import type { User as FirebaseUser } from 'firebase/auth';
import type { User } from '../types';
import { isB2BAgentCurrentlyActive } from './b2bAgentActivityEngine';

// ============================================================================
// REAL-TIME B2B AGENT PRESENCE CLIENT SERVICE
// ============================================================================
// Tracks active authenticated B2B Agent browser sessions with server-validated
// heartbeats, per-tab/device session isolation, automatic activity timestamps,
// and clean teardown on logout, browser close, network drop, or role revocation.
// ============================================================================

const SESSION_STORAGE_KEY = 'theunbound_b2b_presence_tab_session_id';

function getOrCreateTabSessionId(): string {
  if (typeof window === 'undefined') return 'ssr';
  try {
    const existing = window.sessionStorage?.getItem(SESSION_STORAGE_KEY);
    if (existing && /^[a-zA-Z0-9_-]{8,48}$/.test(existing)) {
      return existing;
    }
    const generated = `tab_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
    window.sessionStorage?.setItem(SESSION_STORAGE_KEY, generated);
    return generated;
  } catch {
    return `tab_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  }
}

function detectDeviceSummary(): { browser: string; os: string; deviceLabel: string } {
  if (typeof navigator === 'undefined') {
    return { browser: 'Web', os: 'Unknown', deviceLabel: 'Web Session' };
  }
  const ua = navigator.userAgent || '';
  let browser = 'Browser';
  if (/Edg\//i.test(ua)) browser = 'Edge';
  else if (/Chrome\//i.test(ua) && !/Chromium/i.test(ua)) browser = 'Chrome';
  else if (/Firefox\//i.test(ua)) browser = 'Firefox';
  else if (/Safari\//i.test(ua) && !/Chrome\//i.test(ua)) browser = 'Safari';

  let os = 'Desktop';
  if (/iPhone|iPad|iPod/i.test(ua)) os = 'iOS';
  else if (/Android/i.test(ua)) os = 'Android';
  else if (/Mac OS X|Macintosh/i.test(ua)) os = 'macOS';
  else if (/Windows/i.test(ua)) os = 'Windows';
  else if (/Linux/i.test(ua)) os = 'Linux';

  return { browser, os, deviceLabel: `${browser} · ${os}` };
}

class B2BPresenceClientService {
  private activeUid: string | null = null;
  private fbUser: FirebaseUser | null = null;
  private sessionId: string = '';
  private startedAtIso: string = '';
  private lastActivityMs: number = 0;
  private cachedIdToken: string | null = null;
  private heartbeatIntervalMs: number = 30_000;
  private heartbeatTimer: ReturnType<typeof setTimeout> | null = null;
  private isRunning = false;
  private isSendingHeartbeat = false;
  private listenersAttached = false;
  private lastActivityThrottleMs = 0;

  private readonly handleUserActivity = () => {
    const now = Date.now();
    if (now - this.lastActivityThrottleMs < 5000) return;
    this.lastActivityThrottleMs = now;
    this.lastActivityMs = now;
  };

  private readonly handleVisibilityChange = () => {
    if (!this.isRunning) return;
    if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
      this.lastActivityMs = Date.now();
      this.scheduleNextHeartbeat(250);
    }
  };

  private readonly handleOnline = () => {
    if (!this.isRunning) return;
    this.lastActivityMs = Date.now();
    this.scheduleNextHeartbeat(400);
  };

  private readonly handleOffline = () => {
    this.clearHeartbeatTimer();
  };

  private readonly handlePageUnload = () => {
    if (!this.isRunning || !this.activeUid || !this.sessionId) return;
    this.sendUnloadDisconnectBeacon();
  };

  public syncAuthenticatedUser(profile: User | null, fbUser: FirebaseUser | null): void {
    if (typeof window === 'undefined') return;

    if (!profile || !fbUser || !isB2BAgentCurrentlyActive(profile)) {
      // If previously tracking an active B2B Agent who became suspended/deleted/logged out, disconnect cleanly
      if (this.isRunning) {
        void this.disconnectAndStop();
      }
      return;
    }

    // Already tracking this exact UID — just refresh Firebase user handle
    if (this.isRunning && this.activeUid === fbUser.uid) {
      this.fbUser = fbUser;
      return;
    }

    // Switching user — disconnect previous session first
    if (this.isRunning && this.activeUid && this.activeUid !== fbUser.uid) {
      void this.disconnectAndStop();
    }

    this.activeUid = fbUser.uid;
    this.fbUser = fbUser;
    this.sessionId = getOrCreateTabSessionId();
    this.startedAtIso = new Date().toISOString();
    this.lastActivityMs = Date.now();
    this.isRunning = true;

    this.attachBrowserListeners();
    this.scheduleNextHeartbeat(100);
  }

  public async disconnectAndStop(): Promise<void> {
    const uid = this.activeUid;
    const sessionId = this.sessionId;
    const fbUser = this.fbUser;
    const cachedToken = this.cachedIdToken;

    this.isRunning = false;
    this.clearHeartbeatTimer();
    this.detachBrowserListeners();
    this.activeUid = null;
    this.fbUser = null;
    this.cachedIdToken = null;

    if (!uid || !sessionId || typeof window === 'undefined') return;

    try {
      let token = cachedToken;
      if (fbUser) {
        try {
          token = await fbUser.getIdToken();
        } catch {
          // Use cached token if auth already signing out
        }
      }
      if (!token) return;

      await fetch('/api/presence/disconnect', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`
        },
        body: JSON.stringify({ sessionId }),
        keepalive: true
      });
    } catch {
      // Non-blocking teardown
    }
  }

  private clearHeartbeatTimer(): void {
    if (this.heartbeatTimer !== null) {
      clearTimeout(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private scheduleNextHeartbeat(delayMs: number): void {
    this.clearHeartbeatTimer();
    if (!this.isRunning) return;
    this.heartbeatTimer = setTimeout(() => {
      void this.sendHeartbeat();
    }, Math.max(100, delayMs));
  }

  private async sendHeartbeat(): Promise<void> {
    if (!this.isRunning || !this.fbUser || !this.activeUid) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return;
    }
    if (this.isSendingHeartbeat) return;

    this.isSendingHeartbeat = true;
    try {
      const idToken = await this.fbUser.getIdToken();
      if (!this.isRunning) return;
      this.cachedIdToken = idToken;

      const device = detectDeviceSummary();
      const res = await fetch('/api/presence/heartbeat', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`
        },
        body: JSON.stringify({
          sessionId: this.sessionId,
          startedAt: this.startedAtIso,
          lastActivityAt: new Date(this.lastActivityMs || Date.now()).toISOString(),
          browser: device.browser,
          os: device.os,
          deviceLabel: device.deviceLabel
        })
      });

      if (res.ok) {
        const data = await res.json().catch(() => ({}));
        if (typeof data.heartbeatIntervalSeconds === 'number' && data.heartbeatIntervalSeconds >= 15) {
          this.heartbeatIntervalMs = data.heartbeatIntervalSeconds * 1000;
        }
        // If server reports user is no longer eligible, stop cleanly
        if (data.tracked === false && data.reason === 'NOT_ELIGIBLE_B2B_AGENT') {
          this.isRunning = false;
          this.clearHeartbeatTimer();
          this.detachBrowserListeners();
          return;
        }
      }
    } catch {
      // Retry cleanly on next interval
    } finally {
      this.isSendingHeartbeat = false;
      if (this.isRunning) {
        this.scheduleNextHeartbeat(this.heartbeatIntervalMs);
      }
    }
  }

  private sendUnloadDisconnectBeacon(): void {
    if (!this.cachedIdToken || !this.sessionId) return;
    const payload = JSON.stringify({
      sessionId: this.sessionId,
      idToken: this.cachedIdToken
    });

    try {
      if (typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
        const blob = new Blob([payload], { type: 'application/json' });
        const sent = navigator.sendBeacon('/api/presence/disconnect', blob);
        if (sent) return;
      }
    } catch {
      // Fallback to fetch keepalive
    }

    try {
      void fetch('/api/presence/disconnect', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.cachedIdToken}`
        },
        body: JSON.stringify({ sessionId: this.sessionId }),
        keepalive: true
      });
    } catch {
      // Best-effort unload signal
    }
  }

  private attachBrowserListeners(): void {
    if (this.listenersAttached || typeof window === 'undefined') return;
    this.listenersAttached = true;
    const activityEvents: Array<keyof WindowEventMap> = [
      'pointerdown',
      'keydown',
      'scroll',
      'touchstart'
    ];
    for (const ev of activityEvents) {
      window.addEventListener(ev, this.handleUserActivity, { passive: true });
    }
    document.addEventListener('visibilitychange', this.handleVisibilityChange);
    window.addEventListener('online', this.handleOnline);
    window.addEventListener('offline', this.handleOffline);
    window.addEventListener('pagehide', this.handlePageUnload);
    window.addEventListener('beforeunload', this.handlePageUnload);
  }

  private detachBrowserListeners(): void {
    if (!this.listenersAttached || typeof window === 'undefined') return;
    this.listenersAttached = false;
    const activityEvents: Array<keyof WindowEventMap> = [
      'pointerdown',
      'keydown',
      'scroll',
      'touchstart'
    ];
    for (const ev of activityEvents) {
      window.removeEventListener(ev, this.handleUserActivity);
    }
    document.removeEventListener('visibilitychange', this.handleVisibilityChange);
    window.removeEventListener('online', this.handleOnline);
    window.removeEventListener('offline', this.handleOffline);
    window.removeEventListener('pagehide', this.handlePageUnload);
    window.removeEventListener('beforeunload', this.handlePageUnload);
  }
}

export const b2bPresenceClientService = new B2BPresenceClientService();
