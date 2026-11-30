export function setNativeReaderFullscreen(enabled) {
  if (typeof enabled !== "boolean" || typeof window === "undefined" || typeof window.QiyeNative?.setReaderFullscreen !== "function") return false;
  try {
    return window.QiyeNative.setReaderFullscreen(enabled) === true;
  } catch {
    return false;
  }
}
