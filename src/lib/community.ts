import { recordTimedVote, readTimedVotes, removeTimedVote } from "./cache";
import { STATUS_IDS, isValidStatus } from "./communityStatus";

/**
 * Crowd-sourced, ephemeral vehicle conditions. Each rider tap is a timestamped
 * vote; only votes from the last WINDOW count, so a condition that's no longer
 * true (e.g. "crowded" before a busy stop) naturally fades out instead of
 * lingering. Votes are kept in a Redis sorted set keyed per vehicle (score =
 * vote time), pruned on read, and the key expires once nobody re-affirms.
 */

// How long a single vote "counts" for. Conditions change over a few stops, so
// keep the window short-ish.
const WINDOW_SECONDS = 20 * 60;

const keyFor = (feedKey: string, vehicleId: string) =>
  `cs:v2:${feedKey}:${vehicleId}`;

export interface StatusTally {
  status: string;
  votes: number;
}

/** Recent statuses for a vehicle (within the window), most-voted first. */
export async function getStatuses(
  feedKey: string,
  vehicleId: string,
): Promise<StatusTally[]> {
  const since = Date.now() - WINDOW_SECONDS * 1000;
  const members = await readTimedVotes(keyFor(feedKey, vehicleId), since);
  const counts: Record<string, number> = {};
  for (const m of members) {
    const status = m.split("|")[0];
    if (isValidStatus(status)) counts[status] = (counts[status] ?? 0) + 1;
  }
  return STATUS_IDS.filter((id) => (counts[id] ?? 0) > 0)
    .map((id) => ({ status: id, votes: counts[id] }))
    .sort((a, b) => b.votes - a.votes);
}

/**
 * Record a (time-stamped) vote for a status and return the updated tallies.
 * `token` is a client-supplied id so the same device can later undo *its* vote
 * (member = `status|token`); a server-side fallback is used if none is given.
 */
export async function voteStatus(
  feedKey: string,
  vehicleId: string,
  status: string,
  token?: string,
): Promise<StatusTally[]> {
  if (!isValidStatus(status)) throw new Error("unknown status");
  const now = Date.now();
  const id = (token || Math.random().toString(36).slice(2, 10)).replace(
    /\|/g,
    "",
  );
  const member = `${status}|${id}`;
  await recordTimedVote(keyFor(feedKey, vehicleId), member, now, WINDOW_SECONDS);
  return getStatuses(feedKey, vehicleId);
}

/** Undo a device's own vote for a status and return the updated tallies. */
export async function unvoteStatus(
  feedKey: string,
  vehicleId: string,
  status: string,
  token: string,
): Promise<StatusTally[]> {
  if (!isValidStatus(status)) throw new Error("unknown status");
  const member = `${status}|${token.replace(/\|/g, "")}`;
  await removeTimedVote(keyFor(feedKey, vehicleId), member);
  return getStatuses(feedKey, vehicleId);
}
