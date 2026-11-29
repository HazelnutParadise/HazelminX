import { createContext, useContext, useEffect, type RefObject } from "react";

/** Where content inside a dialog says it holds typed input; DialogShell provides it. */
export const DirtyContext = createContext<RefObject<boolean> | null>(null);

/**
 * For content that keeps its own input state inside a dialog whose frame is rendered by a parent: tells the
 * frame whether something was typed, so the closing rule applies. The frame reads it when a close is tried.
 */
export function useDialogDirty(dirty: boolean) {
  const ref = useContext(DirtyContext);
  useEffect(() => {
    if (!ref) return;
    ref.current = dirty;
    return () => {
      ref.current = false;
    };
  }, [ref, dirty]);
}
