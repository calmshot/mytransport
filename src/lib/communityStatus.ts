/**
 * Community vehicle-condition statuses (shared by the API + UI). Pure constants,
 * no server deps, so both client and server can import it.
 *
 * Riders tap a status to report/agree with it; each tap is a "vote". Others see
 * the statuses ranked by vote count. Reports are ephemeral (they describe the
 * vehicle right now) and expire server-side.
 */

export interface StatusDef {
  id: string;
  label: string;
  icon: string;
  /** Tailwind classes for the chip when active/voted. */
  tone: string;
}

export const STATUSES: StatusDef[] = [
  { id: "crowded", label: "Crowded", icon: "🧍", tone: "bg-red-100 text-red-700 border-red-300" },
  { id: "some_seats", label: "Some seats", icon: "💺", tone: "bg-amber-100 text-amber-700 border-amber-300" },
  { id: "not_crowded", label: "Not crowded", icon: "🪑", tone: "bg-emerald-100 text-emerald-700 border-emerald-300" },
  { id: "traffic", label: "Traffic jam", icon: "🚦", tone: "bg-orange-100 text-orange-700 border-orange-300" },
  { id: "delayed", label: "Delayed", icon: "⏰", tone: "bg-rose-100 text-rose-700 border-rose-300" },
  { id: "on_time", label: "On time", icon: "✅", tone: "bg-blue-100 text-blue-700 border-blue-300" },
];

export const STATUS_IDS: string[] = STATUSES.map((s) => s.id);

export const STATUS_BY_ID: Record<string, StatusDef> = Object.fromEntries(
  STATUSES.map((s) => [s.id, s]),
);

export function isValidStatus(id: string): boolean {
  return Object.prototype.hasOwnProperty.call(STATUS_BY_ID, id);
}
