# 133 — 對話框一打開，按鍵就留在對話框裡，不會跑到關閉鈕

**Epic:** 設計系統（`epic:design`）
**User Story:** 使用者可以在一致的介面完成日常管理
**Milestone:** M1 單機主機管理
**Blocked by:** —
**規格章節:** 07｜介面與操作體驗（7.1）
**Issue:** [#283](https://github.com/HazelnutParadise/HazelminX/issues/283)

## What it delivers

對話框打開或按 Tab 繞圈時，焦點當下就在對話框裡。機器再忙，打的字也不會跑到別的控制項。

## Acceptance criteria

- [x] 從 ⋯ 選單用鍵盤打開對話框，不用再按任何鍵，焦點就在第一個欄位；馬上打的字全部留在欄位裡。
  - e2e `dialog-focus.spec.ts`，開啟與關閉動畫各一次，每次重複六輪；Chromium、Firefox、WebKit 都通過。
- [x] Tab 與 Shift+Tab 繞過頭尾時留在對話框裡。
  - 同上，每輪先往回再往前各一次。
- [x] 關閉後焦點回到原本的按鈕。
  - 同上，每輪結尾的斷言。
- [x] 測試抓得到原本的問題。
  - 拿掉 `KeepFocusInside` 後，兩條在 Chromium 與 WebKit 都失敗（`first field` 不成立）；Firefox 沒有做這項對照。

## Notes

- 起因：main `a522da1` 只改設計檔，WebKit 的 `keyboard-daily.spec.ts:47`（@1440）卻失敗一次，`toBeDisabled()` 找不到元素。
- 原因：Base UI 在下一個畫面更新才把焦點移進對話框，Tab 碰到邊緣的隱形守門元素時也一樣，而且移動前不看焦點是不是已經到別處。那一格來得晚，就會把打字中的焦點搬走，Enter 按到關閉鈕，對話框關掉，後面的斷言自然找不到按鈕。
- 修在共用外框（`web/src/components/KeepFocusInside.tsx`），用 `DialogShell` 與 `AppDialog` 的對話框都涵蓋。測試沒有加等待或重試，而是把畫面更新故意變慢，讓晚到的移動一定會出現。
- 升級 `@base-ui/react` 時要重看：這段程式依賴它的 `data-base-ui-focus-guard` 屬性。
