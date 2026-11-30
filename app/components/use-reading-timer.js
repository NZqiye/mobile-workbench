"use client";

import { useEffect, useRef } from "react";

export default function useReadingTimer({ active, onReadTime }) {
  const onReadTimeRef = useRef(onReadTime);
  const elapsedMillisecondsRef = useRef(0);
  onReadTimeRef.current = onReadTime;

  useEffect(() => {
    if (!active) return undefined;
    let startedAt = document.visibilityState === "visible" ? performance.now() : null;

    function settle(paused = false) {
      if (startedAt !== null) {
        const now = performance.now();
        elapsedMillisecondsRef.current += Math.max(0, now - startedAt);
        startedAt = paused ? null : now;
      }
      const seconds = Math.floor(elapsedMillisecondsRef.current / 1000);
      if (!seconds) return;
      elapsedMillisecondsRef.current -= seconds * 1000;
      onReadTimeRef.current?.(seconds);
    }

    function syncVisibility() {
      if (document.visibilityState === "visible") {
        if (startedAt === null) startedAt = performance.now();
      } else {
        settle(true);
      }
    }

    const pause = () => settle(true);
    const interval = window.setInterval(() => settle(document.visibilityState !== "visible"), 15000);
    document.addEventListener("visibilitychange", syncVisibility);
    window.addEventListener("pagehide", pause);
    window.addEventListener("pageshow", syncVisibility);
    return () => {
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", syncVisibility);
      window.removeEventListener("pagehide", pause);
      window.removeEventListener("pageshow", syncVisibility);
      pause();
    };
  }, [active]);
}
