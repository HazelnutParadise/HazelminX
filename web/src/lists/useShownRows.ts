import { useState } from "react";

/** Rows a table draws at a time when the whole list is in memory. */
export const ROWS_STEP = 200;

/**
 * Draws a list that was read whole in steps (UI-012): the first `step` rows, then `step` more on demand. A
 * list of ten thousand rows is in memory but not ten thousand table rows in the page. `resetKey` is whatever
 * decides which rows these are (the filters); when it changes the table starts from the top again.
 */
export function useShownRows<T>(rows: T[], resetKey = "", step = ROWS_STEP) {
  // The count belongs to one set of filters: under another key it counts as not set, so no effect is needed
  // to reset it and no frame is drawn with the old count.
  const [state, setState] = useState({ key: resetKey, count: step });
  const count = state.key === resetKey ? state.count : step;
  const shown = rows.length > count ? rows.slice(0, count) : rows;
  return {
    shown,
    /** Draws the next step; absent when every row is drawn. */
    more: rows.length > count ? () => setState({ key: resetKey, count: count + step }) : undefined,
  };
}
