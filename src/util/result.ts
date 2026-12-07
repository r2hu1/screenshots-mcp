import { randomBytes } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { CallToolResult, TextContent } from "@modelcontextprotocol/sdk/types.js";
import type { ImageOutcome } from "../types.js";
import { normalizeError } from "./errors.js";

export async function saveImageToDisk(outputDir: string, outcome: ImageOutcome): Promise<string> {
  await mkdir(outputDir, { recursive: true, mode: 0o700 });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const suffix = randomBytes(4).toString("hex");
  const ext = outcome.format === "jpeg" ? "jpg" : outcome.format;
  const filePath = path.join(outputDir, `shot-${stamp}-${suffix}.${ext}`);
  await writeFile(filePath, outcome.data, { mode: 0o600 });
  return filePath;
}

export interface ImageResultOptions {
  outcome: ImageOutcome;
  savedPath?: string;
  extra?: Record<string, unknown>;
}

export function imageResult({ outcome, savedPath, extra }: ImageResultOptions): CallToolResult {
  const meta: Record<string, unknown> = {
    ok: true,
    width: outcome.width,
    height: outcome.height,
    format: outcome.format,
    bytes: outcome.bytes,
    mimeType: outcome.mimeType,
    ...(savedPath ? { savedPath } : {}),
    ...extra,
  };
  const content: CallToolResult["content"] = [{ type: "text", text: JSON.stringify(meta) }];
  if (!savedPath) {
    content.push({
      type: "image",
      data: outcome.data.toString("base64"),
      mimeType: outcome.mimeType,
    });
  }
  return { content };
}

export function jsonResult(data: Record<string, unknown>): CallToolResult {
  return {
    content: [{ type: "text", text: JSON.stringify({ ok: true, ...data }) }],
  };
}

export function textResult(text: string): CallToolResult {
  return { content: [{ type: "text", text }] };
}

export function errorResult(error: unknown): CallToolResult {
  const appError = normalizeError(error);
  const text: TextContent = {
    type: "text",
    text: `${appError.code}: ${appError.message}${appError.hint ? ` Hint: ${appError.hint}` : ""}`,
  };
  return { isError: true, content: [text] };
}

/** Rough size of the tool result for logging/token accounting. */
export function resultBytes(result: CallToolResult): number {
  let total = 0;
  for (const block of result.content) {
    if (block.type === "text") total += Buffer.byteLength(block.text, "utf8");
    else if (block.type === "image") total += Math.floor((block.data.length * 3) / 4);
    else if (block.type === "resource") {
      total += "text" in block.resource && block.resource.text ? Buffer.byteLength(block.resource.text) : 4096;
    }
  }
  return total;
}
