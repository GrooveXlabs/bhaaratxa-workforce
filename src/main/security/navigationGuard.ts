/*
 * Copyright (c) 2026 Bhaaratxa Technologies Private Limited. All Rights Reserved.
 * Proprietary & Confidential. Unauthorised copying, distribution, or reverse engineering is strictly prohibited.
 */

import path from 'node:path';

export interface NavigationPolicyOptions {
  devServerOrigin?: string | null;
  entryHtmlPath: string;
  openExternalHttps?: (url: string) => Promise<void> | void;
  onBlockedNavigation?: (kind: 'navigate' | 'redirect' | 'popup' | 'webview', url: string) => void;
}

export interface GuardedWebContentsLike {
  on(event: 'will-navigate' | 'will-redirect', listener: (ev: { preventDefault(): void }, url: string) => void): unknown;
  on(event: 'will-attach-webview', listener: (ev: { preventDefault(): void }, webPreferences: unknown, params: Record<string, string>) => void): unknown;
  setWindowOpenHandler(handler: (details: { url: string }) => { action: 'deny' }): void;
}

function normalizePathForComparison(filePath: string): string {
  const resolved = path.resolve(filePath);
  return process.platform === 'win32' || process.platform === 'darwin'
    ? resolved.toLowerCase()
    : resolved;
}

/**
 * Validates HTTP(S) external URLs while rejecting embedded URL credentials (`user:pass@host`)
 * and non-network schemes (`javascript:`, `file:`, `data:`, `blob:`).
 */
export function isSafeExternalHttpsUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') {
      return false;
    }
    return parsed.username === '' && parsed.password === '';
  } catch {
    return false;
  }
}

/**
 * Checks whether a URL belongs to the application's own bundle or configured local Vite dev server.
 */
export function isOwnPageUrl(rawUrl: string, options: Pick<NavigationPolicyOptions, 'devServerOrigin' | 'entryHtmlPath'>): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (options.devServerOrigin) {
      const devUrl = new URL(options.devServerOrigin);
      if ((parsed.protocol === 'http:' || parsed.protocol === 'https:') && parsed.origin === devUrl.origin) {
        return true;
      }
    }
    if (parsed.protocol === 'file:' && parsed.username === '' && parsed.password === '') {
      // Normalize file URL to OS path using pathname decoding without Node url.fileURLToPath quirks
      let fsPath = decodeURIComponent(parsed.pathname);
      if (process.platform === 'win32' && /^\/[a-zA-Z]:/.test(fsPath)) {
        fsPath = fsPath.slice(1);
      }
      return normalizePathForComparison(fsPath) === normalizePathForComparison(options.entryHtmlPath);
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * Enforces Electron top-frame navigation locking, unconditional webview rejection,
 * and popup denial (routing validated `https://` links to the OS browser).
 */
export function attachNavigationGuard(
  contents: GuardedWebContentsLike,
  options: NavigationPolicyOptions,
): void {
  const handleTopFrameNav = (kind: 'navigate' | 'redirect', event: { preventDefault(): void }, targetUrl: string): void => {
    if (isOwnPageUrl(targetUrl, options)) {
      return;
    }
    event.preventDefault();
    if (isSafeExternalHttpsUrl(targetUrl) && options.openExternalHttps) {
      void options.openExternalHttps(targetUrl);
    } else {
      options.onBlockedNavigation?.(kind, targetUrl);
    }
  };

  contents.on('will-navigate', (ev, url) => handleTopFrameNav('navigate', ev, url));
  contents.on('will-redirect', (ev, url) => handleTopFrameNav('redirect', ev, url));

  contents.on('will-attach-webview', (ev, _webPrefs, params) => {
    ev.preventDefault();
    options.onBlockedNavigation?.('webview', params?.src ?? '');
  });

  contents.setWindowOpenHandler((details) => {
    if (isSafeExternalHttpsUrl(details.url) && options.openExternalHttps) {
      void options.openExternalHttps(details.url);
    } else {
      options.onBlockedNavigation?.('popup', details.url);
    }
    return { action: 'deny' };
  });
}
