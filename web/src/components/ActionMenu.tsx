import { DropdownMenu } from "@cloudflare/kumo/components/dropdown";
import { DotsThreeIcon, LockIcon } from "@phosphor-icons/react";
import { useId } from "react";
import { useTranslation } from "react-i18next";

export interface MenuAction {
  key: string;
  label: string;
  onSelect: () => void;
  /** Removes or cuts off something: drawn in red, below a line, after every other entry. */
  danger?: boolean;
  /** Why the entry cannot be used now. It stays visible with a lock, and the reason is written in the menu. */
  locked?: string | null;
  /** Off without a reason to give, e.g. while permissions are still loading. */
  disabled?: boolean;
}

function Entry({ action: a, reasonId }: { action: MenuAction; reasonId?: string }) {
  return (
    <DropdownMenu.Item
      variant={a.danger ? "danger" : "default"}
      disabled={!!a.locked || a.disabled}
      onClick={a.onSelect}
      aria-describedby={reasonId}
    >
      {a.locked && <LockIcon size={14} aria-hidden="true" />}
      {a.label}
    </DropdownMenu.Item>
  );
}

/**
 * The 「⋯」 menu of a row or a page (DESIGN.md Components): a list of words, what removes something last and in
 * red. Up to 900px wide it comes up from the bottom of the screen, so it never runs off the side.
 */
export function ActionMenu({
  label,
  actions,
}: {
  /** Names what the menu is for. */ label: string;
  actions: MenuAction[];
}) {
  const { t } = useTranslation();
  const id = useId();
  if (actions.length === 0) return null;
  const plain = actions.filter((a) => !a.danger);
  const danger = actions.filter((a) => a.danger);
  const reasons = [...new Set(actions.flatMap((a) => (a.locked ? [a.locked] : [])))];
  const reasonId = (a: MenuAction) => (a.locked ? `${id}-${reasons.indexOf(a.locked)}` : undefined);
  return (
    <DropdownMenu>
      <DropdownMenu.Trigger
        render={
          <button type="button" className="hx-ib" aria-label={label} title={t("menu.more")}>
            <DotsThreeIcon size={18} aria-hidden="true" />
          </button>
        }
      />
      <DropdownMenu.Content align="end" className="hx-menu hx-menu--sheet">
        {plain.map((a) => (
          <Entry key={a.key} action={a} reasonId={reasonId(a)} />
        ))}
        {plain.length > 0 && danger.length > 0 && <DropdownMenu.Separator />}
        {danger.map((a) => (
          <Entry key={a.key} action={a} reasonId={reasonId(a)} />
        ))}
        {/* A menu may hold only its entries, and a screen reader stops only at those: it hears the reason as the
            description of the locked entry, and the line itself is for the eye. */}
        {reasons.map((r, i) => (
          <div key={r} id={`${id}-${i}`} className="hx-menu-note" aria-hidden="true">
            {r}
          </div>
        ))}
      </DropdownMenu.Content>
    </DropdownMenu>
  );
}
