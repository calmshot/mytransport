"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";

/**
 * Lightweight in-house i18n (English + Bahasa Malaysia). No external deps.
 *
 * Strings are keyed by a stable id; `t(id, vars)` returns the active language's
 * copy with `{placeholder}` interpolation. The chosen language is persisted to
 * localStorage and, on first visit, auto-detected from the browser (BM for
 * `ms-*`). Only UI chrome is translated — live feed data is shown verbatim.
 */

export type Lang = "en" | "ms";

const LANG_KEY = "mytransit.lang.v1";

type Entry = { en: string; ms: string };

const DICT: Record<string, Entry> = {
  tagline: {
    en: "Malaysia public transport · realtime positions & schedules",
    ms: "Pengangkutan awam Malaysia · kedudukan & jadual masa nyata",
  },
  "search.placeholder": {
    en: "Search routes or stops…",
    ms: "Cari laluan atau hentian…",
  },
  searching: { en: "Searching…", ms: "Mencari…" },
  "search.clear": { en: "Clear search", ms: "Kosongkan carian" },
  routes: { en: "Routes", ms: "Laluan" },
  stops: { en: "Stops", ms: "Hentian" },
  "loading.route": { en: "Loading route…", ms: "Memuatkan laluan…" },
  "loading.arrivals": { en: "Loading arrivals…", ms: "Memuatkan ketibaan…" },
  "loading.stop": { en: "Loading stop…", ms: "Memuatkan hentian…" },
  favourites: { en: "Favourites", ms: "Kegemaran" },
  recent: { en: "Recent", ms: "Terkini" },
  clear: { en: "Clear", ms: "Padam" },
  "empty.hint": {
    en: "Search for a route or stop above, or tap a moving vehicle on the map to see where it's heading. Star anything to pin it here.",
    ms: "Cari laluan atau hentian di atas, atau ketik kenderaan bergerak pada peta untuk melihat hala tujunya. Bintangkan apa-apa untuk menyematkannya di sini.",
  },
  "near.button": { en: "Stops near me", ms: "Hentian berhampiran" },
  "near.locating": {
    en: "Finding stops near you…",
    ms: "Mencari hentian berhampiran…",
  },
  "near.heading": { en: "Nearby stops", ms: "Hentian berhampiran" },
  "near.noGeo": {
    en: "Location isn't available on this device.",
    ms: "Lokasi tidak tersedia pada peranti ini.",
  },
  "near.none": {
    en: "No stops found within 1.5 km of you.",
    ms: "Tiada hentian ditemui dalam lingkungan 1.5 km.",
  },
  "near.error": {
    en: "Couldn't load nearby stops. Please try again.",
    ms: "Gagal memuatkan hentian berhampiran. Sila cuba lagi.",
  },
  "near.denied": {
    en: "Location permission denied. Allow location to see nearby stops.",
    ms: "Kebenaran lokasi ditolak. Benarkan lokasi untuk melihat hentian berhampiran.",
  },
  share: { en: "Share", ms: "Kongsi" },
  copied: { en: "Copied", ms: "Disalin" },
  "share.aria": {
    en: "Copy a shareable link to this view",
    ms: "Salin pautan boleh kongsi untuk paparan ini",
  },
  "guide.aria": { en: "Open user guide", ms: "Buka panduan pengguna" },
  "guide.title": { en: "How to use this app", ms: "Cara guna aplikasi ini" },
  "stop.nextArrivals": { en: "next arrivals", ms: "ketibaan seterusnya" },
  "stop.clear": { en: "Clear stop", ms: "Tutup hentian" },
  "stop.openMaps": { en: "Open in Maps", ms: "Buka dalam Maps" },
  "stop.routesHere": {
    en: "Routes serving this stop",
    ms: "Laluan di hentian ini",
  },
  "stop.noArrivals": {
    en: "No scheduled arrivals found for this stop.",
    ms: "Tiada ketibaan berjadual ditemui untuk hentian ini.",
  },
  "stop.arrivalsNote.filtered": {
    en: "Next arrivals · today's scheduled service (not live GPS); holidays not applied.",
    ms: "Ketibaan seterusnya · perkhidmatan berjadual hari ini (bukan GPS langsung); cuti tidak diambil kira.",
  },
  "stop.arrivalsNote.unfiltered": {
    en: "Next arrivals · scheduled (not live GPS); may include other service days.",
    ms: "Ketibaan seterusnya · berjadual (bukan GPS langsung); mungkin termasuk hari perkhidmatan lain.",
  },
  "eta.heading": {
    en: "Live · approaching — tap to preview route",
    ms: "Langsung · menghampiri — ketik untuk pratonton laluan",
  },
  "eta.view": { en: "View route", ms: "Lihat laluan" },
  "eta.showing": {
    en: "Showing route — tap to hide",
    ms: "Memaparkan laluan — ketik untuk sembunyi",
  },
  "eta.direct": { en: "direct", ms: "terus" },
  "eta.note.mixed": {
    en: "Estimated from live positions along the route (some direct where no route shape) — rough.",
    ms: "Anggaran daripada kedudukan langsung di sepanjang laluan (sebahagian terus jika tiada bentuk laluan) — kasar.",
  },
  "eta.note.route": {
    en: "Estimated from live positions along the route — rough.",
    ms: "Anggaran daripada kedudukan langsung di sepanjang laluan — kasar.",
  },
  "eta.due": { en: "due", ms: "tiba" },
  "eta.inMin": { en: "in {n} min", ms: "{n} min lagi" },
  liveFeed: { en: "Live feed", ms: "Suapan langsung" },
  "feed.scheduleOnly": { en: " (schedule only)", ms: " (jadual sahaja)" },
  "feed.vehiclesOne": { en: "1 vehicle live", ms: "1 kenderaan langsung" },
  "feed.vehiclesMany": {
    en: "{n} vehicles live",
    ms: "{n} kenderaan langsung",
  },
  "feed.updatedAgo": {
    en: "updated {n}s ago",
    ms: "dikemas kini {n}s lalu",
  },
  "feed.cached": { en: "cached", ms: "cache" },
  "feed.noRealtime": {
    en: "No realtime feed for this service (schedule only).",
    ms: "Tiada suapan masa nyata untuk perkhidmatan ini (jadual sahaja).",
  },
  arView: { en: "AR View (camera)", ms: "Paparan AR (kamera)" },
  attribution: {
    en: "Data: data.gov.my Open API (GTFS / GTFS-R). Positions update ~30s and are rate-limited, so live data may be briefly cached.",
    ms: "Data: data.gov.my Open API (GTFS / GTFS-R). Kedudukan dikemas kini ~30s dan dihadkan kadar, jadi data langsung mungkin di-cache sebentar.",
  },
  "route.notInData": {
    en: 'Route "{id}" isn\'t in the schedule data yet.',
    ms: 'Laluan "{id}" belum ada dalam data jadual.',
  },
  "route.loadError": {
    en: "Couldn't load that route. Please try again.",
    ms: "Gagal memuatkan laluan itu. Sila cuba lagi.",
  },
  "flow.title": {
    en: "Approximate, from live vehicle speeds on this route",
    ms: "Anggaran, daripada kelajuan kenderaan langsung pada laluan ini",
  },
  "flow.label": { en: "Traffic:", ms: "Trafik:" },
  "flow.smooth": { en: "Smooth", ms: "Lancar" },
  "flow.moderate": { en: "Moderate", ms: "Sederhana" },
  "flow.heavy": { en: "Heavy", ms: "Sesak" },
  "lang.toggle": { en: "Switch to Bahasa Malaysia", ms: "Tukar ke Bahasa Inggeris" },

  // Onboarding guide.
  "guide.skip": { en: "Skip", ms: "Langkau" },
  "guide.close": { en: "Close", ms: "Tutup" },
  "guide.closeAria": { en: "Close guide", ms: "Tutup panduan" },
  "guide.stepOf": { en: "Step {n} of {total}", ms: "Langkah {n} drp {total}" },
  "guide.gotoStep": { en: "Go to step {n}", ms: "Pergi ke langkah {n}" },
  "guide.back": { en: "Back", ms: "Kembali" },
  "guide.next": { en: "Next", ms: "Seterusnya" },
  "guide.getStarted": { en: "Get started", ms: "Mula" },
  "guide.s1.title": {
    en: "Welcome to MY Transit Live",
    ms: "Selamat datang ke MY Transit Live",
  },
  "guide.s1.body": {
    en: "Track Malaysia's buses and trains in real time — see where they are right now and when they'll arrive. Here's a 30-second tour.",
    ms: "Jejaki bas dan kereta api Malaysia secara masa nyata — lihat lokasi mereka sekarang dan masa ketibaan. Ini lawatan ringkas 30 saat.",
  },
  "guide.s2.title": {
    en: "Search a route or stop",
    ms: "Cari laluan atau hentian",
  },
  "guide.s2.body": {
    en: "Start typing a route number, line, or stop name in the search box. Tap a route to draw it on the map, or a stop to see its arrivals.",
    ms: "Mula menaip nombor laluan, talian, atau nama hentian dalam kotak carian. Ketik laluan untuk melukisnya pada peta, atau hentian untuk melihat ketibaannya.",
  },
  "guide.s3.title": {
    en: "Tap a stop for live arrivals",
    ms: "Ketik hentian untuk ketibaan langsung",
  },
  "guide.s3.body": {
    en: "Open any stop to view the next scheduled departures plus approximate live ETAs estimated from nearby vehicle positions.",
    ms: "Buka mana-mana hentian untuk melihat pelepasan berjadual seterusnya serta anggaran ETA langsung daripada kedudukan kenderaan berhampiran.",
  },
  "guide.s4.title": { en: "Follow a vehicle", ms: "Ikuti kenderaan" },
  "guide.s4.body": {
    en: "Moving dots on the map are live vehicles. Tap one to draw its full route, then tap any stop along it for details.",
    ms: "Titik bergerak pada peta ialah kenderaan langsung. Ketik satu untuk melukis laluan penuhnya, kemudian ketik mana-mana hentian di sepanjangnya untuk butiran.",
  },
  "guide.s5.title": { en: "Switch the live feed", ms: "Tukar suapan langsung" },
  "guide.s5.body": {
    en: "Use the Live feed selector to choose an operator or line. Feeds marked “schedule only” have timetables but no live positions.",
    ms: "Guna pemilih Suapan langsung untuk memilih pengendali atau talian. Suapan bertanda “jadual sahaja” mempunyai jadual waktu tetapi tiada kedudukan langsung.",
  },
  "guide.s6.title": { en: "Spot vehicles in AR", ms: "Kesan kenderaan dalam AR" },
  "guide.s6.body": {
    en: "On your phone, open AR View and point your camera around you to see nearby buses or trains overlaid on the real world.",
    ms: "Pada telefon anda, buka Paparan AR dan halakan kamera di sekeliling untuk melihat bas atau kereta api berhampiran ditindih pada dunia sebenar.",
  },

  // Journey planner (direct trips).
  "journey.toggle": { en: "Plan a trip", ms: "Rancang perjalanan" },
  "journey.from": { en: "From", ms: "Dari" },
  "journey.to": { en: "To", ms: "Ke" },
  "journey.fromPlaceholder": { en: "Origin stop", ms: "Hentian asal" },
  "journey.toPlaceholder": { en: "Destination stop", ms: "Hentian destinasi" },
  "journey.swap": {
    en: "Swap origin and destination",
    ms: "Tukar asal dan destinasi",
  },
  "journey.find": { en: "Find direct trips", ms: "Cari perjalanan terus" },
  "journey.searching": { en: "Finding trips…", ms: "Mencari perjalanan…" },
  "journey.none": {
    en: "No direct trips found between these stops.",
    ms: "Tiada perjalanan terus ditemui antara hentian ini.",
  },
  "journey.error": {
    en: "Couldn't plan that trip. Please try again.",
    ms: "Gagal merancang perjalanan itu. Sila cuba lagi.",
  },
  "journey.differentFeed": {
    en: "Pick two stops from the same network.",
    ms: "Pilih dua hentian dari rangkaian yang sama.",
  },
  "journey.directNote": {
    en: "Direct trips only — no transfers. Times are scheduled.",
    ms: "Perjalanan terus sahaja — tanpa pertukaran. Masa adalah berjadual.",
  },
  "journey.min": { en: "{n} min", ms: "{n} min" },
  "journey.remove": { en: "Remove", ms: "Buang" },
};

