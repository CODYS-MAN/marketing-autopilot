import { formatInTimeZone, fromZonedTime } from "date-fns-tz";
import { z } from "zod";

/**
 * A recurring posting slot in the account's own timezone.
 * `days` uses 0 = Sunday … 6 = Saturday; empty/omitted = every day.
 */
export const PostingSlotSchema = z.object({
  time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use HH:MM (24h)"),
  days: z.array(z.number().int().min(0).max(6)).optional(),
});
export type PostingSlot = z.infer<typeof PostingSlotSchema>;
export const PostingSlotsSchema = z.array(PostingSlotSchema);

export interface SlotQuery {
  slots: PostingSlot[];
  timeZone: string;
  /** Start times already used by this account's variants. */
  taken: Date[];
  /** Earliest allowed slot is strictly after this instant (plus `leadMinutes`). */
  after: Date;
  /** Two posts on one account must be at least this far apart. Default 60. */
  minGapMinutes?: number;
  /** Minimum time between now and the slot so a reviewer has time to approve. Default 0. */
  leadMinutes?: number;
  /** Give up after this many days. Default 90. */
  horizonDays?: number;
}

export function isValidTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

function addDaysYmd(ymd: string, days: number): string {
  const [y, m, d] = ymd.split("-").map(Number) as [number, number, number];
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

function dowOfYmd(ymd: string): number {
  const [y, m, d] = ymd.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

/** Candidate slot instants in chronological order, starting at the local day of `after`. */
export function* slotCandidates(slots: PostingSlot[], timeZone: string, after: Date, horizonDays = 90): Generator<Date> {
  if (slots.length === 0) return;
  const sorted = [...slots].sort((a, b) => a.time.localeCompare(b.time));
  // Start a day early so slots that are "yesterday" locally but still in the future in UTC aren't missed.
  const startYmd = addDaysYmd(formatInTimeZone(after, timeZone, "yyyy-MM-dd"), -1);
  for (let i = 0; i <= horizonDays + 1; i++) {
    const ymd = addDaysYmd(startYmd, i);
    const dow = dowOfYmd(ymd);
    const seen = new Set<number>();
    for (const s of sorted) {
      if (s.days && s.days.length > 0 && !s.days.includes(dow)) continue;
      const at = fromZonedTime(`${ymd}T${s.time}:00`, timeZone);
      if (seen.has(at.getTime())) continue; // duplicate slot definitions / DST folds
      seen.add(at.getTime());
      yield at;
    }
  }
}

/** Next free slot for one account, or null if none within the horizon. */
export function nextFreeSlot(q: SlotQuery): Date | null {
  const gapMs = (q.minGapMinutes ?? 60) * 60_000;
  const earliest = q.after.getTime() + (q.leadMinutes ?? 0) * 60_000;
  const taken = q.taken.map((d) => d.getTime());
  for (const c of slotCandidates(q.slots, q.timeZone, q.after, q.horizonDays ?? 90)) {
    const t = c.getTime();
    if (t <= earliest) continue;
    if (taken.some((x) => Math.abs(x - t) < gapMs)) continue;
    return c;
  }
  return null;
}

/**
 * Slot `count` new posts for one account, each taking the next free slot.
 * Returns one Date (or null) per requested post.
 */
export function assignSlots(q: SlotQuery, count: number): (Date | null)[] {
  const taken = [...q.taken];
  const out: (Date | null)[] = [];
  for (let i = 0; i < count; i++) {
    const s = nextFreeSlot({ ...q, taken });
    out.push(s);
    if (s) taken.push(s);
  }
  return out;
}

/** Is `at` one of the account's configured slot times (used to warn on manual edits)? */
export function isOnSlot(at: Date, slots: PostingSlot[], timeZone: string): boolean {
  const hm = formatInTimeZone(at, timeZone, "HH:mm");
  const dow = Number(formatInTimeZone(at, timeZone, "i")) % 7; // ISO 1..7 (Mon..Sun) → 0..6 (Sun..Sat)
  return slots.some((s) => s.time === hm && (!s.days || s.days.length === 0 || s.days.includes(dow)));
}

/** Format an instant as the value of an <input type="datetime-local"> in the given timezone. */
export function toLocalInputValue(at: Date, timeZone: string): string {
  return formatInTimeZone(at, timeZone, "yyyy-MM-dd'T'HH:mm");
}

/** Parse an <input type="datetime-local"> value interpreted in the given timezone. */
export function fromLocalInputValue(value: string, timeZone: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(value)) return null;
  const d = fromZonedTime(value.length === 16 ? `${value}:00` : value, timeZone);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** Human label like "Wed 4 Nov, 18:00 (Europe/Madrid)". */
export function formatInAccountTz(at: Date, timeZone: string): string {
  return `${formatInTimeZone(at, timeZone, "EEE d MMM, HH:mm")} (${timeZone})`;
}
