"use client";

import { useCallback, useEffect, useRef } from "react";
import maplibregl, { Map as MlMap, Marker } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import type { Vehicle } from "@/lib/realtime";
import { STATUS_BY_ID } from "@/lib/communityStatus";

export interface RouteShape {
  shape: { lat: number; lon: number }[];
  stops: { stopId: string; name: string | null; lat: number | null; lon: number | null }[];
}

/** Next stop ahead of a vehicle, resolved lazily when its marker is clicked. */
export interface VehicleNextStop {
  stopId: string;
  name: string | null;
  lat: number | null;
  lon: number | null;
  distM: number;
  etaMin: number;
}

/** Resolved info for a clicked vehicle: its next stop and (possibly inferred) route. */
export interface VehicleInfo {
  stop: VehicleNextStop | null;
  route: { label: string; kind: string | null; inferred: boolean } | null;
}

interface Props {
  vehicles: Vehicle[];
  route?: RouteShape | null;
  /** A single stop to pin on the map (e.g. from a search selection). */
  selectedStop?: { lat: number; lon: number; name: string | null } | null;
  /** Called when a vehicle marker is clicked (e.g. to show its route). */
  onVehicleClick?: (vehicle: Vehicle) => void;
  /** Id of the currently selected vehicle, highlighted among its neighbours. */
  selectedVehicleId?: string | null;
  /** Resolves the next stop for a clicked vehicle (shown in its popup). */
  onVehicleNextStop?: (vehicle: Vehicle) => Promise<VehicleInfo | null>;
  /** Resolves community-reported conditions for a clicked vehicle (popup). */
  onVehicleStatus?: (
    vehicle: Vehicle,
  ) => Promise<{ status: string; votes: number }[]>;
  /** Called when one of the drawn route stops is clicked. */
  onRouteStopClick?: (stop: {
    stopId: string;
    name: string | null;
    lat: number;
    lon: number;
  }) => void;
  /** [lon, lat] to fly to when it changes. */
  flyTo?: [number, number] | null;
  vehicleType?: "rail" | "bus";
  /** Server clock (epoch ms) when the current vehicle snapshot was produced,
   *  used to estimate each vehicle's fix age for forward projection. */
  serverNow?: number;
}

function escapeHtml(s: string): string {
  return s.replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ] as string,
  );
}

/** Build the vehicle popup markup, optionally with a next-stop line/state and
 *  community-reported conditions. */
function vehiclePopupHtml(
  v: Vehicle,
  vehicleType: "rail" | "bus",
  next?:
    | { state: "loading" }
    | { state: "error" }
    | { state: "done"; info: VehicleInfo | null },
  community?: { status: string; votes: number }[],
): string {
  const head = `<strong>${escapeHtml(v.label ?? v.id)}</strong>${
    v.routeId ? ` · route ${escapeHtml(v.routeId)}` : ""
  }`;
  const lines: string[] = [];

  const info = next?.state === "done" ? next.info : null;

  // Train type: prefer the route's service class (e.g. Komuter/ETS) once known,
  // else fall back to the unit-code prefix (EMU39 -> EMU).
  const prefix =
    vehicleType === "rail" ? (v.label ?? "").match(/^[A-Za-z]+/)?.[0] : null;
  const typeLabel = info?.route?.kind ?? prefix ?? null;
  if (typeLabel) {
    lines.push(
      `<span style="color:#64748b">Type:</span> ${escapeHtml(typeLabel)}`,
    );
  }

  // Speed (the feeds report km/h).
  if (v.speed != null) {
    lines.push(
      `<span style="color:#64748b">Speed:</span> ${
        v.speed > 0 ? `${Math.round(v.speed)} km/h` : "stopped"
      }`,
    );
  }

  if (next?.state === "loading") {
    lines.push(`<span style="color:#64748b">Finding route…</span>`);
  } else if (next?.state === "error") {
    lines.push(`<span style="color:#64748b">Route/next stop unavailable</span>`);
  } else if (next?.state === "done") {
    // Inferred route (shown when the feed gave no route_id of its own, e.g. KTMB).
    if (info?.route && !v.routeId) {
      lines.push(
        `<span style="color:#64748b">Route:</span> ${escapeHtml(info.route.label)}` +
          (info.route.inferred
            ? ` <span style="color:#94a3b8">(likely)</span>`
            : ""),
      );
    }
    if (info?.stop) {
      const eta =
        info.stop.etaMin != null
          ? ` <span style="color:#64748b">· ~${info.stop.etaMin} min</span>`
          : "";
      lines.push(
        `<span style="color:#64748b">Next stop:</span> ` +
          `<strong>${escapeHtml(info.stop.name ?? info.stop.stopId)}</strong>${eta}`,
      );
    } else {
      lines.push(`<span style="color:#64748b">Next stop unavailable</span>`);
    }
  }

  // Community-reported conditions (top few by votes), shown only if any exist.
  if (community && community.length) {
    const chips = community
      .slice(0, 3)
      .map((c) => {
        const def = STATUS_BY_ID[c.status];
        if (!def) return null;
        return `${def.icon} ${escapeHtml(def.label)} <span style="color:#94a3b8">(${c.votes})</span>`;
      })
      .filter(Boolean)
      .join(" · ");
    if (chips) {
      lines.push(`<span style="color:#64748b">Conditions:</span> ${chips}`);
    }
  }

  return `<div style="font-size:13px;line-height:1.4">${head}${lines
    .map((l) => `<br/>${l}`)
    .join("")}</div>`;
}

