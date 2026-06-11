"use client";

import { useEffect, useRef, useState } from "react";
import { STATUSES, STATUS_BY_ID } from "@/lib/communityStatus";

const VOTED_KEY = "mytransit.cstatus.voted.v1";

export interface SelectedVehicle {
  feedKey: string;
  vehicleId: string;
  label: string;
}

interface Tally {
  status: string;
  votes: number;
}

/** Which {feed:vehicle:status} this device has already voted (so we don't
 *  double-count one rider's tap). Best-effort — there's no account system. */
function readVoted(): Set<string> {
  try {
    const raw = localStorage.getItem(VOTED_KEY);
    const arr = raw ? (JSON.parse(raw) as string[]) : [];
    return new Set(Array.isArray(arr) ? arr : []);
  } catch {
    return new Set();
  }
}

/**
 * Crowd-sourced conditions for the selected vehicle: riders tap a status to
 * report/agree, and everyone sees the statuses ranked by vote count.
 */
export default function VehicleStatus({
  vehicle,
  onClose,
}: {
  vehicle: SelectedVehicle;
  onClose: () => void;
}) {
  const [tallies, setTallies] = useState<Tally[]>([]);
  const [voted, setVoted] = useState<Set<string>>(() => readVoted());
  const [busy, setBusy] = useState<string | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);

  const key = `${vehicle.feedKey}:${vehicle.vehicleId}`;

  // Load current tallies when the panel opens. (The component is remounted per
  // vehicle via a `key`, so state starts fresh — no in-effect resets needed.)
  useEffect(() => {
    let alive = true;
    fetch(
      `/api/community?feed=${encodeURIComponent(vehicle.feedKey)}&vehicle=${encodeURIComponent(
        vehicle.vehicleId,
      )}`,
    )
      .then((r) => r.json())
      .then((d) => {
        if (alive) setTallies(d.statuses ?? []);
      })
      .catch(() => {});
    // Bring the panel into view (it can render below the fold on mobile).
    const raf = requestAnimationFrame(() => {
      panelRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    });
    return () => {
      alive = false;
      cancelAnimationFrame(raf);
    };
  }, [vehicle.feedKey, vehicle.vehicleId]);

  async function vote(status: string) {
    const voteKey = `${key}:${status}`;
    if (voted.has(voteKey) || busy) return;
    setBusy(status);
    // Optimistic: bump locally and mark voted so the UI feels instant.
    setTallies((cur) => {
      const found = cur.find((t) => t.status === status);
      const next = found
        ? cur.map((t) => (t.status === status ? { ...t, votes: t.votes + 1 } : t))
        : [...cur, { status, votes: 1 }];
      return [...next].sort((a, b) => b.votes - a.votes);
    });
    const nextVoted = new Set(voted).add(voteKey);
    setVoted(nextVoted);
    try {
      localStorage.setItem(VOTED_KEY, JSON.stringify([...nextVoted]));
    } catch {
      /* ignore */
    }
    try {
      const res = await fetch("/api/community", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          feed: vehicle.feedKey,
          vehicle: vehicle.vehicleId,
          status,
        }),
      });
      const data = await res.json();
      if (data.statuses) setTallies(data.statuses);
    } catch {
      /* keep optimistic value */
    } finally {
      setBusy(null);
    }
  }

  const totalVotes = tallies.reduce((s, t) => s + t.votes, 0);

  return (
    <div
      ref={panelRef}
      className="rounded-md border border-slate-200 p-3"
      data-testid="vehicle-status"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold text-slate-900">
            Conditions on {vehicle.label}
          </h2>
          <p className="text-[11px] text-slate-400">
            Tap to report · community-sourced
          </p>
        </div>
        <button
          onClick={onClose}
          aria-label="Close vehicle status"
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-sm text-slate-400 hover:bg-slate-100 hover:text-slate-700 md:h-8 md:w-8"
        >
          ✕
        </button>
      </div>

      {/* Current community reports, ranked by votes. */}
      {tallies.length > 0 ? (
        <ul className="mt-2 space-y-1" data-testid="status-tallies">
          {tallies.map((t) => {
            const def = STATUS_BY_ID[t.status];
            if (!def) return null;
            const pct = totalVotes ? Math.round((t.votes / totalVotes) * 100) : 0;
            return (
              <li
                key={t.status}
                data-testid="status-tally"
                className="flex items-center gap-2 text-sm"
              >
                <span className="w-28 shrink-0 truncate">
                  <span aria-hidden="true">{def.icon}</span> {def.label}
                </span>
                <span className="relative h-2 flex-1 overflow-hidden rounded-full bg-slate-100">
                  <span
                    className="absolute inset-y-0 left-0 rounded-full bg-blue-500"
                    style={{ width: `${pct}%` }}
                  />
                </span>
                <span
                  className="w-12 shrink-0 text-right tabular-nums text-slate-600"
                  data-testid="status-votes"
                >
                  {t.votes} {t.votes === 1 ? "vote" : "votes"}
                </span>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="mt-2 text-xs text-slate-400">
          No reports yet — be the first to share how it is.
        </p>
      )}

      {/* Report / vote chips. */}
      <div className="mt-3 flex flex-wrap gap-1.5" data-testid="status-options">
        {STATUSES.map((s) => {
          const has = voted.has(`${key}:${s.id}`);
          return (
            <button
              key={s.id}
              type="button"
              onClick={() => vote(s.id)}
              disabled={has || busy === s.id}
              data-testid="status-vote"
              data-status={s.id}
              aria-pressed={has}
              title={has ? "You reported this" : `Report "${s.label}"`}
              className={`flex items-center gap-1 rounded-full border px-3 py-1.5 text-xs font-medium transition-colors disabled:opacity-100 ${
                has
                  ? s.tone
                  : "border-slate-300 text-slate-700 hover:border-blue-500 hover:text-blue-600"
              }`}
            >
              <span aria-hidden="true">{s.icon}</span>
              {s.label}
              {has && <span aria-hidden="true"> ✓</span>}
            </button>
          );
        })}
      </div>
    </div>
  );
}
