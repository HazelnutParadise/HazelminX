import { DropdownMenu } from "@cloudflare/kumo/components/dropdown";
import { DotsThreeIcon, LockIcon } from "@phosphor-icons/react";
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

function Entry({ action: a }: { action: MenuAction }) {
  return (
    <DropdownMenu.Item
      variant={a.danger ? "danger" : "default"}
      disabled={!!a.locked || a.disabled}
      onClick={a.onSelect}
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
  if (actions.length === 0) return null;
  const plain = actions.filter((a) => !a.danger);
  const danger = actions.filter((a) => a.danger);
  const reasons = [...new Set(actions.flatMap((a) => (a.locked ? [a.locked] : [])))];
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
          <Entry key={a.key} action={a} />
        ))}
        {plain.length > 0 && danger.length > 0 && <DropdownMenu.Separator />}
        {danger.map((a) => (
          <Entry key={a.key} action={a} />
        ))}
        {reasons.map((r) => (
          <div key={r} className="hx-menu-note" role="note">
            {r}
          </div>
        ))}
      </DropdownMenu.Content>
    </DropdownMenu>
  );
}
