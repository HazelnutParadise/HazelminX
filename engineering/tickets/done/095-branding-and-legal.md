# 095 — 使用者看到的品牌是 HazelminX，法律與授權資訊仍可讀且來源正確

**Epic:** 基礎建設（`epic:foundation`）  
**User Story:** 使用者可以在一致的介面完成日常管理  
**Milestone:** M0 基礎與設計  
**Blocked by:** 005 使用者可以開啟 React 介面並切換語言與淺深色  
**規格章節:** 44｜遷移、授權與長期維護  
**Issue:** [#94](https://github.com/HazelnutParadise/hazelminx/issues/94)  

## What it delivers

Logo、favicon、登入頁、空畫面、錯誤頁、CLI 與郵件樣板改為 HazelminX；法律資訊頁列出 1Panel、Komodo 等來源與授權；NOTICE 與第三方授權清單由 CI 產生。

## Acceptance criteria

- [x] **UI-010** 使用者不會被品牌改造導向原廠購買、登入或更新服務。 — 完成條件：Logo、favicon、登入頁、郵件、CLI、空畫面及錯誤頁改為 HazelminX；法律資訊除外。 — 已完成：網頁介面的標題、favicon、登入頁、空畫面、錯誤頁都是 HazelminX；三個執行檔叫 `hazelminx-core`、`hazelminx-agent`、`hazelminx-privileged`。郵件樣板目前不存在（平台還沒有寄信功能），之後加入時受同一個檢查約束。檢查寫成測試 `web/src/legal/legal.test.tsx`「upstream brands in what users read」：兩個語系的所有字串、以及會進到打包結果的每一個原始檔，都不能出現上游產品名稱或購買用語；法律頁例外。
- [x] 搜尋不到導向原廠購買、登入或更新服務的入口 — 已完成：同一組測試另外檢查沒有任何字串連到上游網站。法律頁連到的是上游的原始碼倉庫（授權告知需要），不是購買、登入或更新服務，連結另開並帶 `noreferrer noopener`。
- [x] GPL-3.0 only／or-later 的最終宣告仍標待核定，不自行改寫 — 已完成：`NOTICE` 與法律頁都寫「以第 3 版單獨授權，還是第 3 版或之後的版本，目前還沒有決定；決定之前以 LICENSE（第 3 版）為準」。沒有改 `LICENSE`，也沒有在任何地方寫 only 或 or-later。

## Acceptance tests（第 42 章）

- **T-122** 搜尋使用者可見的上游品牌與購買入口。 → 換成 HazelminX；必要授權告知仍可讀且來源正確。 — 已驗證：上述測試；法律頁（`/legal`，帳號選單進入）列出 1Panel 與 Komodo Periphery 的版本、授權與用途，e2e `legal.spec.ts`。
- **T-123** 執行檔與安裝包來源、依賴及授權稽核。 → 固定版本、來源證據及必要聲明齊全，不混入未授權商業碼。 — 部分驗證：`scripts/licences/gen.py` 從鎖定檔產生 `NOTICE`、`THIRD_PARTY_LICENSES.md` 與法律頁的清單（Go 63 個、Rust 194 個、npm 114 個，都有版本與授權）；授權不在允許清單內就失敗；CI 的 `licences` 工作檢查三份檔案沒有過期。安裝包還不存在（票 013、037），所以「安裝包來源」沒有驗證。

## Delivery record

需求 ID → 變更 → 測試環境 → 正常與失敗案例 → 證據 → 未驗證部分，依規格第 46.4 節填寫於 PR。

## Notes

- **Go 模組的授權是從授權檔的文字判斷的**（Go 模組沒有授權欄位）。判斷不出來的會讓產生器失敗，不會默默寫成空白。一份授權檔裡有兩種授權時兩個都列出（例如 `BSD-2-Clause AND ISC`）。
- **Rust 的清單是鎖定檔裡所有 registry 套件**，包含只在某些平台或測試才用到的，比實際編進執行檔的多。
- **npm 只列非開發用的套件**。
- 允許清單在 `scripts/licences/gen.py` 的 `ALLOWED`。新增一種授權前要先讀過條文。
- 相依變動後要重跑 `python3 scripts/licences/gen.py` 並提交結果，否則 CI 的 `licences` 會失敗。
- 法律頁的位置設計稿沒有畫，放在帳號選單。