// Free, no-API-key vector style.
const STYLE_URL = "https://tiles.openfreemap.org/styles/liberty";
const MALAYSIA_CENTER: [number, number] = [101.95, 4.2];

// The data.gov.my feeds serve positions that are already ~40-120s old (and they
// only refresh ~every 30s), so a raw fix can be ~1 km behind a fast vehicle. We
// can't poll fresher (4 req/min upstream cap), so instead we DEAD-RECKON: project
// each vehicle forward from its last fix by (speed × age) along its heading to
// estimate where it is *now*, and glide toward that. Bounded so a bad fix can't
// fling a marker far. Vehicles with no heading (e.g. KTMB, bearing 0) or that are
// stopped aren't projected — we show their raw fix.
const VEH_ANIM_MIN_MS = 800; // floor, for tiny nudges
const VEH_ANIM_MAX_MS = 16_000; // cap; ~one poll, so glides stay continuous
const VEH_ANIM_DEFAULT_MS = 8_000; // first move for a vehicle (gap unknown)
const VEH_ANIM_MAX_M = 3_000; // beyond this we snap (GPS glitch / feed reset)
const PROJ_MIN_SPEED_KMH = 5; // don't project near-stationary vehicles
const PROJ_MAX_AGE_S = 60; // cap how far ahead in time we trust a fix
const PROJ_MAX_M = 1_000; // and a hard distance cap on the projection
const PROJ_UNDERSHOOT = 0.8; // project only ~80% so we trail, never overshoot
const BACKTRACK_RESET_M = 400; // ignore backward steps smaller than this (jitter)

/** Rough great-circle distance in metres (good enough for the jump threshold). */
function metersBetween(
  lng1: number,
  lat1: number,
  lng2: number,
  lat2: number,
): number {
  const R = 6_371_000;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lng2 - lng1) * Math.PI) / 180;
  const la1 = (lat1 * Math.PI) / 180;
  const la2 = (lat2 * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(la1) * Math.cos(la2) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

type LngLat = { lng: number; lat: number };

/**
 * Estimate a vehicle's CURRENT position. When a route is drawn and the vehicle
 * is near it, we snap the dot ONTO the route line and (if it's moving with a
 * heading) advance it forward by speed × age to dead-reckon where it is now —
 * staying on the line. We deliberately UNDER-project (factor < 1) so the dot
 * trails slightly and corrects forwards, not backwards. With no route to follow
 * we just show the raw GPS fix (on the road) rather than guessing off-road.
 */
function projectForward(
  v: Vehicle,
  estEpochMs: number,
  route: RoutePath | null,
): { lng: number; lat: number; along: number | null; heading: number | null } {
  const spd = v.speed; // km/h (data.gov.my feeds report km/h)
  const brg = v.bearing;
  const hasHeading = brg != null && brg !== 0;
  const moving =
    spd != null && spd >= PROJ_MIN_SPEED_KMH && hasHeading && v.timestamp != null;

  // If the vehicle is near the drawn route, render it ON the route line — even
  // when we can't project it forward (stopped, or no heading like KTMB). This
  // keeps the dot on the route instead of snapping to a noisy raw GPS point.
  if (route && route.pts.length >= 2) {
    const snap = snapToPath(route, v.lon, v.lat);
    if (snap.perp <= VEH_ON_ROUTE_PERP_M) {
      const routeHdg = routeHeadingAt(route, snap.along);
      const fwd = !hasHeading || headingDelta(brg!, routeHdg) <= 90;
      let dist = 0;
      if (moving) {
        const ageSec = Math.min(
          Math.max(estEpochMs / 1000 - v.timestamp!, 0),
          PROJ_MAX_AGE_S,
        );
        dist = Math.min((spd! / 3.6) * ageSec * PROJ_UNDERSHOOT, PROJ_MAX_M);
      }
      const along = snap.along + (fwd ? dist : -dist);
      const p = routePosAt(route, along);
      // Arrow follows the route's travel direction (only when we know heading).
      const heading = hasHeading
        ? ((fwd ? routeHdg : routeHdg + 180) % 360 + 360) % 360
        : null;
      return { lng: p.lng, lat: p.lat, along, heading };
    }
  }

  // No route geometry to follow → show the raw GPS fix (which is on the road),
  // rather than projecting it off-road in a straight line. We only dead-reckon
  // when we can keep the dot on the drawn route.
  return {
    lng: v.lon,
    lat: v.lat,
    along: null,
    heading: hasHeading ? brg! : null,
  };
}

/** A drawn route's polyline plus cumulative metre distances, cached for tweening. */
interface RoutePath {
  pts: LngLat[];
  cum: number[];
}

const VEH_ON_ROUTE_PERP_M = 110; // within this of the line → treat as on-route
                                 // (forgiving of GPS noise + shape/road offset)

/** Snap a point to a polyline; perpendicular distance + distance ALONG it. */
function snapToPath(path: RoutePath, lng: number, lat: number) {
  const { pts, cum } = path;
  let best = { perp: Infinity, along: 0 };
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    const mLat = 111_320;
    const mLon = 111_320 * Math.cos((a.lat * Math.PI) / 180);
    const bx = (b.lng - a.lng) * mLon;
    const by = (b.lat - a.lat) * mLat;
    const px = (lng - a.lng) * mLon;
    const py = (lat - a.lat) * mLat;
    const len2 = bx * bx + by * by;
    let t = len2 > 0 ? (px * bx + py * by) / len2 : 0;
    t = Math.max(0, Math.min(1, t));
    const perp = Math.hypot(px - t * bx, py - t * by);
    if (perp < best.perp) best = { perp, along: cum[i] + t * Math.sqrt(len2) };
  }
  return best;
}

