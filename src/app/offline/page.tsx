import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Offline — MY Transit Live",
};

// Lightweight offline fallback served by the service worker when a navigation
// fails. Standalone (no client JS, no language context) and bilingual.
export default function OfflinePage() {
  return (
    <div className="flex min-h-screen flex-col items-center justify-center gap-4 bg-white p-8 text-center">
      <div className="flex h-16 w-16 items-center justify-center rounded-full bg-blue-600 text-2xl text-white">
        ◯
      </div>
      <h1 className="text-xl font-bold text-slate-900">You&apos;re offline</h1>
      <p className="max-w-sm text-sm leading-relaxed text-slate-600">
        MY Transit Live needs a connection to show live bus and train positions.
        Reconnect and try again.
      </p>
      <p className="max-w-sm text-sm leading-relaxed text-slate-400" lang="ms">
        Anda di luar talian. Aplikasi ini memerlukan sambungan untuk memaparkan
        kedudukan bas dan kereta api secara langsung. Sila sambung semula.
      </p>
      {/* A plain anchor (full document reload) so the app + service worker
          re-bootstrap from scratch once the connection is back. */}
      {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
      <a
        href="/"
        className="mt-2 rounded-md bg-blue-600 px-5 py-2 text-sm font-semibold text-white hover:bg-blue-700"
      >
        Try again · Cuba lagi
      </a>
    </div>
  );
}
