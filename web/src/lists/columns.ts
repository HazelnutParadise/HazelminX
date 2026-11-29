/**
 * Columns of a background query's result. The lists Core can run in the background have their columns named
 * here; any other list falls back to the fields its rows carry, so a new list is shown instead of hidden.
 */
const COLUMNS: Record<string, string[]> = {
  jobs: ["kind", "state", "createdAt", "id"],
  users: ["username", "displayName", "status", "createdAt"],
  audit: ["at", "action", "actorName", "result"],
};

/** Columns shown first when a row has them; the rest follow in the order Core sent them. */
const FIRST = ["name", "displayName", "hostname", "kind", "state", "status", "createdAt", "id"];
/** Fields that identify a request, not the row: never worth a column. */
const NOISE = /(^requestId$|Hash$|Digest$)/;
const MAX_COLUMNS = 4;

export function isPlain(v: unknown): v is string | number | boolean {
  return typeof v === "string" || typeof v === "number" || typeof v === "boolean";
}

/**
 * The columns for the rows of `list`: its named columns, or, for a list without them, the fields whose value
 * is text, a number or yes/no in any row read so far (nested values and request identifiers left out).
 */
export function columnsOf(rows: Record<string, unknown>[], list?: string): string[] {
  const named = list ? COLUMNS[list] : undefined;
  if (named) return named;
  const seen = new Set<string>();
  for (const r of rows) for (const [k, v] of Object.entries(r)) if (isPlain(v) && !NOISE.test(k)) seen.add(k);
  const first = FIRST.filter((k) => seen.has(k));
  const rest = [...seen].filter((k) => !FIRST.includes(k));
  return [...first, ...rest].slice(0, MAX_COLUMNS);
}

/** Whether a field holds a time (Core names them `at` or `…At`). */
export function isTimeField(key: string): boolean {
  return key === "at" || /At$/.test(key);
}