/** [lng,lat] at a distance ALONG the route polyline. */
function routePosAt(route: RoutePath, along: number): LngLat {
  const { pts, cum } = route;
  const total = cum[cum.length - 1];
  const d = Math.max(0, Math.min(total, along));
  let i = 0;
  while (i < cum.length - 1 && cum[i + 1] < d) i++;
  const segLen = cum[i + 1] - cum[i];
  const f = segLen > 0 ? (d - cum[i]) / segLen : 0;
  return {
    lng: pts[i].lng + (pts[i + 1].lng - pts[i].lng) * f,
    lat: pts[i].lat + (pts[i + 1].lat - pts[i].lat) * f,
  };
}

/** Compass heading (deg, 0=N, 90=E) of the route segment at `along`. */
function routeHeadingAt(route: RoutePath, along: number): number {
  const { pts, cum } = route;
  let i = 0;
  while (i < cum.length - 1 && cum[i + 1] < along) i++;
  const a = pts[i];
  const b = pts[Math.min(i + 1, pts.length - 1)];
  const mLat = 111_320;
  const mLon = 111_320 * Math.cos((a.lat * Math.PI) / 180);
  const dx = (b.lng - a.lng) * mLon;
  const dy = (b.lat - a.lat) * mLat;
  return (Math.atan2(dx, dy) * 180) / Math.PI;
}

/** Smallest absolute angle (deg) between two compass headings. */
function headingDelta(a: number, b: number): number {
  return Math.abs((((a - b) % 360) + 540) % 360 - 180);
}

/**
 * Build the list of waypoints to glide through. If both endpoints lie on the
 * drawn route, the path hugs the route's shape vertices between them (in either
 * travel direction); otherwise it's a straight segment.
 */
function buildTweenPath(
  route: RoutePath | null,
  fromLng: number,
  fromLat: number,
  toLng: number,
  toLat: number,
): [number, number][] {
  const straight: [number, number][] = [
    [fromLng, fromLat],
    [toLng, toLat],
  ];
  if (!route || route.pts.length < 2) return straight;
  const f = snapToPath(route, fromLng, fromLat);
  const t = snapToPath(route, toLng, toLat);
  if (f.perp > VEH_ON_ROUTE_PERP_M || t.perp > VEH_ON_ROUTE_PERP_M)
    return straight;
  const lo = Math.min(f.along, t.along);
  const hi = Math.max(f.along, t.along);
  if (hi - lo < 1 || hi - lo > 6000) return straight; // negligible or implausibly far
  // Shape vertices strictly between the two snapped points, ordered along the
  // direction of travel (reversed when the vehicle runs against the shape).
  const mid: [number, number][] = [];
  for (let i = 0; i < route.pts.length; i++) {
    if (route.cum[i] > lo && route.cum[i] < hi) {
      mid.push([route.pts[i].lng, route.pts[i].lat]);
    }
  }
  if (t.along < f.along) mid.reverse();
  return [[fromLng, fromLat], ...mid, [toLng, toLat]];
}

/** Cumulative metre distance to each point of a path. */
function pathCum(path: [number, number][]): number[] {
  const cum = [0];
  for (let i = 1; i < path.length; i++) {
    cum[i] =
      cum[i - 1] +
      metersBetween(path[i - 1][0], path[i - 1][1], path[i][0], path[i][1]);
  }
  return cum;
}

/** Position [lng,lat] at distance `d` along a path with cumulative lengths. */
function posAlong(
  path: [number, number][],
  cum: number[],
  d: number,
): [number, number] {
  const total = cum[cum.length - 1];
  if (total <= 0) return path[0];
  const dd = Math.max(0, Math.min(total, d));
  let i = 0;
  while (i < cum.length - 1 && cum[i + 1] < dd) i++;
  const segLen = cum[i + 1] - cum[i];
  const f = segLen > 0 ? (dd - cum[i]) / segLen : 0;
  return [
    path[i][0] + (path[i + 1][0] - path[i][0]) * f,
    path[i][1] + (path[i + 1][1] - path[i][1]) * f,
  ];
}

