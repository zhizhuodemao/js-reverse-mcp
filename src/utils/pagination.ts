/**
 * @license
 * Copyright 2025 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import {ToolError} from '../ToolError.js';

import type {PaginationOptions} from './types.js';

export interface PaginationResult<Item> {
  items: readonly Item[];
  currentPage: number;
  totalPages: number;
  hasNextPage: boolean;
  hasPreviousPage: boolean;
  startIndex: number;
  endIndex: number;
  invalidPage: boolean;
}

export interface PaginationMeta {
  pageIdx: number;
  pageSize: number;
  totalItems: number;
  totalPages: number;
  hasNextPage: boolean;
  hasPreviousPage: boolean;
}

export interface ValidatedPage<Item> {
  items: readonly Item[];
  startIndex: number;
  endIndex: number;
  meta: PaginationMeta;
}

export const DEFAULT_PAGE_SIZE = 20;

export function paginate<Item>(
  items: readonly Item[],
  options?: PaginationOptions,
): PaginationResult<Item> {
  const total = items.length;

  const pageSize = options?.pageSize ?? DEFAULT_PAGE_SIZE;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const {currentPage, invalidPage} = resolvePageIndex(
    options?.pageIdx,
    totalPages,
  );

  const startIndex = currentPage * pageSize;
  const pageItems = items.slice(startIndex, startIndex + pageSize);
  const endIndex = startIndex + pageItems.length;

  return {
    items: pageItems,
    currentPage,
    totalPages,
    hasNextPage: currentPage < totalPages - 1,
    hasPreviousPage: currentPage > 0,
    startIndex,
    endIndex,
    invalidPage,
  };
}

/**
 * Paginates items, throwing a stable INVALID_ARGUMENT ToolError if pageIdx is
 * out of range, and returns the standardized structured pagination metadata.
 */
export function paginateOrThrow<Item>(
  items: readonly Item[],
  options?: PaginationOptions,
  optionsMeta?: {defaultPageSize?: number; pageParamName?: string},
): ValidatedPage<Item> {
  const pageSize =
    options?.pageSize ?? optionsMeta?.defaultPageSize ?? DEFAULT_PAGE_SIZE;
  const result = paginate(items, {pageSize, pageIdx: options?.pageIdx});
  if (result.invalidPage) {
    const paramName = optionsMeta?.pageParamName ?? 'pageIdx';
    throw new ToolError(
      'INVALID_ARGUMENT',
      `${paramName} ${options?.pageIdx} is outside the available page range 0-${result.totalPages - 1}.`,
    );
  }

  return {
    items: result.items,
    startIndex: result.startIndex,
    endIndex: result.endIndex,
    meta: {
      pageIdx: result.currentPage,
      pageSize,
      totalItems: items.length,
      totalPages: result.totalPages,
      hasNextPage: result.hasNextPage,
      hasPreviousPage: result.hasPreviousPage,
    },
  };
}

export function renderPaginationInfoLines(
  page: Pick<ValidatedPage<unknown>, 'startIndex' | 'endIndex' | 'meta'>,
): string[] {
  const {meta, startIndex, endIndex} = page;
  const lines = [
    meta.totalItems === 0
      ? `Showing 0 of 0 (Page ${meta.pageIdx + 1} of ${meta.totalPages}).`
      : `Showing ${startIndex + 1}-${endIndex} of ${meta.totalItems} (Page ${meta.pageIdx + 1} of ${meta.totalPages}).`,
  ];
  if (meta.hasNextPage) {
    lines.push(`Next page: ${meta.pageIdx + 1}`);
  }
  if (meta.hasPreviousPage) {
    lines.push(`Previous page: ${meta.pageIdx - 1}`);
  }
  return lines;
}

function resolvePageIndex(
  pageIdx: number | undefined,
  totalPages: number,
): {
  currentPage: number;
  invalidPage: boolean;
} {
  if (pageIdx === undefined) {
    return {currentPage: 0, invalidPage: false};
  }

  if (pageIdx < 0 || pageIdx >= totalPages) {
    return {currentPage: 0, invalidPage: true};
  }

  return {currentPage: pageIdx, invalidPage: false};
}
