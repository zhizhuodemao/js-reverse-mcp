/**
 * @license
 * Copyright 2026
 * SPDX-License-Identifier: Apache-2.0
 */

import {formatBrowserUrlForOutput} from '../../LocalFileAccess.js';
import type {Frame, Page} from '../../third_party/index.js';
import type {Response} from '../../tools/ToolDefinition.js';
import {
  paginateOrThrow,
  renderPaginationInfoLines,
  type PaginationMeta,
} from '../../utils/pagination.js';
import type {PaginationOptions} from '../../utils/types.js';

export interface PagesSnapshotContext {
  createPagesSnapshot(): Promise<Page[]>;
  getPages(): Page[];
  isPageSelected(page: Page): boolean;
  getSelectedPage(): Page;
  getSelectedFrame(): Frame;
  getSelectedFrameIfLive?(): Frame | undefined;
}

export interface PageSnapshotEntry {
  pageIdx: number;
  url: string;
  selected: boolean;
}

export interface PagesSnapshotResult {
  items: PageSnapshotEntry[];
  startIndex: number;
  endIndex: number;
  meta: PaginationMeta;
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
  const paginated = paginateOrThrow(pages, pagination);

  let selectedFrameInfo: {url: string; name: string} | undefined;
  if (pages.length > 0) {
    const selectedFrame = context.getSelectedFrameIfLive
      ? context.getSelectedFrameIfLive()
      : context.getSelectedFrame();
    const mainFrame = context.getSelectedPage().mainFrame();
    if (selectedFrame && selectedFrame !== mainFrame) {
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
    startIndex: paginated.startIndex,
    endIndex: paginated.endIndex,
    meta: paginated.meta,
    selectedFrame: selectedFrameInfo,
  };
}

export interface PagesSnapshotData {
  [key: string]: unknown;
  pages: PageSnapshotEntry[];
  pagination: PaginationMeta;
  selectedFrame?: {
    url: string;
    name: string;
  };
}

/**
 * Pure renderer for a captured page snapshot.
 */
export function renderPagesSnapshot(snapshot: PagesSnapshotResult): {
  lines: string[];
  data: PagesSnapshotData;
} {
  const lines = [
    '## Pages',
    ...renderPaginationInfoLines(snapshot),
    ...snapshot.items.map(
      page =>
        `${page.pageIdx}: ${page.url}${page.selected ? ' [selected]' : ''}`,
    ),
  ];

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
      pagination: snapshot.meta,
      ...(snapshot.selectedFrame
        ? {selectedFrame: snapshot.selectedFrame}
        : {}),
    },
  };
}

export async function appendPagesSnapshot<
  Extra extends Record<string, unknown> = Record<never, never>,
>(
  response: Response<PagesSnapshotData & Extra>,
  context: PagesSnapshotContext,
  pagination?: PaginationOptions,
  extra?: Extra,
): Promise<void> {
  const snapshot = await readPagesSnapshot(context, pagination);
  const rendered = renderPagesSnapshot(snapshot);
  for (const line of rendered.lines) {
    response.appendResponseLine(line);
  }
  response.setStructuredContent({
    ...rendered.data,
    ...(extra ?? ({} as Extra)),
  });
}