/** A small white triangle (pointing "right") used as the direction arrow placed
 *  along the drawn route line. MapLibre aligns a line-placed icon's +x axis
 *  with the direction of travel, so the arrow must point right (not up).
 *  Returns RGBA pixels for map.addImage. */
function makeArrowImage(size = 18): {
  width: number;
  height: number;
  data: Uint8ClampedArray;
} {
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  const m = 3;
  ctx.beginPath();
  ctx.moveTo(size - m, size / 2); // tip (right = direction of travel)
  ctx.lineTo(m, m);
  ctx.lineTo(m, size - m);
  ctx.closePath();
  ctx.fillStyle = "#ffffff";
  ctx.strokeStyle = "rgba(30,58,138,0.95)"; // blue-900 outline for contrast
  ctx.lineWidth = 1.5;
  ctx.fill();
  ctx.stroke();
  const img = ctx.getImageData(0, 0, size, size);
  return { width: size, height: size, data: img.data };
}

// White glyphs (Material Symbols paths) shown inside the coloured marker.
const BUS_SVG =
  '<svg viewBox="0 0 24 24" fill="#fff" aria-hidden="true"><path d="M4 16c0 .88.39 1.67 1 2.22V20c0 .55.45 1 1 1h1c.55 0 1-.45 1-1v-1h8v1c0 .55.45 1 1 1h1c.55 0 1-.45 1-1v-1.78c.61-.55 1-1.34 1-2.22V6c0-3.5-3.58-4-8-4s-8 .5-8 4v10zm3.5 1c-.83 0-1.5-.67-1.5-1.5S6.67 14 7.5 14s1.5.67 1.5 1.5S8.33 17 7.5 17zm9 0c-.83 0-1.5-.67-1.5-1.5s.67-1.5 1.5-1.5 1.5.67 1.5 1.5-.67 1.5-1.5 1.5zM18 11H6V6h12v5z"/></svg>';
const RAIL_SVG =
  '<svg viewBox="0 0 24 24" fill="#fff" aria-hidden="true"><path d="M12 2c-4 0-8 .5-8 4v9.5C4 17.43 5.57 19 7.5 19L6 20.5v.5h12v-.5L16.5 19c1.93 0 3.5-1.57 3.5-3.5V6c0-3.5-4-4-8-4zM6.5 15c-.83 0-1.5-.67-1.5-1.5S5.67 12 6.5 12s1.5.67 1.5 1.5S7.33 15 6.5 15zM11 10H6V7h5v3zm2 0V7h5v3h-5zm4.5 5c-.83 0-1.5-.67-1.5-1.5s.67-1.5 1.5-1.5 1.5.67 1.5 1.5-.67 1.5-1.5 1.5z"/></svg>';

const GLYPH: Record<NonNullable<Props["vehicleType"]>, string> = {
  bus: BUS_SVG,
  rail: RAIL_SVG,
};

// Location pin for a selected stop (anchored at its tip).
const STOP_PIN_SVG =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2C8.13 2 5 5.13 5 9c0 5.25 7 13 7 13s7-7.75 7-13c0-3.87-3.13-7-7-7z" fill="#1d4ed8" stroke="#fff" stroke-width="1.5"/><circle cx="12" cy="9" r="2.6" fill="#fff"/></svg>';

