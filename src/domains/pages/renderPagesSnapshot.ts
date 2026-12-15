/**
 * @license
 * Copyright 2026
 * SPDX-License-Identifier: Apache-2.0
 */

import {formatBrowserUrlForOutput} from '../../LocalFileAccess.js';
import type {Frame, Page} from '../../third_party/index.js';
import {ToolError} from '../../ToolError.js';
import type {Response} from '../../tools/ToolDefinition.js';
import {paginate} from '../../utils/pagination.js';
import type {PaginationOptions} from '../../utils/types.js';

export interface PagesSnapshotContext {
  createPagesSnapshot(): Promise<Page[]>;
  getPages(): Page[];
  isPageSelected(page: Page): boolean;
  getSelectedPage(): Page;
  getSelectedFrame(): Frame;
}

export interface PageSnapshotEntry {
  pageIdx: number;
  url: string;
  selected: boolean;
}

export interface PagesSnapshotResult {
  items: PageSnapshotEntry[];
  totalItems: number;
  startIndex: number;
  endIndex: number;
  pageIdx: number;
  pageSize: number;
  totalPages: number;
  hasNextPage: boolean;
  hasPreviousPage: boolean;
  selectedFrame?: {
    url: string;
    name: string;
  };
}

export async function readPagesSnapshot(
  context: PagesSnapshotContext,
  pagination?: PaginationOptions,
): Promise<PagesSnapshotResult> {
  await context.createPagesSnapshot();
  const pages = context.getPages();
  const paginated = paginate(pages, pagination);
  if (paginated.invalidPage) {
    throw new ToolError(
      'INVALID_ARGUMENT',
      `pageIdx ${pagination?.pageIdx} is outside the available page range 0-${paginated.totalPages - 1}.`,
    );
  }

  let selectedFrameInfo: {url: string; name: string} | undefined;
  if (pages.length > 0) {
    const selectedFrame = context.getSelectedFrame();
    const mainFrame = context.getSelectedPage().mainFrame();
    if (selectedFrame !== mainFrame) {
      selectedFrameInfo = {
        url: selectedFrame.url(),
        name: selectedFrame.name(),
      };
    }
  }

  return {
    items: paginated.items.map((page, offset) => ({
      pageIdx: paginated.startIndex + offset,
      url: formatBrowserUrlForOutput(page.url()),
      selected: context.isPageSelected(page),
    })),
    totalItems: pages.length,
    startIndex: paginated.startIndex,
    endIndex: paginated.endIndex,
    pageIdx: paginated.currentPage,
    pageSize: pagination?.pageSize ?? 20,
    totalPages: paginated.totalPages,
    hasNextPage: paginated.hasNextPage,
    hasPreviousPage: paginated.hasPreviousPage,
    selectedFrame: selectedFrameInfo,
  };
}

/**
 * Pure renderer for a captured page snapshot.
 */
export function renderPagesSnapshot(snapshot: PagesSnapshotResult): {
  lines: string[];
  data: Record<string, unknown>;
} {
  const lines = ['## Pages'];
  lines.push(
    snapshot.totalItems === 0
      ? `Showing 0 of 0 (Page ${snapshot.pageIdx + 1} of ${snapshot.totalPages}).`
      : `Showing ${snapshot.startIndex + 1}-${snapshot.endIndex} of ${snapshot.totalItems} (Page ${snapshot.pageIdx + 1} of ${snapshot.totalPages}).`,
  );
  if (snapshot.hasNextPage) {
    lines.push(`Next page: ${snapshot.pageIdx + 1}`);
  }
  if (snapshot.hasPreviousPage) {
    lines.push(`Previous page: ${snapshot.pageIdx - 1}`);
  }
  for (const page of snapshot.items) {
    lines.push(
      `${page.pageIdx}: ${page.url}${page.selected ? ' [selected]' : ''}`,
    );
  }

  if (snapshot.selectedFrame) {
    const name = snapshot.selectedFrame.name
      ? ` name="${snapshot.selectedFrame.name}"`
      : '';
    lines.push('## Selected Frame');
    lines.push(`${snapshot.selectedFrame.url}${name}`);
  }

  return {
    lines,
    data: {
      pages: snapshot.items,
      pagination: {
        pageIdx: snapshot.pageIdx,
        pageSize: snapshot.pageSize,
        totalItems: snapshot.totalItems,
        totalPages: snapshot.totalPages,
        hasNextPage: snapshot.hasNextPage,
        hasPreviousPage: snapshot.hasPreviousPage,
      },
    },
  };
}

export async function appendPagesSnapshot(
  response: Response,
  context: PagesSnapshotContext,
  pagination?: PaginationOptions,
): Promise<void> {
  const snapshot = await readPagesSnapshot(context, pagination);
  const rendered = renderPagesSnapshot(snapshot);
  for (const line of rendered.lines) {
    response.appendResponseLine(line);
  }
  response.setStructuredContent(rendered.data);
}
