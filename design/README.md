# 設計過程檔（票 002）

專案根目錄的 `DESIGN.md` 是視覺基準。這個目錄放設計階段的工作檔與原型。

| 路徑 | 內容 |
|---|---|
| `design-brief.md` | 三個方向的共同輸入：產品、讀者、核心資訊、主導覽、情感基調、硬性限制、示例資料（假設） |
| `research-dashboards.md` | 現代 dashboard 與控制台的圖表做法調查（Beszel、Coolify、Railway、Netdata、Grafana、Datadog 等）與各畫面的圖表配置決定 |
| `directions/` | 第一輪三個方向的總覽頁（A 星圖、B 航站、C 榛果、D ServerOS 現代化）。定稿方向原為 B，新增 D 作為現代化參考 |
| `coverage-matrix.md` | 1Panel（108 路由、793 API）、Portainer、Webmin 功能 → 畫板的覆蓋矩陣與缺口 |
| `coverage-1panel-frontend.csv` | 108 條 1Panel 前端路由的逐條對照 |
| `edge-cases.md` | 16 個邊界情境與畫面規則 |
| `information-architecture.md` | 頁面組織：側欄分組、清單 → 詳細、節點工作區，與 1Panel、Portainer、Komodo、Cockpit 的比較與任務走查 |
| `persona-review.md` | 五種使用者（無工程背景、前端工程師、Zeabur 使用者、資深 SRE、賈伯斯標準）實際操作後的卡點、改法與待決定事項 |
| `component-mapping.md` | 元件庫決定（Cloudflare Kumo）、token 對映、畫板元件 → Kumo |
| `ux-review-2.md` | 第二輪無脈絡審查（約 200 條）的共用修正、逐條處理與還沒做的項目 |
| `ux-evaluation.md` | UX 評估方法清單（專家審查、量測、真人測試）、門檻與改前改後數字、畫面文字來源規則 |
| `ux-walkthrough.md` | 認知走查（六個任務）與啟發式掃描，以及市面面板版面慣例對照 |
| `gap-analysis.md` | 規格 vs 畫面、參考專案 vs 我們的缺口盤點，與「圖形為主」第二輪的改動清單 |
| `screens/` | 方向 B 定稿的 83 個畫板，以及方向 D 現代化畫板（Claude Design 畫布格式 `.dc.html`） |
| `modern/` | 方向 D「ServerOS 現代化」完整獨立畫布目錄（參考 serveroshq/panel，含 `canvas.json`、9 個核心畫面 `.dc.html` 與本機預覽 `index.html`） |
| `redesign/` | 方向 E：現行的頁面架構（決策 0037）。`ia.md` 是每一頁的清單、站點地圖與主要流程，`screens/` 是 132 個畫板，`canvas.json` 是畫布版面，`screenshots/` 是渲染結果 |
| `tools/hxui.py` | 共用 token CSS、導覽、圖表元件（純 SVG，CSS hover，不用 JavaScript） |
| `tools/build_screens.py` | 示例資料與各畫面內容；執行後重建 `screens/` |
| `tools/build_modern_screens.py` | 方向 D「ServerOS 現代化」畫板產生器，執行後產出 `modern/` 並更新畫布 |
| `tools/build_ia.py` | 方向 E 的頁面清單；執行後重建 `redesign/ia.md` 與 `ia.html` |
| `tools/build_redesign.py`、`redesign_ui.py`、`redesign_more.py`、`redesign_finish.py`、`redesign_confirm.py` | 方向 E 的畫板產生器、共用外框與元件、第二與第三批畫面、每個動作的確認框與進度面板；執行後重建 `redesign/screens/` |
| `tools/check_features.py`、`check_flows.py`、`scan_layout.py` | 改完方向 E 的畫板要跑的三個檢查：`ia.md` 的功能都還在、連結沒斷；主要流程點得到、每個選單和切換都打得開；各寬度的版面沒有破 |
| `screenshots/` | Playwright 渲染結果：桌面 1440 深淺色、手機 360 |

畫布連結：<https://claude.ai/artifact/NBXgFGYEiZVnKLraoa7Nt8>（私人，需擁有者分享）。第一頁「方向探索」是三個方向，第二頁「方向 B 定稿」是 12 個畫板。

## 畫板清單

