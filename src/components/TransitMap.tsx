"use client";

import { useEffect, useRef } from "react";
import maplibregl, { Map as MlMap, Marker } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import type { Vehicle } from "@/lib/realtime";

export interface RouteShape {
  shape: { lat: number; lon: number }[];
  stops: { stopId: string; name: string | null; lat: number | null; lon: number | null }[];
}

interface Props {
  vehicles: Vehicle[];
  route?: RouteShape | null;
  /** [lon, lat] to fly to when it changes. */
  flyTo?: [number, number] | null;
  vehicleType?: "rail" | "bus";
}

// Free, no-API-key vector style.
const STYLE_URL = "https://tiles.openfreemap.org/styles/liberty";
const MALAYSIA_CENTER: [number, number] = [101.95, 4.2];

export default function TransitMap({
  vehicles,
  route,
  flyTo,
  vehicleType = "bus",
}: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MlMap | null>(null);
  const markersRef = useRef<Map<string, Marker>>(new Map());
  const readyRef = useRef(false);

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
    map.on("load", () => {
      readyRef.current = true;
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
      map.addSource("route-stops", {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
      });
      map.addLayer({
        id: "route-stops",
        type: "circle",
        source: "route-stops",
        paint: {
          "circle-radius": 4,
          "circle-color": "#ffffff",
          "circle-stroke-color": "#2563eb",
          "circle-stroke-width": 2,
        },
      });
    });
    mapRef.current = map;
    return () => {
      map.remove();
      mapRef.current = null;
      readyRef.current = false;
    };
  }, []);

  // Update route shape + stops.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !readyRef.current) return;

    const lineSrc = map.getSource("route-line") as maplibregl.GeoJSONSource | undefined;
    const stopSrc = map.getSource("route-stops") as maplibregl.GeoJSONSource | undefined;
    if (!lineSrc || !stopSrc) return;

    if (route && route.shape.length) {
      lineSrc.setData({
        type: "Feature",
        properties: {},
        geometry: {
          type: "LineString",
          coordinates: route.shape.map((p) => [p.lon, p.lat]),
        },
      });
      const lons = route.shape.map((p) => p.lon);
      const lats = route.shape.map((p) => p.lat);
      map.fitBounds(
        [
          [Math.min(...lons), Math.min(...lats)],
          [Math.max(...lons), Math.max(...lats)],
        ],
        { padding: 60, maxZoom: 15 },
      );
    } else {
      lineSrc.setData({ type: "FeatureCollection", features: [] });
    }

    stopSrc.setData({
      type: "FeatureCollection",
      features: (route?.stops ?? [])
        .filter((s) => s.lat != null && s.lon != null)
        .map((s) => ({
          type: "Feature",
          properties: { name: s.name ?? s.stopId },
          geometry: { type: "Point", coordinates: [s.lon as number, s.lat as number] },
        })),
    });
  }, [route]);

  // Fly to target.
  useEffect(() => {
    const map = mapRef.current;
    if (map && flyTo) map.flyTo({ center: flyTo, zoom: 14 });
  }, [flyTo]);

  // Update vehicle markers, diffing against existing ones so markers persist
  // (and their CSS transition can smooth the hop) between polls.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const markers = markersRef.current;
    const seen = new Set<string>();

    for (const v of vehicles) {
      seen.add(v.id);
      const existing = markers.get(v.id);
      if (existing) {
        existing.setLngLat([v.lon, v.lat]);
        const el = existing.getElement().firstElementChild as HTMLElement | null;
        if (el && v.bearing != null) el.style.transform = `rotate(${v.bearing}deg)`;
      } else {
        const el = document.createElement("div");
        el.className = "veh-marker";
        const inner = document.createElement("div");
        inner.className = `veh-icon veh-${vehicleType}`;
        if (v.bearing != null) inner.style.transform = `rotate(${v.bearing}deg)`;
        el.appendChild(inner);
        const marker = new maplibregl.Marker({ element: el })
          .setLngLat([v.lon, v.lat])
          .setPopup(
            new maplibregl.Popup({ offset: 12 }).setText(
              `${v.label ?? v.id}${v.routeId ? ` · route ${v.routeId}` : ""}`,
            ),
          )
          .addTo(map);
        markers.set(v.id, marker);
      }
    }

    // Remove vehicles no longer present in the feed.
    for (const [id, marker] of markers) {
      if (!seen.has(id)) {
        marker.remove();
        markers.delete(id);
      }
    }
  }, [vehicles, vehicleType]);

  return <div ref={containerRef} className="h-full w-full" />;
}
