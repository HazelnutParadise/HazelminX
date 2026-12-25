import { useMutation } from "@tanstack/react-query";
import { useEffect, useRef, type RefObject } from "react";
import { useSession } from "../../auth/session";
import { AWAITING } from "../../jobs/paths";
import { powerApi } from "../api";
import type { UnitPlan } from "./api";

/** Approves a plan where it still needs that, and runs it. Pressing again after a failure never runs it twice. */
export function useRunPlan(onSent: (jobId: string) => void) {
  const approved = useRef(new Set<string>());
  const requestIds = useRef(new Map<string, string>());
  return useMutation({
    mutationFn: async (pl: UnitPlan) => {
      if (pl.state === AWAITING && !approved.current.has(pl.id)) {
        await powerApi.approve(pl.id, pl.digest);
        approved.current.add(pl.id);
      }
      if (!requestIds.current.has(pl.id)) requestIds.current.set(pl.id, crypto.randomUUID());
      return powerApi.execute(pl.id, pl.digest, requestIds.current.get(pl.id)!);
    },
    onSuccess: (r) => onSent(r.jobId),
  });
}

/** Whether this account can approve the plan: a high-risk one takes a global owner. Core decides again. */
export function useMayApprove(pl: UnitPlan | null | undefined): boolean {
  const session = useSession();
  if (!pl?.approval?.ownerRequired || pl.state !== AWAITING) return true;
  if (session.status !== "signed-in") return false;
  return session.session.assignments.some((a) => a.role === "owner" && a.scope.kind === "global");
}

/**
 * Moves the focus to the dialog's body when its screen changes: the button that was pressed is gone, and the
 * new screen is read out. The first screen keeps the focus the dialog gave it.
 */
export function useStepFocus(step: string): RefObject<HTMLDivElement | null> {
  const body = useRef<HTMLDivElement>(null);
  const shown = useRef(step);
  useEffect(() => {
    if (shown.current === step) return;
    shown.current = step;
    body.current?.focus();
  }, [step]);
  return body;
}
