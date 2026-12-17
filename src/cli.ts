/**
 * @license
 * Copyright 2025 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import type {YargsOptions} from './third_party/index.js';
import {yargs, hideBin} from './third_party/index.js';

export const cliOptions = {
  browserUrl: {
    type: 'string',
    description:
      'Connect to a running Chrome instance via CDP HTTP endpoint (e.g., http://127.0.0.1:9222). The MCP will probe the endpoint to find the WebSocket debugger URL.',
    alias: 'u',
    coerce: (url: string | undefined) => {
      if (!url) {
        return;
      }
      try {
        new URL(url);
      } catch {
        throw new Error(`Provided browserUrl ${url} is not valid URL.`);
      }
      return url;
    },
  },
  isolated: {
    type: 'boolean',
    description:
      'Create a temporary user-data-dir that is auto-cleaned when the browser closes. Use this for runs where you do NOT want cookies/localStorage to persist into your default profile.',
    default: false,
  },
  session: {
    type: 'string',
    description:
      'Select a named persistent local Chrome session (lowercase letters, digits, hyphens and underscores). Run one MCP process per session.',
    conflicts: ['profile', 'browserUrl'],
  },
  profile: {
    type: 'string',
    description: 'Path to a dedicated persistent Chrome user-data directory.',
    conflicts: ['session', 'browserUrl'],
  },
  restoreSession: {
    type: 'boolean',
    description:
      'Ask local Chrome to reopen the selected profile’s last tabs and windows at startup. Profile storage persists without this flag.',
    conflicts: ['browserUrl'],
  },
  logFile: {
    type: 'string',
    describe:
      'Path to a 0600 regular file for js-reverse-mcp debug logs. Use DEBUG=mcp:* for verbose MCP logs; never use DEBUG=* because browser protocol logs can contain page data, cookies, scripts, and credentials.',
  },
  allowedRoots: {
    type: 'string',
    array: true,
    description:
      'Optional directories that local-file tools may read from or write to. Repeat the flag for multiple roots. Roots are resolved at startup and symlink escapes are rejected. While configured, file:, view-source:file:, and filesystem:file: browser pages are disabled. When omitted, local-file access is unrestricted and a security warning is printed.',
  },
  cloak: {
    type: 'boolean',
    description:
      'Use CloakBrowser stealth-patched Chromium instead of system Chrome. ' +
      'Adds source-level fingerprint patches (canvas/WebGL/audio/GPU). ' +
      'Binary auto-downloads (~200MB) on first use. Identity is persisted ' +
      'per profile in <profile>/.cloak-seed.',
    // No `default: false` here on purpose: yargs treats a defaulted boolean as
    // "set", which makes `conflicts` fire even when the user only passed
    // `--browserUrl`. Leaving it undefined keeps the conflict check honest.
    conflicts: ['browserUrl'],
  },
} satisfies Record<string, YargsOptions>;

export function parseArguments(version: string, argv = process.argv) {
  const yargsInstance = yargs(hideBin(argv))
    .scriptName('npx js-reverse-mcp@latest')
    .options(cliOptions)
    .check(args => {
      if (
        args.session !== undefined &&
        !/^[a-z0-9_-]{1,64}$/.test(args.session)
      ) {
        throw new Error(
          '--session must contain 1–64 lowercase letters, digits, hyphens or underscores.',
        );
      }
      if (args.profile !== undefined && !args.profile.trim()) {
        throw new Error(
          '--profile requires a non-empty user-data directory path.',
        );
      }
      if (
        args.isolated &&
        (args.session !== undefined ||
          args.profile !== undefined ||
          args.restoreSession)
      ) {
        throw new Error(
          '--isolated cannot be used with persistent session options.',
        );
      }
      return true;
    })
    .example([
      [
        '$0',
        'Launch system Chrome (stable) with the default persistent profile',
      ],
      [
        '$0 --cloak',
        'Use CloakBrowser stealth-patched Chromium (source-level fingerprint patches)',
      ],
      [
        '$0 --isolated',
        'Run with a throwaway profile (no cookies/localStorage saved)',
      ],
      [
        '$0 --session work --restore-session',
        'Resume a named persistent local Chrome session',
      ],
      [
        '$0 --profile ./chrome-work',
        'Use a dedicated persistent Chrome user-data directory',
      ],
      [
        '$0 --browserUrl http://127.0.0.1:9222',
        'Connect to a running Chrome instance instead of launching a new one',
      ],
      ['$0 --logFile /tmp/log.txt', 'Save debug logs to a file'],
      [
        '$0 --allowedRoots /workspace --allowedRoots /tmp/captures',
        'Restrict local-file reads and writes to explicit directories',
      ],
      ['$0 --help', 'Print CLI options'],
    ]);

  return yargsInstance
    .wrap(Math.min(120, yargsInstance.terminalWidth()))
    .help()
    .version(version)
    .parseSync();
}
