import { gunzipSync, gzipSync, strFromU8, strToU8 } from "fflate";

export const watchSyncEncoding = "gzip-base64";
export const watchSyncDecodedLimit = 32 * 1024 * 1024;

function bytesToBase64(bytes) {
  if (typeof Buffer !== "undefined") return Buffer.from(bytes).toString("base64");
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
}

function base64ToBytes(value) {
  if (typeof Buffer !== "undefined") return Buffer.from(value, "base64");
  const binary = atob(value);
  return Uint8Array.from(binary, character => character.charCodeAt(0));
}

export function encodeSyncPayload(value) {
  return bytesToBase64(gzipSync(strToU8(JSON.stringify(value)), { level: 9 }));
}

export function decodeSyncPayload(value, maxBytes = watchSyncDecodedLimit) {
  if (typeof value !== "string" || !value) throw new Error("同步压缩数据无效");
  const bytes = base64ToBytes(value);
  if (bytes.length < 18 || bytes[0] !== 0x1f || bytes[1] !== 0x8b) throw new Error("同步压缩数据无效");
  const size = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(bytes.length - 4, true);
  if (size > maxBytes) throw new Error("观影记录超过本次同步容量");
  const decoded = gunzipSync(bytes);
  if (decoded.length > maxBytes) throw new Error("观影记录超过本次同步容量");
  return JSON.parse(strFromU8(decoded));
}
