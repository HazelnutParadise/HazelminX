import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { beforeAll, describe, expect, it } from "vite-plus/test";
import { ShellStatusContext, type ShellStatus } from "../app/shellStatus";
import { initI18n } from "../i18n";
import { TopBar } from "./TopBar";

beforeAll(() => {
  initI18n("zh-TW");
});

const topBar = (status: ShellStatus) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <ShellStatusContext.Provider value={status}>
          <TopBar />
        </ShellStatusContext.Provider>
      </MemoryRouter>
    </QueryClientProvider>,
  );

describe("TopBar", () => {
  it("signed out: only the brand, theme and language", () => {
    topBar({ signedOut: true });
    expect(screen.getByRole("link", { name: "HazelminX 首頁" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "切換成淺色" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "語言" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "搜尋或下指令" })).toBeNull();
    expect(screen.queryByRole("link", { name: /要處理的事/ })).toBeNull();
    expect(screen.queryByRole("link", { name: "終端機" })).toBeNull();
    expect(screen.queryByRole("button", { name: "帳號" })).toBeNull();
  });

  it("hides the jobs and attention counts while they are unknown or zero", () => {
    topBar({ jobs: 0 });
    expect(screen.getByRole("link", { name: "進行中的工作" })).toHaveAttribute("href", "/activity");
    expect(screen.getByRole("link", { name: "要處理的事" })).toHaveAttribute("href", "/monitoring");
    expect(screen.queryByText("0")).toBeNull();
  });

  it("counts running jobs and open problems, and has no global terminal", () => {
    topBar({ jobs: 2, attention: 3 });
    expect(screen.getByRole("link", { name: /進行中的工作 · / })).toHaveTextContent("2");
    expect(screen.getByRole("link", { name: /要處理的事 · / })).toHaveTextContent("3");
    expect(screen.queryByRole("link", { name: "終端機" })).toBeNull();
  });

  it("names the signed-in user on the account button", () => {
    topBar({ user: { name: "tim", role: "擁有者" } });
    expect(screen.getByRole("button", { name: "TI · tim · 擁有者" })).toHaveTextContent(/^TI$/);
  });
});
