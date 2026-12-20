import { gzipSync, gunzipSync } from "node:zlib";
import type { Board } from "./types";

// Next's data cache has a 2 MB entry limit. Cache the lossless compressed
// snapshot, not the large JSON object. Base64 is safe for JSON cache storage.
export function encodeBoard(board: Board): string {
  return gzipSync(JSON.stringify(board), { level: 6 }).toString("base64");
}

export function decodeBoard(encoded: string): Board {
  return JSON.parse(gunzipSync(Buffer.from(encoded, "base64")).toString("utf8")) as Board;
}
