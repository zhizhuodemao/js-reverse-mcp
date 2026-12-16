/**
 * @license
 * Copyright 2025 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import type {ImageContent, TextContent} from './third_party/index.js';
import type {ImageContentData, Response} from './tools/ToolDefinition.js';

/**
 * Pure response envelope assembled by tools and serialized into MCP content
 * plus structuredContent. Holds no browser references and performs no I/O.
 */
export class McpResponse implements Response {
  #textResponseLines: string[] = [];
  #images: ImageContentData[] = [];
  #structuredData: Record<string, unknown> = {};
  #summary?: string;

  setStructuredContent(value: Record<string, unknown>): void {
    this.#structuredData = {...this.#structuredData, ...value};
  }

  setSummary(value: string): void {
    const trimmed = value.trim();
    if (trimmed.length > 0) {
      this.#summary = trimmed;
    }
  }

  createStructuredContent(toolName: string): Record<string, unknown> {
    return {
      ok: true,
      tool: toolName,
      summary:
        this.#summary ??
        this.#textResponseLines.find(line => line.trim().length > 0) ??
        `${toolName} completed`,
      data: this.#structuredData,
    };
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

  toContent(toolName: string): Array<TextContent | ImageContent> {
    const text: TextContent = {
      type: 'text',
      text: [`# ${toolName} response`, ...this.#textResponseLines].join('\n'),
    };
    const images: ImageContent[] = this.#images.map(imageData => ({
      type: 'image',
      ...imageData,
    }));
    return [text, ...images];
  }

  resetResponseLineForTesting(): void {
    this.#textResponseLines = [];
  }
}
