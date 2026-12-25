import { Sidebar } from "@cloudflare/kumo/components/sidebar";
import { Outlet, useNavigation } from "react-router";
import { useTranslation } from "react-i18next";
import { PAGES } from "../app/navigation";
import { useShellStatus } from "../app/shellStatus";
import { HostBar } from "../components/HostBar";
import { useMediaQuery } from "./useMediaQuery";
import { DegradationBanner } from "./DegradationBanner";
import { OfflineBanner, PageSkeleton } from "./PageStates";
import { SideNav } from "./SideNav";
import { TopBar } from "./TopBar";
import "./shell.css";

/** Up to this width the sidebar is gone and a button in the top bar opens it (DESIGN.md Layout). */
export const MOBILE_QUERY = "(max-width: 900px)";

export function AppShell() {
  const { t } = useTranslation();
  const status = useShellStatus();
  const navigation = useNavigation();
  const mobile = useMediaQuery(MOBILE_QUERY);

  return (
    <div className="hx-shell">
      <a className="hx-skip" href="#main">
        {t("shell.skipToContent")}
      </a>
      <TopBar mobile={mobile} />
      <DegradationBanner />
      {status.unreachableHosts && status.unreachableHosts.length > 0 && (
        <HostBar
          hosts={status.unreachableHosts}
          allHref={`${PAGES.nodes.path}?status=unreachable`}
          hostHref={(id) => `${PAGES.nodes.path}/${encodeURIComponent(id)}`}
        />
      )}
      {/* One tree for every width: <main> keeps its position, so crossing the phone breakpoint
          swaps only the navigation and never remounts the page (no lost input). */}
      <Sidebar.Provider
        className={mobile ? "hx-body hx-body--mobile" : "hx-body"}
        // Always open: the boards have no collapsed sidebar, and up to 900px the button in the top bar takes over.
        open
        collapsible="none"
        contained
        mobileBreakpoint={0}
      >
        {!mobile && <SideNav />}
        <main id="main" className="hx-main" tabIndex={-1}>
          <OfflineBanner />
          {navigation.state === "loading" && <PageSkeleton />}
          <Outlet />
        </main>
      </Sidebar.Provider>
    </div>
  );
}
