"use client";

import { useEffect } from "react";

/**
 * Registers the service worker (`/sw.js`) for offline support + installability.
 *
 * Only registers in production builds: a service worker caching dev assets
 * would interfere with `next dev` HMR and the Playwright suite (which runs
 * against the dev server). Renders nothing.
 */
export default function ServiceWorkerRegister() {
  useEffect(() => {
    if (process.env.NODE_ENV !== "production") return;
    if (!("serviceWorker" in navigator)) return;
    const onLoad = () => {
      navigator.serviceWorker
        .register("/sw.js", { scope: "/", updateViaCache: "none" })
        .catch(() => {
          /* registration failed — app still works online */
        });
    };
    window.addEventListener("load", onLoad);
    return () => window.removeEventListener("load", onLoad);
  }, []);

  return null;
}
