import { Navigate, type RouteObject } from "react-router";
import { AccountSecurityPage } from "../account/AccountSecurityPage";
import { AuthLayout } from "../auth/AuthLayout";
import { EnrollPage } from "../auth/EnrollPage";
import { LoginPage } from "../auth/LoginPage";
import { AUTH_PATHS } from "../auth/nextPath";
import { RequireAuth } from "../auth/RequireAuth";
import { SetupPage } from "../auth/SetupPage";
import { AddNodePage } from "../nodes/AddNodePage";
import { NodePage } from "../nodes/NodePage";
import { NodesPage } from "../nodes/NodesPage";
import { ProjectPage } from "../projects/ProjectPage";
import { ProjectsPage } from "../projects/ProjectsPage";
import { CallbackPage } from "../github/CallbackPage";
import { NewFromGitHubPage } from "../github/NewFromGitHubPage";
import { CALLBACK_PATH, PICK_REPO_PATH } from "../github/paths";
import { ActivityPage } from "../jobs/ActivityPage";
import { OldJobAddress } from "../jobs/OldJobAddress";
import { INVITE_PATH } from "../members/api";
import { InvitePage } from "../members/InvitePage";
import { SettingsPage } from "../settings/SettingsPage";
import { UpdatesPage } from "../packages/UpdatesPage";
import { AppShell } from "../shell/AppShell";
import { SessionFallback } from "../shell/SessionFallback";
import { NotFound } from "../shell/NotFound";
import { PageShell } from "../shell/PageShell";
import { RouteError } from "../shell/RouteError";
import { LEGACY_REDIRECTS, PAGES } from "./navigation";
import { LEGAL_PATH } from "../legal/paths";

export const routes: RouteObject[] = [
  {
    element: <AuthLayout />,
    errorElement: <RouteError />,
    children: [
      { path: AUTH_PATHS.login.slice(1), element: <LoginPage /> },
      { path: AUTH_PATHS.setup.slice(1), element: <SetupPage /> },
      { path: AUTH_PATHS.enroll.slice(1), element: <EnrollPage /> },
      { path: INVITE_PATH.slice(1), element: <InvitePage /> },
    ],
  },
  {
    path: "/",
    element: (
      <RequireAuth fallback={(state) => <SessionFallback state={state} />}>
        <AppShell />
      </RequireAuth>
    ),
    errorElement: <RouteError />,
    children: [
      {
        // Page errors render inside the shell so navigation keeps working.
        errorElement: <RouteError />,
        children: [
          ...Object.values(PAGES)
            .filter(
              (p) =>
                p.key !== "accountSecurity" &&
                p.key !== "nodes" &&
                p.key !== "projects" &&
                p.key !== "settings" &&
                p.key !== "updates" &&
                p.key !== "activity",
            )
            .map((p) =>
              p.path === "/"
                ? { index: true, element: <PageShell page={p.key} /> }
                : { path: p.path.slice(1) + "/*", element: <PageShell page={p.key} /> },
            ),
          { path: PAGES.accountSecurity.path.slice(1) + "/*", element: <AccountSecurityPage /> },
          { path: PAGES.updates.path.slice(1), element: <UpdatesPage /> },
          { path: PAGES.activity.path.slice(1), element: <ActivityPage /> },
          { path: `${PAGES.activity.path.slice(1)}/approvals`, element: <ActivityPage tab="approvals" /> },
          { path: PAGES.nodes.path.slice(1), element: <NodesPage /> },
          { path: `${PAGES.nodes.path.slice(1)}/new`, element: <AddNodePage /> },
          { path: `${PAGES.nodes.path.slice(1)}/:id/*`, element: <NodePage /> },
          { path: PAGES.projects.path.slice(1), element: <ProjectsPage /> },
          { path: PICK_REPO_PATH.slice(1), element: <NewFromGitHubPage /> },
          { path: `${PAGES.projects.path.slice(1)}/:id/*`, element: <ProjectPage /> },
          { path: PAGES.settings.path.slice(1) + "/*", element: <SettingsPage /> },
          { path: CALLBACK_PATH.slice(1), element: <CallbackPage /> },
          // The package lists are large and rarely read: loaded only when the page is opened.
          {
            path: LEGAL_PATH.slice(1),
            lazy: () => import("../legal/LegalPage").then((m) => ({ Component: m.LegalPage })),
          },
          ...(import.meta.env.DEV
            ? [
                {
                  path: "__dev/components",
                  lazy: () => import("../dev/ComponentGallery").then((m) => ({ Component: m.ComponentGallery })),
                },
              ]
            : []),
          { path: "jobs/:id", element: <OldJobAddress /> },
          // Old direction-B addresses (decision 0037) land on their new page instead of 找不到頁面.
          ...Object.entries(LEGACY_REDIRECTS).map(([from, to]) => ({
            path: from.slice(1) + "/*",
            element: <Navigate to={to} replace />,
          })),
          { path: "*", element: <NotFound /> },
        ],
      },
    ],
  },
];
