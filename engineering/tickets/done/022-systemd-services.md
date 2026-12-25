# 022 — 維運者可以管理 systemd 服務、計時器與其設定檔

**Epic:** 主機管理（`epic:host`）  
**User Story:** 維運者可以管理作業系統  
**Milestone:** M1 單機主機管理  
**Blocked by:** 012 維運者可以執行需要高權限的固定動作，而 Agent 主程序維持低權限  
**規格章節:** 10｜主機、套件、服務與網路  
**Issue:** [#22](https://github.com/HazelnutParadise/hazelminx/issues/22)  

## What it delivers

這張票是索引，自己不交付內容，四張子票都完成時關閉。拆分原因：執行器的動作以 root 執行，要單獨審查並在 systemd 容器裡驗證；改設定檔牽涉備份與還原，和啟停分開。

| 項目 | 子票 |
|---|---|
| **SYS-004** 執行器：清單、相依、固定的啟停動作 | 022.1 |
| **SYS-004** Agent 與 Core：API、變更計畫、稽核 | 022.2 |
| **SYS-005** 修改服務設定 | 022.3 |
| **SYS-004**、**SYS-005** 的畫面 | 022.4 |

## Delivery record

需求 ID → 變更 → 測試環境 → 正常與失敗案例 → 證據 → 未驗證部分，依規格第 46.4 節填寫於 PR。