export default function TransitMap({
  vehicles,
  route,
  selectedStop,
  onVehicleClick,
  selectedVehicleId,
  onVehicleNextStop,
  onVehicleStatus,
  onRouteStopClick,
  flyTo,
  vehicleType = "bus",
  serverNow,
}: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MlMap | null>(null);
  const markersRef = useRef<Map<string, Marker>>(new Map());
  const stopMarkerRef = useRef<Marker | null>(null);
  const readyRef = useRef(false);
  // Latest props mirrored into refs so the stable renderMarkers callback (and
  // the map "load" handler) always see current data without re-subscribing.
  const vehiclesRef = useRef<Vehicle[]>([]);
  const vehicleTypeRef = useRef(vehicleType);
  // Feed clock (epoch ms) of the latest snapshot + the client time we received
  // it, so we can estimate "now" on the feed's clock (skew-safe) for projection.
  const serverNowRef = useRef<number | undefined>(undefined);
  const serverRecvRef = useRef<number>(0);
  // Latest vehicle data by id (so a marker's click handler reads current data),
  // plus the latest onVehicleClick handler.
  const vehByIdRef = useRef<Map<string, Vehicle>>(new Map());
  const selectedVehicleIdRef = useRef<string | null | undefined>(
    selectedVehicleId,
  );
  const onVehicleClickRef = useRef<Props["onVehicleClick"]>(onVehicleClick);
  const onVehicleNextStopRef =
    useRef<Props["onVehicleNextStop"]>(onVehicleNextStop);
  const onVehicleStatusRef =
    useRef<Props["onVehicleStatus"]>(onVehicleStatus);
  const onRouteStopClickRef =
    useRef<Props["onRouteStopClick"]>(onRouteStopClick);
  // Monotonic token per vehicle so a stale next-stop fetch can't overwrite a
  // newer one's popup.
  const nextStopReqRef = useRef<Map<string, number>>(new Map());
  const communityReqRef = useRef<Map<string, number>>(new Map());
  // Per-marker tween state for smooth movement, and the rAF handle driving it.
  const animsRef = useRef<
    Map<
      string,
      {
        path: [number, number][];
        cum: number[];
        start: number;
        dur: number;
      }
    >
  >(new Map());
  const rafRef = useRef<number | null>(null);
  // Wall-clock time (performance.now) of the last position change we applied
  // per vehicle, so we can size each tween to the real gap between fixes.
  const lastFixAtRef = useRef<Map<string, number>>(new Map());
  // Last along-route distance shown per vehicle, to keep motion forward-only
  // (clamps small backward overshoot corrections). Reset when the route changes.
  const lastAlongRef = useRef<Map<string, number>>(new Map());
  // The currently drawn route as a polyline (so markers can glide along it).
  const routePathRef = useRef<RoutePath | null>(null);

  // Start (if idle) the animation loop that eases each marker along its path to
  // the latest GPS fix. Runs only while tweens are active, then stops itself.
  const ensureRaf = useCallback(() => {
    if (rafRef.current != null) return;
    const step = () => {
      const now = performance.now();
      const anims = animsRef.current;
      for (const [id, a] of anims) {
        const marker = markersRef.current.get(id);
        if (!marker) {
          anims.delete(id);
          continue;
        }
        const t = a.dur > 0 ? Math.min(1, (now - a.start) / a.dur) : 1;
        const total = a.cum[a.cum.length - 1];
        marker.setLngLat(posAlong(a.path, a.cum, t * total));
        if (t >= 1) anims.delete(id);
      }
      rafRef.current = anims.size ? requestAnimationFrame(step) : null;
    };
    rafRef.current = requestAnimationFrame(step);
  }, []);

  // Sync vehicle markers on the map against the latest vehicles. Safe to call
  // any time; recreates markers if markersRef was cleared (e.g. after the map
  // was torn down and rebuilt under React Strict Mode).
  const renderMarkers = useCallback(() => {
    const map = mapRef.current;
    if (!map) return;
    const markers = markersRef.current;
    const vt = vehicleTypeRef.current;
    const seen = new Set<string>();
    const byId = vehByIdRef.current;
    // Estimated "now" on the feed's clock (skew-safe): the snapshot's server
    // time plus however long ago we received it.
    const estEpoch =
      serverNowRef.current != null
        ? serverNowRef.current + (Date.now() - serverRecvRef.current)
        : Date.now();

    for (const v of vehiclesRef.current) {
      seen.add(v.id);
      byId.set(v.id, v);
      const existing = markers.get(v.id);
      if (existing) {
        // Target = the vehicle's estimated CURRENT position (its fix projected
        // forward / snapped onto the drawn route). Recomputed each poll so the
        // marker keeps dead-reckoning between the feed's ~30s bursts.
        const target = projectForward(v, estEpoch, routePathRef.current);
        // Keep route motion forward-only: ignore a small backward step (overshoot
        // correction) by holding the last along-distance. A large drop is a real
        // reset (new trip / wrong-direction fix) and is allowed through.
        if (target.along != null && routePathRef.current) {
          const lastAlong = lastAlongRef.current.get(v.id);
          if (
            lastAlong != null &&
            target.along < lastAlong &&
            lastAlong - target.along < BACKTRACK_RESET_M
          ) {
            const held = routePosAt(routePathRef.current, lastAlong);
            target.lng = held.lng;
            target.lat = held.lat;
            target.along = lastAlong;
          }
          lastAlongRef.current.set(v.id, target.along);
        } else {
          lastAlongRef.current.delete(v.id);
        }
        const cur = existing.getLngLat();
        const dist = metersBetween(cur.lng, cur.lat, target.lng, target.lat);
        const nowMs = performance.now();
        if (dist >= 0.5) {
          if (dist > VEH_ANIM_MAX_M) {
            animsRef.current.delete(v.id);
            existing.setLngLat([target.lng, target.lat]); // snap (glitch/reset)
          } else {
            // Glide along the drawn route's shape when the vehicle is on it,
            // otherwise straight toward the estimated position.
            const path = buildTweenPath(
              routePathRef.current,
              cur.lng,
              cur.lat,
              target.lng,
              target.lat,
            );
            // Glide over ~the time since the last update so motion stays
            // continuous between polls (clamped).
            const last = lastFixAtRef.current.get(v.id);
            const gap = last != null ? nowMs - last : VEH_ANIM_DEFAULT_MS;
            const dur = Math.min(
              VEH_ANIM_MAX_MS,
              Math.max(VEH_ANIM_MIN_MS, gap),
            );
            animsRef.current.set(v.id, {
              path,
              cum: pathCum(path),
              start: nowMs,
              dur,
            });
          }
          lastFixAtRef.current.set(v.id, nowMs);
        }
      } else {
        // First appearance: if a route is drawn and the vehicle is near it,
        // snap the dot ONTO the route at its current position (no forward
        // projection — show where it is now, on the line). Off-route / no route
        // → its raw reported location.
        let initLng = v.lon;
        let initLat = v.lat;
        const rp0 = routePathRef.current;
        if (rp0 && rp0.pts.length >= 2) {
          const snap = snapToPath(rp0, v.lon, v.lat);
          if (snap.perp <= VEH_ON_ROUTE_PERP_M) {
            const p = routePosAt(rp0, snap.along);
            initLng = p.lng;
            initLat = p.lat;
            lastAlongRef.current.set(v.id, snap.along);
          }
        }
        const el = document.createElement("div");
        el.className = "veh-marker";
        el.dataset.vehicleId = v.id;
        const inner = document.createElement("div");
        inner.className = `veh-icon veh-${vt}`;
        inner.innerHTML = GLYPH[vt];
        el.appendChild(inner);
        el.addEventListener("click", () => {
          const current = vehByIdRef.current.get(v.id);
          if (!current) return;
          onVehicleClickRef.current?.(current);

          const popup = markersRef.current.get(v.id)?.getPopup();
          if (!popup) return;
          const type = vehicleTypeRef.current;
          const fetchNext = onVehicleNextStopRef.current;
          const fetchStatus = onVehicleStatusRef.current;

          // The popup shows the next stop and community conditions, each fetched
          // independently; keep both pieces of state and re-render on either.
          let nextState: Parameters<typeof vehiclePopupHtml>[2] = fetchNext
            ? { state: "loading" }
            : undefined;
          let community: { status: string; votes: number }[] | undefined;
          const render = () =>
            popup.setHTML(vehiclePopupHtml(current, type, nextState, community));
          render();

          if (fetchNext) {
            const token = (nextStopReqRef.current.get(v.id) ?? 0) + 1;
            nextStopReqRef.current.set(v.id, token);
            fetchNext(current)
              .then((info) => {
                if (nextStopReqRef.current.get(v.id) !== token) return;
                nextState = { state: "done", info };
                render();
              })
              .catch(() => {
                if (nextStopReqRef.current.get(v.id) !== token) return;
                nextState = { state: "error" };
                render();
              });
          }

          if (fetchStatus) {
            const ct = (communityReqRef.current.get(v.id) ?? 0) + 1;
            communityReqRef.current.set(v.id, ct);
            fetchStatus(current)
              .then((tallies) => {
                if (communityReqRef.current.get(v.id) !== ct) return;
                community = tallies;
                render();
              })
              .catch(() => {});
          }
        });
        // Place the marker at the position computed above (snapped to the route
        // when applicable, else the raw reported location).
        const marker = new maplibregl.Marker({ element: el })
          .setLngLat([initLng, initLat])
          .setPopup(
            new maplibregl.Popup({ offset: 12 }).setHTML(
              vehiclePopupHtml(v, vt),
            ),
          )
          .addTo(map);
        markers.set(v.id, marker);
        lastFixAtRef.current.set(v.id, performance.now());
      }
    }

    const selId = selectedVehicleIdRef.current;
    for (const [id, marker] of markers) {
      if (!seen.has(id)) {
        marker.remove();
        markers.delete(id);
        byId.delete(id);
        animsRef.current.delete(id);
        lastFixAtRef.current.delete(id);
        lastAlongRef.current.delete(id);
        continue;
      }
      // Highlight the selected vehicle so it stands out in a busy cluster.
      marker.getElement().classList.toggle("veh-selected", id === selId);
    }

    if (animsRef.current.size) ensureRaf();
  }, [ensureRaf]);

  // Init map once.
  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;
    const map = new maplibregl.Map({
      container: containerRef.current,
      style: STYLE_URL,
      center: MALAYSIA_CENTER,
      zoom: 6,
      attributionControl: { compact: true },
    });
    map.addControl(new maplibregl.NavigationControl(), "top-right");

    // "Locate me" control: shows the user's position with an accuracy ring and
    // recentres the map on it. We also auto-trigger it once on load so the map
    // snaps to the user's location (browser will prompt for permission).
    // trackUserLocation is intentionally OFF: with it on, the camera stays
    // locked to GPS and would yank back to the user right after we fit the map
    // to a previewed route/stop. One-shot centring avoids that bounce while the
    // dot still updates as the user moves.
    const geolocate = new maplibregl.GeolocateControl({
      positionOptions: { enableHighAccuracy: true },
      trackUserLocation: false,
      showUserLocation: true,
      showAccuracyCircle: true,
    });
    map.addControl(geolocate, "top-right");

    map.on("load", () => {
      readyRef.current = true;
      // Try to snap to the user's location on first load. Wrapped in a timeout
      // so the control is fully wired up; harmless if permission is denied.
      setTimeout(() => {
        try {
          geolocate.trigger();
        } catch {
          /* geolocation unavailable / blocked — leave default view */
        }
      }, 0);
      map.addSource("route-line", {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
      });
      map.addLayer({
        id: "route-line",
        type: "line",
        source: "route-line",
        paint: { "line-color": "#2563eb", "line-width": 4, "line-opacity": 0.8 },
      });
      // Direction-of-travel arrows placed along the route line (GTFS shapes are
      // ordered start→end, so they point the way the route runs).
      if (!map.hasImage("route-arrow")) {
        map.addImage("route-arrow", makeArrowImage(), { pixelRatio: 2 });
      }
      map.addLayer({
        id: "route-arrows",
        type: "symbol",
        source: "route-line",
        layout: {
          "symbol-placement": "line",
          "symbol-spacing": 70,
          "icon-image": "route-arrow",
          "icon-size": 1,
          "icon-allow-overlap": true,
          "icon-ignore-placement": true,
          "icon-rotation-alignment": "map",
          "icon-keep-upright": false,
        },
      });
      map.addSource("route-stops", {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
      });
      map.addLayer({
        id: "route-stops",
        type: "circle",
        source: "route-stops",
        paint: {
          // Grow the visible dot a little as you zoom in.
          "circle-radius": [
            "interpolate",
            ["linear"],
            ["zoom"],
            10, 4,
            14, 6,
            16, 8,
          ],
          "circle-color": "#ffffff",
          "circle-stroke-color": "#2563eb",
          "circle-stroke-width": 2,
        },
      });
      // Invisible, larger circle on top to give a finger-friendly tap target
      // without enlarging the visible dot.
      map.addLayer({
        id: "route-stops-hit",
        type: "circle",
        source: "route-stops",
        paint: {
          "circle-radius": [
            "interpolate",
            ["linear"],
            ["zoom"],
            10, 12,
            16, 20,
          ],
          "circle-color": "#000000",
          "circle-opacity": 0,
        },
      });

      // Make route stops interactive: popup with name + coordinates, and notify
      // the parent so it can show full stop details. Bound to the larger hit
      // layer so small dots are still easy to tap on touch screens.
      map.on("click", "route-stops-hit", (e) => {
        const f = e.features?.[0];
        if (!f || f.geometry.type !== "Point") return;
        const props = f.properties as { stopId: string; name: string | null };
        const [lon, lat] = f.geometry.coordinates as [number, number];
        const name = props.name ?? props.stopId;
        new maplibregl.Popup({ offset: 8 })
          .setLngLat([lon, lat])
          .setHTML(
            `<strong>${escapeHtml(String(name))}</strong><br/>` +
              `<span style="color:#64748b">${lat.toFixed(5)}, ${lon.toFixed(5)}</span>`,
          )
          .addTo(map);
        onRouteStopClickRef.current?.({
          stopId: props.stopId,
          name: props.name,
          lat,
          lon,
        });
      });
      map.on("mouseenter", "route-stops-hit", () => {
        map.getCanvas().style.cursor = "pointer";
      });
      map.on("mouseleave", "route-stops-hit", () => {
        map.getCanvas().style.cursor = "";
      });

      // The map is fully styled now — make sure it fills the container in case
      // it was created before the responsive layout gave it a real size.
      map.resize();
      // Re-apply any markers (covers the map being rebuilt under Strict Mode).
      renderMarkers();
    });
    mapRef.current = map;

    // The remote vector style is fetched over the network; on a flaky/slow
    // first page load that request can stall or fail, so MapLibre never fires
    // "load" and the map stays blank. Swallow transient errors and, if the
    // style still hasn't loaded after a moment, re-request it a few times so
    // the map recovers on its own instead of needing a manual refresh.
    map.on("error", () => {
      /* transient tile/style error — the watchdog below retries the style */
    });
    let styleTries = 0;
    const styleWatchdog = window.setInterval(() => {
      if (readyRef.current || !mapRef.current || styleTries >= 3) {
        window.clearInterval(styleWatchdog);
        return;
      }
      styleTries += 1;
      try {
        map.setStyle(STYLE_URL, { diff: false });
      } catch {
        /* ignore — will retry on the next tick */
      }
    }, 3500);

    // The map container can mount at 0 height while the flex / responsive
    // layout settles (or when its 50vh section is briefly collapsed); MapLibre
    // then captures a 0x0 canvas and shows nothing until forced to repaint.
    // Observe the container and resize whenever it gets real dimensions so the
    // map reliably appears without needing an app restart.
    const ro = new ResizeObserver(() => {
      if (mapRef.current) mapRef.current.resize();
    });
    ro.observe(containerRef.current);

    const markers = markersRef.current;
    const anims = animsRef.current;
    const lastFixAt = lastFixAtRef.current;
    const lastAlong = lastAlongRef.current;
    return () => {
      window.clearInterval(styleWatchdog);
      ro.disconnect();
      map.remove();
      mapRef.current = null;
      readyRef.current = false;
      // The map's DOM (including marker elements) is gone; drop stale handles
      // so markers are recreated cleanly on the next map.
      markers.clear();
      if (rafRef.current != null) cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
      anims.clear();
      lastFixAt.clear();
      lastAlong.clear();
    };
  }, [renderMarkers]);

  // Update route shape + stops.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !readyRef.current) return;

    const lineSrc = map.getSource("route-line") as maplibregl.GeoJSONSource | undefined;
    const stopSrc = map.getSource("route-stops") as maplibregl.GeoJSONSource | undefined;
    if (!lineSrc || !stopSrc) return;

    const stopFeatures = (route?.stops ?? [])
      .filter((s) => s.lat != null && s.lon != null)
      .map((s) => ({
        type: "Feature" as const,
        properties: { stopId: s.stopId, name: s.name ?? s.stopId },
        geometry: {
          type: "Point" as const,
          coordinates: [s.lon as number, s.lat as number] as [number, number],
        },
      }));

    const haveShape = !!(route && route.shape.length);
    // Line geometry: the real GTFS shape when present, otherwise a fallback that
    // connects the ordered stops. Some feeds (e.g. KTMB) ship no shapes, so this
    // still gives a visible "preview route" line through the stations.
    const lineCoords: [number, number][] = haveShape
      ? route!.shape.map((p) => [p.lon, p.lat])
      : stopFeatures.map((f) => f.geometry.coordinates);

    if (lineCoords.length >= 2) {
      lineSrc.setData({
        type: "Feature",
        properties: {},
        geometry: { type: "LineString", coordinates: lineCoords },
      });
    } else {
      lineSrc.setData({ type: "FeatureCollection", features: [] });
    }

    // Only cache a glide path for a REAL shape; a coarse stop-to-stop fallback
    // would make on-route vehicle markers cut corners, so leave it unset there.
    if (haveShape) {
      const pts = route!.shape.map((p) => ({ lng: p.lon, lat: p.lat }));
      const cum = [0];
      for (let i = 1; i < pts.length; i++) {
        cum[i] =
          cum[i - 1] +
          metersBetween(pts[i - 1].lng, pts[i - 1].lat, pts[i].lng, pts[i].lat);
      }
      routePathRef.current = { pts, cum };
    } else {
      routePathRef.current = null;
    }
    // Along-distances are specific to this polyline — drop any from a prior route.
    lastAlongRef.current.clear();

    stopSrc.setData({ type: "FeatureCollection", features: stopFeatures });

    // Frame the previewed route: its line if it has one, otherwise its stops.
    const fitCoords: [number, number][] = lineCoords.length
      ? lineCoords
      : stopFeatures.map((f) => f.geometry.coordinates);
    if (fitCoords.length) {
      const lons = fitCoords.map((c) => c[0]);
      const lats = fitCoords.map((c) => c[1]);
      map.fitBounds(
        [
          [Math.min(...lons), Math.min(...lats)],
          [Math.max(...lons), Math.max(...lats)],
        ],
        { padding: 60, maxZoom: 15 },
      );
    }
    // Re-sync markers now that the route geometry changed, so on-route vehicles
    // snap onto the line immediately instead of waiting for the next poll.
    renderMarkers();
  }, [route, renderMarkers]);

  // Fly to target.
  useEffect(() => {
    const map = mapRef.current;
    if (map && flyTo) map.flyTo({ center: flyTo, zoom: 14 });
  }, [flyTo]);

  // Pin the currently selected stop (from search) so its exact location shows.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (stopMarkerRef.current) {
      stopMarkerRef.current.remove();
      stopMarkerRef.current = null;
    }
    if (selectedStop) {
      const el = document.createElement("div");
      el.className = "stop-pin";
      el.innerHTML = STOP_PIN_SVG;
      const marker = new maplibregl.Marker({ element: el, anchor: "bottom" })
        .setLngLat([selectedStop.lon, selectedStop.lat]);
      if (selectedStop.name) {
        marker.setPopup(
          new maplibregl.Popup({ offset: 28 }).setText(selectedStop.name),
        );
      }
      marker.addTo(map);
      stopMarkerRef.current = marker;
    }
  }, [selectedStop]);

  // Mirror the latest props into refs and sync markers on the map.
  useEffect(() => {
    onVehicleClickRef.current = onVehicleClick;
    selectedVehicleIdRef.current = selectedVehicleId;
    onVehicleNextStopRef.current = onVehicleNextStop;
    onVehicleStatusRef.current = onVehicleStatus;
    onRouteStopClickRef.current = onRouteStopClick;
    vehiclesRef.current = vehicles;
    vehicleTypeRef.current = vehicleType;
    if (serverNow != null) {
      serverNowRef.current = serverNow;
      serverRecvRef.current = Date.now();
    }
    renderMarkers();
  }, [
    vehicles,
    vehicleType,
    serverNow,
    onVehicleClick,
    selectedVehicleId,
    onVehicleNextStop,
    onVehicleStatus,
    onRouteStopClick,
    renderMarkers,
  ]);

  return <div ref={containerRef} className="h-full w-full" />;
}
