# 082 — 管理員可以監控 HazelminX 自己並輸出標準監控指標

**Epic:** 監控與告警（`epic:monitoring`）  
**User Story:** 管理員可以掌握平台與服務健康  
**Milestone:** M4 資料庫、AI、備份與監控  
**Blocked by:** 020 維運者可以查看主機資訊、資源指標與歷史趨勢  
**規格章節:** 29｜監控、GPU、事件與告警、31｜整體架構：每一部分負責什麼  
**Issue:** [#81](https://github.com/HazelnutParadise/hazelminx/issues/81)  

## What it delivers

這張票是索引，自己不交付內容，子票都在 `done/` 時一起關閉。拆分原因：WAF、Zentinel 與備份目的地還不存在，已經存在的元件可以先交付指標端點與分層健康。

| 項目 | 子票 |
|---|---|
| **MON-010** 受保護的指標端點；**MON-009**、**ARC-008** 的伺服器、資料庫、工作佇列與 Agent | 082.1 |
| **MON-009** 其餘元件、**MON-010** 追蹤資料、**ARC-008** 的畫面 | 082.2 |

## Delivery record

需求 ID → 變更 → 測試環境 → 正常與失敗案例 → 證據 → 未驗證部分，依規格第 46.4 節填寫於 PR。
