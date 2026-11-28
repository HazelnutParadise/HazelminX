# 130 — 使用者在已經做好的畫面上看到新的九項側欄與單欄版面

**Epic:** 設計系統（`epic:design`）
**User Story:** 使用者可以在一致的介面完成日常管理
**Milestone:** M1 單機主機管理
**Blocked by:** 129 使用者看到的介面是靛藍配色，深淺兩種主題的文字都看得清楚
**規格章節:** 07｜介面與操作體驗（7.1）
**Issue:** [#194](https://github.com/HazelnutParadise/hazelminx/issues/194)

## What it delivers

已經做好的前端畫面是照方向 B 做的。這張票把它們改成方向 E 的版面（決策 0037、`design/redesign/ia.md`）：側欄九個入口，單欄內容，一頁只有一個主按鈕。只改版面與導覽，不加新功能，後端不動。

範圍是現在 `web/src` 裡已經有的畫面：

| 現有畫面 | 程式位置 | 對應畫板（`design/redesign/screens/`） |
|---|---|---|
| 外殼：側欄、頂列、手機導覽 | `web/src/shell/`、`web/src/app/navigation.ts`、`routes.tsx` | 每張畫板的外框 |
| 主機清單 | `web/src/nodes/NodesPage.tsx` | `E-Hosts` |
| 新增主機 | `web/src/nodes/AddNodePage.tsx`、`Enrollments.tsx` | `E-HostNew` |
| 主機詳細（概況、監控、磁碟） | `web/src/nodes/NodePage.tsx`、`monitor/`、`storage/` | `E-Host`、`E-HostOffline`、`E-HostDisks` |
| 專案清單 | `web/src/projects/ProjectsPage.tsx` | `E-Projects` |
| 專案詳細、部署、環境內容 | `web/src/projects/ProjectPage.tsx`、`Deploy.tsx`、`EnvironmentContent.tsx`、`UnitEditor.tsx` | `E-Project`、`E-ProjectDeploys`、`E-ProjectVars`、`E-ProjectSettings` |
| 帳號安全 | `web/src/account/AccountSecurityPage.tsx` | `E-Account` |
| 登入、首次設定 | `web/src/auth/` | `E-Login`、`E-Setup` |
| 空白、錯誤、找不到頁面 | `web/src/shell/PageStates.tsx`、`NotFound.tsx`、`RouteError.tsx` | `E-StateEmpty`、`E-StateError` |

還沒做的頁面（網站、資料庫、備份、監控、安全、活動等）由各自的畫面票照方向 E 做，不在這張票。

## Acceptance criteria

- [ ] 側欄是九個入口：首頁、專案、網站、資料庫、主機（子項：容器、排程、更新）、備份、監控、安全、活動；底部是擴充功能、設定、說明。Kubernetes、AI 模型、API 代理、物件儲存、主機服務不在側欄。
- [ ] 舊網址仍然到得了對應的新位置：`/events`、`/jobs`、`/iam`、`/app-store`、`/storage`、`/terminal`、`/logs`、`/analytics` 依決策 0037 的對照表轉到新頁面，不出現找不到頁面。
- [ ] 還沒做的入口點進去是明確的「還沒有這個功能」畫面，不是空白頁或錯誤頁。
- [ ] 上表每個畫面都是單欄內容，沒有右欄；每頁只有一個主按鈕，其他動作在分頁、列尾的「⋯」或「進階」。
- [ ] 表格最多六欄；360 寬時不需要左右捲動。
- [ ] 上表每個畫面和它對應的畫板比對過版面：1440、768、360 三種寬度、深淺兩種主題，附截圖。和畫板不同的地方逐項寫出原因。
- [ ] 改版之前能做的每個動作（主機的改名、維護、輪替憑證、撤銷、移除；專案的部署與編輯；兩步驟驗證的設定）改版後都還做得到，既有的單元測試與 e2e 全部通過。測試因為版面改動而要改的地方，逐項寫出改了什麼和為什麼。
- [ ] `web/e2e/scan.ts` 的 `scanIssues` 在上表每個畫面都沒有對比或版面問題。
- [ ] 鍵盤可以走完側欄、頂列搜尋與每頁的主按鈕；手機導覽和側欄是同一份項目。

## Delivery record

需求 ID → 變更 → 測試環境 → 正常與失敗案例 → 證據 → 未驗證部分，依規格第 46.4 節填寫於 PR。

## Notes

- 這張票沒有新的需求 ID。UI-001（主導覽）仍由原本擁有它的票負責，這張票只把已經做好的部分改成新架構。
- 和票 017（主導覽與外殼）的分工：017 負責外殼還沒做完的功能（搜尋結果的即時狀態、工作面板、降級列等），這張票只改已經有的外殼和頁面的版面。兩張票都會動 `web/src/shell/`，不要同時做。
- 畫板沒有的狀態（例如主機詳細的監控分頁）照 `DESIGN.md` 的版面規則做，並回報成設計缺口，由設計端補畫。
- 畫板的示例資料只是示意，欄位以現有 API 回的資料為準。
- 這張票偏大。開始做之前可以依上表拆成外殼、主機、專案、帳號與登入四張子票，外殼先做。
