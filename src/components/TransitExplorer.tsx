"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import type { RouteShape, VehicleInfo } from "@/components/TransitMap";
import type { Vehicle } from "@/lib/realtime";
import { t } from "@/lib/strings";
import JourneyPlanner from "@/components/JourneyPlanner";
import VehicleStatus, {
  type SelectedVehicle,
} from "@/components/VehicleStatus";

const TransitMap = dynamic(() => import("@/components/TransitMap"), {
  ssr: false,
  loading: () => <div className="h-full w-full bg-slate-100" />,
});

const ARView = dynamic(() => import("@/components/ARView"), { ssr: false });

const UserGuide = dynamic(() => import("@/components/UserGuide"), {
  ssr: false,
});

const GUIDE_SEEN_KEY = "mytransit.guideSeen.v1";
const RECENTS_KEY = "mytransit.recents.v1";
const FAVS_KEY = "mytransit.favs.v1";
const COLLAPSE_KEY = "mytransit.collapsed.v1";

interface Feed {
  feedKey: string;
  name: string;
  operator: string;
  region: string;
  type: "rail" | "bus";
  hasRealtime: boolean;
  partialSchedule?: boolean;
}

interface RouteResult {
  feedKey: string;
  routeId: string;
  shortName: string | null;
  longName: string | null;
  feedName: string;
}
interface StopResult {
  feedKey: string;
  stopId: string;
  name: string | null;
  lat: number | null;
  lon: number | null;
  feedName: string;
}

/** A destination variant of a route (a distinct origin→terminus pattern). */
interface RouteVariant {
  tripId: string;
  origin: string | null;
  destination: string | null;
  stops: number;
}

/** A recently opened (or favourited) route/stop, persisted to localStorage. */
type SavedItem =
  | { kind: "route"; item: RouteResult }
  | { kind: "stop"; item: StopResult };

function savedKey(i: SavedItem): string {
  return i.kind === "route"
    ? `route:${i.item.feedKey}:${i.item.routeId}`
    : `stop:${i.item.feedKey}:${i.item.stopId}`;
}

interface StopDeparture {
  tripId: string;
  arrival: string | null;
  departure: string | null;
  routeId: string;
  headsign: string | null;
  route: { shortName: string | null; longName: string | null } | null;
}
interface StopInfo {
  feedKey: string;
  feedName?: string;
  stop: { stopId: string; name: string | null; lat: number | null; lon: number | null };
  now: string;
  serviceFiltered?: boolean;
  headwayBased?: boolean;
  routes?: {
    routeId: string;
    shortName: string | null;
    longName: string | null;
  }[];
  departures: StopDeparture[];
}

// How often the client re-checks for a fresh snapshot. Kept below the server
// cache TTL (25s) so a refreshed snapshot is picked up promptly (within one
// poll) and a rate-limited/stale response recovers on the next poll instead of
// lingering ~60s. This does NOT increase upstream calls — cache hits are cheap
// and upstream fetches are gated by the cache TTL + the global rate limiter.
const POLL_MS = 15_000;

/** "HH:MM:SS" (GTFS, may exceed 24h) -> "HH:MM" with a "+1" day marker. */
function fmtTime(t: string | null): string {
  if (!t) return "--:--";
  const [h, m] = t.split(":");
  let hh = parseInt(h, 10);
  const nextDay = hh >= 24;
  if (nextDay) hh -= 24;
  return `${String(hh).padStart(2, "0")}:${m}${nextDay ? " +1" : ""}`;
}

/** "HH:MM:SS" -> seconds since midnight (GTFS hours may exceed 24). */
function secOfDay(t: string | null): number | null {
  if (!t) return null;
  const [h, m, s] = t.split(":").map((x) => parseInt(x, 10));
  if (Number.isNaN(h)) return null;
  return h * 3600 + (m || 0) * 60 + (s || 0);
}

/** Small inline loading spinner shown on a search result while it opens. */
function Spinner() {
  return (
    <svg
      className="h-4 w-4 shrink-0 animate-spin text-blue-600"
      viewBox="0 0 24 24"
      fill="none"
      data-testid="result-spinner"
      aria-hidden="true"
    >
      <circle
        className="opacity-20"
        cx="12"
        cy="12"
        r="10"
        stroke="currentColor"
        strokeWidth="4"
      />
      <path
        className="opacity-90"
        fill="currentColor"
        d="M12 2a10 10 0 0 1 10 10h-4a6 6 0 0 0-6-6V2z"
      />
    </svg>
  );
}

/** Small route/branch icon hinting that a live-vehicle row previews its route. */
function RouteIcon() {
  return (
    <svg
      className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="6" cy="19" r="2.5" />
      <circle cx="18" cy="5" r="2.5" />
      <path d="M8.5 19H14a4 4 0 0 0 0-8H10a4 4 0 0 1 0-8h5.5" />
    </svg>
  );
}

/** A star toggle for favouriting a route/stop. Standalone (never nested in
 *  another button) so it stays valid HTML and clickable independently. */
