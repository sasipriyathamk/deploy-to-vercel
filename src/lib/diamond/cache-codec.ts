import { gzipSync, gunzipSync } from "node:zlib";
import type { Board } from "./types";

// Next's data cache has a 2 MB entry limit. Cache the lossless compressed
// snapshot, not the large JSON object. Base64 is safe for JSON cache storage.
export function encodeSnapshot(value: unknown): string {
  return gzipSync(JSON.stringify(value), { level: 6 }).toString("base64");
}

export function encodeBoard(board: Board): string { return encodeSnapshot(board); }

export function decodeSnapshot<T>(encoded: string): T {
  return JSON.parse(gunzipSync(Buffer.from(encoded, "base64")).toString("utf8")) as T;
}

export function decodeBoard(encoded: string): Board { return decodeSnapshot<Board>(encoded); }
