# 124 — 一個步驟在對帳時反覆重跑超過上限後會停下來，轉成需要處理

**Epic:** 基礎建設（`epic:foundation`）
**User Story:** 磁碟快滿的節點不會讓同一個步驟無止盡重跑
**Milestone:** M1 單機主機管理
**Blocked by:** —
**規格章節:** 無（來自 2026-11-11 之前記在 AGENTS.md 的後續事項）
**Issue:** [#142](https://github.com/HazelnutParadise/hazelminx/issues/142)

## What it delivers

`jobs.Engine.Reconcile` 對「開始過、沒結束、可重試」的步驟每次都重跑，沒有次數上限。Agent 磁碟只剩一點空間時，開始紀錄寫得進去、結束紀錄寫不進去，同一步驟會一直重跑。在引擎加對帳重跑次數上限，超過就轉「需要處理」。

## Acceptance criteria

- [x] 同一步驟的對帳重跑次數有上限，超過後工作轉「需要處理」，並說明原因。 — 證據：`TestReconcileStopsRerunningAStepThatNeverRecordsItsEnd`（預設上限 3，錯誤碼 `RECONCILE_RERUN_LIMIT`，原因寫出步驟名與次數）；「從沒開始」的回報共用同一個上限：`TestReconcileStopsRerunningAStepTheExecutorSaysNeverBegan`
- [x] 重跑次數跨 Core 重新啟動仍然保留。 — 證據：次數存在工作文件的 `steps[].reconcileReruns`；同一條測試在第 2 次重跑後重開 Core，計數仍是 2
- [x] 有一條模擬結束紀錄一直寫不進去的測試。 — 證據：同上（步驟每次都回 `ErrDisconnected`，對帳每次回報「開始過、沒結束」）；重跑後正常結束不受影響：`TestReconcileRerunThatFinishesSucceeds`

## Delivery record

需求 ID → 變更 → 測試環境 → 正常與失敗案例 → 證據 → 未驗證部分，依規格第 46.4 節填寫於 PR。