function format(str: string, vars?: Record<string, string | number>): string {
  if (!vars) return str;
  return str.replace(/\{(\w+)\}/g, (_, k) =>
    vars[k] != null ? String(vars[k]) : "",
  );
}

interface LangContextValue {
  lang: Lang;
  setLang: (l: Lang) => void;
  toggle: () => void;
  t: (key: string, vars?: Record<string, string | number>) => string;
}

const LangContext = createContext<LangContextValue | null>(null);

export function LanguageProvider({ children }: { children: React.ReactNode }) {
  // Default to English for a stable SSR render; correct it on mount.
  const [lang, setLangState] = useState<Lang>("en");

  useEffect(() => {
    let next: Lang | null = null;
    try {
      const stored = localStorage.getItem(LANG_KEY);
      if (stored === "en" || stored === "ms") {
        next = stored;
      } else if (navigator.language?.toLowerCase().startsWith("ms")) {
        next = "ms";
      }
    } catch {
      /* storage/navigator unavailable */
    }
    if (!next || next === "en") return;
    // Defer so we don't setState synchronously inside the effect body.
    const id = requestAnimationFrame(() => setLangState(next!));
    return () => cancelAnimationFrame(id);
  }, []);

  const setLang = useCallback((l: Lang) => {
    setLangState(l);
    try {
      localStorage.setItem(LANG_KEY, l);
    } catch {
      /* ignore */
    }
  }, []);

  const value = useMemo<LangContextValue>(
    () => ({
      lang,
      setLang,
      toggle: () => setLang(lang === "en" ? "ms" : "en"),
      t: (key, vars) => format(DICT[key]?.[lang] ?? DICT[key]?.en ?? key, vars),
    }),
    [lang, setLang],
  );

  return <LangContext.Provider value={value}>{children}</LangContext.Provider>;
}

export function useLang(): LangContextValue {
  const ctx = useContext(LangContext);
  if (!ctx) {
    // Fallback so components render fine outside a provider (e.g. in isolation).
    return {
      lang: "en",
      setLang: () => {},
      toggle: () => {},
      t: (key, vars) => format(DICT[key]?.en ?? key, vars),
    };
  }
  return ctx;
}
