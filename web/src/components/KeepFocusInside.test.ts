import { expect, test } from "vite-plus/test";

const sources = import.meta.glob<string>("../**/*.tsx", { query: "?raw", import: "default", eager: true });

test("every dialog keeps the focus inside from the moment it opens", () => {
  const dialogs = Object.entries(sources).filter(([, s]) => s.includes("<Dialog.Root"));
  expect(dialogs.length).toBeGreaterThan(3);
  const missing = dialogs.filter(([, s]) => !s.includes("<KeepFocusInside />")).map(([file]) => file);
  expect(missing).toEqual([]);
});