| 畫板 | 回答的問題 | 主要圖表 |
|---|---|---|
| Overview | 整個叢集現在怎麼了、要處理什麼 | KPI stat tile、艦隊卡（三環＋走勢）、流量拓撲、叢集 CPU 折線、今日請求長條、容器地圖、專案卡（部署時間軸）、磁碟段條＋備份日曆 |
| NodeDetail | 節點工作區「概況」：這台主機現在怎麼了 | 兩欄時間圖格（CPU、記憶體堆疊、磁碟 I/O、網路、負載、溫度 CPU＋GPU）、磁碟量表、最熱容器排行、程序排行、GPU 區塊（使用率、顯示記憶體、功耗、程序清單、容器 GPU 授權） |
| Projects | 有哪些專案與環境、哪個有問題 | 環境表（等級、狀態、近 24 次部署時間軸、列尾部署） |
| ProjectDetail | 這個專案（環境分頁）有哪些部署單元、跑在哪、單元之間怎麼連（參考 Zeabur 的內部位址與公開變數）、最近部署如何 | 服務拓撲（入口 → 服務 → 資料 → 儲存）、服務表 sparkline、請求／錯誤率／延遲、部署狀態時間軸 |
| Containers | 哪個容器在哪台、用哪個 Port、誰最吃資源 | 容器地圖、表內量表、容器 × 小時熱格、記憶體排行 |
| ContainerDetail | 這個容器的設定、資源、Port、掛載、環境變數、最近日誌 | CPU 與記憶體時間圖、表格、日誌面板 |
| WorkCenter | 長操作進行到哪、能不能取消 | 部署流程段、步驟狀態條、傳輸速率、24 小時狀態時間軸 |
| GitHubSource | 從 GitHub 匯入時選倉庫、分支、觸發 | 無圖表 |
| DeployCheck／DeployConfirm | 批准前看得到什麼風險、批准會發生什麼 | 預檢清單、差異、確認框 |
| States | 載入、空、錯誤、部分結果、離線、無資料、危險確認 | 骨架、降不透明度的上次渲染 |
| ContainerResources | 映像、儲存卷、網路、建置快取、登錄站在哪裡管、能清多少 | 空間量表、清理預覽、各資源表（使用中的不能刪） |
| ModelHub | 模型庫放在哪顆磁碟、Hugging Face 模型放不放得下、推論服務狀態 | 模型庫量表、搜尋結果、量化檔選擇、下載流程段 |
| APIProxyService／APIProxyTokens／APIProxyFailures | API 代理的服務設定、使用者與 Token、失敗紀錄（對齊 infra-manager，並補限速、方法與路徑限制、上游驗證） | 服務表、Token 表與篩選、失敗類型排行 |
| AppSettings | 已安裝應用加入或移出網路、改資料位置 | 網路表、掛載表、搬移流程段 |
| NodeLedger／NodeLedgerBroken | 主機變更帳本：每個變更的之前與之後、擁有權、工作；使用者後來改過的檔案；被拒絕的動作；安裝前快照；帳本無法使用時的處理（票 113） | 帳本表、比對表、元件停止式橫條 |
| AccountSecurity／MfaDialogs | 帳號的第二驗證、復原碼、登入中的裝置、閒置設定、網域變更影響；綁定 TOTP 與 Passkey、登入第二步錯誤、重新驗證、強制綁定（票 014） | 表格、對話框 |
| ListAndErrors／ChangeSafety | 列表底部（總數已知、超過查詢上限、逾時總數未知）、背景查詢與兩種被拒狀態、錯誤物件的呈現；版本過期、影響預覽、套用確認倒數、別人的變更在等確認（票 010） | 分頁列、表格、錯誤橫條 |
| ShellStates | 外殼的各種狀態：帳號選單、未登入頂列、觀測時間沒資料、側欄收合、空頁、404、載入失敗、第一次載入、原文加白話摘要、元件停止橫條與儲存列的其他狀態（票 005） | 骨架、橫條、對話框 |
| ObjectStorage／ObjectBucket | 物件儲存服務、bucket、存取金鑰、從 MinIO 遷移；點 bucket 進去瀏覽物件、開分享連結對話框（增補 08） | 服務表與量表、遷移流程段、bucket 表、物件表 |
| HostServiceMail | 服務模組「郵件伺服器」（HSM-006，票 102）：網域與寄信檢查（SPF、DKIM、DMARC、反解）、信箱與別名／轉寄、佇列（同一原因歸在一起、重送、刪除）、加密與連接埠（沿用 Zentinel 憑證、對外 25 Port 是否被擋）、寄信方式（直接寄或轉送）；狀態：還沒安裝、新增信箱、設定檢查沒通過、刪除網域 |
| NodeDisks | 主機工作區「磁碟」：每顆磁碟與分割區、格式化、掛載清單（設定寫在哪、誰在用）、設定衝突、編輯掛載（UUID、開機掛載、磁碟不在時）、卸載確認（STO-001～004、007、008） | 磁碟表、掛載表、衝突表 |
| NodeDiskFormat | 磁碟「建立分割區並格式化」（STO-002）：用型號、序號、容量核對是哪一顆，分割方式與分割表，檔案系統與標籤，格式化後的掛載點與開機掛載，確認區列出會執行的指令並要求輸入序號末 6 碼，結果進變更計畫；不能格式化的情況：系統碟、有人在用、裝置換了、裡面已經有資料 |
| NodeDiskVolumes | 磁碟「LVM、軟體 RAID 與加密」（STO-003）：RAID 陣列與成員狀態、降級與重建；LVM 群組與邏輯磁碟區，XFS 的縮小按鈕停用並說明；LUKS 的解鎖狀態、開機時怎麼解鎖、誰依賴它；狀態：沒有用到、重建中、解鎖、工具沒裝 |
| NodeMountNetwork | 磁碟「掛載網路儲存」（STO-004）：NFS／SMB 來源與憑證（存機密庫，不進指令列與 fstab）、測試連線結果、掛載點、開機時與伺服器沒回應時的行為、fstab 預覽；狀態：選 NFS、連不到、帳密不對、掛載後失聯、少了工具 |
| OidcSetup | 平台設定「公司帳號登入」（增補 10、票 127）：發行者網址與用戶端設定、回呼網址、測試登入結果、誰可以登入、群組對應角色與「儲存後誰的權限會變」、二次驗證與登入期限、登入服務出問題時；狀態：登入頁按鈕、登入服務不能用、公司帳號還沒被加入、沒測試不能啟用、發行者網址連不上、改發行者網址的確認 |
| Security／SecurityWaf | 安全防護的兩個分頁：對外曝露（容器 Port、Port × 主機、主機防護、SSH）與網站防護（WAF 模式、發布、命中、封鎖與例外、規則檢查） | 格子表、WAF 長條、封鎖表 |
| HostServices／HostServiceBind | 服務模組清單與模組 × 主機；點 BIND 的「設定」進去編輯 zone 與紀錄、套用流程、設定版本與回滾差異 | 元件矩陣、紀錄表、套用流程段 |
| ProjectTriggers | 每個環境聽哪個分支或標籤、Webhook 狀態、路徑篩選、最近每次觸發的結果（增補 08） | 環境觸發表、觸發紀錄 |
| ComposeCompat | 既有 compose 直接部署前會出什麼事：外部網路、container_name、資料目錄、機密、對外 Port（增補 08） | 檢查表、跨專案依賴、掛載路徑 |
| Fail2ban | 每台主機的 Fail2ban、jail、試跑篩選規則、允許清單、統一封鎖清單（增補 09） | 主機表、jail 表、封鎖剩餘時間量表 |
| BackupRestore | 選備份點、還原到暫存庫／新庫／覆蓋、會發生什麼 | 備份點表、流程段 |
| Secrets | 機密誰在用、多久沒輪替、到期，以及輪替流程 | 機密表、輪替流程段 |
| Uninstall | 解除安裝：三種方式、逐項預覽（平台安裝／平台修改／既有）、使用者資料逐項選、維護缺口、移除後與安裝前比對的報告 | 預覽表、資料表、比對報告 |
| ComponentDown | 平台依賴的元件（例如 Zentinel）停止時頁面長怎樣 | 元件停止橫條、停止前日誌、淡化的上次觀測值 |
| SiteStatic／FolderPicker | 靜態網站選資料夾；不能選的照樣列出並標原因 | 目錄樹、資料夾清單 |
| Websites | 入口怎麼接、憑證撐多久、WAF 擋了什麼 | 入口拓撲、憑證到期橫條、WAF 長條、規則排行、訪客 IP 判定段條 |
| Storage | 磁碟被誰吃掉、備份有沒有真的可還原 | 資料碟段條、儲存卷排行、I/O 圖、備份日曆、驗證流程段、目的地量表 |
| Events | 哪條規則在響、事件從哪來、告警送去哪 | 規則 × 24 小時狀態時間軸、事件熱格、來源排行、告警路由拓撲、開啟中卡片 |
| Nodes | 全部節點現在怎麼了（分頁：節點、服務模組） | 節點表（內嵌量表、CPU 走勢、列尾檔案與終端機）、引擎環境表、跨節點資源尺、元件矩陣 |
| System | 節點工作區「系統」：套件更新、服務、使用者、網路、掛載、時間、開關機、主機工具 | 可更新套件表（影響欄）、套用流程段、systemd 表、使用者 sudo 矩陣、網卡矩陣、掛載表 |
| Terminal | 多分頁終端機、連線目標、快捷指令、稽核政策 | 終端面板（身分橫幅）、目標表、指令排行 |
| Kubernetes | 叢集接法、資源保留、工作負載、儲存、Helm、維護 | 叢集拓撲、保留環、副本量表、PVC 段條、升級流程段 |
| AppStore | 已安裝／可升級／全部／來源 | 應用卡（量表）、升級差異表、目錄卡（引擎與架構 chip）、安裝預檢流程段 |
| APIProxy | 誰透過哪個服務打到哪、Token 效期、被拒原因 | 使用者→服務→上游拓撲、Token 效期橫條＋用量量表、允許／被拒長條、被拒排行 |
| Database | 實例、連線與查詢、慢查詢、資料庫與帳號、結構、Redis、稽核 | 實例卡（三環）、時間圖、排行、容量段條、結構樹、Redis 環 |
| AI | 推論服務、模型、下載、測試對話、MCP／Agent、推論 API | 服務卡（環＋預檢四段）、模型表量表、下載流程段、對話面板、用量環 |
| Files | 節點工作區「檔案」：目錄樹、列表、編輯歷史、傳輸、權限與分享 | 樹（大小）、diff 區、傳輸流程段、權限矩陣 |
| Cron | 24 小時排程、任務、依賴、執行紀錄、腳本庫 | 任務×小時熱格、結果時間軸、依賴拓撲、執行流程段 |
| Security | 對外曝露（容器 Port、Port × 節點、主機防護、SSH）與網站防護（逐站 WAF、發布、命中、封鎖、誤判檢查） | 可封鎖的 Port 表、Port 矩陣、主機與 SSH 矩陣、模式矩陣、發布流程段、命中長條、到期橫條 |
| Analytics | 三個觀測點、延遲、路徑、來源、API 用量、異常 | 三欄段條、三線延遲圖、排行、來源段條、用量熱格 |
| IAM | 使用者、角色×資源、Token、工作階段、稽核 | 二次驗證狀態、角色矩陣、Token 效期橫條、稽核時間軸 |
| Settings | 基本、入口與 HTTPS、通知、更新、快照、整合與遙測 | 設定卡、更新流程段、元件版本表、整合矩陣 |
| Logs | 日誌量、journald 檢視器、稽核、SSH 登入、網站存取 | 四序列長條、終端式檢視器、回應碼段條 |
| AppInstall | 用 1Panel 市集格式（data.yml formFields）安裝一個應用 | 參數表單、資源與網路、compose 原始檔、安裝前檢查流程段 |
| HostServices | 主機與節點「服務模組」分頁，Webmin 等價的宿主機服務模組：模組 × 節點、BIND zone 與紀錄、套用流程、版本 | 狀態矩陣、表格、流程段 |
| ContainersEmpty | 節點沒有容器引擎時的容器頁：選擇卡、預檢、變更計畫、安裝流程 | 選擇卡、檢查清單、流程段 |
| KubernetesEmpty | 沒有叢集時的 Kubernetes 頁：連接既有叢集或建立 K3s，選節點、預檢 | 選擇卡、表格、檢查清單 |
| Login | 登入與第二步驗證（Passkey、TOTP、復原碼），救援方法直接顯示 | 無圖表 |
| Setup | 第一次啟動：建立擁有者、綁定二次驗證、存好復原碼 | 步驟條 |
| CommandPalette | ⌘K：動作、專案、容器、網站、檔案一起搜，只列有權限的 | 無圖表 |
| BatchResult | 批次操作逐項結果：成功、失敗、略過與原因，可只重試失敗的 | 結果段條、表格 |
| ProjectEnv | 環境變數的四層變數組（專案、專案環境、單元、服務覆寫），組名就是 env_file 的檔名；改名影響；每個服務實際收到的值與被蓋掉的值 | 表格 |
| EnvUpload | 上傳 env 檔：組名預設是檔名、放在哪一層、新增／變更／相同預覽、無效行、機密判定 | 表格 |
| UnitConfig | 部署單元設定：compose 檔「自動／指定檔案」、override 疑似開發設定、profile、建置、每個服務的替換方式、設定檔 | 表格 |
| ComposeEditor | Compose 全畫面編輯器（側欄收合成圖示）：行號、風險標記、解析結果 | 編輯器、檢查清單 |
| ImportConfigure | GitHub 匯入的偵測與設定：建置方式、環境變數、網址與 HTTPS（DNS 紀錄可複製） | 流程段 |
| SiteCreate | 新增站點：類型、網域與 DNS 檢查、目標、HTTPS、防護、Zentinel 設定差異 | 流程段、差異 |
| AddNode | 新增主機：設定、單次註冊碼與安裝指令、核對主機身分 | 步驟條 |
| Updates | 跨主機安全更新：每台能不能套用與原因、影響圖示、自動與手動規則 | 表格、檢查清單 |
| NodeOffline | 主機沒有回應：影響、發生經過、從 HazelminX 伺服器檢查、恢復前不能做的事、可以做的事 | 表格、時間序清單 |
| NodeLogs／NodeTerminal | 主機工作區的日誌與終端機（只看這台） | 日誌面板、終端面板 |
| ContainerCreate | 建立容器：映像與環境、Port、掛載、變數、資源、建立前檢查與對應指令 | 流程段 |
| BackupCreate | 新增備份任務：來源、包含與排除、一致性、目的地、保留、加密與驗證 | 表格、選擇卡 |
| CronCreate | 新增計畫任務：類型、執行身分、排程與接下來 5 次、重疊與錯過的處理、撞時段提醒 | 清單 |
| FirewallRule | 新增防火牆規則：套用到哪些主機、白話動作、套用前檢查、主機沒回應時排入 | 檢查清單、流程段 |
| UserInvite | 邀請同事：白話角色（只能看／可以部署／管理主機／查帳）、範圍、強制二次驗證 | 選擇卡 |
| M-Overview／M-WorkCenter／M-DeployConfirm | 360px 手機版 | 同上，單欄 |

