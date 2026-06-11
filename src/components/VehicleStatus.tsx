"use client";

import { useEffect, useRef, useState } from "react";
import { STATUSES, STATUS_BY_ID } from "@/lib/communityStatus";

const VOTED_KEY = "mytransit.cstatus.voted.v3";
// Mirror the server's vote window: after this, a rider may re-affirm a status.
const VOTE_WINDOW_MS = 20 * 60 * 1000;

export interface SelectedVehicle {
  feedKey: string;
  vehicleId: string;
  label: string;
}

interface Tally {
  status: string;
  votes: number;
}

/** This device's own vote, keyed by `feed:vehicle:status`: when it was cast
 *  and the token identifying it on the server (so it can be undone). */
interface VotedEntry {
  t: number;
  token: string;
}

/** A throwaway id for one vote, so the device can later undo *its* vote. */
function makeToken(): string {
  return (
    Date.now().toString(36) + Math.random().toString(36).slice(2, 8)
  );
}

function readVotedMap(): Record<string, VotedEntry> {
  try {
    const raw = localStorage.getItem(VOTED_KEY);
    const o = raw ? JSON.parse(raw) : {};
    if (!o || typeof o !== "object" || Array.isArray(o)) return {};
    const out: Record<string, VotedEntry> = {};
    for (const [k, v] of Object.entries(o)) {
      if (v && typeof v === "object" && typeof (v as VotedEntry).t === "number") {
        out[k] = v as VotedEntry;
      }
    }
    return out;
  } catch {
    return {};
  }
}

/** Vote keys still within the window, mapped to their server token. The chip
 *  shows as "voted" while present, and re-enables once the entry ages out. */
function recentVotedMap(): Map<string, string> {
  const map = readVotedMap();
  const now = Date.now();
  const out = new Map<string, string>();
  for (const [k, v] of Object.entries(map)) {
    if (now - v.t < VOTE_WINDOW_MS) out.set(k, v.token);
  }
  return out;
}

/** Record a vote locally, pruning entries that have aged out of the window. */
function persistVote(voteKey: string, token: string) {
  try {
    const map = readVotedMap();
    const now = Date.now();
    for (const k of Object.keys(map)) {
      if (now - map[k].t >= VOTE_WINDOW_MS) delete map[k];
    }
    map[voteKey] = { t: now, token };
    localStorage.setItem(VOTED_KEY, JSON.stringify(map));
  } catch {
    /* ignore */
  }
}

/** Forget this device's vote for a key (used when undoing). */
function forgetVote(voteKey: string) {
  try {
    const map = readVotedMap();
    delete map[voteKey];
    localStorage.setItem(VOTED_KEY, JSON.stringify(map));
  } catch {
    /* ignore */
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
  // Map of this device's votes: `feed:vehicle:status` -> server token.
  const [voted, setVoted] = useState<Map<string, string>>(() =>
    recentVotedMap(),
  );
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

  // Toggle this device's vote for a status: first tap reports it, tapping the
  // same (already-voted) chip again undoes it — handy for accidental taps.
  async function toggleVote(status: string) {
    const voteKey = `${key}:${status}`;
    if (busy) return;
    const existingToken = voted.get(voteKey);
    setBusy(status);

    if (existingToken !== undefined) {
      // Undo: drop one vote optimistically, then tell the server.
      setTallies((cur) =>
        cur
          .map((t) => (t.status === status ? { ...t, votes: t.votes - 1 } : t))
          .filter((t) => t.votes > 0)
          .sort((a, b) => b.votes - a.votes),
      );
      const nextVoted = new Map(voted);
      nextVoted.delete(voteKey);
      setVoted(nextVoted);
      forgetVote(voteKey);
      try {
        const res = await fetch("/api/community", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            feed: vehicle.feedKey,
            vehicle: vehicle.vehicleId,
            status,
            token: existingToken,
            undo: true,
          }),
        });
        const data = await res.json();
        if (data.statuses) setTallies(data.statuses);
      } catch {
        /* keep optimistic value */
      } finally {
        setBusy(null);
      }
      return;
    }

    // Report: bump locally and mark voted so the UI feels instant.
    const token = makeToken();
    setTallies((cur) => {
      const found = cur.find((t) => t.status === status);
      const next = found
        ? cur.map((t) => (t.status === status ? { ...t, votes: t.votes + 1 } : t))
        : [...cur, { status, votes: 1 }];
      return [...next].sort((a, b) => b.votes - a.votes);
    });
    const nextVoted = new Map(voted).set(voteKey, token);
    setVoted(nextVoted);
    persistVote(voteKey, token);
    try {
      const res = await fetch("/api/community", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          feed: vehicle.feedKey,
          vehicle: vehicle.vehicleId,
          status,
          token,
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
            Tap to report · tap again to undo · last 20 min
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
              onClick={() => toggleVote(s.id)}
              disabled={busy === s.id}
              data-testid="status-vote"
              data-status={s.id}
              aria-pressed={has}
              title={has ? "You reported this — tap to undo" : `Report "${s.label}"`}
              className={`flex items-center gap-1 rounded-full border px-3 py-1.5 text-xs font-medium transition-colors disabled:opacity-60 ${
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
