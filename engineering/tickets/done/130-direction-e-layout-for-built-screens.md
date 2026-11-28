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

- [x] 側欄是九個入口：首頁、專案、網站、資料庫、主機（子項：容器、排程、更新）、備份、監控、安全、活動；底部是擴充功能、設定、說明。Kubernetes、AI 模型、API 代理、物件儲存、主機服務不在側欄。
- [x] 舊網址仍然到得了對應的新位置：`/events`、`/jobs`、`/iam`、`/app-store`、`/storage`、`/terminal`、`/logs`、`/analytics` 依決策 0037 的對照表轉到新頁面，不出現找不到頁面。
- [x] 還沒做的入口點進去是明確的「還沒有這個功能」畫面，不是空白頁或錯誤頁。
- [x] 上表每個畫面都是單欄內容，沒有右欄；每頁只有一個主按鈕，其他動作在分頁、列尾的「⋯」或「進階」。
- [x] 表格最多六欄；360 寬時不需要左右捲動。
- [x] 上表每個畫面和它對應的畫板比對過版面：1440、768、360 三種寬度、深淺兩種主題，附截圖。和畫板不同的地方逐項寫出原因。
- [x] 改版之前能做的每個動作（主機的改名、維護、輪替憑證、撤銷、移除；專案的部署與編輯；兩步驟驗證的設定）改版後都還做得到，既有的單元測試與 e2e 全部通過。測試因為版面改動而要改的地方，逐項寫出改了什麼和為什麼。
- [x] `web/e2e/scan.ts` 的 `scanIssues` 在上表每個畫面都沒有對比或版面問題。
- [x] 鍵盤可以走完側欄、頂列搜尋與每頁的主按鈕；手機導覽和側欄是同一份項目。

## Delivery record

需求 ID → 變更 → 測試環境 → 正常與失敗案例 → 證據 → 未驗證部分，依規格第 46.4 節填寫於 PR。

## Notes

- 這張票沒有新的需求 ID。UI-001（主導覽）仍由原本擁有它的票負責，這張票只把已經做好的部分改成新架構。
- 和票 017（主導覽與外殼）的分工：017 負責外殼還沒做完的功能（搜尋結果的即時狀態、工作面板、降級列等），這張票只改已經有的外殼和頁面的版面。兩張票都會動 `web/src/shell/`，不要同時做。
- 畫板沒有的狀態（例如主機詳細的監控分頁）照 `DESIGN.md` 的版面規則做，並回報成設計缺口，由設計端補畫。
- 畫板的示例資料只是示意，欄位以現有 API 回的資料為準。
- 這張票偏大。開始做之前可以依上表拆成外殼、主機、專案、帳號與登入四張子票，外殼先做。
- 實作（issue #194 的 PR）：導覽資料在 `web/src/app/navigation.ts`（`NAV_MAIN`、`NAV_FOOT`、`LEGACY_REDIRECTS`）。`/storage` 轉到備份、`/app-store` 轉到專案（新增專案頁還沒做）、`/kubernetes`、`/ai`、`/api-proxy` 轉到擴充功能。
- 和畫板不同、這次不改的地方：
  - 品牌留在頂列左側，沒有搬進側欄頂端；側欄底部多一顆「收合」。
  - 頂列保留深淺色切換鈕，畫板收在使用者選單（頂列的其餘功能屬票 017）。
  - 新增主機仍是四步驟頁面（760px 窄版），畫板是對話框。
  - 主機清單、專案清單的欄位照現有 API：主機沒有 CPU／記憶體／磁碟／專案數，專案沒有狀態／主機／網址／上次部署。主機清單保留搜尋、標籤、群組與八種狀態篩選。
  - 主機詳細只有概況、磁碟、設定三個分頁；容器、檔案、終端機、系統、網路由各自的票做。概況維持單欄，畫板是 1.6：1 兩欄。
  - 專案詳細只有概況、部署兩個分頁，環境用框住內容的分頁列切換（DESIGN.md「上層的切換」）；變數、日誌、設定分頁和標題旁的「部署」主按鈕等票 045／046 之後的畫面票。
  - 帳號頁只有二次驗證、登入中的裝置兩段；個人資料、密碼、外觀沒有對應 API。
  - 登入頁保留頂列（語言與深淺色）。
- 設計缺口：主機詳細的監控圖表區、專案詳細的 Compose 檢查與檔案清單、帳號頁的閒置設定，畫板都沒有畫。
- 測試改動：導覽名稱、頁面標題（總覽→首頁、平台設定→設定、專案與服務→專案）跟著改；主機動作改從「⋯」選單點；主機的「系統」分頁改名「設定」；裝置與閒置設定改到 `/account/security/devices`；部署預檢改到「部署」分頁；`/storage/...` 的登入回跳測試改用 `/backups/...`。新增舊網址轉址、未完成頁面、鍵盤走完側欄、頂列工作數與鈴的測試。
