# 票務索引

每張票是一件使用者可以做的事，切過它需要的所有層。票檔是驗收條件的唯一來源；GitHub issue 與票檔同步，PR 以票號命名分支 `ticket/<id>-<slug>`。

進度看票檔在哪個目錄：還沒開始的在 `engineering/tickets/`，進行中的在 `doing/`，完成的在 `done/`。一張票的阻擋票都在 `done/` 時就可以領取。這份索引不記錄進度。

## M0 基礎與設計

| 票 | 使用者可以做什麼 | Epic | Blocked by | Issue |
|---|---|---|---|---|
| 001 | 維護者可以在單一 repo 取得規格、架構決策、票務與工作規則 | 基礎建設 | — | [#1](https://github.com/HazelnutParadise/hazelminx/issues/1) |
| 002 | 設計師與開發者可以依 DESIGN.md 與互動原型審查主要畫面 | 設計系統 | — | [#2](https://github.com/HazelnutParadise/hazelminx/issues/2) |
| 003 | 管理員可以啟動 hazelminx-core 並通過健康檢查 | 基礎建設 | 001 | [#3](https://github.com/HazelnutParadise/hazelminx/issues/3) |
| 004 | 管理員可以在主機上以 systemd 執行 hazelminx-agent 並回報身分 | 節點與 Agent | 001 | [#4](https://github.com/HazelnutParadise/hazelminx/issues/4) |
| 005 | 使用者可以開啟 React 介面並切換語言與淺深色 | 基礎建設 | 001, 002 | [#5](https://github.com/HazelnutParadise/hazelminx/issues/5) |
| 006 | 維護者可以在 CI 建置、測試並產生各架構成品 | 發布與供應鏈 | 003, 004, 005 | [#6](https://github.com/HazelnutParadise/hazelminx/issues/6) |
| 007 | Core 與 Agent 可以用版本化、雙向驗證的通道交換能力與工作事件 | 節點與 Agent | 003, 004 | [#7](https://github.com/HazelnutParadise/hazelminx/issues/7) |
| 008 | 使用者可以提交工作後關閉頁面，之後仍能查到進度、證據與結果 | 基礎建設 | 003 | [#8](https://github.com/HazelnutParadise/hazelminx/issues/8) |
| 009 | 擁有者可以登入、建立帳號與角色，未授權的 API 呼叫一律被拒絕 | 身分與存取 | 003 | [#9](https://github.com/HazelnutParadise/hazelminx/issues/9) |
| 010 | 整合者可以用 /management/v1 的分頁、版本條件與工作回應操作資源 | API、CLI 與整合 | 003, 008 | [#10](https://github.com/HazelnutParadise/hazelminx/issues/10) |
| 011 | 管理員可以安全保存機密，且主金鑰可輪替並驗證舊備份仍可解密 | 基礎建設 | 003 | [#11](https://github.com/HazelnutParadise/hazelminx/issues/11) |
| 012 | 維運者可以執行需要高權限的固定動作，而 Agent 主程序維持低權限 | 節點與 Agent | 004 | [#12](https://github.com/HazelnutParadise/hazelminx/issues/12) |
| 113 | 平台對主機的每個變更都寫進變更帳本，並在安裝時記錄安裝前快照 | 主機 | 012 | [#120](https://github.com/HazelnutParadise/hazelminx/issues/120) |
| 092 | 驗收者可以查每項 1Panel v2.4.1 OSS 功能在 HazelminX 的對應位置與狀態 | 品質與驗收 | 001 | [#91](https://github.com/HazelnutParadise/hazelminx/issues/91) |
| 095 | 使用者看到的品牌是 HazelminX，法律與授權資訊仍可讀且來源正確 | 基礎建設 | 005 | [#94](https://github.com/HazelnutParadise/hazelminx/issues/94) |

## M1 單機主機管理

| 票 | 使用者可以做什麼 | Epic | Blocked by | Issue |
|---|---|---|---|---|
| 013 | 管理員可以一行安裝單機模式、重開機後登入，且安裝不需要任何編譯器 | 安裝、更新與卸載 | 003, 004, 009, 012 | [#13](https://github.com/HazelnutParadise/hazelminx/issues/13) |
| 014 | 使用者可以設定 TOTP、Passkey、復原碼並檢視與撤銷自己的工作階段 | 身分與存取 | 009 | [#14](https://github.com/HazelnutParadise/hazelminx/issues/14) |
| 015 | 擁有者可以管理使用者、角色、資源範圍與有期限的 API Token | 身分與存取 | 009, 010 | [#15](https://github.com/HazelnutParadise/hazelminx/issues/15) |
| 015.1 | 擁有者可以用 API 建立有期限的 API Token、停用帳號，使用者可以自己改密碼與設定時區 | 身分與存取 | 009, 010 | [#208](https://github.com/HazelnutParadise/hazelminx/issues/208) |
| 015.2 | 擁有者可以邀請使用者並管理待接受的邀請 | 身分與存取 | 015.1 | [#209](https://github.com/HazelnutParadise/hazelminx/issues/209) |
| 015.3 | 擁有者可以在畫面上管理使用者、角色、API Token 與邀請 | 身分與存取 | 015.1, 015.2, 017 | [#210](https://github.com/HazelnutParadise/hazelminx/issues/210) |
| 016 | 管理員可以預覽並批准高風險變更計畫，內容改變時原批准失效 | 身分與存取 | 008, 010 | [#16](https://github.com/HazelnutParadise/hazelminx/issues/16) |
| 016.1 | 管理員可以用 API 產生、批准並執行變更計畫，內容或資源版本改變時原批准失效 | 身分與存取 | 008, 010 | [#147](https://github.com/HazelnutParadise/hazelminx/issues/147) |
| 016.2 | 使用者修改設定前可以在畫面上看差異、受影響服務與預檢，並在工作中心批准或拒絕計畫 | 身分與存取 | 016.1, 017 | [#148](https://github.com/HazelnutParadise/hazelminx/issues/148) |
| 017 | 使用者可以在主導覽、全域搜尋與工作中心之間完成日常操作 | 基礎建設 | 005, 008, 010 | [#17](https://github.com/HazelnutParadise/hazelminx/issues/17) |
| 017.1 | 使用者可以從任何頁面回到進行中的工作，並在工作中心篩選與查看結果 | 基礎建設 | 008, 010 | [#215](https://github.com/HazelnutParadise/hazelminx/issues/215) |
| 017.2 | 使用者可以搜尋自己有權限的資源，結果裡的狀態是即時的 | 基礎建設 | 010, 019 | [#216](https://github.com/HazelnutParadise/hazelminx/issues/216) |
| 017.3 | 使用者可以分辨載入、空資料、錯誤、部分結果與離線，並讀懂主要錯誤 | 基礎建設 | 005, 010 | [#217](https://github.com/HazelnutParadise/hazelminx/issues/217) |
| 017.4 | 使用者操作大型表格與日誌時整頁不會失去回應，每個列表說明自己的邊界 | 基礎建設 | 010 | [#218](https://github.com/HazelnutParadise/hazelminx/issues/218) |
| 017.5 | 使用者可以知道平台與各節點目前是否降級，以及還能做什麼 | 基礎建設 | 008, 010, 019 | [#219](https://github.com/HazelnutParadise/hazelminx/issues/219) |
| 017.6 | 管理員可以為節點與專案環境標示用途等級，高風險確認會寫出等級 | 基礎建設 | 019, 044.1 | [#220](https://github.com/HazelnutParadise/hazelminx/issues/220) |
| 017.7 | 使用者看到的不可信文字完整且安全 | 基礎建設 | 005 | [#221](https://github.com/HazelnutParadise/hazelminx/issues/221) |
| 017.8 | 使用者在平台依賴的元件停止時仍能開啟頁面，並一鍵重啟該元件 | 基礎建設 | 022, 039.2 | [#222](https://github.com/HazelnutParadise/hazelminx/issues/222) |
| 017.9 | 所有可編輯的畫面用同一套對話框、儲存列、選擇器與說明提示 | 基礎建設 | 005 | [#223](https://github.com/HazelnutParadise/hazelminx/issues/223) |
| 017.10 | 使用者可以在服務頁直接查看節點、引擎、連接埠、網域、資料、日誌與版本 | 基礎建設 | 040, 056 | [#224](https://github.com/HazelnutParadise/hazelminx/issues/224) |
| 018 | 管理員可以設定面板名稱、時區、入口、通知、更新通道與遙測 | 基礎建設 | 017 | [#18](https://github.com/HazelnutParadise/hazelminx/issues/18) |
| 019 | 管理員可以用一次性註冊碼加入節點，並看到離線、過期、維護與撤銷狀態 | 節點與 Agent | 004, 007, 009 | [#19](https://github.com/HazelnutParadise/hazelminx/issues/19) |
| 020 | 維運者可以查看主機資訊、資源指標與歷史趨勢 | 主機管理 | 019, 017 | [#20](https://github.com/HazelnutParadise/hazelminx/issues/20) |
| 020.1 | Agent 回報主機資訊與資源指標，Core 保存有解析度的歷史並以 API 提供 | 主機管理 | 019 | [#155](https://github.com/HazelnutParadise/hazelminx/issues/155) |
| 020.2 | 使用者可以看 GPU 型號、顯示記憶體、使用率、溫度、功耗與使用中的程序 | 主機管理 | 020.1 | [#156](https://github.com/HazelnutParadise/hazelminx/issues/156) |
| 020.3 | 使用者可以看磁碟健康與 SMART，讀不到時明示原因 | 主機管理 | 020.1, 012 | [#157](https://github.com/HazelnutParadise/hazelminx/issues/157) |
| 020.4 | 維運者可以在主機頁看到主機資訊、硬體卡片與趨勢圖，耗盡狀態會被標出 | 主機管理 | 020.1, 017 | [#158](https://github.com/HazelnutParadise/hazelminx/issues/158) |
| 021 | 維運者可以搜尋、安裝、更新、移除套件並套用安全更新 | 主機管理 | 019, 012 | [#21](https://github.com/HazelnutParadise/hazelminx/issues/21) |
| 021.1 | 執行器可以搜尋套件、列出更新與來源，並先算出一次變更會動到什麼 | 主機管理 | 012 | [#288](https://github.com/HazelnutParadise/HazelminX/issues/288) |
| 021.2 | 執行器可以安裝、更新與移除套件，結果和批准的內容不同就不動手 | 主機管理 | 021.1 | [#289](https://github.com/HazelnutParadise/HazelminX/issues/289) |
| 021.3 | 維運者可以用 API 查套件，變更要先走計畫 | 主機管理 | 021.2, 016.1, 008 | [#290](https://github.com/HazelnutParadise/HazelminX/issues/290) |
| 021.4 | 維運者可以在「更新」頁與主機的「套件」頁完成更新、安裝與移除 | 主機管理 | 021.3, 021.5, 021.6, 017 | [#291](https://github.com/HazelnutParadise/HazelminX/issues/291) |
| 021.5 | 維運者可以只套用安全更新，並把變更排到主機的維護時段 | 主機管理 | 021.3, 008 | [#295](https://github.com/HazelnutParadise/HazelminX/issues/295) |
| 021.6 | 維運者可以新增套件來源，批准前看得到網域、簽章金鑰指紋與影響 | 主機管理 | 021.3 | [#296](https://github.com/HazelnutParadise/HazelminX/issues/296) |
| 022 | 維運者可以管理 systemd 服務、計時器與其設定檔 | 主機管理 | 012 | [#22](https://github.com/HazelnutParadise/hazelminx/issues/22) |
| 023 | 維運者可以查看程序並管理 Linux 使用者、群組與 sudo | 主機管理 | 012 | [#23](https://github.com/HazelnutParadise/hazelminx/issues/23) |
| 024 | 維運者可以管理網路、DNS、主機名稱、時間服務與防火牆 | 主機管理 | 012, 008 | [#24](https://github.com/HazelnutParadise/hazelminx/issues/24) |
| 025 | 維運者可以重新開機或關機，並看到受影響的工作與服務 | 主機管理 | 008, 012 | [#25](https://github.com/HazelnutParadise/hazelminx/issues/25) |
| 026 | 維運者可以管理 SSH 公鑰、sshd 設定與主機指紋 | SSH 與終端機 | 012 | [#26](https://github.com/HazelnutParadise/hazelminx/issues/26) |
| 026.1 | 執行器可以讀寫帳號的 SSH 公鑰，並讀出 sshd 設定與主機金鑰指紋 | SSH 與終端機 | 012, 023.2 | [#308](https://github.com/HazelnutParadise/HazelminX/issues/308) |
| 026.2 | 維運者可以登記公鑰，並一次授權或撤銷多台主機 | SSH 與終端機 | 026.1, 016.1 | [#309](https://github.com/HazelnutParadise/HazelminX/issues/309) |
| 026.3 | 維運者可以改 sshd 的 Port、密碼與 root 登入規則，沒按確認就自動換回 | SSH 與終端機 | 026.1, 016.1 | [#310](https://github.com/HazelnutParadise/HazelminX/issues/310) |
| 026.4 | 使用者可以產生或匯入 SSH 金鑰，私鑰預設不留在平台 | SSH 與終端機 | 026.2, 011 | [#311](https://github.com/HazelnutParadise/HazelminX/issues/311) |
| 026.5 | 維運者可以在畫面上管理 SSH 金鑰、主機指紋與 sshd 設定 | SSH 與終端機 | 026.2, 026.3, 026.4, 017 | [#312](https://github.com/HazelnutParadise/HazelminX/issues/312) |
| 027 | 使用者可以在網頁使用授權終端機，且稽核政策可設定 | SSH 與終端機 | 019, 009, 012 | [#27](https://github.com/HazelnutParadise/hazelminx/issues/27) |
| 028 | 使用者可以瀏覽、整理、授權與追蹤宿主機檔案 | 檔案管理 | 012, 017 | [#28](https://github.com/HazelnutParadise/hazelminx/issues/28) |
| 029 | 使用者可以上傳、下載、續傳大檔，線上編輯、壓縮與安全預覽 | 檔案管理 | 028, 010 | [#29](https://github.com/HazelnutParadise/hazelminx/issues/29) |
| 030 | 維運者可以查看磁碟、分割區、檔案系統、健康與容量告警 | 磁碟與儲存 | 019, 020 | [#30](https://github.com/HazelnutParadise/hazelminx/issues/30) |
| 030.1 | Agent 回報磁碟、分割區、掛載與用量分類，Core 保存並以 API 提供容量告警 | 磁碟與儲存 | 020.1 | [#170](https://github.com/HazelnutParadise/hazelminx/issues/170) |
| 030.2 | 維運者可以在儲存與備份頁、主機磁碟頁看到磁碟、掛載、用量分類與容量告警 | 磁碟與儲存 | 030.1, 017 | [#171](https://github.com/HazelnutParadise/hazelminx/issues/171) |
| 030.3 | 管理員可以管理快照與檔案備份，兩者清楚區分 | 磁碟與儲存 | 030.1, 078 | [#172](https://github.com/HazelnutParadise/hazelminx/issues/172) |
| 031 | 維運者可以分割、格式化、掛載磁碟並管理 LVM、RAID、LUKS 與網路儲存 | 磁碟與儲存 | 012, 016, 030 | [#31](https://github.com/HazelnutParadise/hazelminx/issues/31) |
| 032 | 管理員可以設定資料位置並以裝置身分綁定，掛錯磁碟時服務不啟動 | 磁碟與儲存 | 031, 008 | [#32](https://github.com/HazelnutParadise/hazelminx/issues/32) |
| 033 | 管理員可以把應用資料安全搬到另一顆磁碟 | 磁碟與儲存 | 032, 016 | [#33](https://github.com/HazelnutParadise/hazelminx/issues/33) |
| 034 | 維運者可以管理 FTP／SFTP、Fail2ban、防毒等基線工具 | 主機管理 | 021, 022 | [#34](https://github.com/HazelnutParadise/hazelminx/issues/34) |
| 035 | 管理員可以設定日誌與統計容量、保存政策並產生遮罩診斷包 | 監控與告警 | 003, 017 | [#35](https://github.com/HazelnutParadise/hazelminx/issues/35) |
| 036 | 管理員可以更新 HazelminX，失敗時回到相容舊版本或進入明確復原 | 安裝、更新與卸載 | 013, 008, 007 | [#36](https://github.com/HazelnutParadise/hazelminx/issues/36) |
| 037 | 管理員可以用離線包安裝，並解除安裝平台而保留應用與移交維護 | 安裝、更新與卸載 | 013 | [#37](https://github.com/HazelnutParadise/hazelminx/issues/37) |
| 038 | 擁有者可以在資料庫損壞或鎖死時用離線救援方式恢復管理 | 安裝、更新與卸載 | 013 | [#38](https://github.com/HazelnutParadise/hazelminx/issues/38) |
| 107 | 維運者可以看到每個資源由誰管理、與平台紀錄差在哪，並在寫入前看到影響範圍 | 基礎建設 | 007, 008, 010 | [#114](https://github.com/HazelnutParadise/hazelminx/issues/114) |

規格增補 03（`engineering/specs/addendum-03-robustness.md`，異常情境的整體處理，ROB-001～015、T-157～188、T-231～233 與 T-242～243），2026-11-07 使用者核定，ROB-013～015 於 2026-11-08 加入。ROB-001／002／003／006／012 由票 107 擁有，ROB-004／005／007／008／013 由 017、ROB-009 由 020.1、ROB-010／014 由 024、ROB-011 由 081、ROB-015 由 035 擁有；010、027、028、040 另有驗證條目。
| 117 | 同時送出大量密碼猜測時，同一帳號的登入嘗試仍然受冷卻次數限制 | 身分與存取 | — | [#135](https://github.com/HazelnutParadise/hazelminx/issues/135) |
| 119 | 使用者可以在畫面上登入、完成首次設定、綁定第二驗證並管理自己的帳號安全 | 身分與存取 | 005, 009, 014 | [#137](https://github.com/HazelnutParadise/hazelminx/issues/137) |
| 120 | 同一秒內建立的工作與稽核紀錄在列表裡依實際時間順序排列 | 基礎建設 | — | [#138](https://github.com/HazelnutParadise/hazelminx/issues/138) |
| 121 | 大型稽核表上的背景列表查詢執行時，其他 API 不會跟著變慢 | 基礎建設 | — | [#139](https://github.com/HazelnutParadise/hazelminx/issues/139) |
| 122 | Agent 長期運作時，工作日誌的檔案與記憶體用量不會無限增加 | 節點與 Agent | — | [#140](https://github.com/HazelnutParadise/hazelminx/issues/140) |
| 123 | 節點憑證第一次建立到一半失敗時，Core 下次啟動可以自己恢復 | 節點與 Agent | — | [#141](https://github.com/HazelnutParadise/hazelminx/issues/141) |
| 124 | 一個步驟在對帳時反覆重跑超過上限後會停下來，轉成需要處理 | 基礎建設 | — | [#142](https://github.com/HazelnutParadise/hazelminx/issues/142) |
| 125 | 管理員可以在畫面上看主機清單、加入新主機，並改名、維護、輪替憑證、撤銷或不再管理主機 | 節點與 Agent | 005, 019 | [#145](https://github.com/HazelnutParadise/hazelminx/issues/145) |
| 126 | 同一來源同時猜很多帳號時，被驗證的次數仍然受來源上限限制 | 身分與存取 | — | [#149](https://github.com/HazelnutParadise/hazelminx/issues/149) |
| 127 | 管理員可以讓成員用公司帳號登入，本機登入與救援不受影響 | 身分與存取 | 014, 015, 011 | [#179](https://github.com/HazelnutParadise/hazelminx/issues/179) |
| 128 | 控制中心的資料庫拒收型別錯誤的值，檔案與日誌大小不會無限增加 | 基礎建設 | — | [#191](https://github.com/HazelnutParadise/hazelminx/issues/191) |
| 129 | 使用者看到的介面是靛藍配色，深淺兩種主題的文字都看得清楚 | 設計系統 | — | [#193](https://github.com/HazelnutParadise/hazelminx/issues/193) |
| 130 | 使用者在已經做好的畫面上看到新的九項側欄與單欄版面 | 設計系統 | 129 | [#194](https://github.com/HazelnutParadise/hazelminx/issues/194) |
| 131 | 已完成的畫面換成改版後的方向 E：一整塊內容面、手機選單、⋯ 選單與確認框 | 設計系統 | 130 | [#273](https://github.com/HazelnutParadise/hazelminx/issues/273) |
| 132 | 會動到主機的動作，確認框固定回答四件事 | 設計系統 | 131 | [#274](https://github.com/HazelnutParadise/hazelminx/issues/274) |
| 133 | 對話框一打開，按鍵就留在對話框裡，不會跑到關閉鈕 | 設計系統 | — | [#283](https://github.com/HazelnutParadise/HazelminX/issues/283) |
| 134 | 狀態標示、成員列的動作與側欄分組和方向 E 的畫板一致 | 設計系統 | 131 | [#284](https://github.com/HazelnutParadise/HazelminX/issues/284) |

## M2 容器、Compose 與 GitHub

| 票 | 使用者可以做什麼 | Epic | Blocked by | Issue |
|---|---|---|---|---|
| 039 | 管理員可以看到 Docker、Podman、K3s 各自狀態並在頁面一鍵安裝 Docker | 容器引擎 | 019, 016, 012 | [#39](https://github.com/HazelnutParadise/hazelminx/issues/39) |
| 039.1 | Agent 與 Core 偵測並提供每個節點的 Docker、Podman、K3s 狀態與環境 | 容器引擎 | 019, 012 | [#165](https://github.com/HazelnutParadise/hazelminx/issues/165) |
| 039.2 | 管理員可以在預覽與批准後，由工作透過高權限執行器安裝、啟停與移除 Docker | 容器引擎 | 039.1, 016, 113 | [#166](https://github.com/HazelnutParadise/hazelminx/issues/166) |
| 039.3 | 管理員可以在容器頁看到各引擎與環境狀態，並從未安裝畫面走完安裝流程 | 容器引擎 | 039.1, 039.2, 017 | [#167](https://github.com/HazelnutParadise/hazelminx/issues/167) |
| 040 | 容器管理員可以建立、檢視、操作容器並查看日誌、終端機與暴露範圍 | 容器引擎 | 039, 027 | [#40](https://github.com/HazelnutParadise/hazelminx/issues/40) |
| 041 | 管理員可以管理映像、登錄站、容器網路與 Volume 並採用安全更新 | 容器引擎 | 039 | [#41](https://github.com/HazelnutParadise/hazelminx/issues/41) |
| 042 | 管理員可以匯入既有容器選擇接管，並管理引擎設定、儲存位置與 GPU 裝置 | 容器引擎 | 040, 032 | [#42](https://github.com/HazelnutParadise/hazelminx/issues/42) |
| 043 | 管理員可以管理 Swarm 節點、服務、Stack、Secret 與更新策略 | 容器引擎 | 041 | [#43](https://github.com/HazelnutParadise/hazelminx/issues/43) |
| 044 | 專案管理員可以建立專案與環境，匯入完整 Compose 並驗證後部署 | Compose 部署 | 039, 008, 016 | [#44](https://github.com/HazelnutParadise/hazelminx/issues/44) |
| 044.1 | 專案管理員可以用 API 建立專案與環境、匯入完整 Compose、看到驗證結果與部署預覽 | Compose 部署 | 039.1, 010, 011 | [#176](https://github.com/HazelnutParadise/hazelminx/issues/176) |
| 044.2 | 專案管理員可以在預檢與批准後，由工作透過高權限執行器建置並部署整個 Compose 專案 | Compose 部署 | 044.1, 008, 016, 113 | [#177](https://github.com/HazelnutParadise/hazelminx/issues/177) |
| 044.3 | 專案管理員可以在專案頁匯入、編輯、驗證 Compose 並看到部署預檢 | Compose 部署 | 044.1, 044.2, 017 | [#178](https://github.com/HazelnutParadise/hazelminx/issues/178) |
| 044.4 | 專案管理員可以用圖形化設定編輯 Compose，必要時切回原始編輯，並管理專案與環境 | Compose 部署 | 044.3 | [#189](https://github.com/HazelnutParadise/hazelminx/issues/189) |
| 045 | 管理員可以分層管理 .env、介面變數與覆寫層，並預覽每個服務實際收到的值 | Compose 部署 | 044, 011 | [#45](https://github.com/HazelnutParadise/hazelminx/issues/45) |
| 046 | 管理員可以查看部署版本、三方比較並回到相容舊版 | Compose 部署 | 045 | [#46](https://github.com/HazelnutParadise/hazelminx/issues/46) |
| 046.1 | 部署失敗時，平台自動回到上一個健康的版本，不停在更新到一半 | Compose 部署 | 044.2 | [PR #199](https://github.com/HazelnutParadise/HazelminX/pull/199) |
| 047 | 使用者可以用 GitHub 網頁授權或 PAT 建立可重用連線，並保存多帳號多授權 | GitHub 來源 | 009, 011, 010 | [#47](https://github.com/HazelnutParadise/hazelminx/issues/47) |
| 047.1 | 使用者可以用 API 以 GitHub 網頁授權或 PAT 建立可重用連線，管理員可以接入自己的 GitHub App | GitHub 來源 | 009, 011, 010 | [#159](https://github.com/HazelnutParadise/hazelminx/issues/159) |
| 047.2 | 使用者可以在畫面上連接 GitHub、管理多個連線並檢查回呼與 Webhook 可達性 | GitHub 來源 | 047.1, 017 | [#160](https://github.com/HazelnutParadise/hazelminx/issues/160) |
| 048 | 使用者可以瀏覽、搜尋、分頁載入可用 Repo，並選分支、commit 與 Compose 檔案 | GitHub 來源 | 047, 017 | [#48](https://github.com/HazelnutParadise/hazelminx/issues/48) |
| 048.1 | 使用者可以用 API 瀏覽、搜尋與分頁同步可用 Repo，並讀取分支、commit、檔案與 Compose 檔案 | GitHub 來源 | 047.1 | [#163](https://github.com/HazelnutParadise/hazelminx/issues/163) |
| 048.2 | 使用者可以在共用來源選擇器搜尋 Repo、選授權、分支或 commit 與 Compose 檔案 | GitHub 來源 | 048.1, 047.2, 017 | [#164](https://github.com/HazelnutParadise/hazelminx/issues/164) |
| 049 | 專案管理員可以從 GitHub 以固定 commit 隔離抓取、建置並部署，手動 URL／PAT／SSH 模式照常可用 | GitHub 來源 | 048, 044, 012 | [#49](https://github.com/HazelnutParadise/hazelminx/issues/49) |
| 049.1 | 專案管理員可以讓 Compose 單元的來源是 Git，固定到 Core 解析的 commit 抓取並經既有預檢與批准部署 | GitHub 來源 | 048.1, 044.1, 044.2, 047.1, 011 | [#185](https://github.com/HazelnutParadise/hazelminx/issues/185) |
| 049.2 | 專案管理員可以從 Git 來源在主機上隔離建置，submodule 與 Git LFS 逐項驗權抓取 | GitHub 來源 | 049.1, 044.2 | [#186](https://github.com/HazelnutParadise/hazelminx/issues/186) |
| 049.3 | 使用者可以為 Git 來源的單元套用平台 .env 與客製設定，新 commit 不覆寫 | GitHub 來源 | 049.1, 045 | [#187](https://github.com/HazelnutParadise/hazelminx/issues/187) |
| 050 | 管理員可以設定 Webhook 或定期檢查觸發部署，並決定多環境與連續 commit 政策 | GitHub 來源 | 049 | [#50](https://github.com/HazelnutParadise/hazelminx/issues/50) |
| 051 | 管理員可以分開授權連線的查看、瀏覽、使用與管理，並安全輪替、撤銷與斷開 | GitHub 來源 | 049, 016 | [#51](https://github.com/HazelnutParadise/hazelminx/issues/51) |
| 108 | 專案管理員可以在一個專案環境放多個 Compose 與 Kubernetes 部署單元，單元之間用公開變數與內部位址連線 | Compose 部署 | 044, 049, 086, 088 | [#115](https://github.com/HazelnutParadise/hazelminx/issues/115) |
| 109 | 使用者可以把環境變數分成以檔名命名的組，在每個填變數的地方上傳任意檔名的 env 檔，並看到每個服務實際收到的值 | Compose 部署 | 045, 017 | [#116](https://github.com/HazelnutParadise/hazelminx/issues/116) |
| 110 | 部署照 Compose 與 Helm 的實際讀法處理多份 compose 檔、profile、建置變數、設定檔與 values，並且每次建置、建置完才無縫替換 | Compose 部署 | 044, 046, 108, 109 | [#117](https://github.com/HazelnutParadise/hazelminx/issues/117) |
| 052 | 管理員可以同步官方商店並安裝整套應用，選擇節點、網路、Port 與資料位置 | 應用商店 | 044, 032 | [#52](https://github.com/HazelnutParadise/hazelminx/issues/52) |
| 053 | 管理員可以編輯、更新與卸載商店應用，自訂設定不被新版覆寫 | 應用商店 | 052, 046 | [#53](https://github.com/HazelnutParadise/hazelminx/issues/53) |
| 054 | 管理員可以新增受信任的第三方商店來源與本機範本 | 應用商店 | 052 | [#54](https://github.com/HazelnutParadise/hazelminx/issues/54) |
| 112 | 從 1Panel 商店安裝時轉換範本（網路、Port、資料路徑、資料庫連線），應用的網路與資料位置安裝時能設、之後也能隨時改 | 應用商店 | 052, 053, 109 | [#119](https://github.com/HazelnutParadise/hazelminx/issues/119) |
| 114 | 部署前讀懂既有 compose 的寫法（外部網路、容器名稱、主機路徑、主機建置、寫死的機密、對外 Port、GPU、浮動標籤），不用改 repo 就能安全部署 | Compose 部署 | 044, 049, 107, 109 | [#130](https://github.com/HazelnutParadise/hazelminx/issues/130) |

## M3 網站入口與安全防護

| 票 | 使用者可以做什麼 | Epic | Blocked by | Issue |
|---|---|---|---|---|
| 055 | 管理員可以從介面安裝原生 Zentinel，Core 重啟不影響既有網站，救援入口不依賴它 | 網站入口 | 021, 012, 016 | [#55](https://github.com/HazelnutParadise/hazelminx/issues/55) |
| 056 | 使用者可以建立靜態與反向代理網站、綁定多網域並穩定路由到容器服務 | 網站入口 | 055, 044 | [#56](https://github.com/HazelnutParadise/hazelminx/issues/56) |
| 057 | 管理員可以申請、匯入、續期憑證並管理 ACME 帳號與 DNS 供應商 | 網站入口 | 056 | [#57](https://github.com/HazelnutParadise/hazelminx/issues/57) |
| 058 | 使用者可以設定重導、重寫、標頭、快取、壓縮、上傳限制、多後端與串流代理 | 網站入口 | 056 | [#58](https://github.com/HazelnutParadise/hazelminx/issues/58) |
| 059 | 使用者可以建立 PHP、Java、Node.js、Go、Python、.NET 執行環境網站 | 網站入口 | 056, 044 | [#59](https://github.com/HazelnutParadise/hazelminx/issues/59) |
| 060 | 使用者可以設定 TCP／UDP 代理與連接埠轉送 | 網站入口 | 055 | [#60](https://github.com/HazelnutParadise/hazelminx/issues/60) |
| 062 | 管理員可以發布 infra-manager 相容的 Token API 代理，既有客戶端不需修改 | API 代理 | 055, 015 | [#61](https://github.com/HazelnutParadise/hazelminx/issues/61) |
| 063 | 管理員可以匯入既有 infra-manager 的服務、Token 與使用者 | API 代理 | 062 | [#62](https://github.com/HazelnutParadise/hazelminx/issues/62) |
| 064 | 安全管理員可以安裝 WAF，逐站設定模式、規則、例外與失效政策 | WAF 與可信 IP | 055 | [#63](https://github.com/HazelnutParadise/hazelminx/issues/63) |
| 065 | 管理員可以為每個入口設定可信代理模式，Cloudflare Tunnel 流量取得正確訪客 IP | WAF 與可信 IP | 055, 064 | [#64](https://github.com/HazelnutParadise/hazelminx/issues/64) |
| 066 | 使用者可以依時間、節點、網域與入口查看流量、來源、路徑、裝置與 API 用量 | 流量分析 | 065, 035 | [#65](https://github.com/HazelnutParadise/hazelminx/issues/65) |
| 067 | 管理員可以連接 Cloudflare Analytics 並分開看邊緣與來源站 | 流量分析 | 066 | [#66](https://github.com/HazelnutParadise/hazelminx/issues/66) |
| 068 | 管理員可以把 OpenResty 網站遷移到 Zentinel，無法轉換的項目先列出 | 遷移與接管 | 056, 059, 060 | [#67](https://github.com/HazelnutParadise/hazelminx/issues/67) |
| 118 | 有密碼的攻擊者不能靠持續送錯的第二驗證碼把帳號擁有者擋在外面 | 身分與存取 | 065 | [#136](https://github.com/HazelnutParadise/hazelminx/issues/136) |

## M4 資料庫、AI、備份與監控

| 票 | 使用者可以做什麼 | Epic | Blocked by | Issue |
|---|---|---|---|---|
| 069 | 管理員可以安裝或接管資料庫服務，管理帳號、連線、健康與對外開放 | 資料庫 | 052, 040 | [#68](https://github.com/HazelnutParadise/hazelminx/issues/68) |
| 070 | 使用者可以瀏覽與編輯 PostgreSQL 與 MySQL 的結構與資料並執行 SQL | 資料庫 | 069 | [#69](https://github.com/HazelnutParadise/hazelminx/issues/69) |
| 071 | 使用者可以管理 Redis 鍵、TTL、ACL、持久化與拓樸 | 資料庫 | 069 | [#70](https://github.com/HazelnutParadise/hazelminx/issues/70) |
| 072 | 使用者可以管理 MongoDB 實例、集合、文件與索引 | 資料庫 | 069 | [#71](https://github.com/HazelnutParadise/hazelminx/issues/71) |
| 073 | 管理員可以執行資料庫備份、還原與大版本升級 | 資料庫 | 070, 016 | [#72](https://github.com/HazelnutParadise/hazelminx/issues/72) |
| 074 | 管理員可以安裝或接管 Ollama 並管理模型的下載、刪除、複製與配額 | AI 與模型 | 052 | [#73](https://github.com/HazelnutParadise/hazelminx/issues/73) |
| 075 | 管理員可以選 GPU、在網頁測試模型，並透過 Token 代理發布推論 API | AI 與模型 | 074, 062 | [#74](https://github.com/HazelnutParadise/hazelminx/issues/74) |
| 076 | 管理員可以保留基線 AI／MCP／Agent 能力，MCP 預設唯讀且危險操作需批准 | AI 與模型 | 074, 015 | [#75](https://github.com/HazelnutParadise/hazelminx/issues/75) |
| 111 | 管理員可以建立多個模型庫、在面板搜尋並下載 Hugging Face 模型，再用內建的 vLLM 或 llama.cpp 部署推論服務 | AI 與模型 | 074, 075 | [#118](https://github.com/HazelnutParadise/hazelminx/issues/118) |
| 115 | 管理員可以在指定主機與磁碟建立物件儲存（預設 RustFS），管理 bucket 與限定範圍的金鑰，給應用用、當備份目的地，並接管或遷移既有 MinIO | 資料庫 | 039, 040, 077, 109 | [#131](https://github.com/HazelnutParadise/hazelminx/issues/131) |
| 077 | 管理員可以建立本機、S3、SFTP、WebDAV、雲端硬碟與 NAS 備份目的地並測試讀寫 | 備份與還原 | 011, 017 | [#76](https://github.com/HazelnutParadise/hazelminx/issues/76) |
| 078 | 使用者可以備份應用、資料庫、目錄與平台設定，含一致性、多目的地、保留與加密 | 備份與還原 | 077, 069, 046 | [#77](https://github.com/HazelnutParadise/hazelminx/issues/77) |
| 079 | 管理員可以隔離演練還原、預覽覆寫並還原到不同節點與磁碟 | 備份與還原 | 078 | [#78](https://github.com/HazelnutParadise/hazelminx/issues/78) |
| 080 | 管理員可以建立計畫任務，設定重疊、錯過、重試、依賴、通知與腳本庫 | 計畫任務 | 008, 017 | [#79](https://github.com/HazelnutParadise/hazelminx/issues/79) |
| 081 | 管理員可以設定告警、通知管道與靜音，並從告警跳到相關資源 | 監控與告警 | 020, 018 | [#80](https://github.com/HazelnutParadise/hazelminx/issues/80) |
| 082 | 管理員可以監控 HazelminX 自己並輸出標準監控指標 | 監控與告警 | 020 | [#81](https://github.com/HazelnutParadise/hazelminx/issues/81) |
| 083 | 管理員可以匯出匯入設定、收發整合 Webhook，並用 CLI 查看版本、診斷與升級 | API、CLI 與整合 | 010, 016 | [#82](https://github.com/HazelnutParadise/hazelminx/issues/82) |

## M5 多節點、叢集、遷移與發布

| 票 | 使用者可以做什麼 | Epic | Blocked by | Issue |
|---|---|---|---|---|
| 084 | 管理員可以在單一畫面查看與批次操作跨節點資源 | 節點與 Agent | 019, 017 | [#83](https://github.com/HazelnutParadise/hazelminx/issues/83) |
| 085 | 使用者可以跨節點複製資料並確認 UID／GID 映射 | 檔案管理 | 028, 084 | [#84](https://github.com/HazelnutParadise/hazelminx/issues/84) |
| 086 | 管理員可以連接既有 Kubernetes／K3s 並管理工作負載、Service、設定與診斷 | Kubernetes 與叢集 | 019 | [#85](https://github.com/HazelnutParadise/hazelminx/issues/85) |
| 087 | 管理員可以建立 K3s 叢集、加入／移除／升級節點並建立高可用 | Kubernetes 與叢集 | 086, 055, 016 | [#86](https://github.com/HazelnutParadise/hazelminx/issues/86) |
| 088 | 使用者可以安裝 Helm Chart、管理儲存、匯入 YAML、備份 datastore 並安排維護 | Kubernetes 與叢集 | 086 | [#87](https://github.com/HazelnutParadise/hazelminx/issues/87) |
| 089 | 管理員可以在符合條件時不中斷部署，不符合時看到具體原因與回復選項 | 不中斷部署 | 046, 056, 008 | [#88](https://github.com/HazelnutParadise/hazelminx/issues/88) |
| 090 | 系統可以用控制世代與資源擁有者阻止舊控制中心或第二個控制器寫入 | 節點與 Agent | 008, 019 | [#89](https://github.com/HazelnutParadise/hazelminx/issues/89) |
| 091 | 管理員可以從 1Panel 乾跑匯入並分批接管，原服務未批准前不停止 | 遷移與接管 | 053, 056, 069, 078 | [#90](https://github.com/HazelnutParadise/hazelminx/issues/90) |
| 093 | 管理員可以把 Windows Server 加為受管節點（條件式範圍，待核定） | Windows 節點 | 019, 012 | [#92](https://github.com/HazelnutParadise/hazelminx/issues/92) |
| 094 | 管理員可以在控制中心完全損毀後用救援工具與復原金鑰在乾淨主機還原 | 備份與還原 | 078, 013 | [#93](https://github.com/HazelnutParadise/hazelminx/issues/93) |
| 096 | 使用者可以在 360px 手機與只用鍵盤的情況完成日常操作 | 品質與驗收 | 017 | [#95](https://github.com/HazelnutParadise/hazelminx/issues/95) |
| 097 | 維護者可以發布附簽署清單、SBOM、授權與支援矩陣的正式 Release | 發布與供應鏈 | 006, 036 | [#96](https://github.com/HazelnutParadise/hazelminx/issues/96) |
| 098 | 驗收者可以依 G-01 至 G-14 門檻與需求→測試→證據追溯表判定可否發布 | 品質與驗收 | 092, 097 | [#97](https://github.com/HazelnutParadise/hazelminx/issues/97) |
| 099 | 維護者可以依 38 章情境量測效能並附測試條件 | 品質與驗收 | 084, 066 | [#98](https://github.com/HazelnutParadise/hazelminx/issues/98) |
| 116 | 維護者在第一次正式發版前把所有 migration 合併成單一個 0001，全新安裝直接建出最終結構 | 發布與供應鏈 | — | [#134](https://github.com/HazelnutParadise/hazelminx/issues/134) |

## M6 宿主機服務模組（Webmin 等價）

規格增補 01（`engineering/specs/addendum-01-host-service-modules.md`），2026-11-07 使用者核定納入。

規格增補 02（`engineering/specs/addendum-02-multi-environment.md`，同一台主機上的多個引擎環境，ENV-001～009、T-149～156），2026-11-07 使用者核定，驗收條件併入票 039、040、042、086。

| 票 | 使用者可以做什麼 | Epic | Blocked by | Issue |
|---|---|---|---|---|
| 100 | 維運者可以在通用框架裡看模組狀態、結構化或原始編輯設定、套用前驗證並回滾 | 宿主機服務模組 | 022, 012, 029 | [#107](https://github.com/HazelnutParadise/hazelminx/issues/107) |
| 101 | 維運者可以管理 BIND 權威 DNS 與 DHCP（ISC／Kea）的 zone、紀錄、子網、租約 | 宿主機服務模組 | 100 | [#108](https://github.com/HazelnutParadise/hazelminx/issues/108) |
| 102 | 維運者可以管理 Postfix／Dovecot 的網域、信箱、別名、TLS 與佇列 | 宿主機服務模組 | 100, 011 | [#109](https://github.com/HazelnutParadise/hazelminx/issues/109) |
| 103 | 維運者可以管理 Samba 分享與 NFS exports 並看目前連線 | 宿主機服務模組 | 100, 023 | [#110](https://github.com/HazelnutParadise/hazelminx/issues/110) |
| 104 | 維運者可以管理宿主機原生 Apache／Nginx 的虛擬主機與模組，並與 Zentinel 分工 | 宿主機服務模組 | 100, 060 | [#111](https://github.com/HazelnutParadise/hazelminx/issues/111) |
| 105 | 維運者可以管理 logrotate 與磁碟配額 | 宿主機服務模組 | 100, 030 | [#112](https://github.com/HazelnutParadise/hazelminx/issues/112) |
| 106 | 維運者可以管理 PAM、MIME 對映與 CUPS 印表機 | 宿主機服務模組 | 100, 009 | [#113](https://github.com/HazelnutParadise/hazelminx/issues/113) |

規格增補 04（`engineering/specs/addendum-04-project-units.md`，專案的部署單元、單元之間的連線與 env 檔，PRJ-001～015、T-189～220），2026-11-08 使用者核定。由票 108、109、110 擁有。

規格增補 05（`engineering/specs/addendum-05-model-hub.md`，內建 Hugging Face 模型 runtime 與模型庫，HFM-001～008、T-221～230），2026-11-08 使用者核定。由票 111 擁有。

規格增補 06（`engineering/specs/addendum-06-app-network-mounts.md`，1Panel 商店範本的轉換，以及應用的網路與資料掛載，APX-001～008、T-234～241），2026-11-08 使用者核定（含 54.1 網路模型）。由票 112 擁有。

規格增補 07（`engineering/specs/addendum-07-clean-uninstall.md`，主機變更帳本與完全移除，UNX-001～007、T-244～251），2026-11-08 使用者核定。UNX-001／002 由票 113 擁有，UNX-003～007 由 037 擁有。

規格增補 08（`engineering/specs/addendum-08-git-deploy-objstore.md`，既有 Compose 專案的部署相容、分支觸發與物件儲存，GDP-001～014、OBJ-001～008、T-252～267），2026-11-08 使用者核定。GDP-001～010 由票 114 擁有，GDP-011～014 由 050 擁有，OBJ-001～008 由 115 擁有。

規格增補 09（`engineering/specs/addendum-09-fail2ban.md`，Fail2ban 管理，F2B-001～008、T-268～275），2026-11-08 使用者核定。由票 034 擁有。

## 覆蓋檢查

- 規格需求 449 條＋增補 01 的 14 條＋增補 02 的 9 條＋增補 03 的 15 條＋增補 04 的 15 條＋增補 05 的 8 條＋增補 06 的 8 條＋增補 07 的 7 條＋增補 08 的 22 條＋增補 09 的 8 條，已指派擁有票 555 條，未指派 0 條。
- 驗收案例 186 個＋增補 01 的 9 個＋增補 02 的 8 個＋增補 03 的 37 個＋增補 04 的 40 個＋增補 05 的 10 個＋增補 06 的 8 個＋增補 07 的 8 個＋增補 08 的 16 個＋增補 09 的 8 個，已連到票 330 個。
- 本檔由 `engineering/tickets/traceability.json` 同步產生；修改票的需求範圍時同時更新兩者。
