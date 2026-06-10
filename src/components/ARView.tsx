"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { Vehicle } from "@/lib/realtime";

/**
 * Location-based AR view.
 *
 * Renders the rear camera as a full-screen background and overlays nearby
 * vehicles of the active feed, positioned horizontally by the compass bearing
 * from the user to each vehicle (relative to where the phone is pointing).
 *
 * Requires a secure context (HTTPS or localhost) for camera + sensors. On
 * devices/desktops without a compass it falls back to a ranked list of nearby
 * vehicles (by distance + bearing).
 */

interface Props {
  vehicles: Vehicle[];
  vehicleType: "rail" | "bus";
  onClose: () => void;
}

interface CompassEvent extends DeviceOrientationEvent {
  webkitCompassHeading?: number;
}
type OrientationPermApi = {
  requestPermission?: () => Promise<"granted" | "denied">;
};

const HFOV = 60; // assumed horizontal camera field of view (degrees)
const RADII = [250, 500, 1000, 2000];

const COMPASS_POINTS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
function compass(bearing: number): string {
  return COMPASS_POINTS[Math.round(bearing / 45) % 8];
}

function toRad(d: number): number {
  return (d * Math.PI) / 180;
}

/** Great-circle distance in metres. */
function haversine(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6_371_000;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

/** Initial bearing from point 1 to point 2 (degrees, 0 = north, clockwise). */
function bearingTo(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const dLon = toRad(lon2 - lon1);
  const y = Math.sin(dLon) * Math.cos(toRad(lat2));
  const x =
    Math.cos(toRad(lat1)) * Math.sin(toRad(lat2)) -
    Math.sin(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.cos(dLon);
  return (Math.atan2(y, x) * (180 / Math.PI) + 360) % 360;
}

/** Signed smallest angle a-b in range (-180, 180]. */
function angleDiff(a: number, b: number): number {
  return ((a - b + 540) % 360) - 180;
}

function fmtDist(m: number): string {
  return m < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toFixed(1)} km`;
}

export default function ARView({ vehicles, vehicleType, onClose }: Props) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [pos, setPos] = useState<{ lat: number; lon: number } | null>(null);
  const [heading, setHeading] = useState<number | null>(null);
  const [radius, setRadius] = useState(1000);
  const [camError, setCamError] = useState<string | null>(null);
  const [geoError, setGeoError] = useState<string | null>(null);

  // Camera stream.
  useEffect(() => {
    let stream: MediaStream | null = null;
    let cancelled = false;
    (async () => {
      try {
        if (!navigator.mediaDevices?.getUserMedia) {
          throw new Error("unsupported");
        }
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: "environment" } },
          audio: false,
        });
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play().catch(() => {});
        }
      } catch {
        setCamError(
          "Camera unavailable. Grant camera permission and use HTTPS or localhost.",
        );
      }
    })();
    return () => {
      cancelled = true;
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  // User position: immediate fix via getCurrentPosition, then live updates.
  useEffect(() => {
    if (!navigator.geolocation) {
      const t = setTimeout(
        () => setGeoError("Geolocation is not available on this device."),
        0,
      );
      return () => clearTimeout(t);
    }
    const onPos = (p: GeolocationPosition) =>
      setPos({ lat: p.coords.latitude, lon: p.coords.longitude });
    const onErr = () => setGeoError("Location permission denied.");
    const opts: PositionOptions = {
      enableHighAccuracy: true,
      maximumAge: 5_000,
      timeout: 15_000,
    };
    navigator.geolocation.getCurrentPosition(onPos, onErr, opts);
    const id = navigator.geolocation.watchPosition(onPos, onErr, opts);
    return () => navigator.geolocation.clearWatch(id);
  }, []);

  // Compass heading.
  useEffect(() => {
    const handler = (e: Event) => {
      const oe = e as CompassEvent;
      if (typeof oe.webkitCompassHeading === "number") {
        setHeading(oe.webkitCompassHeading); // iOS: already a compass heading
      } else if (oe.absolute && oe.alpha != null) {
        setHeading((360 - oe.alpha) % 360); // Android absolute orientation
      }
    };
    window.addEventListener("deviceorientationabsolute", handler as EventListener);
    window.addEventListener("deviceorientation", handler as EventListener);
    return () => {
      window.removeEventListener(
        "deviceorientationabsolute",
        handler as EventListener,
      );
      window.removeEventListener("deviceorientation", handler as EventListener);
    };
  }, []);

  // iOS requires an explicit permission request from a user gesture.
  async function enableCompass() {
    const api = (
      window as unknown as { DeviceOrientationEvent?: OrientationPermApi }
    ).DeviceOrientationEvent;
    try {
      if (api?.requestPermission) await api.requestPermission();
    } catch {
      /* ignore */
    }
  }

  const nearby = useMemo(() => {
    if (!pos) return [];
    return vehicles
      .map((v) => ({
        v,
        dist: haversine(pos.lat, pos.lon, v.lat, v.lon),
        brg: bearingTo(pos.lat, pos.lon, v.lat, v.lon),
      }))
      .filter((x) => x.dist <= radius)
      .sort((a, b) => a.dist - b.dist);
  }, [vehicles, pos, radius]);

  const glyph = vehicleType === "rail" ? "🚆" : "🚌";

  return (
    <div
      role="dialog"
      aria-label="AR transit view"
      className="fixed inset-0 z-50 overflow-hidden bg-black text-white"
    >
      <video
        ref={videoRef}
        className="absolute inset-0 h-full w-full object-cover"
        playsInline
        muted
        autoPlay
      />

      {/* Camera error fallback background */}
      {camError && (
        <div className="absolute inset-0 flex items-center justify-center bg-slate-900 p-6 text-center text-sm text-slate-300">
          {camError}
        </div>
      )}

      {/* AR overlays positioned by bearing relative to heading */}
      {heading != null &&
        nearby.map(({ v, dist, brg }, i) => {
          const rel = angleDiff(brg, heading);
          if (Math.abs(rel) > HFOV / 2) return null;
          const x = 50 + (rel / (HFOV / 2)) * 50;
          const top = 32 + (i % 4) * 11; // stagger vertically to reduce overlap
          const scale = Math.max(0.65, 1 - (dist / radius) * 0.45);
          return (
            <div
              key={v.id}
              data-testid="ar-overlay"
              className="absolute flex -translate-x-1/2 -translate-y-1/2 flex-col items-center"
              style={{ left: `${x}%`, top: `${top}%`, transform: `translate(-50%, -50%) scale(${scale})` }}
            >
              <div
                className={`rounded-full border-2 border-white px-2 py-1 text-xs font-semibold shadow-lg ${
                  vehicleType === "rail" ? "bg-red-600" : "bg-green-600"
                }`}
              >
                {glyph} {v.routeId ?? v.label ?? v.id}
              </div>
              <div className="mt-1 rounded bg-black/60 px-1.5 py-0.5 text-[11px]">
                {fmtDist(dist)}
              </div>
            </div>
          );
        })}

      {/* Center reticle */}
      <div className="pointer-events-none absolute left-1/2 top-1/2 h-8 w-8 -translate-x-1/2 -translate-y-1/2 rounded-full border border-white/50" />

      {/* Top bar */}
      <div className="absolute inset-x-0 top-0 flex items-center justify-between gap-2 bg-gradient-to-b from-black/70 to-transparent p-3">
        <div className="text-sm font-semibold">AR Transit View</div>
        <button
          onClick={onClose}
          aria-label="Close AR view"
          className="rounded-full bg-white/15 px-3 py-1 text-sm backdrop-blur hover:bg-white/25"
        >
          Close
        </button>
      </div>

      {/* Bottom panel: status, radius, fallback list */}
      <div className="absolute inset-x-0 bottom-0 max-h-[45%] space-y-2 overflow-y-auto bg-gradient-to-t from-black/80 to-transparent p-3 text-sm">
        <div className="flex items-center gap-2">
          <span className="text-slate-300">Radius</span>
          {RADII.map((r) => (
            <button
              key={r}
              onClick={() => setRadius(r)}
              className={`rounded px-2 py-0.5 text-xs ${
                radius === r ? "bg-white text-black" : "bg-white/15"
              }`}
            >
              {r < 1000 ? `${r}m` : `${r / 1000}km`}
            </button>
          ))}
        </div>

        <div className="text-slate-200" data-testid="ar-status">
          {geoError
            ? geoError
            : !pos
              ? "Locating you…"
              : heading == null
                ? `${nearby.length} vehicle${nearby.length === 1 ? "" : "s"} within ${fmtDist(radius)} — compass unavailable, showing list`
                : `Point your phone around — ${nearby.length} vehicle${nearby.length === 1 ? "" : "s"} within ${fmtDist(radius)}`}
        </div>

        {heading == null && (
          <button
            onClick={enableCompass}
            className="inline-flex animate-pulse items-center gap-1.5 rounded-md bg-blue-600 px-4 py-2 text-sm font-semibold text-white shadow-lg ring-2 ring-blue-300/60 hover:animate-none hover:bg-blue-500"
          >
            <span aria-hidden="true">🧭</span> Enable compass for AR
          </button>
        )}

        {/* Fallback list when no compass (or always handy as a directory). */}
        {heading == null && pos && (
          <ul className="space-y-1">
            {nearby.map(({ v, dist, brg }) => (
              <li
                key={v.id}
                data-testid="ar-list-item"
                className="flex items-center justify-between rounded bg-white/10 px-2 py-1"
              >
                <span>
                  {glyph} {v.routeId ?? v.label ?? v.id}
                </span>
                <span className="text-slate-300">
                  {fmtDist(dist)} · {compass(brg)}
                </span>
              </li>
            ))}
            {nearby.length === 0 && (
              <li className="text-slate-400">No vehicles within range.</li>
            )}
          </ul>
        )}
      </div>
    </div>
  );
}
