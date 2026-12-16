/**
 * @license
 * Copyright 2026
 * SPDX-License-Identifier: Apache-2.0
 */

import {formatBrowserUrlForOutput} from '../../LocalFileAccess.js';
import type {Frame, Page} from '../../third_party/index.js';
import type {Response} from '../../tools/ToolDefinition.js';
import {
  DEFAULT_PAGE_SIZE,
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
  isFrameSelectionInvalidated?(): boolean;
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
  selectedPageIdx?: number;
  selectedFrame?: {
    url: string;
    name: string;
  };
  frameSelectionInvalidated?: true;
}

export async function readPagesSnapshot(
  context: PagesSnapshotContext,
  pagination?: PaginationOptions,
): Promise<PagesSnapshotResult> {
  await context.createPagesSnapshot();
  const pages = context.getPages();

  let selectedPageIdx: number | undefined;
  for (let i = 0; i < pages.length; i++) {
    if (context.isPageSelected(pages[i])) {
      selectedPageIdx = i;
      break;
    }
  }

  // Page-changing tools return the selected tab. list_pages always supplies
  // explicit pagination options and keeps its default first page.
  const paginated = paginateOrThrow(
    pages,
    pagination ?? {
      pageIdx: Math.floor((selectedPageIdx ?? 0) / DEFAULT_PAGE_SIZE),
    },
  );

  let selectedFrameInfo: {url: string; name: string} | undefined;
  let frameSelectionInvalidated = false;
  if (pages.length > 0) {
    const selectedFrame = context.getSelectedFrameIfLive
      ? context.getSelectedFrameIfLive()
      : context.getSelectedFrame();
    if (
      context.isFrameSelectionInvalidated?.() ||
      (context.getSelectedFrameIfLive && selectedFrame === undefined)
    ) {
      frameSelectionInvalidated = true;
    } else if (selectedFrame) {
      const mainFrame = context.getSelectedPage().mainFrame();
      if (selectedFrame !== mainFrame) {
        selectedFrameInfo = {
          url: selectedFrame.url(),
          name: selectedFrame.name(),
        };
      }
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
    ...(selectedPageIdx !== undefined ? {selectedPageIdx} : {}),
    selectedFrame: selectedFrameInfo,
    ...(frameSelectionInvalidated ? {frameSelectionInvalidated: true} : {}),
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
  frameSelectionInvalidated?: true;
}

/**
 * Pure renderer for a captured page snapshot.
 */
export function renderPagesSnapshot(snapshot: PagesSnapshotResult): {
  lines: string[];
  data: PagesSnapshotData;
  summary: string;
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
  } else if (snapshot.frameSelectionInvalidated) {
    lines.push('## Selected Frame');
    lines.push('Invalidated (previously selected iframe was detached)');
  }

  const totalPages = snapshot.meta.totalItems;
  const pageWord = totalPages === 1 ? 'page' : 'pages';
  const summaryParts = [`${totalPages} ${pageWord}`];
  if (snapshot.selectedPageIdx !== undefined) {
    summaryParts.push(`selected page ${snapshot.selectedPageIdx}`);
  }
  if (snapshot.frameSelectionInvalidated) {
    summaryParts.push('frame selection invalidated');
  } else if (snapshot.selectedFrame) {
    summaryParts.push(
      `frame ${snapshot.selectedFrame.name || snapshot.selectedFrame.url}`,
    );
  }

  return {
    lines,
    summary: summaryParts.join(', '),
    data: {
      pages: snapshot.items,
      pagination: snapshot.meta,
      ...(snapshot.selectedFrame
        ? {selectedFrame: snapshot.selectedFrame}
        : {}),
      ...(snapshot.frameSelectionInvalidated
        ? {frameSelectionInvalidated: true}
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
  response.setSummary?.(rendered.summary);
  response.setStructuredContent({
    ...rendered.data,
    ...(extra ?? ({} as Extra)),
  });
}
