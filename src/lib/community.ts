import { incrField, readFields } from "./cache";
import { STATUS_IDS, isValidStatus } from "./communityStatus";

/**
 * Crowd-sourced, ephemeral vehicle conditions. Each rider tap is a vote for a
 * status; we tally votes per status per vehicle in a Redis hash with a TTL, so
 * stale conditions disappear on their own. Vote counts are stored atomically.
 */

// A condition is only relevant for a while; let it expire if nobody re-affirms.
const TTL_SECONDS = 45 * 60;

const keyFor = (feedKey: string, vehicleId: string) =>
  `cs:v1:${feedKey}:${vehicleId}`;

export interface StatusTally {
  status: string;
  votes: number;
}

/** Current statuses for a vehicle, most-voted first. */
export async function getStatuses(
  feedKey: string,
  vehicleId: string,
): Promise<StatusTally[]> {
  const fields = await readFields(keyFor(feedKey, vehicleId));
  return STATUS_IDS.filter((id) => (fields[id] ?? 0) > 0)
    .map((id) => ({ status: id, votes: fields[id] }))
    .sort((a, b) => b.votes - a.votes);
}

/** Add a vote for a status and return the updated tallies. */
export async function voteStatus(
  feedKey: string,
  vehicleId: string,
  status: string,
): Promise<StatusTally[]> {
  if (!isValidStatus(status)) throw new Error("unknown status");
  await incrField(keyFor(feedKey, vehicleId), status, TTL_SECONDS);
  return getStatuses(feedKey, vehicleId);
}
