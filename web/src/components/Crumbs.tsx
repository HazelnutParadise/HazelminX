import type { ReactNode } from "react";
import { Link } from "react-router";

/** The path above a page's title: the list it belongs to, then this page (DESIGN.md 層級與麵包屑). */
export function Crumbs({ label, to, parent, here }: { label: string; to: string; parent: string; here?: ReactNode }) {
  return (
    <nav className="hx-crumbs" aria-label={label}>
      <Link to={to}>{parent}</Link>
      {here && (
        <>
          <span aria-hidden="true">/</span>
          <span aria-current="page">{here}</span>
        </>
      )}
    </nav>
  );
}
