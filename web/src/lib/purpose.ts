/**
 * Purpose levels of hosts and project environments (addendum 03 mechanism three, ROB-005). The values are
 * Core's (core/internal/purpose); "" means nobody labelled the resource.
 */
export const PURPOSE = { production: "production", test: "test", experimental: "experimental" } as const;
export type PurposeLevel = (typeof PURPOSE)[keyof typeof PURPOSE];

/** Levels from strictest to least strict. */
export const PURPOSE_LEVELS: PurposeLevel[] = [PURPOSE.production, PURPOSE.test, PURPOSE.experimental];

/** The level `value` names, or null when it is empty or not a level this version knows. */
export function purposeOf(value: string | null | undefined): PurposeLevel | null {
  return PURPOSE_LEVELS.includes(value as PurposeLevel) ? (value as PurposeLevel) : null;
}
