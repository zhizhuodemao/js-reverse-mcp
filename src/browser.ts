/**
 * @license
 * Copyright 2025 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import type fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {BackgroundPages} from './BackgroundPages.js';
import {setupCloak} from './cloak.js';
import {logger} from './logger.js';
import {SingleFlight} from './SingleFlight.js';
import type {Browser, BrowserContext} from './third_party/index.js';
import {chromium} from './third_party/index.js';

export type BrowserCloseMode =
  | 'connected-cdp'
  | 'launched'
  | 'persistent-context';

export interface BrowserResult {
  browser: Browser | undefined;
  context: BrowserContext;
  closeMode: BrowserCloseMode;
  backgroundPages?: BackgroundPages;
}

let browserResult: BrowserResult | undefined;
const browserStart = new SingleFlight<BrowserResult>();

const BROWSER_OCCUPIED_MESSAGE =
  'The MCP browser is currently occupied by another session. Ask the user to close the other MCP/browser debugging window, or start a separate session with --isolated or a different --browserUrl.';

// Persistent user data directories.
//
// IMPORTANT: cloak and non-cloak profiles MUST be physically isolated. They
// use different Chromium binaries with different feature sets — mixing state
// (extensions, shader cache, service workers) across them causes startup
// races and broken sessions. Pick the directory based on whether --cloak is
// set; never share.
//
// NOTE: the default path is preserved across the chrome-devtools-mcp →
// js-reverse-mcp rename so existing users keep their login state.
const DEFAULT_USER_DATA_DIR = path.join(
  os.homedir(),
  '.cache',
  'chrome-devtools-mcp',
  'chrome-profile',
);
const DEFAULT_CLOAK_DATA_DIR = path.join(
  os.homedir(),
  '.cache',
  'chrome-devtools-mcp',
  'cloak-profile',
);
// Patchright's default Chromium switches, copied from chromiumSwitches in
// @zhizhuodemao/patchright-core 1.61.1-mcp.3 (one duplicate entry dropped).
// Background persistent launches set ignoreDefaultArgs: true, which drops all
// of them, including --disable-blink-features=AutomationControlled; without it
// navigator.webdriver is true. Re-sync this list when upgrading Patchright.
const PATCHRIGHT_DISABLED_FEATURES = [
  'AvoidUnnecessaryBeforeUnloadCheckSync',
  'BoundaryEventDispatchTracksNodeRemoval',
  'DestroyProfileOnBrowserClose',
  'DialMediaRouteProvider',
  'GlobalMediaControls',
  'HttpsUpgrades',
  'LensOverlay',
  'MediaRouter',
  'PaintHolding',
  'ThirdPartyStoragePartitioning',
  'Translate',
  'AutoDeElevate',
  'RenderDocument',
  'OptimizationHints',
  'msForceBrowserSignIn',
  'msEdgeUpdateLaunchServicesPreferredVersion',
];

function patchrightDefaultSwitches(): string[] {
  return [
    '--disable-field-trial-config',
    '--disable-background-networking',
    '--disable-background-timer-throttling',
    '--disable-backgrounding-occluded-windows',
    '--disable-breakpad',
    '--no-default-browser-check',
    '--disable-dev-shm-usage',
    '--disable-edgeupdater',
    '--disable-features=' + PATCHRIGHT_DISABLED_FEATURES.join(','),
    ...(process.env.PLAYWRIGHT_LEGACY_SCREENSHOT
      ? []
      : ['--enable-features=CDPScreenshotNewSurface']),
    '--disable-hang-monitor',
    '--disable-prompt-on-repost',
    '--disable-renderer-backgrounding',
    '--force-color-profile=srgb',
    '--no-first-run',
    '--password-store=basic',
    '--use-mock-keychain',
    '--no-service-autorun',
    '--export-tagged-pdf',
    '--disable-search-engine-choice-screen',
    '--edge-skip-compat-layer-relaunch',
    '--disable-infobars',
    '--disable-sync',
    '--disable-blink-features=AutomationControlled',
  ];
}

// Same order as Patchright: default switches, caller args, profile, pipe.
// --no-startup-window replaces the about:blank page Patchright would open.
export function backgroundPersistentArgs(
  args: string[],
  userDataDir: string,
): string[] {
  return [
    ...patchrightDefaultSwitches(),
    ...args,
    `--user-data-dir=${path.resolve(userDataDir)}`,
    '--remote-debugging-pipe',
    '--no-startup-window',
  ];
}

export async function ensureBrowserConnected(options: {
  browserURL?: string;
  background?: boolean;
}): Promise<BrowserResult> {
  if (browserResult) {
    return browserResult;
  }

  return await browserStart.run(async () => {
    if (browserResult) {
      return browserResult;
    }

    if (!options.browserURL) {
      throw new Error('browserURL must be provided');
    }

    // Resolve the WebSocket debugger URL from the CDP HTTP endpoint.
    const url = new URL('/json/version', options.browserURL);
    const res = await fetch(url.toString());
    const json = (await res.json()) as {webSocketDebuggerUrl: string};
    const endpoint = json.webSocketDebuggerUrl;

    logger('Connecting Patchright via resolved CDP WebSocket endpoint');
    let browser: Browser | undefined;
    let lastError: unknown;
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        browser = await chromium.connectOverCDP(endpoint);
        break;
      } catch (error) {
        lastError = error;
        if (isBrowserOccupiedError(error) && attempt < 3) {
          await new Promise(resolve =>
            setTimeout(resolve, 100 * (attempt + 1)),
          );
          continue;
        }
        if (isBrowserOccupiedError(error)) {
          throw new Error(
            `${BROWSER_OCCUPIED_MESSAGE} The CDP endpoint ${options.browserURL} appears to be in use.`,
            {cause: error},
          );
        }
        throw error;
      }
    }
    if (!browser) {
      throw lastError instanceof Error
        ? lastError
        : new Error('Failed to connect over CDP');
    }
    logger('Connected Patchright');

    const context = browser.contexts()[0];
    if (!context) {
      await browser.close().catch(error => {
        logger('Failed to disconnect unusable CDP connection', error);
      });
      throw new Error('No browser context found after connecting');
    }

    const result: BrowserResult = {
      browser,
      context,
      closeMode: 'connected-cdp',
      backgroundPages: options.background
        ? new BackgroundPages(context)
        : undefined,
    };
    browserResult = result;

    // Clear cached result when browser disconnects so we can reconnect.
    browser.on('disconnected', () => {
      logger('Browser disconnected, clearing cached browser result');
      if (browserResult === result) {
        browserResult = undefined;
      }
    });

    return result;
  });
}

interface McpLaunchOptions {
  userDataDir?: string;
  isolated: boolean;
  background?: boolean;
  logFile?: fs.WriteStream;
  cloak?: boolean;
}

async function initializeBackground(
  result: BrowserResult,
): Promise<BrowserResult> {
  try {
    const pages = new BackgroundPages(result.context);
    await pages.initializeWindow(result.closeMode === 'launched');
    return {...result, backgroundPages: pages};
  } catch (error) {
    await closeBrowserResult(result, 'Failed to initialize background window');
    throw error;
  }
}

export async function launch(
  options: McpLaunchOptions,
): Promise<BrowserResult> {
  const {isolated} = options;
  if (options.background && options.cloak) {
    throw new Error('--background and --cloak cannot be used together');
  }

  // --cloak: resolve the CloakBrowser binary and fingerprint seed before
  // anything else. For persistent profiles the seed is persisted there so the
  // virtual identity is stable across launches; --isolated gets a fresh seed.
  //
  // Cloak and non-cloak modes use SEPARATE persistent profile directories —
  // they're different browsers with different feature sets, sharing profile
  // state breaks both.
  const persistentProfileDir = isolated
    ? undefined
    : (options.userDataDir ??
      (options.cloak ? DEFAULT_CLOAK_DATA_DIR : DEFAULT_USER_DATA_DIR));
  const cloakSetup = options.cloak
    ? await setupCloak(persistentProfileDir)
    : null;
  const executablePath = cloakSetup?.executablePath;

  const args: string[] = [
    // UX flags (not stealth):
    //   --test-type tells Chrome it's running under an automation harness,
    //   which suppresses ALL "unsupported command-line flag" yellow banners
    //   that would otherwise appear for every flag Patchright/cloak add
    //   (--no-sandbox, --disable-blink-features=AutomationControlled,
    //   --disable-features=..., etc.). Without this you get a fresh banner
    //   on top of every page. Do NOT remove as part of any "stealth cleanup":
    //   this is purely a banner suppressor, not a config-level fingerprint.
    //   --hide-crash-restore-bubble hides the "Chrome didn't shut down
    //   correctly" bubble that appears whenever the MCP is killed/restarted.
    '--test-type',
    '--hide-crash-restore-bubble',
    ...(cloakSetup?.args ?? []),
  ];

  // System Chrome stable when not using cloak; cloak provides its own binary.
  const channel = executablePath ? undefined : 'chrome';

  // viewport: null disables Playwright's viewport emulation, exposing real
  // OS window/screen dimensions (avoids the 1280x720 fake-viewport bot signal).
  const contextOptions = {
    viewport: null,
    ignoreHTTPSErrors: true,
  };

  // --isolated mode: launch() + newContext() for clean isolated context.
  // Creates an incognito-like context with no persisted state.
  if (isolated) {
    const browser = await chromium.launch({
      channel,
      executablePath,
      headless: false,
      chromiumSandbox: true,
      args,
    });

    const context = await browser.newContext(contextOptions);

    if (options.background) {
      // launch() already passes --no-startup-window for non-persistent Chrome.
      return await initializeBackground({
        browser,
        context,
        closeMode: 'launched',
      });
    }

    if (context.pages().length === 0) {
      await context.newPage();
    }

    return {browser, context, closeMode: 'launched'};
  }

  // Default: launchPersistentContext for full state persistence
  // (cookies, IndexedDB, Cache Storage, Service Workers, localStorage).
  // persistentProfileDir is non-undefined here because the isolated branch
  // returned above; assert via the non-null assertion to satisfy the type.
  const userDataDir = persistentProfileDir!;
  try {
    // Persistent launches normally open about:blank and wait for it before
    // returning. Supply the pipe and profile ourselves so CDP can create the
    // first window minimized, with no public debugging port or focus flash.
    const launchArgs = options.background
      ? {
          ignoreDefaultArgs: true,
          args: backgroundPersistentArgs(args, userDataDir),
        }
      : {args};
    const context = await chromium.launchPersistentContext(userDataDir, {
      channel,
      executablePath,
      headless: false,
      chromiumSandbox: true,
      ...launchArgs,
      ...contextOptions,
    });

    if (options.background) {
      return await initializeBackground({
        browser: undefined,
        context,
        closeMode: 'persistent-context',
      });
    }
    return {browser: undefined, context, closeMode: 'persistent-context'};
  } catch (error) {
    if (isBrowserOccupiedError(error)) {
      throw new Error(
        `${BROWSER_OCCUPIED_MESSAGE} The persistent browser profile is already in use: ${userDataDir}.`,
        {cause: error},
      );
    }
    throw error;
  }
}

export async function ensureBrowserLaunched(
  options: McpLaunchOptions,
): Promise<BrowserResult> {
  if (browserResult) {
    return browserResult;
  }
  return await browserStart.run(async () => {
    if (browserResult) {
      return browserResult;
    }
    const result = await launch(options);
    browserResult = result;

    // Clear cached result when browser is manually closed so we can relaunch.
    const {browser, context} = result;
    if (browser) {
      browser.on('disconnected', () => {
        logger('Browser disconnected, clearing cached browser result');
        if (browserResult === result) {
          browserResult = undefined;
        }
      });
    } else {
      // Persistent context mode (no browser object) — listen on context.
      context.on('close', () => {
        logger('Browser context closed, clearing cached browser result');
        if (browserResult === result) {
          browserResult = undefined;
        }
      });
    }

    return result;
  });
}

function isBrowserOccupiedError(error: unknown): boolean {
  const message = (
    error instanceof Error ? error.message : String(error)
  ).toLowerCase();
  return [
    'the browser is already running',
    'processsingleton',
    'another cdp client already connected',
    'already connected',
    'already attached',
    'already in use',
  ].some(fragment => message.includes(fragment));
}

export async function closeActiveBrowser(
  reason: string,
): Promise<{closed: boolean; closeMode: BrowserCloseMode | 'none'}> {
  const result =
    browserResult ?? (await browserStart.pending?.catch(() => undefined));
  if (!result) {
    return {closed: false, closeMode: 'none'};
  }
  browserResult = undefined;

  const closeReason = `MCP shutdown: ${reason}`;
  logger('Closing browser due to', closeReason);

  await closeBrowserResult(result, closeReason);
  return {closed: true, closeMode: result.closeMode};
}

export async function closeBrowser(reason: string): Promise<void> {
  await closeActiveBrowser(reason);
}

export async function closeBrowserResult(
  result: BrowserResult,
  closeReason: string,
): Promise<void> {
  if (result.closeMode === 'connected-cdp' && result.browser) {
    // The browser belongs to the --browserUrl caller. browser.close() on a CDP
    // connection disconnects this transport; never send Browser.close.
    await result.browser.close({reason: closeReason}).catch(error => {
      logger('Failed to disconnect connected browser transport', error);
    });
    return;
  }

  if (result.closeMode === 'launched' && result.browser) {
    await result.context.close({reason: closeReason}).catch(error => {
      logger('Failed to close browser context during shutdown', error);
    });
    await result.browser.close({reason: closeReason}).catch(error => {
      logger('Failed to close browser during shutdown', error);
    });
    return;
  }

  await result.context.close({reason: closeReason}).catch(error => {
    logger('Failed to close persistent browser context during shutdown', error);
  });
}
