# 129 — 使用者看到的介面是靛藍配色，深淺兩種主題的文字都看得清楚

**Epic:** 設計系統（`epic:design`）
**User Story:** 使用者可以在一致的介面完成日常管理
**Milestone:** M1 單機主機管理
**Blocked by:** —
**規格章節:** 07｜介面與操作體驗
**Issue:** [#193](https://github.com/HazelnutParadise/hazelminx/issues/193)

## What it delivers

前端的顏色從榛果色與暖炭黑換成 `DESIGN.md` 的靛藍與冷色中性色（決策 0038）。只換顏色，不動版面；版面在票 130。

要改的地方：

- `web/src/styles/theme-hazelminx.css`：Kumo 的品牌、焦點、連結、底色、邊框、狀態色 token，以及平台自己的 `--hx-*` token（單色漸層 `--hx-q1..q5`、按鈕文字色）。`--hx-hazel-ink` 改名為 `--hx-accent-ink`，引用處一起改。
- 同一個檔案裡對 Kumo 主要按鈕與危險按鈕的覆寫（決策 0013）：目前是照榛果底配深字調的，改成靛藍底 `accent-fill` 與深紅底 `danger-fill` 配白字，並重新量對比。
- `web/src/shell/shell.css`、`web/src/nodes/nodes.css`：寫死的榛果色值改用 token。
- `web/public/favicon.svg`：改成靛藍。
- 圖表的四個序列色不換。

## Acceptance criteria

- [x] 深色與淺色主題的每個顏色 token 都等於 `DESIGN.md` Colors 表的值；`web/src` 與 `web/public` 裡搜不到 `#D9A066`、`#8F5B23` 和其他方向 B 的色值。
- [x] `web/src` 的樣式檔沒有寫死的強調色或狀態色，一律用 token。
- [x] 主要按鈕是靛藍底配白字，危險按鈕是深紅底配白字；深淺兩種主題下，`web/e2e/scan.ts` 的 `contrastIssues` 量到的對比都 ≥ 4.5:1。
- [x] `web/e2e/shell-scan.spec.ts` 與其他用到 `scanIssues` 的 e2e 在深淺兩種主題都通過，沒有對比或版面問題。
- [x] 焦點環、目前所在的導覽項、連結、選中的分頁都是靛藍；「進行中」的狀態仍配實心方塊與文字，和強調色分得出來。
- [x] 瀏覽器分頁上的小圖示是靛藍。
- [x] 實際開啟主機清單、專案頁、登入頁，深淺兩種主題各看一次渲染結果，附截圖。

## Delivery record

需求 ID → 變更 → 測試環境 → 正常與失敗案例 → 證據 → 未驗證部分，依規格第 46.4 節填寫於 PR。

## Notes

- 這張票沒有新的需求 ID，依據是決策 0038 與 `DESIGN.md` 的 Colors。
- 決策 0013 的覆寫方式（在較早的 layer 用 `!important` 重設 emphasis 變數）不用換，只換它設定的顏色。axe-core 量不到這顆按鈕的對比，要用 `web/e2e/scan.ts` 的 `contrastIssues`。
- 主題名稱 `data-theme="hazelminx"` 與檔名 `theme-hazelminx.css` 是產品名，不用改。
- 實作（PR 見 issue #193）：Kumo 的 brand 當文字與線條色（tertiary），按鈕與徽章底色另開 `--hx-accent-fill`、`--hx-danger-fill`，因為深色 tertiary `#8B8DF8` 配白字對比不夠。儲存列快捷鍵提示原本有 0.85 透明度，在靛藍底只有 4.32:1，拿掉透明度。`shell-flows.spec.ts` 的底色斷言改成新的 neutral 值。
- `DESIGN.md` 的資訊架構段落仍寫「作業系統與日誌用中性灰（深色 #C4BDB0、淺色 #3B362F）」，這是方向 B 的暖灰，Colors 表沒有列它。`--hx-os` 暫照這段原值，待設計端決定換成冷灰。
- 靛藍和「進行中」的藍色色相接近。實作時留意兩者同時出現的畫面（工作面板、部署紀錄）是否分得出來，分不出來就回報成設計缺口。
