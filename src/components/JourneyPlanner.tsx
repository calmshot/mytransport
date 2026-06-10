"use client";

import { useEffect, useState } from "react";
import { t } from "@/lib/strings";

interface StopResult {
  feedKey: string;
  stopId: string;
  name: string | null;
  lat: number | null;
  lon: number | null;
  feedName: string;
}

interface Connection {
  tripId: string;
  routeId: string;
  headsign: string | null;
  depA: string | null;
  arrB: string | null;
  durationMin: number | null;
  route: { shortName: string | null; longName: string | null } | null;
}

/** "HH:MM:SS" (GTFS hours may exceed 24) → "HH:MM" with a "+1" overnight marker. */
function fmtClock(t: string | null): string {
  if (!t) return "—";
  const [h, m] = t.split(":").map(Number);
  if (Number.isNaN(h) || Number.isNaN(m)) return "—";
  const day = h >= 24 ? " +1" : "";
  const hh = String(h % 24).padStart(2, "0");
  return `${hh}:${String(m).padStart(2, "0")}${day}`;
}

/** A single stop autocomplete that reuses /api/search. */
function StopPicker({
  value,
  onChange,
  placeholder,
  feedScope,
  testid,
}: {
  value: StopResult | null;
  onChange: (s: StopResult | null) => void;
  placeholder: string;
  feedScope?: string;
  testid: string;
}) {
  const [q, setQ] = useState("");
  const [results, setResults] = useState<StopResult[]>([]);

  useEffect(() => {
    if (value) return;
    const term = q.trim();
    // All state updates happen inside the deferred timeout (never synchronously
    // in the effect body) so a fast-typing user doesn't trigger cascading renders.
    const id = setTimeout(async () => {
      if (term.length < 2) {
        setResults([]);
        return;
      }
      try {
        const url = `/api/search?q=${encodeURIComponent(term)}${
          feedScope ? `&feed=${encodeURIComponent(feedScope)}` : ""
        }`;
        const res = await fetch(url);
        const data = await res.json();
        setResults((data.stops ?? []).slice(0, 6));
      } catch {
        setResults([]);
      }
    }, 300);
    return () => clearTimeout(id);
  }, [q, value, feedScope]);

  if (value) {
    return (
      <div
        className="flex items-center justify-between gap-2 rounded-md border border-slate-300 bg-slate-50 px-3 py-2 text-sm"
        data-testid={testid}
      >
        <span className="min-w-0 truncate">
          <span className="text-slate-900">{value.name ?? value.stopId}</span>
          <span className="ml-1 text-[11px] text-slate-400">
            {value.feedName}
          </span>
        </span>
        <button
          type="button"
          onClick={() => {
            onChange(null);
            setQ("");
            setResults([]);
          }}
          aria-label={t("journey.remove")}
          className="-mr-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-slate-400 hover:bg-slate-200 hover:text-slate-700"
        >
          ✕
        </button>
      </div>
    );
  }

  return (
    <div className="relative">
      <input
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder={placeholder}
        data-testid={`${testid}-input`}
        className="w-full rounded-md border border-slate-300 px-3 py-2.5 text-base outline-none focus:border-blue-500 md:py-2 md:text-sm"
      />
      {results.length > 0 && (
        <ul
          className="absolute z-20 mt-1 max-h-56 w-full overflow-y-auto rounded-md border border-slate-200 bg-white shadow-lg"
          data-testid={`${testid}-results`}
        >
          {results.map((s) => (
            <li key={`${s.feedKey}:${s.stopId}`}>
              <button
                type="button"
                onClick={() => {
                  onChange(s);
                  setResults([]);
                  setQ("");
                }}
                className="flex w-full flex-col px-3 py-2.5 text-left text-sm hover:bg-slate-100 md:py-1.5"
              >
                <span className="truncate text-slate-900">
                  {s.name ?? s.stopId}
                </span>
                <span className="text-[11px] text-slate-400">{s.feedName}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export default function JourneyPlanner({
  onShowRoute,
}: {
  onShowRoute: (
    feedKey: string,
    routeId: string,
    shortName: string | null,
    longName: string | null,
  ) => void;
}) {
  const [open, setOpen] = useState(false);
  const [from, setFrom] = useState<StopResult | null>(null);
  const [to, setTo] = useState<StopResult | null>(null);
  const [state, setState] = useState<"idle" | "loading" | "done" | "error">(
    "idle",
  );
  const [conns, setConns] = useState<Connection[]>([]);
  const [msg, setMsg] = useState<string | null>(null);
  // Index of the connection the user tapped (drawn on the map), for feedback.
  const [activeIdx, setActiveIdx] = useState<number | null>(null);

  async function find() {
    if (!from || !to) return;
    if (from.feedKey !== to.feedKey) {
      setState("error");
      setMsg(t("journey.differentFeed"));
      return;
    }
    if (from.stopId === to.stopId) return;
    setState("loading");
    setMsg(null);
    setConns([]);
    setActiveIdx(null);
    try {
      const res = await fetch(
        `/api/journey?feed=${encodeURIComponent(from.feedKey)}&from=${encodeURIComponent(
          from.stopId,
        )}&to=${encodeURIComponent(to.stopId)}`,
      );
      const data = await res.json();
      const list = (data.connections ?? []) as Connection[];
      setConns(list);
      setState("done");
      if (!list.length) setMsg(t("journey.none"));
    } catch {
      setState("error");
      setMsg(t("journey.error"));
    }
  }

  function swap() {
    setFrom(to);
    setTo(from);
    setState("idle");
    setConns([]);
    setMsg(null);
  }

  return (
    <div className="rounded-md border border-slate-200">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        data-testid="journey-toggle"
        className="flex w-full items-center justify-between px-3 py-2 text-sm font-medium text-slate-700"
      >
        <span className="flex items-center gap-2">
          <span aria-hidden="true">🧭</span>
          {t("journey.toggle")}
        </span>
        <span aria-hidden="true" className="text-slate-400">
          {open ? "▾" : "▸"}
        </span>
      </button>

      {open && (
        <div className="space-y-2 border-t border-slate-200 p-3" data-testid="journey-panel">
          <div className="space-y-1">
            <label className="text-[11px] font-semibold uppercase text-slate-400">
              {t("journey.from")}
            </label>
            <StopPicker
              value={from}
              onChange={(s) => {
                setFrom(s);
                setState("idle");
              }}
              placeholder={t("journey.fromPlaceholder")}
              testid="journey-from"
            />
          </div>

          <div className="flex justify-center">
            <button
              type="button"
              onClick={swap}
              disabled={!from && !to}
              aria-label={t("journey.swap")}
              title={t("journey.swap")}
              className="flex h-9 w-9 items-center justify-center rounded-full text-slate-400 hover:bg-slate-100 hover:text-blue-600 disabled:opacity-30"
            >
              ⇅
            </button>
          </div>

          <div className="space-y-1">
            <label className="text-[11px] font-semibold uppercase text-slate-400">
              {t("journey.to")}
            </label>
            <StopPicker
              value={to}
              onChange={(s) => {
                setTo(s);
                setState("idle");
              }}
              placeholder={t("journey.toPlaceholder")}
              feedScope={from?.feedKey}
              testid="journey-to"
            />
          </div>

          <button
            type="button"
            onClick={find}
            disabled={!from || !to || state === "loading"}
            data-testid="journey-find"
            className="flex w-full items-center justify-center gap-2 rounded-md bg-blue-600 px-3 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
          >
            {state === "loading" ? t("journey.searching") : t("journey.find")}
          </button>

          {msg && (
            <p
              data-testid="journey-msg"
              className="text-[11px] leading-relaxed text-slate-400"
            >
              {msg}
            </p>
          )}

          {state === "done" && conns.length > 0 && (
            <>
              <ul className="space-y-1" data-testid="journey-results">
                {conns.map((c, i) => {
                  const code =
                    c.route?.shortName ?? c.route?.longName ?? c.routeId;
                  const active = activeIdx === i;
                  return (
                    <li key={`${c.tripId}:${i}`}>
                      <button
                        type="button"
                        onClick={() => {
                          setActiveIdx(i);
                          onShowRoute(
                            from!.feedKey,
                            c.routeId,
                            c.route?.shortName ?? null,
                            c.route?.longName ?? null,
                          );
                        }}
                        data-testid="journey-result"
                        aria-pressed={active}
                        className={`flex w-full items-center justify-between gap-2 rounded px-2 py-2.5 text-left text-sm md:py-1.5 ${
                          active
                            ? "bg-blue-50 ring-1 ring-blue-400"
                            : "hover:bg-slate-100"
                        }`}
                      >
                        <span className="min-w-0">
                          <span className="font-medium text-slate-900">
                            {code}
                          </span>
                          {c.headsign && (
                            <span className="text-slate-500"> {c.headsign}</span>
                          )}
                          <span className="block text-[11px] text-slate-400">
                            {fmtClock(c.depA)} → {fmtClock(c.arrB)}
                          </span>
                          <span
                            className={`block text-[10px] ${
                              active ? "text-blue-700" : "text-blue-600/80"
                            }`}
                          >
                            {active
                              ? `✓ ${t("journey.showingOnMap")}`
                              : `${t("journey.viewOnMap")} →`}
                          </span>
                        </span>
                        {c.durationMin != null && (
                          <span className="shrink-0 whitespace-nowrap rounded bg-blue-50 px-1.5 py-0.5 text-[11px] font-medium text-blue-700">
                            {t("journey.min", { n: c.durationMin })}
                          </span>
                        )}
                      </button>
                    </li>
                  );
                })}
              </ul>
              <p className="text-[10px] text-slate-400">
                {t("journey.directNote")}
              </p>
            </>
          )}
        </div>
      )}
    </div>
  );
}
