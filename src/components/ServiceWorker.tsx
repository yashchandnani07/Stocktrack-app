"use client";

import { useEffect } from "react";

/**
 * Registers the app-shell service worker (public/sw.js) in production.
 * Shell only — the SW never caches /api/* data.
 */
export default function ServiceWorker() {
  useEffect(() => {
    if (process.env.NODE_ENV !== "production") return;
    if (!("serviceWorker" in navigator)) return;
    navigator.serviceWorker.register("/sw.js").catch(() => {
      /* app works fine without it */
    });
  }, []);
  return null;
}