function StarButton({
  active,
  onToggle,
  label,
}: {
  active: boolean;
  onToggle: () => void;
  label: string;
}) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-pressed={active}
      aria-label={active ? `Remove ${label} from favourites` : `Add ${label} to favourites`}
      title={active ? "Remove from favourites" : "Add to favourites"}
      data-testid="fav-toggle"
      className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-lg transition-colors hover:bg-amber-50 md:h-8 md:w-8 md:text-base ${
        active ? "text-amber-500" : "text-slate-300 hover:text-amber-400"
      }`}
    >
      {active ? "★" : "☆"}
    </button>
  );
}

/** One row in the Favourites / Recent lists: tap to reopen, with a star to
 *  toggle favourite. Kept generic so both lists share the same markup. */
function SavedItemRow({
  it,
  loading,
  disabled,
  favActive,
  onOpen,
  onToggleFav,
  testid,
}: {
  it: SavedItem;
  loading: boolean;
  disabled: boolean;
  favActive: boolean;
  onOpen: () => void;
  onToggleFav: () => void;
  testid: string;
}) {
  const title =
    it.kind === "route"
      ? (it.item.shortName ?? it.item.longName ?? it.item.routeId)
      : (it.item.name ?? it.item.stopId);
  return (
    <li className="flex items-center gap-1">
      <button
        onClick={onOpen}
        disabled={disabled}
        data-testid={testid}
        className={`flex min-w-0 flex-1 items-center gap-2 rounded px-2 py-2.5 text-left text-sm transition-opacity hover:bg-slate-100 md:py-1.5 ${
          disabled && !loading ? "opacity-40" : ""
        }`}
      >
        <span aria-hidden="true" className="shrink-0 text-slate-400">
          {it.kind === "route" ? "↳" : "◉"}
        </span>
        <span className="min-w-0 flex-1 truncate">
          <span className="text-slate-900">{title}</span>
          <span className="block text-[11px] text-slate-400">
            {it.item.feedName}
          </span>
        </span>
        {loading && <Spinner />}
      </button>
      <StarButton active={favActive} onToggle={onToggleFav} label={title} />
    </li>
  );
}

/** A collapsible section header (chevron + uppercase title), with an optional
 *  trailing action (e.g. the Recent "Clear" button). */
function SectionHeader({
  title,
  collapsed,
  onToggle,
  testid,
  action,
}: {
  title: string;
  collapsed: boolean;
  onToggle: () => void;
  testid: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="mb-1 flex items-center justify-between gap-2">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={!collapsed}
        data-testid={testid}
        className="-my-1 flex items-center gap-1.5 py-1 text-xs font-semibold uppercase text-slate-400 hover:text-slate-600"
      >
        <span aria-hidden="true" className="text-[9px] leading-none">
          {collapsed ? "▸" : "▾"}
        </span>
        {title}
      </button>
      {action}
    </div>
  );
}

export default function TransitExplorer() {
  const [feeds, setFeeds] = useState<Feed[]>([]);
  const [activeFeed, setActiveFeed] = useState<string>("");
  const [vehicles, setVehicles] = useState<Vehicle[]>([]);
  const [stale, setStale] = useState(false);
  // Snapshot freshness tracked skew-free: the data's age when we received it
  // (computed from server-side timestamps) plus the client time of receipt, so
  // the live "updated Xs ago" counter ticks correctly regardless of clock skew.
  const [snapshot, setSnapshot] = useState<{
    ageAtReceiptMs: number;
    receivedAt: number;
  } | null>(null);
  // The feed/server clock (epoch ms) of the latest snapshot, passed to the map
  // so it can estimate each vehicle's fix age and project it forward.
  const [serverNow, setServerNow] = useState<number | undefined>(undefined);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  const [q, setQ] = useState("");
  const [routeResults, setRouteResults] = useState<RouteResult[]>([]);
  const [stopResults, setStopResults] = useState<StopResult[]>([]);
  // "Stops near me": geolocated nearest stops (each carries a distance in m).
  const [nearby, setNearby] = useState<(StopResult & { distM: number })[]>([]);
  const [nearbyState, setNearbyState] = useState<
    "idle" | "locating" | "ready" | "error"
  >("idle");
  const [nearbyError, setNearbyError] = useState<string | null>(null);
  const [route, setRoute] = useState<RouteShape | null>(null);
  // Destination variants (short-turns) for the drawn route, and which one's
  // trip is currently shown, so the user can switch between e.g. a full run and
  // a train that terminates early.
  const [routeVariants, setRouteVariants] = useState<RouteVariant[]>([]);
  const [routeTripId, setRouteTripId] = useState<string | null>(null);
  // Which route is currently drawn (feed + routeId), so the view can be encoded
  // in the URL for shareable deep links. Mirrors `route` being non-null.
  const [routeView, setRouteView] = useState<{
    feedKey: string;
    routeId: string;
  } | null>(null);
  const [selectedStop, setSelectedStop] = useState<{
    lat: number;
    lon: number;
    name: string | null;
  } | null>(null);
  const [flyTo, setFlyTo] = useState<[number, number] | null>(null);
  const [stopInfo, setStopInfo] = useState<StopInfo | null>(null);
  const [stopFetchedAt, setStopFetchedAt] = useState<number>(0);
  const [stopEtas, setStopEtas] = useState<
    {
      routeId: string;
      label: string;
      headsign?: string | null;
      etaMin: number;
      distM: number;
      vehicleId?: string;
      shapeId?: string | null;
      /** "route" = measured along the route shape; "line" = straight-line fallback. */
      method?: "route" | "line";
    }[]
  >([]);
  const [routeMsg, setRouteMsg] = useState<string | null>(null);
  const [searching, setSearching] = useState(false);
  // Recently opened routes/stops (one-tap to reopen), persisted locally.
  const [recents, setRecents] = useState<SavedItem[]>([]);
  // Starred routes/stops, persisted locally.
  const [favs, setFavs] = useState<SavedItem[]>([]);
  // Which home sections are collapsed (persisted). Keys: "nearby"|"fav"|"recent".
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  // The open-stop panel, so we can scroll it into view when a stop is opened.
  const stopPanelRef = useRef<HTMLDivElement | null>(null);
  // Key of the search result currently being opened ("route:feed:id" or
  // "stop:feed:id"), so we can show a spinner on the clicked row.
  const [openingKey, setOpeningKey] = useState<string | null>(null);
  // Label of what's loading from a map click (vehicle route / stop), shown as
  // a pill over the map. null = nothing loading.
  const [mapLoading, setMapLoading] = useState<string | null>(null);
  // The live-vehicle row currently previewed, keyed by route+direction (the
  // same key the ETA endpoint dedupes on) so two directions of one route — or
  // several routes at a busy stop — each highlight independently.
  const [previewedEtaKey, setPreviewedEtaKey] = useState<string | null>(null);
  // The approaching vehicle highlighted on the map from a stop's live-ETA list
  // (separate from `selectedVehicle`, which also opens the conditions panel).
  const [previewedVehicleId, setPreviewedVehicleId] = useState<string | null>(
    null,
  );
  // Approximate "live flow" for the route currently drawn on the map (from the
  // route endpoint), or null when no route is shown.
  const [routeFlow, setRouteFlow] = useState<{
    level: "smooth" | "moderate" | "heavy" | "unknown";
    avgKmh: number | null;
    sample: number;
  } | null>(null);
  const [arOpen, setArOpen] = useState(false);
  // The user's live position + any geolocation error, watched while the AR view
  // is open so AR tracks the same device location the map shows, in real time.
  const [userPos, setUserPos] = useState<{ lat: number; lon: number } | null>(
    null,
  );
  const [geoError, setGeoError] = useState<string | null>(null);
  const [guideOpen, setGuideOpen] = useState(false);
  // The vehicle whose community-status panel is open (set on marker click).
  const [selectedVehicle, setSelectedVehicle] = useState<SelectedVehicle | null>(
    null,
  );
  // Transient "Copied!" feedback for the share-link button.
  const [linkCopied, setLinkCopied] = useState(false);

  // Show the onboarding guide automatically on a visitor's first visit.
  useEffect(() => {
    let seen = true;
    try {
      seen = !!localStorage.getItem(GUIDE_SEEN_KEY);
    } catch {
      /* localStorage unavailable (private mode) — treat as seen */
    }
    if (seen) return;
    // Defer so we don't setState synchronously inside the effect body.
    const id = requestAnimationFrame(() => setGuideOpen(true));
    return () => cancelAnimationFrame(id);
  }, []);

  // Track the user's live location while the AR view is open, so AR positions
  // vehicles against the same device GPS the map uses — updating as they move.
  useEffect(() => {
    if (!arOpen) return;
    if (!("geolocation" in navigator)) {
      const id = requestAnimationFrame(() => setGeoError(t("ar.noGeo")));
      return () => cancelAnimationFrame(id);
    }
    // Defer the reset so we don't setState synchronously in the effect body.
    const raf = requestAnimationFrame(() => setGeoError(null));
    const onPos = (p: GeolocationPosition) =>
      setUserPos({ lat: p.coords.latitude, lon: p.coords.longitude });
    const onErr = () => setGeoError(t("ar.denied"));
    const opts: PositionOptions = {
      enableHighAccuracy: true,
      maximumAge: 5_000,
      timeout: 15_000,
    };
    navigator.geolocation.getCurrentPosition(onPos, onErr, opts);
    const id = navigator.geolocation.watchPosition(onPos, onErr, opts);
    return () => {
      cancelAnimationFrame(raf);
      navigator.geolocation.clearWatch(id);
    };
  }, [arOpen]);

  function closeGuide() {
    setGuideOpen(false);
    try {
      localStorage.setItem(GUIDE_SEEN_KEY, "1");
    } catch {
      /* ignore */
    }
  }

  // Load recents + favourites + collapse prefs once on mount (deferred so we
  // don't setState in the effect body and to avoid an SSR/client mismatch).
  useEffect(() => {
    let raf = 0;
    try {
      const recentsRaw = localStorage.getItem(RECENTS_KEY);
      const favsRaw = localStorage.getItem(FAVS_KEY);
      const collapseRaw = localStorage.getItem(COLLAPSE_KEY);
      const recentsParsed = recentsRaw
        ? (JSON.parse(recentsRaw) as SavedItem[])
        : null;
      const favsParsed = favsRaw ? (JSON.parse(favsRaw) as SavedItem[]) : null;
      const collapseParsed = collapseRaw
        ? (JSON.parse(collapseRaw) as Record<string, boolean>)
        : null;
      const hasRecents = Array.isArray(recentsParsed) && recentsParsed.length;
      const hasFavs = Array.isArray(favsParsed) && favsParsed.length;
      const hasCollapse =
        collapseParsed && typeof collapseParsed === "object";
      if (hasRecents || hasFavs || hasCollapse) {
        raf = requestAnimationFrame(() => {
          if (hasRecents) setRecents(recentsParsed!);
          if (hasFavs) setFavs(favsParsed!);
          if (hasCollapse) setCollapsed(collapseParsed!);
        });
      }
    } catch {
      /* ignore malformed/unavailable storage */
    }
    return () => {
      if (raf) cancelAnimationFrame(raf);
    };
  }, []);

  function toggleCollapsed(key: string) {
    setCollapsed((cur) => {
      const next = { ...cur, [key]: !cur[key] };
      try {
        localStorage.setItem(COLLAPSE_KEY, JSON.stringify(next));
      } catch {
        /* ignore */
      }
      return next;
    });
  }

  // When a stop is opened (from the list or the map) bring its schedule panel
  // into view — on mobile especially it can render below the fold.
  useEffect(() => {
    if (!stopInfo) return;
    const id = requestAnimationFrame(() => {
      stopPanelRef.current?.scrollIntoView({
        behavior: "smooth",
        block: "start",
      });
    });
    return () => cancelAnimationFrame(id);
    // Re-run only when the opened stop changes, not on every poll/re-render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stopInfo?.feedKey, stopInfo?.stop.stopId]);

  function recordRecent(entry: SavedItem) {
    setRecents((cur) => {
      const next = [
        entry,
        ...cur.filter((i) => savedKey(i) !== savedKey(entry)),
      ].slice(0, 6);
      try {
        localStorage.setItem(RECENTS_KEY, JSON.stringify(next));
      } catch {
        /* ignore */
      }
      return next;
    });
  }

  function clearRecents() {
    setRecents([]);
    try {
      localStorage.removeItem(RECENTS_KEY);
    } catch {
      /* ignore */
    }
  }

  const favKeys = useMemo(() => new Set(favs.map(savedKey)), [favs]);

  function toggleFav(entry: SavedItem) {
    setFavs((cur) => {
      const k = savedKey(entry);
      const exists = cur.some((i) => savedKey(i) === k);
      const next = exists
        ? cur.filter((i) => savedKey(i) !== k)
        : [entry, ...cur];
      try {
        localStorage.setItem(FAVS_KEY, JSON.stringify(next));
      } catch {
        /* ignore */
      }
      return next;
    });
  }

  // Ask the browser for the user's location and load the nearest stops.
  function findNearby() {
    if (!("geolocation" in navigator)) {
      setNearbyState("error");
      setNearbyError(t("near.noGeo"));
      return;
    }
    setNearbyState("locating");
    setNearbyError(null);
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        const { latitude, longitude } = pos.coords;
        try {
          const feedParam = activeFeed
            ? `&feed=${encodeURIComponent(activeFeed)}`
            : "";
          const res = await fetch(
            `/api/stops/nearby?lat=${latitude}&lon=${longitude}${feedParam}`,
          );
          const data = await res.json();
          const list = (data.stops ?? []) as (StopResult & {
            distM: number;
          })[];
          setNearby(list);
          setNearbyState("ready");
          if (!list.length) {
            setNearbyError(t("near.none"));
          }
        } catch {
          setNearbyState("error");
          setNearbyError(t("near.error"));
        }
      },
      () => {
        setNearbyState("error");
        setNearbyError(t("near.denied"));
      },
      { enableHighAccuracy: true, maximumAge: 30_000, timeout: 15_000 },
    );
  }

  // Copy the current (deep-linked) URL so the open view can be shared.
  async function copyShareLink() {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setLinkCopied(true);
      setTimeout(() => setLinkCopied(false), 1800);
    } catch {
      /* clipboard blocked — the address bar still holds the shareable URL */
    }
  }

  useEffect(() => {
    fetch("/api/agencies")
      .then((r) => r.json())
      .then((d) => {
        setFeeds(d.feeds);
        const firstRt = d.feeds.find((f: Feed) => f.hasRealtime);
        if (firstRt) setActiveFeed(firstRt.feedKey);
      })
      .catch(() => {});
  }, []);

  // --- Shareable deep links -------------------------------------------------
  // The current view is mirrored to the URL (?feed=&stop= | ?feed=&route=) so
  // it can be bookmarked/shared, and restored on load. We use the History API
  // (no navigation) for syncing and read window.location directly on restore.
  const restoredRef = useRef(false);

  // Restore a shared view once the feed list is known (so we can validate the
  // feed and the open helpers have data). Runs exactly once.
  useEffect(() => {
    if (restoredRef.current || feeds.length === 0) return;
    restoredRef.current = true;
    let params: URLSearchParams;
    try {
      params = new URLSearchParams(window.location.search);
    } catch {
      return;
    }
    const feed = params.get("feed");
    if (!feed || !feeds.some((f) => f.feedKey === feed)) return;
    const stop = params.get("stop");
    const routeId = params.get("route");
    if (stop) {
      selectFeed(feed);
      void loadStopInfo(feed, stop, { fly: true });
    } else if (routeId) {
      const feedName = feeds.find((f) => f.feedKey === feed)?.name ?? feed;
      void openRoute({
        feedKey: feed,
        routeId,
        shortName: null,
        longName: null,
        feedName,
      });
    } else {
      selectFeed(feed);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [feeds]);

  // Mirror the current view to the URL. A stop takes precedence over a drawn
  // route (it's the focused panel); otherwise just the active feed.
  useEffect(() => {
    if (!restoredRef.current) return;
    const params = new URLSearchParams();
    if (stopInfo) {
      params.set("feed", stopInfo.feedKey);
      params.set("stop", stopInfo.stop.stopId);
    } else if (routeView) {
      params.set("feed", routeView.feedKey);
      params.set("route", routeView.routeId);
    } else if (activeFeed) {
      params.set("feed", activeFeed);
    }
    const qs = params.toString();
    try {
      window.history.replaceState(
        null,
        "",
        qs ? `?${qs}` : window.location.pathname,
      );
    } catch {
      /* ignore */
    }
  }, [activeFeed, stopInfo, routeView]);

  const activeFeedDef = useMemo(
    () => feeds.find((f) => f.feedKey === activeFeed),
    [feeds, activeFeed],
  );

  const loadVehicles = useCallback(async (feedKey: string) => {
    if (!feedKey) return;
    try {
      const res = await fetch(
        `/api/vehicles?feed=${encodeURIComponent(feedKey)}`,
      );
      const data = await res.json();
      setVehicles(data.vehicles ?? []);
      setStale(!!data.stale);
      if (data.fetchedAt != null) {
        // Age computed from server timestamps only (skew-free), anchored to the
        // client receipt time so the per-second tick advances it correctly.
        const serverNow = data.serverNow ?? data.fetchedAt;
        setServerNow(serverNow);
        setSnapshot({
          ageAtReceiptMs: Math.max(0, serverNow - data.fetchedAt),
          receivedAt: Date.now(),
        });
      }
    } catch {
      /* keep previous */
    }
  }, []);

  // Resolve the next stop (and likely route) for a clicked vehicle.
  const fetchVehicleNextStop = useCallback(
    async (v: Vehicle): Promise<VehicleInfo | null> => {
      if (!activeFeed) return null;
      const sp = new URLSearchParams();
      sp.set("feed", activeFeed);
      if (v.routeId) sp.set("routeId", v.routeId);
      if (v.tripId) sp.set("tripId", v.tripId);
      sp.set("lat", String(v.lat));
      sp.set("lon", String(v.lon));
      // Some feeds (e.g. KTMB) report bearing 0 when it's actually unknown;
      // skip it so it doesn't wrongly veto a direction.
      if (v.bearing != null && v.bearing !== 0) sp.set("bearing", String(v.bearing));
      if (v.speed != null) sp.set("spd", String(v.speed));
      const res = await fetch(`/api/vehicles/next-stop?${sp.toString()}`);
      if (!res.ok) return null;
      const data = await res.json();
      return { stop: data.nextStop ?? null, route: data.route ?? null };
    },
    [activeFeed],
  );

  // Community conditions for a clicked vehicle (shown in its map popup).
  const fetchVehicleStatus = useCallback(
    async (v: Vehicle): Promise<{ status: string; votes: number }[]> => {
      if (!activeFeed) return [];
      const res = await fetch(
        `/api/community?feed=${encodeURIComponent(activeFeed)}&vehicle=${encodeURIComponent(v.id)}`,
      );
      if (!res.ok) return [];
      const data = await res.json();
      return data.statuses ?? [];
    },
    [activeFeed],
  );

  // Poll vehicles for the active feed. Markers from the previous feed are
  // cleared in the selection handlers (selectFeed) before this runs.
  useEffect(() => {
    if (!activeFeed) return;
    const run = () => loadVehicles(activeFeed);
    const initial = setTimeout(run, 0);
    const interval = activeFeedDef?.hasRealtime
      ? setInterval(run, POLL_MS)
      : null;
    return () => {
      clearTimeout(initial);
      if (interval) clearInterval(interval);
    };
  }, [activeFeed, activeFeedDef, loadVehicles]);

  // Tick once per second so "updated Xs ago" stays fresh without impure render.
  useEffect(() => {
    const i = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(i);
  }, []);

  // Debounced search, scoped to the selected live feed so results match the
  // service the user is browsing (e.g. only Bus MRT Feeder stops/routes).
  useEffect(() => {
    const t = setTimeout(async () => {
      if (q.trim().length < 2) {
        setRouteResults([]);
        setStopResults([]);
        return;
      }
      setSearching(true);
      try {
        const feedParam = activeFeed
          ? `&feed=${encodeURIComponent(activeFeed)}`
          : "";
        const res = await fetch(
          `/api/search?q=${encodeURIComponent(q)}${feedParam}`,
        );
        const data = await res.json();
        setRouteResults(data.routes ?? []);
        setStopResults(data.stops ?? []);
      } finally {
        setSearching(false);
      }
    }, 300);
    return () => clearTimeout(t);
  }, [q, activeFeed]);

  // Switch the active feed and immediately clear stale markers/route overlay.
  function selectFeed(feedKey: string, clearOverlays = false) {
    if (feedKey !== activeFeed) setVehicles([]);
    setActiveFeed(feedKey);
    if (clearOverlays) {
      setRoute(null);
      setRouteView(null);
      setRouteFlow(null);
      setRouteVariants([]);
      setRouteTripId(null);
      setSelectedStop(null);
      setStopInfo(null);
      setSelectedVehicle(null);
    }
  }

  async function openRoute(r: RouteResult) {
    const key = `route:${r.feedKey}:${r.routeId}`;
    setOpeningKey(key);
    recordRecent({ kind: "route", item: r });
    selectFeed(r.feedKey);
    setSelectedStop(null);
    setStopInfo(null);
    try {
      const res = await fetch(
        `/api/routes/${encodeURIComponent(r.feedKey)}/${encodeURIComponent(r.routeId)}`,
      );
      const data = await res.json();
      setRoute({ shape: data.shape ?? [], stops: data.stops ?? [] });
      setRouteView({ feedKey: r.feedKey, routeId: r.routeId });
      setRouteFlow(data.flow ?? null);
      setRouteVariants(data.variants ?? []);
      setRouteTripId(data.selectedTripId ?? null);
    } catch {
      flashRouteMsg(t("route.loadError"));
    } finally {
      setOpeningKey((cur) => (cur === key ? null : cur));
    }
  }

  async function openStop(s: StopResult) {
    const key = `stop:${s.feedKey}:${s.stopId}`;
    setOpeningKey(key);
    recordRecent({ kind: "stop", item: s });
    selectFeed(s.feedKey);
    if (s.lat != null && s.lon != null) {
      setSelectedStop({ lat: s.lat, lon: s.lon, name: s.name });
      setFlyTo([s.lon, s.lat]);
    }
    try {
      await loadStopInfo(s.feedKey, s.stopId);
    } finally {
      setOpeningKey((cur) => (cur === key ? null : cur));
    }
  }

  // Clicking a vehicle marker draws that vehicle's route on the map.
  async function openVehicleRoute(v: Vehicle) {
    if (!activeFeed) return;
    // Show the community status panel for any clicked vehicle (even ones with
    // no static route to draw). This marker tap now owns the map highlight, so
    // clear any schedule-preview selection that would otherwise shadow it.
    setPreviewedEtaKey(null);
    setPreviewedVehicleId(null);
    setSelectedVehicle({
      feedKey: activeFeed,
      vehicleId: v.id,
      label: v.label ?? v.id,
    });
    if (!v.routeId) return;
    setSelectedStop(null);
    setStopInfo(null);
    setMapLoading(t("loading.route"));
    try {
      const res = await fetch(
        `/api/routes/${encodeURIComponent(activeFeed)}/${encodeURIComponent(v.routeId)}`,
      );
      if (!res.ok) {
        // Some realtime route_ids (e.g. certain Penang variants) don't exist in
        // the static GTFS, so there's no route to draw — tell the user.
        flashRouteMsg(t("route.notInData", { id: v.routeId }));
        return;
      }
      const data = await res.json();
      setRouteMsg(null);
      setRoute({ shape: data.shape ?? [], stops: data.stops ?? [] });
      setRouteView({ feedKey: activeFeed, routeId: v.routeId });
      setRouteFlow(data.flow ?? null);
      setRouteVariants(data.variants ?? []);
      setRouteTripId(data.selectedTripId ?? null);
    } catch {
      flashRouteMsg(t("route.loadError"));
    } finally {
      setMapLoading(null);
    }
  }

  function flashRouteMsg(msg: string) {
    setRouteMsg(msg);
    setTimeout(() => setRouteMsg((cur) => (cur === msg ? null : cur)), 4000);
  }

  // Preview a route on the map from a stop's live-vehicle list. Unlike opening
  // a route from search, this keeps the selected stop + its panel in place so
  // the user can compare arrivals while seeing where the vehicle is heading.
  // Tapping the already-previewed row again clears the preview.
  async function previewEtaRoute(
    routeId: string,
    headsign: string | null,
    shapeId?: string | null,
    vehicleId?: string | null,
  ) {
    if (!activeFeed) return;
    const key = `${routeId}|${headsign ?? ""}`;
    if (previewedEtaKey === key) {
      setPreviewedEtaKey(null);
      setPreviewedVehicleId(null);
      setRoute(null);
      setRouteView(null);
      setRouteFlow(null);
      setRouteVariants([]);
      setRouteTripId(null);
      return;
    }
    setPreviewedEtaKey(key);
    setPreviewedVehicleId(vehicleId ?? null);
    // The schedule preview now drives the map highlight, so drop any vehicle
    // selected from a marker tap (otherwise it would shadow this one).
    setSelectedVehicle(null);
    setMapLoading(t("loading.route"));
    try {
      // A shape pins the exact direction; without one we draw a representative trip.
      const url = shapeId
        ? `/api/routes/${encodeURIComponent(activeFeed)}/${encodeURIComponent(routeId)}?shape=${encodeURIComponent(shapeId)}`
        : `/api/routes/${encodeURIComponent(activeFeed)}/${encodeURIComponent(routeId)}`;
      const res = await fetch(url);
      if (!res.ok) {
        flashRouteMsg(t("route.notInData", { id: routeId }));
        return;
      }
      const data = await res.json();
      setRouteMsg(null);
      setRoute({ shape: data.shape ?? [], stops: data.stops ?? [] });
      setRouteView({ feedKey: activeFeed, routeId });
      setRouteFlow(data.flow ?? null);
      setRouteVariants(data.variants ?? []);
      setRouteTripId(data.selectedTripId ?? null);
    } catch {
      flashRouteMsg(t("route.loadError"));
    } finally {
      setMapLoading(null);
    }
  }

  // Redraw the currently-shown route for a chosen destination variant (a
  // short-turn). Keeps the route view; just swaps which trip's stops/shape draw.
  async function selectRouteVariant(tripId: string) {
    if (!routeView || tripId === routeTripId) return;
    setMapLoading(t("loading.route"));
    try {
      const res = await fetch(
        `/api/routes/${encodeURIComponent(routeView.feedKey)}/${encodeURIComponent(routeView.routeId)}?trip=${encodeURIComponent(tripId)}`,
      );
      if (!res.ok) {
        flashRouteMsg(t("route.loadError"));
        return;
      }
      const data = await res.json();
      setRoute({ shape: data.shape ?? [], stops: data.stops ?? [] });
      setRouteFlow(data.flow ?? null);
      setRouteVariants(data.variants ?? []);
      setRouteTripId(data.selectedTripId ?? null);
    } catch {
      flashRouteMsg(t("route.loadError"));
    } finally {
      setMapLoading(null);
    }
  }

  // Clicking a stop on a drawn route opens its details (keeps the route shown).
  async function openRouteStop(s: {
    stopId: string;
    name: string | null;
    lat: number;
    lon: number;
  }) {
    setSelectedStop({ lat: s.lat, lon: s.lon, name: s.name });
    if (!activeFeed) return;
    setMapLoading(t("loading.stop"));
    try {
      await loadStopInfo(activeFeed, s.stopId);
    } finally {
      setMapLoading(null);
    }
  }

  // Fetch a stop's details (incl. scheduled arrivals) and record when, so the
  // arrival countdowns can advance live. When `fly` is set (e.g. restoring from
  // a deep link, where we don't know the coords up front) the map recentres on
  // the loaded stop once its position is known.
  async function loadStopInfo(
    feedKey: string,
    stopId: string,
    opts?: { fly?: boolean },
  ) {
    setStopEtas([]); // clear any previous stop's live ETAs
    setPreviewedEtaKey(null); // reset any route preview from a prior stop
    setPreviewedVehicleId(null);
    try {
      const res = await fetch(
        `/api/stops/${encodeURIComponent(feedKey)}/${encodeURIComponent(stopId)}`,
      );
      const data = await res.json();
      setStopInfo(data);
      setStopFetchedAt(nowMs);
      if (opts?.fly && data?.stop?.lat != null && data?.stop?.lon != null) {
        setSelectedStop({
          lat: data.stop.lat,
          lon: data.stop.lon,
          name: data.stop.name ?? null,
        });
        setFlyTo([data.stop.lon, data.stop.lat]);
      }
    } catch {
      setStopInfo(null);
    }
  }

  // Approximate live ETAs (from vehicle positions) for the open stop.
  const fetchStopEta = useCallback(async (feedKey: string, stopId: string) => {
    try {
      const res = await fetch(
        `/api/stops/${encodeURIComponent(feedKey)}/${encodeURIComponent(stopId)}/eta`,
      );
      const data = await res.json();
      setStopEtas(data.etas ?? []);
    } catch {
      /* keep previous */
    }
  }, []);

  // Poll the approximate ETAs while a stop panel is open.
  useEffect(() => {
    const fk = stopInfo?.feedKey;
    const sid = stopInfo?.stop.stopId;
    if (!fk || !sid) return;
    const run = () => fetchStopEta(fk, sid);
    const initial = setTimeout(run, 0);
    const id = setInterval(run, POLL_MS);
    return () => {
      clearTimeout(initial);
      clearInterval(id);
    };
  }, [stopInfo?.feedKey, stopInfo?.stop.stopId, fetchStopEta]);

  // Upcoming scheduled arrivals for the selected stop (from "now"; falls back
  // to all if none remain today).
  const upcoming = useMemo<StopDeparture[]>(() => {
    if (!stopInfo) return [];
    const future = stopInfo.departures.filter((d) => {
      const tm = d.arrival ?? d.departure;
      return tm && tm >= stopInfo.now;
    });
    // Collapse duplicate trips that share the same route, direction and time
    // (some feeds list the same departure under several service variants).
    const seen = new Set<string>();
    const deduped = (future.length ? future : stopInfo.departures).filter((d) => {
      const key = `${d.routeId}|${d.headsign ?? ""}|${d.arrival ?? ""}|${d.departure ?? ""}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    return deduped.slice(0, 20);
  }, [stopInfo]);

  // Live "current time" in the stop's schedule (seconds since midnight, MYT),
  // advancing from the server's "now" using the per-second tick.
  const curSec = useMemo(() => {
    if (!stopInfo) return null;
    const base = secOfDay(stopInfo.now);
    if (base == null) return null;
    return base + Math.max(0, Math.floor((nowMs - stopFetchedAt) / 1000));
  }, [stopInfo, nowMs, stopFetchedAt]);

  function etaLabel(time: string | null): { text: string; due: boolean } | null {
    const a = secOfDay(time);
    if (a == null || curSec == null) return null;
    const mins = Math.round((a - curSec) / 60);
    if (mins <= 0) return { text: t("eta.due"), due: true };
    if (mins <= 90) return { text: t("eta.inMin", { n: mins }), due: false };
    return null; // far away — show the clock time only
  }

  const operators = useMemo(() => {
    const map = new Map<string, Feed[]>();
    for (const f of feeds) {
      if (!map.has(f.operator)) map.set(f.operator, []);
      map.get(f.operator)!.push(f);
    }
    return [...map.entries()];
  }, [feeds]);

  // Live age of the current vehicle snapshot (ms), advanced by the per-second
  // tick. Skew-free: based on the server-measured age plus client elapsed time.
  const dataAgeMs = snapshot
    ? snapshot.ageAtReceiptMs + (nowMs - snapshot.receivedAt)
    : null;

  return (
    <div className="flex h-screen flex-col-reverse md:flex-row">
      {/* Sidebar */}
      <aside className="flex w-full min-h-0 flex-1 flex-col gap-4 overflow-y-auto border-t border-slate-200 bg-white p-4 pb-[max(1rem,env(safe-area-inset-bottom))] md:w-96 md:flex-none md:border-t-0 md:border-r md:pb-4">
        <div>
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <h1 className="text-lg font-bold text-slate-900">
                MY Transport Live
              </h1>
              <p className="text-xs text-slate-500">
                {t("tagline")}
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              {activeFeedDef?.hasRealtime && (
                <button
                  onClick={() => setArOpen(true)}
                  aria-label={t("arView")}
                  title={t("arView")}
                  data-testid="ar-open"
                  className="flex h-10 items-center gap-1 rounded-full border border-slate-300 px-3 text-xs font-medium text-slate-600 hover:border-blue-500 hover:text-blue-600 md:h-8 md:px-2.5"
                >
                  <span aria-hidden="true">📷</span> AR
                </button>
              )}
              {(stopInfo || routeView) && (
                <button
                  onClick={copyShareLink}
                  aria-label={t("share.aria")}
                  title={t("share.aria")}
                  data-testid="share-link"
                  className="flex h-10 items-center gap-1 rounded-full border border-slate-300 px-3 text-xs font-medium text-slate-600 hover:border-blue-500 hover:text-blue-600 md:h-8 md:px-2.5"
                >
                  <span aria-hidden="true">{linkCopied ? "✓" : "🔗"}</span>
                  {linkCopied ? t("copied") : t("share")}
                </button>
              )}
              <button
                onClick={() => setGuideOpen(true)}
                aria-label={t("guide.aria")}
                title={t("guide.title")}
                data-testid="open-guide"
                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-slate-300 text-base font-semibold text-slate-600 hover:border-blue-500 hover:text-blue-600 md:h-8 md:w-8 md:text-sm"
              >
                ?
              </button>
            </div>
          </div>
        </div>

        {/* Feed selector — kept at the top so the visitor picks which network
            to view before searching. */}
        <div>
          <label className="mb-1 block text-xs font-semibold uppercase text-slate-400">
            {t("liveFeed")}
          </label>
          <select
            value={activeFeed}
            onChange={(e) => {
              selectFeed(e.target.value, true);
            }}
            className="w-full rounded-md border border-slate-300 px-2 py-2 text-base md:text-sm"
          >
            {operators.map(([op, list]) => (
              <optgroup key={op} label={op}>
                {list.map((f) => (
                  <option key={f.feedKey} value={f.feedKey}>
                    {f.name}
                    {f.hasRealtime ? "" : t("feed.scheduleOnly")}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>

          <div className="mt-2 text-xs text-slate-500">
            {activeFeedDef?.hasRealtime ? (
              <>
                {vehicles.length === 1
                  ? t("feed.vehiclesOne")
                  : t("feed.vehiclesMany", { n: vehicles.length })}
                {dataAgeMs != null && (
                  <>
                    {" "}
                    ·{" "}
                    {t("feed.updatedAgo", {
                      n: Math.max(0, Math.round(dataAgeMs / 1000)),
                    })}
                  </>
                )}
                {stale && dataAgeMs != null && dataAgeMs > 60_000 && (
                  <span className="ml-1 rounded bg-amber-100 px-1.5 py-0.5 text-amber-700">
                    {t("feed.cached")}
                  </span>
                )}
              </>
            ) : (
              <span>{t("feed.noRealtime")}</span>
            )}
          </div>
        </div>

        {/* Search */}
        <div>
          <div className="relative">
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder={t("search.placeholder")}
              // text-base (16px) on mobile prevents iOS Safari from auto-zooming
              // on focus; shrink back to text-sm on desktop. Extra right padding
              // leaves room for the clear button.
              className="w-full rounded-md border border-slate-300 px-3 py-2.5 pr-11 text-base outline-none focus:border-blue-500 md:py-2 md:pr-9 md:text-sm"
            />
            {q && (
              <button
                type="button"
                onClick={() => setQ("")}
                aria-label={t("search.clear")}
                data-testid="clear-search"
                className="absolute right-1 top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full text-slate-400 hover:bg-slate-100 hover:text-slate-700 md:h-7 md:w-7"
              >
                ✕
              </button>
            )}
          </div>
          {searching && (
            <p className="mt-1 text-xs text-slate-400">{t("searching")}</p>
          )}

          {/* Stops near me — geolocated. Only offered on the empty home view so
              it doesn't compete with active search results. */}
          {q.trim().length < 2 && !searching && (
            <div className="mt-2">
              <button
                type="button"
                onClick={findNearby}
                disabled={nearbyState === "locating"}
                data-testid="near-me"
                className="flex w-full items-center justify-center gap-2 rounded-md border border-slate-300 px-3 py-2 text-sm font-medium text-slate-700 hover:border-blue-500 hover:text-blue-600 disabled:opacity-60"
              >
                {nearbyState === "locating" ? (
                  <>
                    <Spinner /> {t("near.locating")}
                  </>
                ) : (
                  <>
                    <span aria-hidden="true">📍</span> {t("near.button")}
                  </>
                )}
              </button>

              {nearbyError && (
                <p
                  data-testid="near-me-error"
                  className="mt-1 text-[11px] leading-relaxed text-slate-400"
                >
                  {nearbyError}
                </p>
              )}

              {nearbyState === "ready" && nearby.length > 0 && (
                <div className="mt-2">
                  <SectionHeader
                    title={t("near.heading")}
                    collapsed={!!collapsed.nearby}
                    onToggle={() => toggleCollapsed("nearby")}
                    testid="nearby-header"
                  />
                  {!collapsed.nearby && (
                  <ul className="space-y-1" data-testid="nearby">
                    {nearby.map((s) => {
                      const key = `stop:${s.feedKey}:${s.stopId}`;
                      const loading = openingKey === key;
                      return (
                        <li
                          key={key}
                          className="flex items-center gap-1"
                        >
                          <button
                            onClick={() => openStop(s)}
                            disabled={!!openingKey}
                            data-testid="nearby-item"
                            className={`flex min-w-0 flex-1 items-center gap-2 rounded px-2 py-1.5 text-left text-sm transition-opacity hover:bg-slate-100 ${
                              openingKey && !loading ? "opacity-40" : ""
                            }`}
                          >
                            <span className="min-w-0 flex-1 truncate">
                              <span className="text-slate-900">
                                {s.name ?? s.stopId}
                              </span>
                              <span className="block text-[11px] text-slate-400">
                                {s.feedName}
                              </span>
                            </span>
                            <span className="shrink-0 whitespace-nowrap text-[11px] tabular-nums text-slate-500">
                              {s.distM < 1000
                                ? `${s.distM} m`
                                : `${(s.distM / 1000).toFixed(1)} km`}
                            </span>
                            {loading && <Spinner />}
                          </button>
                          <StarButton
                            active={favKeys.has(key)}
                            onToggle={() =>
                              toggleFav({ kind: "stop", item: s })
                            }
                            label={s.name ?? s.stopId}
                          />
                        </li>
                      );
                    })}
                  </ul>
                  )}
                </div>
              )}
            </div>
          )}

          {routeResults.length > 0 && (
            <div className="mt-2">
              <p className="mb-1 text-xs font-semibold uppercase text-slate-400">
                {t("routes")}
              </p>
              <ul className="space-y-1">
                {routeResults.map((r) => {
                  const key = `route:${r.feedKey}:${r.routeId}`;
                  const loading = openingKey === key;
                  return (
                    <li
                      key={`${r.feedKey}:${r.routeId}`}
                      className="flex items-center gap-1"
                    >
                      <button
                        onClick={() => openRoute(r)}
                        disabled={!!openingKey}
                        aria-busy={loading}
                        data-testid="route-result"
                        className={`flex min-w-0 flex-1 items-center gap-2 rounded px-2 py-2.5 text-left text-sm transition-opacity hover:bg-slate-100 md:py-1.5 ${
                          openingKey && !loading ? "opacity-40" : ""
                        }`}
                      >
                        <span className="min-w-0 flex-1">
                          <span className="font-medium text-slate-900">
                            {r.shortName ?? r.routeId}
                          </span>{" "}
                          <span className="text-slate-500">{r.longName}</span>
                          <span className="block text-[11px] text-slate-400">
                            {loading ? t("loading.route") : r.feedName}
                          </span>
                        </span>
                        {loading && <Spinner />}
                      </button>
                      <StarButton
                        active={favKeys.has(key)}
                        onToggle={() => toggleFav({ kind: "route", item: r })}
                        label={r.shortName ?? r.longName ?? r.routeId}
                      />
                    </li>
                  );
                })}
              </ul>
            </div>
          )}

          {stopResults.length > 0 && (
            <div className="mt-3">
              <p className="mb-1 text-xs font-semibold uppercase text-slate-400">
                {t("stops")}
              </p>
              <ul className="space-y-1">
                {stopResults.map((s) => {
                  const key = `stop:${s.feedKey}:${s.stopId}`;
                  const loading = openingKey === key;
                  return (
                    <li
                      key={`${s.feedKey}:${s.stopId}`}
                      className="flex items-center gap-1"
                    >
                      <button
                        onClick={() => openStop(s)}
                        disabled={!!openingKey}
                        aria-busy={loading}
                        data-testid="stop-result"
                        className={`flex min-w-0 flex-1 items-center gap-2 rounded px-2 py-2.5 text-left text-sm transition-opacity hover:bg-slate-100 md:py-1.5 ${
                          openingKey && !loading ? "opacity-40" : ""
                        }`}
                      >
                        <span className="min-w-0 flex-1">
                          <span className="text-slate-900">
                            {s.name ?? s.stopId}
                          </span>
                          <span className="block text-[11px] text-slate-400">
                            {loading ? t("loading.arrivals") : s.feedName}
                          </span>
                        </span>
                        {loading && <Spinner />}
                      </button>
                      <StarButton
                        active={favKeys.has(key)}
                        onToggle={() => toggleFav({ kind: "stop", item: s })}
                        label={s.name ?? s.stopId}
                      />
                    </li>
                  );
                })}
              </ul>
            </div>
          )}

          {/* Empty state: favourites + recents (one tap to reopen), or a
              friendly hint when the visitor has nothing saved yet. */}
          {q.trim().length < 2 && !searching && (
            <div className="mt-2 space-y-3">
              {favs.length > 0 && (
                <div>
                  <SectionHeader
                    title={t("favourites")}
                    collapsed={!!collapsed.fav}
                    onToggle={() => toggleCollapsed("fav")}
                    testid="favourites-header"
                  />
                  {!collapsed.fav && (
                  <ul className="space-y-1" data-testid="favourites">
                    {favs.map((it) => {
                      const k = savedKey(it);
                      return (
                        <SavedItemRow
                          key={k}
                          it={it}
                          loading={openingKey === k}
                          disabled={!!openingKey}
                          favActive={true}
                          onOpen={() =>
                            it.kind === "route"
                              ? openRoute(it.item)
                              : openStop(it.item)
                          }
                          onToggleFav={() => toggleFav(it)}
                          testid="favourite-item"
                        />
                      );
                    })}
                  </ul>
                  )}
                </div>
              )}

              {recents.length > 0 ? (
                <div>
                  <SectionHeader
                    title={t("recent")}
                    collapsed={!!collapsed.recent}
                    onToggle={() => toggleCollapsed("recent")}
                    testid="recent-header"
                    action={
                      <button
                        onClick={clearRecents}
                        data-testid="clear-recents"
                        className="-m-1 p-1 text-[11px] text-slate-400 hover:text-slate-700"
                      >
                        {t("clear")}
                      </button>
                    }
                  />
                  {!collapsed.recent && (
                  <ul className="space-y-1" data-testid="recents">
                    {recents.map((it) => {
                      const k = savedKey(it);
                      return (
                        <SavedItemRow
                          key={k}
                          it={it}
                          loading={openingKey === k}
                          disabled={!!openingKey}
                          favActive={favKeys.has(k)}
                          onOpen={() =>
                            it.kind === "route"
                              ? openRoute(it.item)
                              : openStop(it.item)
                          }
                          onToggleFav={() => toggleFav(it)}
                          testid="recent-item"
                        />
                      );
                    })}
                  </ul>
                  )}
                </div>
              ) : (
                favs.length === 0 && (
                  <p className="text-xs leading-relaxed text-slate-400">
                    {t("empty.hint")}
                  </p>
                )
              )}
            </div>
          )}
        </div>

        {/* Journey planner: direct (one-seat) trips between two stops. */}
        <JourneyPlanner
          onShowRoute={(feedKey, routeId, shortName, longName) =>
            openRoute({ feedKey, routeId, shortName, longName, feedName: "" })
          }
        />

        {/* Community conditions for a clicked vehicle. */}
        {selectedVehicle && (
          <VehicleStatus
            key={`${selectedVehicle.feedKey}:${selectedVehicle.vehicleId}`}
            vehicle={selectedVehicle}
            onClose={() => setSelectedVehicle(null)}
          />
        )}

        {/* Selected stop: scheduled departures */}
        {stopInfo && (
          <div
            ref={stopPanelRef}
            className="scroll-mt-2 rounded-md border border-slate-200 p-3"
          >
            <div className="flex items-start justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold text-slate-900">
                  {stopInfo.stop.name ?? stopInfo.stop.stopId}
                </h2>
                <p className="text-[11px] text-slate-400">
                  {stopInfo.feedName} · {t("stop.nextArrivals")}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <StarButton
                  active={favKeys.has(
                    `stop:${stopInfo.feedKey}:${stopInfo.stop.stopId}`,
                  )}
                  onToggle={() =>
                    toggleFav({
                      kind: "stop",
                      item: {
                        feedKey: stopInfo.feedKey,
                        stopId: stopInfo.stop.stopId,
                        name: stopInfo.stop.name,
                        lat: stopInfo.stop.lat,
                        lon: stopInfo.stop.lon,
                        feedName: stopInfo.feedName ?? stopInfo.feedKey,
                      },
                    })
                  }
                  label={stopInfo.stop.name ?? stopInfo.stop.stopId}
                />
                <button
                  onClick={() => {
                    setStopInfo(null);
                    setSelectedStop(null);
                  }}
                  aria-label={t("stop.clear")}
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-sm text-slate-400 hover:bg-slate-100 hover:text-slate-700 md:h-8 md:w-8"
                >
                  ✕
                </button>
              </div>
            </div>

            {stopInfo.stop.lat != null && stopInfo.stop.lon != null && (
              <p className="mt-1 text-[11px] text-slate-500">
                <span className="tabular-nums">
                  {stopInfo.stop.lat.toFixed(5)}, {stopInfo.stop.lon.toFixed(5)}
                </span>{" "}
                ·{" "}
                <a
                  href={`https://www.google.com/maps/search/?api=1&query=${stopInfo.stop.lat},${stopInfo.stop.lon}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-blue-600 hover:underline"
                >
                  {t("stop.openMaps")}
                </a>
              </p>
            )}

            {/* Routes serving this stop — tap a chip to draw it on the map
                (keeps the stop open, like the live-ETA preview). */}
            {stopInfo.routes && stopInfo.routes.length > 0 && (
              <div className="mt-2">
                <p className="mb-1 text-[11px] font-semibold uppercase text-slate-400">
                  {t("stop.routesHere")}
                </p>
                <div className="flex flex-wrap gap-1.5" data-testid="stop-routes">
                  {stopInfo.routes.map((r) => {
                    const active = previewedEtaKey === `${r.routeId}|`;
                    return (
                      <button
                        key={r.routeId}
                        type="button"
                        onClick={() => previewEtaRoute(r.routeId, null)}
                        data-testid="stop-route"
                        aria-pressed={active}
                        title={r.longName ?? r.shortName ?? r.routeId}
                        className={`max-w-[12rem] truncate rounded-full border px-3 py-1.5 text-xs font-medium transition-colors ${
                          active
                            ? "border-emerald-500 bg-emerald-100 text-emerald-800"
                            : "border-slate-300 text-slate-700 hover:border-blue-500 hover:text-blue-600"
                        }`}
                      >
                        {r.shortName ?? r.longName ?? r.routeId}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {stopEtas.length > 0 && (
              <div className="mt-2 rounded bg-emerald-50 p-2">
                <p className="mb-1 text-[11px] font-semibold uppercase text-emerald-700">
                  {t("eta.heading")}
                </p>
                <ul className="space-y-1">
                  {stopEtas.map((e) => {
                    const active =
                      previewedEtaKey === `${e.routeId}|${e.headsign ?? ""}`;
                    return (
                      <li
                        key={`${e.routeId}:${e.headsign ?? ""}:${e.vehicleId ?? e.label}`}
                        data-testid="eta-row"
                      >
                        <button
                          onClick={() => previewEtaRoute(e.routeId, e.headsign ?? null, e.shapeId ?? null, e.vehicleId ?? null)}
                          data-testid="eta-preview"
                          aria-label={`Preview route ${e.label}${e.headsign ? ` toward ${e.headsign}` : ""} on the map`}
                          aria-pressed={active}
                          className={`flex w-full items-start justify-between gap-2 rounded px-1.5 py-2 text-left text-sm hover:bg-emerald-100 md:py-1 ${
                            active ? "bg-emerald-100 ring-1 ring-emerald-400" : ""
                          }`}
                        >
                          <span className="flex min-w-0 items-start gap-1.5">
                            <RouteIcon />
                            <span className="min-w-0 break-words">
                              <span className="font-medium text-slate-900">
                                {e.label}
                              </span>
                              {e.headsign && (
                                <span className="text-slate-500">
                                  {" "}
                                  → {e.headsign}
                                </span>
                              )}
                              <span className="block text-[10px] text-emerald-700/80">
                                {active ? t("eta.showing") : t("eta.view")}
                              </span>
                            </span>
                          </span>
                          <span className="shrink-0 whitespace-nowrap text-right">
                            <span className="mr-1.5 rounded bg-emerald-600 px-1.5 py-0.5 text-xs font-medium text-white">
                              ~{e.etaMin} min
                            </span>
                            <span className="text-[11px] text-slate-500">
                              {e.distM < 1000
                                ? `${e.distM} m`
                                : `${(e.distM / 1000).toFixed(1)} km`}
                              {e.method === "line" ? ` ${t("eta.direct")}` : ""}
                            </span>
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
                <p className="mt-1 text-[10px] text-emerald-700/70">
                  {stopEtas.some((e) => e.method === "line")
                    ? t("eta.note.mixed")
                    : t("eta.note.route")}
                </p>
              </div>
            )}

            {upcoming.length === 0 ? (
              <p className="mt-2 text-xs text-slate-400">
                {t("stop.noArrivals")}
              </p>
            ) : (
              <>
                {/* Prominent "next" hero: the soonest upcoming departure. */}
                {(() => {
                  const d = upcoming[0];
                  const tm = d.arrival ?? d.departure;
                  const eta = etaLabel(tm);
                  return (
                    <div
                      data-testid="next-arrival"
                      className="mt-2 flex items-center justify-between gap-3 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2"
                    >
                      <div className="min-w-0">
                        <p className="text-[10px] font-semibold uppercase tracking-wide text-blue-700">
                          {t("stop.next")}
                        </p>
                        <p className="truncate text-sm font-medium text-slate-900">
                          {d.route?.shortName ?? d.route?.longName ?? d.routeId}
                          {d.headsign && (
                            <span className="font-normal text-slate-500">
                              {" "}
                              · {d.headsign}
                            </span>
                          )}
                        </p>
                      </div>
                      <div className="shrink-0 text-right">
                        <p
                          className={`text-lg font-bold leading-none ${
                            eta?.due ? "text-red-600" : "text-blue-700"
                          }`}
                        >
                          {eta ? eta.text : fmtTime(tm)}
                        </p>
                        <p className="mt-0.5 text-[11px] text-slate-500">
                          {fmtTime(tm)}
                        </p>
                      </div>
                    </div>
                  );
                })()}
                <ul className="mt-2 max-h-64 space-y-1 overflow-y-auto">
                  {upcoming.map((d) => {
                    const tm = d.arrival ?? d.departure;
                    const eta = etaLabel(tm);
                    return (
                      <li
                        key={`${d.tripId}:${tm}`}
                        data-testid="departure-row"
                        className="flex items-center justify-between gap-2 text-sm"
                      >
                        <span className="min-w-0 truncate">
                          <span className="font-medium text-slate-900">
                            {d.route?.shortName ?? d.route?.longName ?? d.routeId}
                          </span>
                          {d.headsign && (
                            <span className="text-slate-500"> {d.headsign}</span>
                          )}
                        </span>
                        <span className="shrink-0 whitespace-nowrap text-right">
                          {eta && (
                            <span
                              className={`mr-1.5 rounded px-1.5 py-0.5 text-xs font-medium ${
                                eta.due
                                  ? "bg-red-100 text-red-700"
                                  : "bg-green-100 text-green-700"
                              }`}
                            >
                              {eta.text}
                          </span>
                        )}
                        <span className="tabular-nums text-slate-500">
                          {fmtTime(tm)}
                        </span>
                      </span>
                    </li>
                  );
                })}
                </ul>
              </>
            )}
            <p className="mt-2 text-[10px] text-slate-400">
              {stopInfo.headwayBased
                ? t("stop.arrivalsNote.headway")
                : stopInfo.serviceFiltered
                  ? t("stop.arrivalsNote.filtered")
                  : t("stop.arrivalsNote.unfiltered")}
            </p>
            {feeds.find((f) => f.feedKey === stopInfo.feedKey)
              ?.partialSchedule && (
              <p
                data-testid="partial-schedule-note"
                className="mt-1 rounded bg-amber-50 px-2 py-1 text-[10px] text-amber-700"
              >
                {t("stop.partialSchedule")}
              </p>
            )}
          </div>
        )}

        <p className="mt-auto text-[11px] leading-relaxed text-slate-400">
          {t("attribution")}
        </p>
      </aside>

      {/* Map */}
      <main className="relative h-[50vh] w-full md:h-auto md:flex-1">
        <TransitMap
          vehicles={vehicles}
          route={route}
          selectedStop={selectedStop}
          onVehicleClick={openVehicleRoute}
          selectedVehicleId={selectedVehicle?.vehicleId ?? previewedVehicleId}
          onVehicleNextStop={fetchVehicleNextStop}
          onVehicleStatus={fetchVehicleStatus}
          onRouteStopClick={openRouteStop}
          flyTo={flyTo}
          vehicleType={activeFeedDef?.type ?? "bus"}
          serverNow={serverNow}
        />
        {/* Floating help button — always visible over the map. On mobile the
            sidebar (and its "?" button) sits below the fold, so this keeps the
            guide reachable. Hidden on desktop where the header "?" is visible. */}
        <button
          onClick={() => setGuideOpen(true)}
          aria-label={t("guide.aria")}
          title={t("guide.title")}
          data-testid="open-guide-map"
          className="absolute left-3 top-[max(0.75rem,env(safe-area-inset-top))] z-10 flex h-11 w-11 items-center justify-center rounded-full bg-white text-base font-bold text-blue-600 shadow-md ring-1 ring-black/10 hover:bg-blue-50 md:hidden"
        >
          ?
        </button>
        {mapLoading && (
          <div
            data-testid="map-loading"
            aria-live="polite"
            className="pointer-events-none absolute left-1/2 top-4 z-20 flex -translate-x-1/2 items-center gap-2 rounded-full bg-white/95 px-3 py-1.5 text-xs font-medium text-slate-700 shadow-lg ring-1 ring-black/10"
          >
            <Spinner />
            {mapLoading}
          </div>
        )}
        {routeMsg && (
          <div
            data-testid="route-msg"
            className="pointer-events-none absolute left-1/2 top-4 z-10 -translate-x-1/2 rounded-md bg-slate-900/85 px-3 py-1.5 text-xs text-white shadow-lg"
          >
            {routeMsg}
          </div>
        )}
        {/* Destination variants (short-turns): tap to draw a train that runs the
            full line vs one that terminates early. */}
        {route && routeVariants.length > 1 && (
          <div
            data-testid="route-variants"
            aria-label={t("variants.label")}
            className="absolute left-1/2 top-3 z-10 flex max-w-[92%] -translate-x-1/2 items-center gap-1.5 overflow-x-auto rounded-full bg-white/95 px-2 py-1.5 shadow-lg ring-1 ring-black/10"
          >
            <span className="shrink-0 pl-1 text-[11px] font-semibold uppercase tracking-wide text-slate-400">
              {t("variants.to")}
            </span>
            {routeVariants.map((v) => {
              const active = v.tripId === routeTripId;
              return (
                <button
                  key={v.tripId}
                  type="button"
                  onClick={() => selectRouteVariant(v.tripId)}
                  data-testid="route-variant"
                  aria-pressed={active}
                  title={`${v.origin ?? "?"} → ${v.destination ?? "?"} · ${v.stops} stops`}
                  className={`shrink-0 whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-medium transition-colors ${
                    active
                      ? "bg-blue-600 text-white"
                      : "bg-slate-100 text-slate-700 hover:bg-slate-200"
                  }`}
                >
                  {v.destination ?? "?"}
                </button>
              );
            })}
          </div>
        )}
        {route &&
          routeFlow &&
          !mapLoading &&
          (routeFlow.level !== "unknown" || routeFlow.sample > 0) && (
            <div
              data-testid="route-flow"
              title={t("flow.title")}
              className="absolute bottom-4 left-1/2 z-20 flex -translate-x-1/2 items-center gap-2 rounded-full bg-white/95 px-3 py-1.5 text-xs font-medium text-slate-700 shadow-lg ring-1 ring-black/10"
            >
              <span
                className={`h-2 w-2 rounded-full ${
                  routeFlow.level === "smooth"
                    ? "bg-emerald-500"
                    : routeFlow.level === "moderate"
                      ? "bg-amber-500"
                      : routeFlow.level === "heavy"
                        ? "bg-red-500"
                        : "bg-slate-400"
                }`}
              />
              <span>
                {t("flow.label")}{" "}
                {routeFlow.level === "smooth"
                  ? t("flow.smooth")
                  : routeFlow.level === "moderate"
                    ? t("flow.moderate")
                    : routeFlow.level === "heavy"
                      ? t("flow.heavy")
                      : "—"}
                {routeFlow.avgKmh != null && (
                  <span className="text-slate-400">
                    {" "}
                    · ~{routeFlow.avgKmh} km/h
                  </span>
                )}
              </span>
            </div>
          )}
      </main>

      {arOpen && (
        <ARView
          vehicles={vehicles}
          vehicleType={activeFeedDef?.type ?? "bus"}
          feedKey={activeFeed ?? ""}
          pos={userPos}
          geoError={geoError}
          onVehicleNextStop={fetchVehicleNextStop}
          onClose={() => setArOpen(false)}
        />
      )}

      {guideOpen && <UserGuide open onClose={closeGuide} />}
    </div>
  );
}
