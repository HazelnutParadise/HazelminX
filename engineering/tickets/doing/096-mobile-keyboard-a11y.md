# 096 — 使用者可以在 360px 手機與只用鍵盤的情況完成日常操作

**Epic:** 品質與驗收（`epic:quality`）  
**User Story:** 驗收者可以證明功能沒有遺漏  
**Milestone:** M5 多節點、叢集、遷移與發布  
**Blocked by:** 017 使用者可以在主導覽、全域搜尋與工作中心之間完成日常操作  
**規格章節:** 07｜介面與操作體驗  
**Issue:** [#95](https://github.com/HazelnutParadise/hazelminx/issues/95)  

## What it delivers

響應式與鍵盤可達性驗收、焦點與危險按鈕防誤觸、WCAG 2.1 AA 審查。

## Acceptance criteria

- [ ] **UI-005** 使用者可以在手機、桌面與鍵盤操作完成日常管理。 — 完成條件：360px 寬度不隱藏主要操作；鍵盤可到達控制項；狀態不只靠顏色。
- [ ] （後續事項 2026-11-11）`web/` 的 e2e 與版面、無障礙掃描在 Safari 和 Firefox 也跑過；目前只在 Chromium 跑過。 — 已完成：`HAZELMINX_E2E_BROWSER` 選瀏覽器，CI 的 `web e2e` 改成 Chromium、Firefox、WebKit 各跑一次。WebKit 在本機跑過整套（211 條通過、4 條略過）。Firefox 在開發用的 Mac 上瀏覽器程序會當掉，以 CI 的結果為準，CI 三個都通過後才勾這一項。

## Acceptance tests（第 42 章）

- **T-117** 在 360px 手機與桌面只用鍵盤完成日常操作。 → 主要功能可達、焦點清楚、危險按鈕不誤觸。

## Delivery record

需求 ID → 變更 → 測試環境 → 正常與失敗案例 → 證據 → 未驗證部分，依規格第 46.4 節填寫於 PR。

## Notes

### 設計審查留下的項目

- 原型沒有做鍵盤走查與螢幕閱讀器朗讀；有可執行前端後，用 axe 與鍵盤實測 T-117。

### 跨瀏覽器執行的結果（2026-11-29）

- Safari 上才出現的版面問題：新增主機頁在 360px 寬時，「註冊碼只顯示這一次…」的狀態標籤不換行，頁面橫向多出 8px。狀態標籤現在在放不下時可以斷行（`web/src/components/system.css`）。
- 只適用 Chromium 的測試：Passkey 用的虛擬驗證器只有 Chromium 有，其他瀏覽器略過那一條；鍵盤測試在 WebKit 改按 Option+Tab，Safari 預設用這個鍵才會停在連結上。
- 版面掃描抓到橫向溢出時，會寫出是哪個元素。
- WebKit 整套跑兩次，其中一次「切換深淺色」那一條失敗（按了「切換成深色」之後仍是淺色），單獨重跑五次都通過。原因還沒查出來，先記在這裡。

### 設計缺口

1. **對話框邊緣的隱形按鈕（Safari）**：Base UI 在 Safari 把對話框前後兩個焦點守門元素標成 `role="button"`，沒有名稱，用來把 VoiceOver 的焦點導回對話框。VoiceOver 使用者在對話框邊緣會遇到兩個沒有名稱的按鈕。這是元件庫的做法，介面改不了；無障礙掃描排除了這兩個元素。