## 重建與驗證

```bash
python3 design/tools/build_screens.py --render-dir /tmp/hx-render
```

`--render-dir` 會另外輸出可直接用瀏覽器開的 `<畫板>-{dark,light}.html`。要在畫布外預覽 `.dc.html`，拿掉 `support.js`、`<x-dc>`、`<helmet>` 標籤並把 `{{theme}}` 換成 `light` 或 `dark` 即可。

## 三版與定稿共同遵守的規則

- 同一組示例資料（標示為假設）。
- 狀態不只靠顏色：連線中實心圓、過期空心圓、維護中與執行中方塊，並配文字。
- 錯誤與待辦四段式：發生什麼、影響什麼、證據、下一步。
- 離線不等於應用已停止；過期資料標示「上次觀測」與時間。
- 未知總量不顯示假百分比；不可取消的步驟寫明原因。
- 淺色與深色都設計，由 `light` 參數切換。
- 360px 寬：導覽改橫向可捲動、次要欄位隱藏、圖表一列一張；觸控目標 ≥ 44px。

## 方向 E：從頭重新設計

使用者覺得既有畫面一頁放太多，所以另外從頭畫一套，不沿用方向 B、D 的版面。

| 位置 | 內容 |
|---|---|
| `redesign/ia.md` | 每一頁做什麼、第一眼放什麼、頁面之間怎麼走。由 `tools/build_ia.py` 產生 |
| `redesign/screens/` | 方向 E 的畫板（`E-*.dc.html`） |
| `redesign/canvas.json` | 方向 E 那一頁的畫板位置，發布時合併進線上畫布 |
| `tools/build_redesign.py`、`tools/redesign_ui.py` | 畫板產生器與共用元件 |

```bash
python3 design/tools/build_redesign.py --render-dir <dir> --measure
python3 design/tools/check_features.py
python3 design/tools/check_flows.py <dir>
python3 design/tools/scan_layout.py <dir>
```

產品已經有、畫板卻沒畫到的功能，是畫板漏畫：產品照樣保留，畫板補上，並在 `tools/check_features.py` 加一條。只有決策紀錄寫明要拿掉的才能拿掉。

發布到畫布前先讀線上的 `project/canvas.json`，只加入 `page` 為 `redesign` 的畫板與便條，其他頁不動。
