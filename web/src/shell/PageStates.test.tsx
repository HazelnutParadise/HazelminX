import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vite-plus/test";
import { ApiError } from "../api/client";
import { initI18n } from "../i18n";
import { setAccountTimeZone } from "../lib/time";
import { LoadFailure, OfflineBanner, PageSkeleton, PartialNote, StaleNote } from "./PageStates";

beforeAll(() => {
  initI18n("zh-TW");
  setAccountTimeZone("Asia/Taipei");
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const down = () =>
  new ApiError({ status: 0, code: "NETWORK_ERROR", message: "Failed to fetch", raw: "TypeError: Failed to fetch" });

describe("page states (UI-007)", () => {
  it("a page that could not load names what it could not read, what is unaffected, and offers a retry", () => {
    const onRetry = vi.fn();
    render(
      <LoadFailure
        title="讀不到專案清單"
        error={down()}
        impact="專案本身不受影響，還在主機上運作。"
        onRetry={onRetry}
      />,
    );
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("讀不到專案清單");
    expect(alert).toHaveTextContent("連不上 HazelminX 伺服器。");
    expect(alert).toHaveTextContent("專案本身不受影響，還在主機上運作。");
    expect(alert).toHaveTextContent("確認這台電腦連得到 HazelminX 伺服器");
    fireEvent.click(screen.getByRole("button", { name: "再試一次" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("a failure that is not from the API is shown as it is, not as an empty page", () => {
    render(<LoadFailure title="讀不到主機清單" error={new TypeError("x is not a function")} />);
    expect(screen.getByRole("alert")).toHaveTextContent("TypeError: x is not a function");
  });

  it("data that could not be refreshed carries the time it was read", () => {
    render(<StaleNote readAt={Date.parse("2026-11-29T06:02:09Z")} error={down()} />);
    const note = screen.getByRole("status");
    expect(note).toHaveTextContent("更新失敗 · 畫面上是 14:02:09 讀到的資料");
    expect(note).toHaveTextContent("畫面上的資料可能已經過時。");
  });

  it("without a read time it says so instead of inventing one", () => {
    render(<StaleNote readAt={0} error={down()} />);
    expect(screen.getByRole("status")).toHaveTextContent("更新失敗 · 畫面上是先前讀到的資料");
  });

  it("a partial result names what is missing and says missing is not zero", () => {
    render(<PartialNote missing="2 個專案的環境" error={down()} />);
    const note = screen.getByRole("status");
    expect(note).toHaveTextContent("只顯示一部分 · 讀不到2 個專案的環境");
    expect(note).toHaveTextContent("讀不到的部分沒有顯示，不代表沒有或是零。");
  });

  it("the offline banner follows the browser's connection and says the hosts are not affected", () => {
    const onLine = vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
    render(<OfflineBanner />);
    expect(screen.queryByRole("status")).toBeNull();
    onLine.mockReturnValue(false);
    act(() => void window.dispatchEvent(new Event("offline")));
    expect(screen.getByRole("status")).toHaveTextContent("這台電腦離線了");
    expect(screen.getByRole("status")).toHaveTextContent("主機不受影響。");
    onLine.mockReturnValue(true);
    act(() => void window.dispatchEvent(new Event("online")));
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("a load that takes over 10 s says it is unusual, so waiting is not read as empty", () => {
    vi.useFakeTimers();
    render(<PageSkeleton delayMs={400} />);
    act(() => void vi.advanceTimersByTime(500));
    expect(screen.getByRole("status")).not.toHaveTextContent("比平常久");
    act(() => void vi.advanceTimersByTime(10_000));
    expect(screen.getByRole("status")).toHaveTextContent("比平常久。HazelminX 伺服器還沒回應，會繼續等。");
  });
});
