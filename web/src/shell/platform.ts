import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { apiFetch } from "../api/client";
import type { components } from "../api/schema.gen";
import { useSession } from "../auth/session";

export type PlatformState = components["schemas"]["platformStateResponse"];

/** Platform.mode values the screens have their own sentence for (api.PlatformDBReadOnly, control.ModeSuperseded). */
export const PLATFORM_MODE = {
  databaseReadOnly: "database-read-only",
  controlSuperseded: "control-superseded",
} as const;

/** How often the platform state is read, so the bar appears and leaves without a reload. */
export const PLATFORM_REFRESH_MS = 10_000;

export const platformKeys = { state: ["platform-state"] as const };

/**
 * Whether the platform is degraded (ROB-004), read for every signed-in account. Undefined until the first
 * answer: unknown is not "healthy" and not "degraded".
 */
export function usePlatformState(): PlatformState | undefined {
  const session = useSession();
  const q = useQuery({
    queryKey: platformKeys.state,
    queryFn: ({ signal }) => apiFetch<PlatformState>("/management/v1/platform-state", { signal }),
    enabled: session.status === "signed-in",
    refetchInterval: PLATFORM_REFRESH_MS,
  });
  return q.data;
}

/**
 * The reason no change can be made right now, or null when changes are accepted. Write controls show it in
 * place of their own action, so a press is not answered with a refusal.
 */
export function usePlatformBlock(): string | null {
  const { t } = useTranslation();
  const state = usePlatformState();
  return state && !state.writable ? t("platform.blocked") : null;
}
