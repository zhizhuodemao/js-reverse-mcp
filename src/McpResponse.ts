/**
 * @license
 * Copyright 2025 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import {formatWebSocketConnectionShort} from './formatters/websocketFormatter.js';
import {formatBrowserUrlForOutput} from './LocalFileAccess.js';
import type {McpContext} from './McpContext.js';
import type {ImageContent, TextContent} from './third_party/index.js';
import {ToolError} from './ToolError.js';
import type {ImageContentData, Response} from './tools/ToolDefinition.js';
import {paginate} from './utils/pagination.js';
import type {PaginationOptions} from './utils/types.js';

export class McpResponse implements Response {
  #includePages = false;
  #pagesPagination?: PaginationOptions;
  #textResponseLines: string[] = [];
  #images: ImageContentData[] = [];
  #webSocketOptions?: {
    include: boolean;
    pagination?: PaginationOptions;
    urlFilter?: string;
    includePreservedConnections?: boolean;
  };
  #structuredData: Record<string, unknown> = {};

  setStructuredContent(value: Record<string, unknown>): void {
    this.#structuredData = {...this.#structuredData, ...value};
  }

  createStructuredContent(toolName: string): Record<string, unknown> {
    return {
      ok: true,
      tool: toolName,
      summary:
        this.#textResponseLines.find(line => line.trim().length > 0) ??
        `${toolName} completed`,
      data: this.#structuredData,
    };
  }

  setIncludePages(value: boolean, options?: PaginationOptions): void {
    this.#includePages = value;
    this.#pagesPagination = value ? options : undefined;
  }

  setIncludeWebSocketConnections(
    value: boolean,
    options?: PaginationOptions & {
      urlFilter?: string;
      includePreservedConnections?: boolean;
    },
  ): void {
    if (!value) {
      this.#webSocketOptions = undefined;
      return;
    }

    this.#webSocketOptions = {
      include: value,
      pagination:
        options?.pageSize || options?.pageIdx
          ? {
              pageSize: options.pageSize,
              pageIdx: options.pageIdx,
            }
          : undefined,
      urlFilter: options?.urlFilter,
      includePreservedConnections: options?.includePreservedConnections,
    };
  }

  get includePages(): boolean {
    return this.#includePages;
  }

  get includeWebSocketConnections(): boolean {
    return this.#webSocketOptions?.include ?? false;
  }

  appendResponseLine(value: string): void {
    this.#textResponseLines.push(value);
  }

  attachImage(value: ImageContentData): void {
    this.#images.push(value);
  }

  get responseLines(): readonly string[] {
    return this.#textResponseLines;
  }

  get images(): ImageContentData[] {
    return this.#images;
  }

  async handle(
    toolName: string,
    context: McpContext,
  ): Promise<Array<TextContent | ImageContent>> {
    if (this.#includePages) {
      await context.createPagesSnapshot();
    }

    return this.format(toolName, context);
  }

  async format(
    toolName: string,
    context: McpContext,
  ): Promise<Array<TextContent | ImageContent>> {
    const response = [`# ${toolName} response`];
    for (const line of this.#textResponseLines) {
      response.push(line);
    }

    if (this.#includePages) {
      const parts = [`## Pages`];
      const pages = context.getPages();
      const pageData = this.#dataWithPagination(pages, this.#pagesPagination);
      parts.push(...pageData.info);
      for (let offset = 0; offset < pageData.items.length; offset++) {
        const page = pageData.items[offset];
        const idx = pageData.startIndex + offset;
        parts.push(
          `${idx}: ${formatBrowserUrlForOutput(page.url())}${context.isPageSelected(page) ? ' [selected]' : ''}`,
        );
      }
      response.push(...parts);
      this.setStructuredContent({
        pages: pageData.items.map((page, offset) => ({
          pageIdx: pageData.startIndex + offset,
          url: formatBrowserUrlForOutput(page.url()),
          selected: context.isPageSelected(page),
        })),
        pagination: pageData.pagination,
      });

      // Show selected frame if not main frame
      if (pages.length > 0) {
        const selectedFrame = context.getSelectedFrame();
        const mainFrame = context.getSelectedPage().mainFrame();
        if (selectedFrame !== mainFrame) {
          const name = selectedFrame.name()
            ? ` name="${selectedFrame.name()}"`
            : '';
          response.push(`## Selected Frame`);
          response.push(`${selectedFrame.url()}${name}`);
        }
      }
    }

    // WebSocket connections list
    if (this.#webSocketOptions?.include) {
      let connections = context.getWebSocketConnections(
        this.#webSocketOptions.includePreservedConnections,
      );

      // Apply URL filter if specified
      if (this.#webSocketOptions.urlFilter) {
        const filterPattern = this.#webSocketOptions.urlFilter.toLowerCase();
        connections = connections.filter(ws =>
          ws.connection.url.toLowerCase().includes(filterPattern),
        );
      }

      response.push('## WebSocket connections');
      const paginatedData = this.#dataWithPagination(
        connections,
        this.#webSocketOptions.pagination,
      );
      if (connections.length) {
        response.push(...paginatedData.info);
        for (const ws of paginatedData.items) {
          response.push(
            formatWebSocketConnectionShort(
              ws,
              context.getWebSocketStableId(ws),
            ),
          );
        }
        response.push(``);
        response.push(
          `> Tip: use \`get_websocket_messages(wsid=N, analyze=true)\` to group message patterns before opening specific frames.`,
        );
      } else {
        response.push('<no WebSocket connections found>');
      }
      this.setStructuredContent({
        connections: paginatedData.items.map(ws => ({
          wsid: context.getWebSocketStableId(ws),
          url: ws.connection.url,
          status: ws.connection.status,
          frameCount: ws.frames.length,
          version: ws.version,
        })),
        pagination: paginatedData.pagination,
      });
    }

    const text: TextContent = {
      type: 'text',
      text: response.join('\n'),
    };
    const images: ImageContent[] = this.#images.map(imageData => {
      return {
        type: 'image',
        ...imageData,
      } as const;
    });

    return [text, ...images];
  }

  #dataWithPagination<T>(data: T[], pagination?: PaginationOptions) {
    const response = [];
    const paginationResult = paginate<T>(data, pagination);
    if (paginationResult.invalidPage) {
      throw new ToolError(
        'INVALID_ARGUMENT',
        `pageIdx ${pagination?.pageIdx} is outside the available page range 0-${paginationResult.totalPages - 1}.`,
      );
    }

    const {startIndex, endIndex, currentPage, totalPages} = paginationResult;
    response.push(
      data.length === 0
        ? `Showing 0 of 0 (Page ${currentPage + 1} of ${totalPages}).`
        : `Showing ${startIndex + 1}-${endIndex} of ${data.length} (Page ${currentPage + 1} of ${totalPages}).`,
    );
    if (paginationResult.hasNextPage) {
      response.push(`Next page: ${currentPage + 1}`);
    }
    if (paginationResult.hasPreviousPage) {
      response.push(`Previous page: ${currentPage - 1}`);
    }

    return {
      info: response,
      items: paginationResult.items,
      startIndex,
      pagination: {
        pageIdx: currentPage,
        pageSize: pagination?.pageSize ?? 20,
        totalItems: data.length,
        totalPages,
        hasNextPage: paginationResult.hasNextPage,
        hasPreviousPage: paginationResult.hasPreviousPage,
      },
    };
  }

  resetResponseLineForTesting() {
    this.#textResponseLines = [];
  }
}
