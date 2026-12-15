/**
 * @license
 * Copyright 2026
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Monotonic positive integer ID generator (1-based). Wraps back to 1 instead
 * of 0 so generated resource IDs are always positive integers.
 */
export function createPositiveIdGenerator(): () => number {
  let next = 1;
  return () => {
    if (next === Number.MAX_SAFE_INTEGER) {
      next = 1;
    }
    return next++;
  };
}
