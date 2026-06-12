/**
 * Centralised English UI copy. `t(id, vars)` returns the string for a key with
 * `{placeholder}` interpolation. (A previous Bahasa Malaysia toggle was removed;
 * this is now a plain English string table — live feed data is shown verbatim.)
 */

const STR: Record<string, string> = {
  tagline: "Malaysia public transport · realtime positions & schedules",
  "search.placeholder": "Search routes or stops…",
  searching: "Searching…",
  "search.clear": "Clear search",
  routes: "Routes",
  stops: "Stops",
  "loading.route": "Loading route…",
  "loading.arrivals": "Loading arrivals…",
  "loading.stop": "Loading stop…",
  favourites: "Favourites",
  recent: "Recent",
  clear: "Clear",
  "empty.hint":
    "Search for a route or stop above, or tap a moving vehicle on the map to see where it's heading. Star anything to pin it here.",
  "near.button": "Stops near me",
  "near.locating": "Finding stops near you…",
  "near.heading": "Nearby stops",
  "near.noGeo": "Location isn't available on this device.",
  "near.none": "No stops found within 1.5 km of you.",
  "near.error": "Couldn't load nearby stops. Please try again.",
  "near.denied":
    "Location permission denied. Allow location to see nearby stops.",
  share: "Share",
  copied: "Copied",
  "share.aria": "Copy a shareable link to this view",
  "guide.aria": "Open user guide",
  "guide.title": "How to use this app",
  "stop.nextArrivals": "next arrivals",
  "stop.next": "Next",
  "stop.clear": "Clear stop",
  "stop.openMaps": "Open in Maps",
  "stop.routesHere": "Routes serving this stop",
  "stop.noArrivals": "No scheduled arrivals found for this stop.",
  "stop.arrivalsNote.filtered":
    "Next arrivals · today's scheduled service (not live GPS); holidays not applied.",
  "stop.arrivalsNote.unfiltered":
    "Next arrivals · scheduled (not live GPS); may include other service days.",
  "stop.arrivalsNote.headway":
    "Next trains · estimated from the published frequency (headway) timetable, not live GPS.",
  "stop.partialSchedule":
    "Heads up: KTMB's open data lists only some trains, so this schedule is likely incomplete.",
  "eta.heading": "Live · approaching — tap to preview route",
  "eta.view": "View route",
  "eta.showing": "Showing route — tap to hide",
  "eta.direct": "direct",
  "eta.note.mixed":
    "Estimated from live positions along the route (some direct where no route shape) — rough.",
  "eta.note.route": "Estimated from live positions along the route — rough.",
  "eta.due": "due",
  "eta.inMin": "in {n} min",
  liveFeed: "Live feed",
  "feed.scheduleOnly": " (schedule only)",
  "feed.vehiclesOne": "1 vehicle live",
  "feed.vehiclesMany": "{n} vehicles live",
  "feed.updatedAgo": "updated {n}s ago",
  "feed.cached": "cached",
  "feed.noRealtime": "No realtime feed for this service (schedule only).",
  arView: "AR View (camera)",
  "variants.label": "Destination variants",
  "variants.to": "To",
  "ar.noGeo": "Location isn't available on this device.",
  "ar.denied": "Location permission denied. Allow location to use AR.",
  attribution:
    "Data: data.gov.my Open API (GTFS / GTFS-R). Positions update ~30s and are rate-limited, so live data may be briefly cached.",
  "route.notInData": 'Route "{id}" isn\'t in the schedule data yet.',
  "route.loadError": "Couldn't load that route. Please try again.",
  "flow.title": "Approximate, from live vehicle speeds on this route",
  "flow.label": "Traffic:",
  "flow.smooth": "Smooth",
  "flow.moderate": "Moderate",
  "flow.heavy": "Heavy",

  // Onboarding guide.
  "guide.skip": "Skip",
  "guide.close": "Close",
  "guide.closeAria": "Close guide",
  "guide.stepOf": "Step {n} of {total}",
  "guide.gotoStep": "Go to step {n}",
  "guide.back": "Back",
  "guide.next": "Next",
  "guide.getStarted": "Get started",
  "guide.s1.title": "Welcome to MY Transport Live",
  "guide.s1.body":
    "Track Malaysia's buses and trains in real time — see where they are right now and when they'll arrive. Here's a 30-second tour.",
  "guide.s2.title": "Search a route or stop",
  "guide.s2.body":
    "Start typing a route number, line, or stop name in the search box. Tap a route to draw it on the map, or a stop to see its arrivals.",
  "guide.s3.title": "Tap a stop for live arrivals",
  "guide.s3.body":
    "Open any stop to view the next scheduled departures plus approximate live ETAs estimated from nearby vehicle positions.",
  "guide.s4.title": "Follow a vehicle",
  "guide.s4.body":
    "Moving dots on the map are live vehicles. Tap one to draw its full route, then tap any stop along it for details.",
  "guide.s5.title": "Switch the live feed",
  "guide.s5.body":
    "Use the Live feed selector to choose an operator or line. Feeds marked “schedule only” have timetables but no live positions.",
  "guide.s6.title": "Spot vehicles in AR",
  "guide.s6.body":
    "On your phone, open AR View and point your camera around you to see nearby buses or trains overlaid on the real world.",

  // Journey planner (direct trips).
  "journey.toggle": "Plan a trip",
  "journey.from": "From",
  "journey.to": "To",
  "journey.fromPlaceholder": "Origin stop",
  "journey.toPlaceholder": "Destination stop",
  "journey.swap": "Swap origin and destination",
  "journey.find": "Find direct trips",
  "journey.searching": "Finding trips…",
  "journey.none": "No direct trips found between these stops.",
  "journey.error": "Couldn't plan that trip. Please try again.",
  "journey.differentFeed": "Pick two stops from the same network.",
  "journey.directNote": "Direct trips only — no transfers. Times are scheduled.",
  "journey.min": "{n} min",
  "journey.remove": "Remove",
  "journey.viewOnMap": "Tap to show on map",
  "journey.showingOnMap": "Showing on map",
};

/** Look up a UI string by key, interpolating `{name}` placeholders from `vars`. */
export function t(
  key: string,
  vars?: Record<string, string | number>,
): string {
  const str = STR[key] ?? key;
  if (!vars) return str;
  return str.replace(/\{(\w+)\}/g, (_, k) =>
    vars[k] != null ? String(vars[k]) : "",
  );
}
