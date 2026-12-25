#!/usr/bin/env python3
"""重新設計的資訊架構清單：同一份資料產生 design/redesign/ia.md 與 ia.html。

用法：python3 design/tools/build_ia.py
改清單時只改這個檔的資料，再重跑，兩份輸出才會一致。
"""
import html
import os

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "..", "redesign")

# ---------------------------------------------------------------- 角色與任務

ROLES = [
    ("自己架站的人", "一到三台主機，沒有專職維運。想把網站或服務放上去，放好就不想再管。", "部署、綁網址、看有沒有壞、備份"),
    ("寫程式的人", "會用 Git 和 Docker，不熟 Linux 管理。", "從 GitHub 部署、改變數、看日誌、回到上一版"),
    ("管主機的人", "管很多台主機，熟命令列，只在面板比較快時才用。", "加主機、更新、防火牆、磁碟、找出誰佔資源"),
    ("只能看的人", "主管或查帳的人。", "看狀態、看誰改了什麼"),
]

TASKS = [
    ("每天", "看有沒有事要處理", "首頁"),
    ("每天", "部署新版、部署壞了回到上一版", "專案 › 部署"),
    ("每天", "看日誌、重啟一個服務", "專案 › 日誌"),
    ("每週", "套用安全更新", "主機 › 更新"),
    ("每週", "確認備份有成功", "備份"),
    ("每週", "處理告警", "監控 › 問題"),
    ("偶爾", "加一台主機", "主機 › 新增主機"),
    ("偶爾", "新增網站、綁網址和 HTTPS", "網站 › 新增網站"),
    ("偶爾", "還原備份", "備份 › 紀錄 › 還原"),
    ("偶爾", "關掉不該對外的 Port", "安全 › 對外開放"),
    ("偶爾", "加同事、改權限", "設定 › 成員"),
    ("很少", "格式化磁碟、搬資料、建叢集、改平台設定", "主機 › 磁碟、擴充功能、設定"),
]

# ---------------------------------------------------------------- 分組（卡片分類）

SORT = [
    ("我放上去的東西", "專案、網站、資料庫", "使用者最常回來看的三樣，各有一個側欄入口。"),
    ("跑這些東西的機器", "主機，以及主機底下的容器、排程、更新", "先選哪一台，再做那台的事。跨主機要看的三樣放在主機的子項。"),
    ("保護它們", "備份、監控、安全", "平常不用進來，出事時要一步就到。"),
    ("發生過什麼", "活動（工作進度、操作紀錄、待批准）", "所有要等的操作和誰改了什麼都在這裡。"),
    ("不一定用得到", "Kubernetes、AI 模型、API 代理、物件儲存、主機服務", "在「擴充功能」開啟後才出現在側欄。"),
    ("設定一次就好", "成員、連線、平台、開發者、搬家", "集中在「設定」，有自己的左側選單。"),
]

# ---------------------------------------------------------------- 漸進揭露

LAYERS = [
    ("第一層", "打開頁面就看到", "現在的狀態、一張清單、一個主按鈕。最多 3～5 件事。"),
    ("第二層", "分頁", "同一個東西的其他面向，例如專案的部署、變數、日誌。一頁最多 8 個分頁。"),
    ("第三層", "列尾的「⋯」和對話框", "不常用的動作，例如改名、複製、移除。"),
    ("第四層", "「進階」收合區和原始檔編輯", "給熟手用的細部設定。預設收著，值由系統先填好。"),
]

RULES = [
    "每一頁只做一件事，頁面標題就是那件事。",
    "每一頁只有一個主按鈕，其他動作放進列尾的「⋯」。",
    "清單一律是表格，最多 6 欄，欄位文字不超過 8 個字。",
    "按鈕只寫 2～4 個字的動作，說明放在滑鼠移上去的提示。",
    "新增流程最多 4 步，每步最多 5 個欄位，其他放「進階」。",
    "還沒開啟的功能不出現在側欄。",
    "會影響服務或刪資料的動作，先顯示會改什麼、影響誰、能不能回復，再讓使用者確認。",
    "要等的操作一律變成工作，畫面右下角顯示進度，離開頁面也不會中斷。",
]

# ---------------------------------------------------------------- 頁面
# 每頁：名稱、用途、第一層、收起來的（放哪）、從哪裡進來、會連到哪

def P(name, purpose, first, tucked, entry, links):
    return dict(name=name, purpose=purpose, first=first, tucked=tucked, entry=entry, links=links)

AREAS = [
    dict(id="shell", name="全站共用", place="每一頁都有", note="這些不是側欄項目，任何頁面都用得到。", pages=[
        P("登入", "進入 HazelminX。",
          ["帳號密碼", "用公司帳號登入", "二次驗證"],
          ["復原碼登入（連結）", "忘記密碼的救援說明（連結）"],
          "打開網址", "首頁、首次設定"),
        P("首次設定", "剛裝好時建立第一個管理員。",
          ["建立管理員", "開啟二次驗證", "加第一台主機"],
          ["外部位址與 HTTPS（進階）"],
          "安裝後第一次打開", "首頁"),
        P("頂列", "每頁上方固定的一排。",
          ["搜尋（⌘K）", "進行中的工作數", "告警鈴鐺", "帳號選單"],
          ["語言、深淺色（帳號選單內）"],
          "每一頁", "搜尋、工作面板、監控 › 問題、我的帳號"),
        P("側欄", "九個入口，每一頁左邊固定的一排。",
          ["九個入口，主機底下有三個子項", "要處理的件數", "擴充功能、設定、說明"],
          ["收合側欄：只剩圖示，滑過會出現名稱，下次打開還是收著"],
          "每一頁", "每個入口的第一頁"),
        P("搜尋", "用名字找到任何主機、專案、網站、容器或設定頁。",
          ["輸入框", "結果清單", "最近開過的"],
          ["常用動作（輸入「部署」「重啟」）"],
          "頂列、⌘K", "任何一頁"),
        P("工作面板", "看剛才按下去的操作做到哪。",
          ["步驟與進度", "輸出", "取消"],
          ["完整輸出（開新頁）", "重試"],
          "頂列的工作數、操作後右下角的提示", "活動 › 工作"),
        P("變更確認", "動手前看清楚會改什麼。",
          ["會改什麼", "影響哪些服務", "能不能回復", "確認按鈕"],
          ["前後差異（展開）", "需要別人批准時改成「送出審核」"],
          "任何會影響服務或刪資料的按鈕", "工作面板、活動 › 待批准"),
        P("狀態畫面", "空的、載入中、出錯、主機離線、元件停止時要顯示什麼。",
          ["發生什麼事", "影響什麼", "下一步按鈕"],
          ["原始錯誤訊息（展開）"],
          "各頁自動出現", "相關的修復頁"),
    ]),
    dict(id="home", name="首頁", place="側欄", note="回答一個問題：現在有沒有事要我處理。", pages=[
        P("首頁", "一眼看出有沒有事要處理。",
          ["一句話總結（幾件事要看）", "要處理的事（最多 5 件）", "四個數字：主機、專案、備份、更新", "最忙的主機"],
          ["最近的活動（頁尾 5 筆）", "還沒有主機時改成三步開始：加主機、部署專案、設定備份"],
          "登入後、側欄", "監控 › 問題、主機詳細、專案詳細、備份、主機 › 更新"),
    ]),
    dict(id="projects", name="專案", place="側欄", note="用 GitHub、Compose 檔、範本或映像部署的應用都叫專案。應用商店併進「新增專案」的範本來源。", pages=[
        P("專案清單", "看全部專案的狀態，挑一個進去。",
          ["專案表格（名稱、狀態、主機、網址、上次部署）", "篩選：全部、有問題、已停止", "「新增專案」"],
          ["依主機或環境分組", "批次重啟、停止（勾選後出現）"],
          "側欄「專案」", "專案詳細、新增專案"),
        P("新增專案", "把一個應用放到主機上。三步：來源、設定、檢查並部署。",
          ["選來源：GitHub、範本、Compose 檔、映像", "名稱、主機、環境", "變數（上傳或貼上 .env）", "「部署」"],
          ["網址與 HTTPS（可之後再設）", "Port、資料位置、資源上限、網路（進階）", "相容性檢查結果（有問題才展開）"],
          "專案清單、首頁的開始步驟、搜尋", "挑選 GitHub 倉庫、範本目錄、專案詳細"),
        P("挑選 GitHub 倉庫", "從已連結的帳號挑倉庫、分支和 Compose 檔。",
          ["帳號切換", "倉庫搜尋", "分支", "Compose 檔位置"],
          ["手動貼網址（連結）", "指定 tag 或 commit（進階）"],
          "新增專案 › GitHub、專案 › 設定 › 來源", "設定 › GitHub（還沒連結時）"),
        P("範本目錄", "從現成的應用範本挑一個來裝。",
          ["搜尋", "分類", "範本卡片"],
          ["範本詳細：版本、需要的資源、支援的主機類型"],
          "新增專案 › 範本", "新增專案的設定步驟"),
        P("專案詳細 › 概況", "這個專案現在好不好。",
          ["狀態與網址", "服務清單（狀態、CPU、記憶體）", "最近一次部署", "「部署」"],
          ["環境切換（標題旁）", "重啟、停止、複製到新環境（⋯）", "服務關係圖（切換檢視）", "有新版範本時的更新提示"],
          "專案清單、首頁、搜尋", "服務詳細、部署詳細、網站詳細"),
        P("專案詳細 › 部署", "看每一次部署，壞了就回到上一版。",
          ["部署紀錄（版本、誰、結果、花多久）", "「回到這版」"],
          ["部署詳細頁：步驟、輸出、和上一版的差異"],
          "專案詳細分頁", "部署詳細、工作面板"),
        P("專案詳細 › 變數", "管理這個專案用的環境變數和 .env 檔。",
          ["變數表格（名稱、值遮住、用在哪個服務）", "「新增變數」", "上傳 .env"],
          ["共用變數與只給這個環境的變數（篩選）", "套用前預覽會改到哪些服務", "機密輪替（⋯）"],
          "專案詳細分頁", "變更確認"),
        P("專案詳細 › 日誌", "看這個專案各服務印出的訊息。",
          ["服務切換", "即時日誌", "搜尋"],
          ["時間範圍", "下載"],
          "專案詳細分頁", "服務詳細"),
        P("專案詳細 › 設定", "改專案本身的設定。左側小選單一次看一類。",
          ["一般（名稱、主機）", "來源（倉庫、分支）", "自動部署", "部署方式", "移除專案"],
          ["Compose 檔編輯（圖形或原始檔）", "不中斷部署的健康檢查與等待時間（進階）", "正式環境要先批准才部署"],
          "專案詳細分頁", "挑選 GitHub 倉庫、變更確認"),
        P("服務詳細", "專案裡的一個服務（一個容器或一組）。",
          ["狀態與用量", "Port 與資料位置", "分頁：概況、日誌、終端機、檔案、設定"],
          ["完整設定內容（唯讀，展開）", "資源上限、健康檢查（設定內）"],
          "專案概況的服務列、容器清單", "主機詳細、網站詳細"),
    ]),
    dict(id="sites", name="網站", place="側欄", note="網址、HTTPS 和流量轉送。", pages=[
        P("網站清單", "看全部網址指到哪、HTTPS 有沒有效。",
          ["網站表格（網址、指到哪、HTTPS、防護）", "「新增網站」", "分頁：網站、憑證、執行環境、流量"],
          ["依主機篩選", "還沒安裝網站入口時，改顯示「安裝入口」"],
          "側欄「網站」", "網站詳細、新增網站"),
        P("新增網站", "讓一個網址連到服務。三步：類型、網址、檢查。",
          ["類型：轉到專案的服務、靜態檔案、語言環境、TCP／UDP 轉送", "網址", "HTTPS（預設自動申請）", "DNS 檢查結果"],
          ["自己上傳憑證", "只給內網用", "DNS 驗證（進階）"],
          "網站清單、專案概況的「綁網址」", "網站詳細"),
        P("網站詳細", "一個網站的全部設定，分頁各管一件事。",
          ["狀態與指到哪", "HTTPS 到期日", "最近的流量與錯誤", "分頁：概況、轉送規則、HTTPS、防護、流量、日誌、設定"],
          ["多個後端與健康檢查（轉送規則內）", "標頭、快取、壓縮、上傳上限、重新導向（設定內）", "訪客 IP 來源：直接、Cloudflare、Tunnel（設定內）", "回到上一版設定（設定內）"],
          "網站清單、專案概況的網址", "專案詳細、安全 › 網站防護"),
        P("憑證（分頁）", "看哪些憑證快到期。",
          ["憑證表格（網址、到期日、來源）", "「新增憑證」"],
          ["憑證服務帳號與 DNS 供應商（移到設定 › 連線）"],
          "網站清單分頁", "網站詳細 › HTTPS"),
        P("執行環境（分頁）", "PHP、Node 這類語言環境的版本與狀態。",
          ["環境表格（語言、版本、用在哪些網站）", "「新增環境」"],
          ["擴充套件、依賴、重新建置（環境詳細頁）"],
          "網站清單分頁", "網站詳細"),
        P("流量（分頁）", "全部網站的流量概況。",
          ["時間範圍", "請求量趨勢", "各網站排行", "錯誤比例"],
          ["來源國家、熱門路徑、裝置（往下捲）", "連結 Cloudflare 數據", "資料不完整時的提示"],
          "網站清單分頁", "網站詳細 › 流量"),
    ]),
    dict(id="db", name="資料庫", place="側欄", note="安裝、連線和看資料。", pages=[
        P("資料庫清單", "看全部資料庫在哪台、好不好。",
          ["資料庫表格（名稱、種類、主機、大小、連線數）", "「新增資料庫」"],
          ["新增時三選一：裝新的、連接已在跑的、連遠端的"],
          "側欄「資料庫」", "資料庫詳細"),
        P("資料庫詳細", "管理一個資料庫。",
          ["狀態與容量", "連線資訊（可複製）", "上次備份", "分頁：概況、資料、查詢、帳號、備份、設定"],
          ["要不要對外開放（設定內，預設關）", "版本升級（設定內）", "慢查詢與連線清單（概況往下）"],
          "資料庫清單、專案概況", "資料瀏覽、備份、安全 › 對外開放"),
        P("資料瀏覽", "看和改裡面的資料。整頁工具：左邊是樹，右邊是表格。",
          ["資料表或鍵的清單", "資料列表格", "篩選", "「新增一列」"],
          ["改結構、索引（⋯）", "匯入、匯出（⋯）", "別人同時改到時的提示"],
          "資料庫詳細 › 資料", "查詢"),
        P("查詢", "直接下 SQL 或指令。",
          ["輸入區", "「執行」", "結果表格"],
          ["歷史查詢", "匯出結果"],
          "資料庫詳細 › 查詢", "資料瀏覽"),
    ]),
    dict(id="hosts", name="主機", place="側欄（子項：容器、排程、更新）", note="先選一台，再做那台的事。", pages=[
        P("主機清單", "看全部主機的狀態。",
          ["主機表格（名稱、狀態、CPU、記憶體、磁碟、專案數）", "篩選與群組", "「新增主機」"],
          ["批次加標籤、進維護（勾選後出現）"],
          "側欄「主機」", "主機詳細、新增主機"),
        P("新增主機", "把一台主機接進來。",
          ["一行安裝指令", "「複製」", "等待連上的進度", "幫它取名"],
          ["離線安裝包", "出站代理與自訂憑證（進階）"],
          "主機清單、首頁的開始步驟", "主機詳細"),
        P("主機詳細 › 概況", "這台主機現在好不好。",
          ["狀態與基本資料", "CPU、記憶體、磁碟、網路四個量表", "要處理的事", "這台上的專案"],
          ["歷史圖表（1 小時到 30 天）", "GPU（有才出現）", "最吃資源的程序（往下捲）", "重新開機、關機（⋯）"],
          "主機清單、首頁、告警", "專案詳細、監控 › 問題"),
        P("主機詳細 › 容器", "這台上的容器。內容同「容器」頁，只是先篩好這台。",
          ["容器表格", "啟動、停止、重啟"],
          ["映像、網路、儲存卷（分頁切換）"],
          "主機詳細分頁", "容器詳細"),
        P("主機詳細 › 檔案", "瀏覽和編輯這台上的檔案。",
          ["路徑列", "檔案表格", "上傳", "「新增」"],
          ["編輯器（開新頁）", "權限與擁有者（⋯）", "壓縮、解壓縮（⋯）", "分享連結、回收桶、歷史版本（⋯）", "複製到另一台主機（⋯）"],
          "主機詳細分頁、容器的資料位置連結", "檔案編輯器"),
        P("主機詳細 › 終端機", "在網頁上開這台的命令列。",
          ["終端機", "目前登入的身分", "新分頁"],
          ["常用指令（側邊收合）"],
          "主機詳細分頁、搜尋", "無"),
        P("主機詳細 › 系統", "作業系統層的管理。左側小選單一次看一類。",
          ["左側小選單：套件、系統服務、程序、使用者、SSH、時間與名稱、日誌", "選到的那一類的表格", "那一類的主按鈕"],
          ["改設定檔（⋯）", "套件來源與簽章（套件內的第二個小分頁）", "調整優先順序、結束與強制結束程序（⋯）", "允許或取消 sudo（⋯）", "系統帳號（使用者內的第二個小分頁）"],
          "主機詳細分頁", "主機 › 更新、安全 › SSH 金鑰"),
        P("主機詳細 › 磁碟", "看空間夠不夠、磁碟健不健康。",
          ["磁碟與分割區表格（容量、已用、健康）", "誰佔了空間", "「新增掛載」"],
          ["格式化、建立 RAID／LVM／加密（精靈，另開頁）", "網路磁碟 SMB／NFS", "搬移應用資料（精靈）", "快照", "應用資料預設位置"],
          "主機詳細分頁、磁碟告警", "磁碟操作精靈、備份"),
        P("主機詳細 › 網路", "防火牆和網路設定。",
          ["防火牆規則表格", "對外開放的 Port", "「新增規則」"],
          ["網卡、IP、DNS、路由（第二個小分頁）"],
          "主機詳細分頁、安全 › 對外開放", "變更確認"),
        P("主機詳細 › 設定", "這台主機在 HazelminX 裡的設定。",
          ["名稱、標籤與用途（正式、測試、實驗）", "維護模式", "容器引擎（Docker／Podman）", "移除主機"],
          ["引擎設定與資料位置", "重新註冊、換憑證、停用憑證", "這台被改過什麼（變更紀錄）", "移除時三選一：只移除管理、連同安裝的東西、完全還原"],
          "主機詳細分頁", "變更確認"),
        P("容器", "跨主機看全部容器。",
          ["容器表格（名稱、狀態、主機、所屬專案、用量）", "分頁：容器、映像、網路、儲存卷", "「新增容器」"],
          ["接管不是 HazelminX 建的容器（列上的「接管」）", "清理沒用到的映像（映像分頁）"],
          "側欄「主機 › 容器」", "容器詳細、專案詳細"),
        P("容器詳細", "一個容器的狀況。",
          ["狀態與用量", "Port 與資料位置", "分頁：概況、日誌、終端機、檔案、設定"],
          ["屬於專案的容器，改設定要回專案改（顯示連結）"],
          "容器清單、主機 › 容器、服務詳細", "專案詳細、主機詳細"),
        P("排程", "定時要跑的工作。",
          ["排程表格（名稱、主機、多久一次、上次結果、下次時間）", "「新增排程」", "分頁：排程、腳本"],
          ["新增時三步：做什麼、何時、失敗怎麼辦", "執行紀錄與輸出（排程詳細頁）", "重疊、錯過、重試的處理（進階）"],
          "側欄「主機 › 排程」", "排程詳細、備份"),
        P("更新", "看哪些東西有新版，一次套用。",
          ["待更新表格", "分頁：系統套件、容器映像、HazelminX", "「套用安全更新」"],
          ["依主機或依套件檢視", "維護時段", "暫不更新某個套件（⋯）"],
          "側欄「主機 › 更新」、首頁", "變更確認、工作面板"),
    ]),
    dict(id="backup", name="備份", place="側欄", note="備了什麼、存在哪、能不能還原。", pages=[
        P("備份 › 項目", "看每樣東西有沒有備份到。",
          ["備份表格（備什麼、多久一次、上次結果、存在哪）", "篩選：全部、沒備份、失敗", "「新增備份」"],
          ["新增時三步：備什麼、存哪裡、多久一次留幾份", "加密、壓縮、限速、資料一致性（進階）", "立刻備份一次（⋯）"],
          "側欄「備份」、首頁", "備份詳細、目的地"),
        P("備份 › 目的地", "備份要存到哪。",
          ["目的地表格（名稱、種類、剩餘空間、上次測試）", "「新增目的地」"],
          ["測試連線", "換密碼或金鑰", "限制哪些主機能用（進階）"],
          "備份分頁", "備份 › 項目"),
        P("備份 › 紀錄", "每一次備份的結果。",
          ["紀錄表格（時間、項目、大小、結果）", "「還原」"],
          ["下載", "驗證完整性", "還原演練（⋯）"],
          "備份分頁", "還原"),
        P("還原", "把一份備份放回去。四步：選哪份、還原到哪、看會蓋掉什麼、確認。",
          ["選備份", "還原到原處或別台", "會被蓋掉的內容", "「開始還原」"],
          ["只還原部分檔案", "還原到別的磁碟（進階）"],
          "備份 › 紀錄、資料庫詳細 › 備份", "工作面板"),
    ]),
    dict(id="monitor", name="監控", place="側欄", note="出事時從這裡處理。", pages=[
        P("監控 › 問題", "現在有哪些事不對。",
          ["問題表格（什麼事、哪裡、多久了）", "篩選：未處理、已知道、全部"],
          ["問題詳細頁：發生什麼、影響什麼、證據、下一步", "先靜音一段時間（⋯）"],
          "側欄「監控」、告警鈴鐺、首頁", "主機詳細、專案詳細、網站詳細"),
        P("監控 › 日誌", "跨主機、跨服務搜尋日誌。",
          ["搜尋框", "來源篩選", "時間範圍", "日誌清單"],
          ["下載", "存成常用搜尋"],
          "監控分頁、搜尋", "服務詳細、主機詳細"),
        P("監控 › 規則", "什麼情況要通知我。",
          ["規則表格（看什麼、門檻、通知誰）", "「新增規則」"],
          ["預設規則已建好，可直接改門檻"],
          "監控分頁", "監控 › 通知"),
        P("監控 › 通知", "告警要送到哪。",
          ["通知管道表格（Email、Webhook 等）", "「新增管道」", "「送測試」"],
          ["靜音時段"],
          "監控分頁", "無"),
    ]),
    dict(id="security", name="安全", place="側欄", note="跨主機看哪裡有風險。細部規則回到各主機、各網站去改。", pages=[
        P("安全 › 對外開放", "哪些 Port 正對著網路開放。",
          ["Port 表格（Port、哪台、誰開的、對誰開放）", "「封鎖」"],
          ["已允許的例外", "只看資料庫類的 Port（篩選）"],
          "側欄「安全」、首頁", "主機 › 網路、變更確認"),
        P("安全 › 網站防護", "各網站的防護開了沒、擋了什麼。",
          ["網站表格（網站、模式、今天擋下幾次）", "最近被擋的請求"],
          ["規則更新", "可信的代理來源（Cloudflare 等）", "把誤擋的加入例外（列上）"],
          "安全分頁", "網站詳細 › 防護"),
        P("安全 › 登入防護", "擋掉一直亂試密碼的來源。",
          ["封鎖名單（來源、原因、何時解除）", "「解除封鎖」"],
          ["防護規則：看哪些服務、試幾次就擋（第二個小分頁）", "永遠不擋的來源"],
          "安全分頁", "主機 › 系統 › SSH"),
        P("安全 › SSH 金鑰", "誰的金鑰能登入哪些主機。",
          ["金鑰表格（名稱、誰的、能進哪些主機）", "「新增金鑰」"],
          ["一次授權或撤銷多台", "主機指紋（⋯）"],
          "安全分頁", "主機 › 系統 › SSH"),
    ]),
    dict(id="activity", name="活動", place="側欄", note="做過什麼、正在做什麼、等誰點頭。", pages=[
        P("活動 › 工作", "所有要等的操作。",
          ["工作表格（做什麼、對象、狀態、誰按的）", "篩選：進行中、失敗、全部"],
          ["工作詳細頁：步驟、輸出、取消、重試"],
          "側欄「活動」、頂列工作數", "相關的專案、主機"),
        P("活動 › 紀錄", "誰在什麼時候改了什麼。",
          ["紀錄表格（時間、誰、做了什麼、對象）", "搜尋與篩選"],
          ["匯出", "前後差異（列展開）"],
          "活動分頁", "相關頁面"),
        P("活動 › 待批准", "需要你點頭才能執行的變更。",
          ["待批准清單", "「批准」", "「退回」"],
          ["變更內容與影響（點進去看）"],
          "活動分頁、通知", "變更確認"),
    ]),
    dict(id="ext", name="擴充功能", place="側欄底部，開啟後各自出現在側欄", note="不是每個人都用得到的功能。在這頁開啟後，側欄才多出那一項。", pages=[
        P("擴充功能", "看有哪些功能可以開。",
          ["功能卡片（一句話說明、狀態）", "「開啟」"],
          ["需要的元件會一起安裝，先顯示會裝什麼"],
          "側欄底部", "各擴充功能"),
        P("Kubernetes", "管理叢集。",
          ["叢集表格", "「新增叢集」（連接現有或建立 K3s）", "叢集詳細分頁：概況、應用、網路、儲存、節點、Helm、設定"],
          ["YAML 編輯（⋯）", "升級、備份叢集（設定內）", "排程失敗診斷（應用詳細內）"],
          "開啟後的側欄", "主機詳細、備份"),
        P("AI 模型", "下載模型、試用、開成服務。",
          ["分頁：模型、試聊、推論服務", "模型表格（名稱、大小、在哪台）", "「下載模型」"],
          ["模型庫搜尋（Ollama、Hugging Face）", "用 CPU 或哪張 GPU（服務設定內）", "磁碟配額"],
          "開啟後的側欄", "主機詳細、API 代理"),
        P("API 代理", "把內部服務用 Token 開給別人用。",
          ["分頁：服務、使用者與 Token、用量、失敗", "服務表格", "「新增服務」"],
          ["限速、用量上限、允許的路徑（服務詳細內）", "匯入既有的服務與 Token"],
          "開啟後的側欄", "網站、流量"),
        P("物件儲存", "自己架的 S3 相容儲存。",
          ["儲存桶表格（名稱、大小、物件數）", "「新增儲存桶」"],
          ["桶詳細分頁：檔案、存取金鑰、設定"],
          "開啟後的側欄", "備份 › 目的地"),
        P("主機服務", "在主機上直接跑的服務：DNS、DHCP、郵件、檔案分享、FTP 等。",
          ["服務 × 主機表格（裝了沒、狀態）", "「安裝」"],
          ["每種服務有自己的詳細頁（例如 DNS 的網域與紀錄）", "設定檔版本與回復"],
          "開啟後的側欄", "主機詳細"),
    ]),
    dict(id="settings", name="設定", place="側欄底部，進去後有自己的左側選單", note="設定一次就好的東西。左側選單分五組，一頁只放一類設定。", pages=[
        P("成員", "誰能進來、能做什麼。",
          ["成員表格（名字、角色、上次登入）", "「邀請」", "小分頁：成員、角色、公司帳號登入、登入規則"],
          ["角色用白話命名：只能看、可以部署、管理主機、查帳、擁有者", "限定只能管哪些主機或專案（邀請時的進階）"],
          "設定選單", "我的帳號"),
        P("連線", "HazelminX 連到外面的帳號。",
          ["GitHub", "映像倉庫", "範本來源", "憑證服務與 DNS 供應商", "Cloudflare"],
          ["每一種是一張表格加「新增」", "哪些專案在用這個連線（移除前顯示）", "出站代理與自訂憑證"],
          "設定選單、新增專案時", "挑選 GitHub 倉庫"),
        P("平台", "HazelminX 伺服器本身。",
          ["一般（名稱、語言、時區）", "管理入口（網址、HTTPS）", "更新", "備份與復原", "關於"],
          ["資料保留多久", "診斷包", "要不要回傳使用資訊（預設關）", "移除 HazelminX"],
          "設定選單", "主機 › 更新"),
        P("開發者", "給程式和 AI 用的入口。",
          ["API Token", "Webhook", "AI 工具連線（MCP）"],
          ["匯出設定"],
          "設定選單", "活動 › 紀錄"),
        P("搬家", "從別的工具搬進來。",
          ["從 1Panel 匯入", "搬 OpenResty 網站", "接管現有容器"],
          ["每一項是一個精靈：掃描、挑要搬的、預覽、執行"],
          "設定選單、首次設定", "專案、網站"),
        P("我的帳號", "自己的登入與外觀。",
          ["個人資料", "密碼", "二次驗證與 Passkey", "登入中的裝置", "外觀（語言、深淺色）"],
          ["復原碼（二次驗證內）", "多久沒動作就登出（登入中的裝置內）", "換密碼時保留 API Token", "時區（外觀內）"],
          "頂列帳號選單", "無"),
    ]),
]

SIDEBAR = [
    ("首頁", []),
    ("專案", []),
    ("網站", []),
    ("資料庫", []),
    ("主機", ["容器", "排程", "更新"]),
    ("備份", []),
    ("監控", []),
    ("安全", []),
    ("活動", []),
]
SIDEBAR_EXT = ["Kubernetes", "AI 模型", "API 代理", "物件儲存", "主機服務"]
SIDEBAR_FOOT = ["擴充功能", "設定", "說明"]

# ---------------------------------------------------------------- 流程

FLOWS = [
    ("加一台主機", [
        ("主機清單", "按「新增主機」"),
        ("新增主機", "複製安裝指令，貼到那台主機執行"),
        ("新增主機", "畫面自動顯示「已連上」，取名字"),
        ("主機詳細 › 概況", "看到這台的狀態，流程結束"),
    ]),
    ("從 GitHub 部署專案", [
        ("專案清單", "按「新增專案」"),
        ("新增專案", "選 GitHub，挑倉庫和分支"),
        ("新增專案", "選主機，貼上 .env"),
        ("新增專案", "看檢查結果，按「部署」"),
        ("專案詳細 › 概況", "右下角顯示進度，完成後出現網址"),
    ]),
    ("處理告警", [
        ("頂列鈴鐺或首頁", "點那一件事"),
        ("監控 › 問題詳細", "看發生什麼、影響什麼、建議的下一步"),
        ("主機或專案詳細", "照建議處理，例如重啟服務"),
        ("監控 › 問題", "問題自動消失，或手動標成已知道"),
    ]),
    ("還原備份", [
        ("備份 › 紀錄", "找到要的那一份，按「還原」"),
        ("還原", "選還原到原處或別台"),
        ("還原", "看會被蓋掉的內容"),
        ("變更確認", "輸入名稱確認"),
        ("工作面板", "看進度，完成後連到還原好的專案"),
    ]),
    ("關掉不該對外的 Port", [
        ("首頁或安全 › 對外開放", "看到資料庫的 Port 對外開著"),
        ("安全 › 對外開放", "按那一列的「封鎖」"),
        ("變更確認", "看會影響哪些連線，確認"),
        ("安全 › 對外開放", "那一列從清單消失"),
    ]),
    ("套用安全更新", [
        ("首頁", "點「更新」的數字"),
        ("主機 › 更新", "按「套用安全更新」"),
        ("變更確認", "看哪幾台要重開機，選現在或維護時段"),
        ("工作面板", "逐台顯示結果"),
    ]),
]

# ---------------------------------------------------------------- 需求對照

COVERAGE = [
    ("帳號、角色、登入（IAM、增補 10）", "登入、設定 › 成員、我的帳號、活動 › 待批准"),
    ("介面與平台設定（UI、SET）", "全站共用、設定 › 平台"),
    ("安裝、更新、移除（INS、PKG、UN、REL、增補 07）", "首次設定、主機 › 更新、設定 › 平台、主機詳細 › 設定"),
    ("主機加入與多主機（NOD、SEC）", "主機清單、新增主機、主機詳細 › 設定"),
    ("主機系統管理（SYS、SSH）", "主機詳細 › 系統、網路、終端機，安全 › SSH 金鑰"),
    ("檔案（FIL）", "主機詳細 › 檔案"),
    ("磁碟與儲存（STO）", "主機詳細 › 磁碟"),
    ("容器、映像、引擎（CTR、增補 02）", "容器、容器詳細、主機詳細 › 設定、設定 › 連線"),
    ("Compose、GitHub、變數（CMP、GIT、增補 04、08）", "新增專案、挑選 GitHub 倉庫、專案詳細各分頁、設定 › 連線"),
    ("應用範本（APP、增補 06）", "新增專案 › 範本、專案詳細"),
    ("不中斷部署與回復（DEP）", "專案詳細 › 部署、設定"),
    ("Kubernetes（KUB）", "擴充功能 › Kubernetes"),
    ("網站、憑證、執行環境（WEB、RUN）", "網站清單、新增網站、網站詳細"),
    ("網站防護與訪客 IP（WAF、IP）", "網站詳細 › 防護與設定、安全 › 網站防護"),
    ("登入防護（增補 09）", "安全 › 登入防護"),
    ("流量分析（ANA）", "網站 › 流量、網站詳細 › 流量、API 代理 › 用量"),
    ("API 代理（API）", "擴充功能 › API 代理"),
    ("資料庫（DB、PG、RED、MDB）", "資料庫清單、資料庫詳細、資料瀏覽、查詢"),
    ("AI 與模型（AI、增補 05）", "擴充功能 › AI 模型"),
    ("備份與還原（BAK、BKR）", "備份三個分頁、還原"),
    ("物件儲存（增補 08）", "擴充功能 › 物件儲存"),
    ("排程（JOB）", "主機 › 排程"),
    ("監控與告警（MON）", "監控四個分頁、主機與專案的概況"),
    ("工作與變更計畫（ENG、ROB）", "工作面板、變更確認、活動、狀態畫面"),
    ("整合（INT）", "設定 › 開發者"),
    ("主機服務（增補 01）", "擴充功能 › 主機服務"),
    ("從 1Panel 搬家（PAR、票 091）", "設定 › 搬家"),
    ("Windows 主機（WIN）", "還沒核定，這一版不畫"),
]

REFERENCE = [
    ("側欄短", "ServerOS 的側欄是首頁、專案、主機、監控、流程、活動、整合，主機底下掛服務、更新、備份三個子項。", "我們照這個長度：9 個入口，主機底下掛容器、排程、更新。"),
    ("首頁只講要處理的事", "ServerOS 首頁第一句是「有幾件事要看」，下面是四個數字和要處理的清單。", "首頁照做，圖表移到主機和專案的概況。"),
    ("清單都是表格", "ServerOS 的專案慣例寫明：集合用表格加篩選，不用卡片牆。", "所有清單頁用同一種表格。"),
    ("詳細頁用分頁", "ServerOS 的主機頁分成概況、服務、更新、備份、防火牆、存取、終端機等分頁，服務頁分成概況、部署、日誌、流量、檔案、資料庫、設定。", "主機、專案、網站、資料庫的詳細頁都照這個做法，一個分頁管一件事。"),
    ("新增用對話框或短精靈", "ServerOS 部署服務時先選來源（自己的程式、Compose、現成映像、範本），加主機是一行指令。", "新增專案三步，範本併進來源。加主機一行指令。"),
    ("設定自成一區", "ServerOS 的設定有自己的左側選單，分成工作區、主機、開發者、個人帳號。", "設定分成成員、連線、平台、開發者、搬家五組。"),
]

DECISIONS = [
    ("側欄從 19 項縮成 9 項", "規格第 7.1 節原本列了 19 個導覽項目。新架構把它們收成 9 個入口加擴充功能，功能都還在。規格 7.1 和 DESIGN.md 的資訊架構已經同步修改。"),
    ("應用商店併進「新增專案」", "不再有獨立的應用商店頁。裝範本和從 GitHub 部署走同一條路，裝好之後都是專案。"),
    ("少用的功能先收進「擴充功能」", "Kubernetes、AI 模型、API 代理、物件儲存、主機服務預設不在側欄，開啟後才出現。"),
    ("事件與工作中心重新分配", "告警放進「監控」，工作進度和操作紀錄放進「活動」。"),
]

# ================================================================ 輸出

def page_count():
    return sum(len(a["pages"]) for a in AREAS)


def md_join(items):
    return "<br>".join(items) if items else "無"


def flow_mermaid(steps):
    lines = ["flowchart LR"]
    for i, (page, act) in enumerate(steps):
        lines.append('  s%d["<b>%s</b><br>%s"]' % (i, page, act))
    for i in range(len(steps) - 1):
        lines.append("  s%d --> s%d" % (i, i + 1))
    return "\n".join(lines)


def sitemap_text():
    out = ["HazelminX"]
    by_name = dict((a["name"], a) for a in AREAS)

    def pages_of(area_name, indent):
        a = by_name.get(area_name)
        if not a:
            return
        for p in a["pages"]:
            if p["name"] == area_name:
                continue
            out.append(indent + p["name"])

    for name, kids in SIDEBAR:
        out.append("├─ " + name)
        pages_of(name, "│   · ")
        for k in kids:
            out.append("│   └─ " + k + "（側欄子項）")
    out.append("├─ （開啟後才出現）" + "、".join(SIDEBAR_EXT))
    out.append("├─ 擴充功能")
    out.append("├─ 設定")
    pages_of("設定", "│   · ")
    out.append("└─ 說明")
    out.append("")
    out.append("每一頁都有：" + "、".join(p["name"] for p in by_name["全站共用"]["pages"]))
    return "\n".join(out)


def build_md():
    L = []
    A = L.append
    A("# HazelminX 重新設計：頁面與功能清單")
    A("")
    A("這份清單列出新介面的每一頁：做什麼、第一眼放什麼、哪些東西收起來、從哪裡進來、會連到哪。共 %d 頁，側欄 9 個入口。使用者已在 2026-11-28 確認採用（決策 0037），畫板在 `design/redesign/screens/`，加上狀態畫面、對話框和各頁的分頁與詳細頁共 89 張。" % page_count())
    A("")
    A("這份文件由 `design/tools/build_ia.py` 產生，要改內容請改那個檔再重跑。")
    A("")
    A("## 已確認的改變")
    A("")
    A("下面四件事和方向 B 的設計不一樣，使用者已確認。")
    A("")
    A("| 改變 | 說明 |")
    A("|---|---|")
    for t, d in DECISIONS:
        A("| %s | %s |" % (t, d))
    A("")
    A("## 設計規則")
    A("")
    for r in RULES:
        A("- " + r)
    A("")
    A("### 東西放在第幾層")
    A("")
    A("| 層 | 位置 | 放什麼 |")
    A("|---|---|---|")
    for a, b, c in LAYERS:
        A("| %s | %s | %s |" % (a, b, c))
    A("")
    A("## 誰在用、常做什麼")
    A("")
    A("| 使用者 | 背景 | 主要任務 |")
    A("|---|---|---|")
    for a, b, c in ROLES:
        A("| %s | %s | %s |" % (a, b, c))
    A("")
    A("使用者分類依規格第 5.1 節的角色和 `design/persona-review.md` 的五種審查身分整理。下表的頻率是設計時的假設，還沒有實際使用數據。")
    A("")
    A("| 多常做 | 任務 | 在新架構的位置 |")
    A("|---|---|---|")
    for a, b, c in TASKS:
        A("| %s | %s | %s |" % (a, b, c))
    A("")
    A("## 功能怎麼分組")
    A("")
    A("把規格的 449 條需求和十份增補當成卡片，照使用者會怎麼稱呼它們來分堆，得到六組。")
    A("")
    A("| 組 | 裡面有什麼 | 放在哪 |")
    A("|---|---|---|")
    for a, b, c in SORT:
        A("| %s | %s | %s |" % (a, b, c))
    A("")
    A("## 參考 ServerOS 的地方")
    A("")
    A("只參考頁面結構和互動方式，依據是 ServerOS panel 原始碼（commit `6e135f2`）的側欄定義、頁面清單和專案慣例。沒有使用它的程式碼和品牌素材。")
    A("")
    A("| 做法 | ServerOS 怎麼做 | 我們怎麼用 |")
    A("|---|---|---|")
    for a, b, c in REFERENCE:
        A("| %s | %s | %s |" % (a, b, c))
    A("")
    A("## 站點地圖")
    A("")
    A("```")
    A(sitemap_text())
    A("```")
    A("")
    A("## 主要流程")
    A("")
    for title, steps in FLOWS:
        A("### " + title)
        A("")
        A("```mermaid")
        A(flow_mermaid(steps))
        A("```")
        A("")
        for i, (page, act) in enumerate(steps):
            A("%d. 在「%s」：%s。" % (i + 1, page, act))
        A("")
    A("## 每一頁的清單")
    A("")
    for a in AREAS:
        A("### %s" % a["name"])
        A("")
        A("位置：%s。%s" % (a["place"], a["note"]))
        A("")
        A("| 頁面 | 用途 | 第一層（打開就看到） | 收起來的 | 從哪裡進來 | 會連到 |")
        A("|---|---|---|---|---|---|")
        for p in a["pages"]:
            A("| %s | %s | %s | %s | %s | %s |" % (
                p["name"], p["purpose"], md_join(p["first"]), md_join(p["tucked"]), p["entry"], p["links"]))
        A("")
    A("## 規格的功能都放在哪")
    A("")
    A("| 規格的功能（需求代號） | 新架構的位置 |")
    A("|---|---|")
    for a, b in COVERAGE:
        A("| %s | %s |" % (a, b))
    A("")
    return "\n".join(L)


# ---------------------------------------------------------------- HTML

CSS = """
/* 版面：左側固定目錄（寬螢幕），右側一欄長文；頁面清單用「一頁一列」的卡片列 */
:root{
  --bg:#f7f8f6; --panel:#ffffff; --ink:#1b1f1c; --mute:#5c655f; --line:#dfe4df;
  --accent:#1f6f54; --accent-soft:#e3f0ea; --warn:#9a5a12; --warn-soft:#f6ead8;
  --font:"Noto Sans TC","PingFang TC","Microsoft JhengHei",system-ui,sans-serif;
  --mono:ui-monospace,"SF Mono",Menlo,Consolas,monospace;
}
@media (prefers-color-scheme: dark){:root:not([data-theme="light"]){
  --bg:#141715; --panel:#1c201d; --ink:#e9ede9; --mute:#9ba59e; --line:#2f3631;
  --accent:#6fcaa6; --accent-soft:#1d3229; --warn:#e6b672; --warn-soft:#3a2d18; color-scheme:dark}}
:root[data-theme="dark"]{
  --bg:#141715; --panel:#1c201d; --ink:#e9ede9; --mute:#9ba59e; --line:#2f3631;
  --accent:#6fcaa6; --accent-soft:#1d3229; --warn:#e6b672; --warn-soft:#3a2d18; color-scheme:dark}
*{box-sizing:border-box}
body{background:var(--bg);color:var(--ink);font-family:var(--font);font-size:15px;line-height:1.7;
  padding-left:max(16px,env(safe-area-inset-left,0px));padding-right:max(16px,env(safe-area-inset-right,0px));padding-block:28px 80px}
.wrap{max-width:1180px;margin:0 auto;display:grid;grid-template-columns:200px minmax(0,1fr);gap:40px}
.toc{position:sticky;top:calc(env(safe-area-inset-top,0px) + 20px);align-self:start;display:flex;flex-direction:column;gap:2px;font-size:13.5px}
.toc a{color:var(--mute);text-decoration:none;padding:4px 10px;border-radius:6px}
.toc a:hover,.toc a:focus-visible{color:var(--ink);background:var(--accent-soft);outline:none}
.toc b{font-size:12px;color:var(--mute);letter-spacing:.08em;padding:12px 10px 4px;font-weight:600}
main{min-width:0;display:flex;flex-direction:column;gap:44px}
h1{font-size:30px;line-height:1.3;margin:0;text-wrap:balance}
h2{font-size:21px;margin:0 0 4px;line-height:1.4}
h3{font-size:16px;margin:0}
p{margin:0;max-width:68ch}
.lead{color:var(--mute);font-size:16px}
section{display:flex;flex-direction:column;gap:14px;scroll-margin-top:20px}
.stats{display:flex;flex-wrap:wrap;gap:28px}
.stats div{display:flex;flex-direction:column}
.stats strong{font-size:28px;line-height:1.2;font-variant-numeric:tabular-nums}
.stats span{color:var(--mute);font-size:13px}
.decide{display:grid;grid-template-columns:repeat(auto-fit,minmax(250px,1fr));gap:12px}
.decide article{background:var(--warn-soft);border-radius:10px;padding:14px 16px;display:flex;flex-direction:column;gap:6px}
.decide h3{color:var(--warn)}
.decide p{font-size:14px}
ul.rules{margin:0;padding-left:1.2em;display:flex;flex-direction:column;gap:4px;max-width:68ch}
.tablebox{overflow-x:auto;border:1px solid var(--line);border-radius:10px;background:var(--panel)}
table{border-collapse:collapse;width:100%;font-size:14px}
th,td{text-align:left;vertical-align:top;padding:9px 14px;border-bottom:1px solid var(--line)}
th{font-size:12.5px;color:var(--mute);font-weight:600;white-space:nowrap}
tr:last-child td{border-bottom:0}
td:first-child{white-space:nowrap;font-weight:600}
/* 側欄示意 */
.navmap{display:grid;grid-template-columns:230px minmax(0,1fr);gap:24px;align-items:start}
.side{background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:12px;display:flex;flex-direction:column;gap:2px;font-size:14px}
.side .it{padding:6px 10px;border-radius:7px;font-weight:600}
.side .it.on{background:var(--accent-soft);color:var(--accent)}
.side .sub{padding:4px 10px 4px 28px;color:var(--mute)}
.side .sep{height:1px;background:var(--line);margin:8px 0}
.side .cap{font-size:12px;color:var(--mute);padding:4px 10px}
.side .ext{padding:4px 10px;color:var(--mute);border:1px dashed var(--line);border-radius:7px;margin-top:2px}
.tree{display:grid;grid-template-columns:repeat(auto-fill,minmax(190px,1fr));gap:14px}
.tree article{display:flex;flex-direction:column;gap:4px}
.tree h3{font-size:14px;color:var(--accent)}
.tree ul{margin:0;padding:0;list-style:none;font-size:13.5px;color:var(--mute);display:flex;flex-direction:column;gap:1px}
/* 流程 */
.flow{display:flex;flex-direction:column;gap:8px}
.steps{display:flex;flex-wrap:wrap;gap:8px;counter-reset:s;list-style:none;margin:0;padding:0}
.steps li{counter-increment:s;flex:1 1 170px;min-width:0;background:var(--panel);border:1px solid var(--line);border-radius:10px;padding:10px 12px;display:flex;flex-direction:column;gap:2px;font-size:13.5px}
.steps li::before{content:counter(s);font-size:12px;font-weight:700;color:var(--accent);font-variant-numeric:tabular-nums}
.steps b{font-size:13px}
.steps span{color:var(--mute)}
/* 頁面清單 */
.area-head{display:flex;flex-wrap:wrap;align-items:baseline;gap:8px 14px}
.chip{font-size:12.5px;background:var(--accent-soft);color:var(--accent);padding:2px 10px;border-radius:999px;white-space:nowrap}
.pages{display:flex;flex-direction:column;border:1px solid var(--line);border-radius:12px;background:var(--panel);overflow:hidden}
.pg{display:grid;grid-template-columns:210px minmax(0,1.1fr) minmax(0,1fr);gap:8px 22px;padding:16px 18px;border-bottom:1px solid var(--line)}
.pg:last-child{border-bottom:0}
.pg h3{font-size:15.5px}
.pg .why{color:var(--mute);font-size:13.5px;margin-top:2px}
.pg .lbl{font-size:12px;color:var(--mute);font-weight:600;margin-bottom:3px}
.pg ul{margin:0;padding-left:1.1em;font-size:14px;display:flex;flex-direction:column;gap:1px}
.pg .tk ul{color:var(--mute)}
.pg .route{grid-column:2 / -1;font-size:13px;color:var(--mute);display:flex;flex-wrap:wrap;gap:4px 18px}
.pg .route b{color:var(--ink);font-weight:600}
@media (max-width:900px){
  .wrap{grid-template-columns:minmax(0,1fr)}
  .toc{position:static;flex-direction:row;flex-wrap:wrap}
  .toc b{display:none}
  .navmap{grid-template-columns:minmax(0,1fr)}
  .pg{grid-template-columns:minmax(0,1fr)}
  .pg .route{grid-column:1}
}
"""


def e(s):
    return html.escape(s, quote=True)


def ul(items):
    return "<ul>" + "".join("<li>%s</li>" % e(i) for i in items) + "</ul>"


def table(head, rows):
    h = "".join("<th>%s</th>" % e(x) for x in head)
    b = "".join("<tr>" + "".join("<td>%s</td>" % e(c) for c in r) + "</tr>" for r in rows)
    return '<div class="tablebox"><table><thead><tr>%s</tr></thead><tbody>%s</tbody></table></div>' % (h, b)


def build_html():
    H = []
    A = H.append
    A('<meta name="claude:viewport-fit-sides" content="cover">')
    A("<title>HazelminX 新介面頁面清單</title>")
    A('<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Noto+Sans+TC:wght@400;600;700&display=swap">')
    A("<style>" + CSS + "</style>")
    A('<div class="wrap">')
    # toc
    A('<nav class="toc" aria-label="目錄">')
    A("<b>先看這些</b>")
    for i, t in [("decide", "已確認的改變"), ("rules", "設計規則"), ("map", "站點地圖"), ("flows", "主要流程")]:
        A('<a href="#%s">%s</a>' % (i, t))
    A("<b>每一頁</b>")
    for a in AREAS:
        A('<a href="#a-%s">%s</a>' % (a["id"], e(a["name"])))
    A("<b>依據</b>")
    for i, t in [("who", "誰在用"), ("sort", "功能分組"), ("ref", "參考 ServerOS"), ("cover", "規格對照")]:
        A('<a href="#%s">%s</a>' % (i, t))
    A("</nav>")
    A("<main>")
    # head
    A("<section>")
    A("<h1>HazelminX 新介面：每一頁放什麼</h1>")
    A('<p class="lead">這份清單先決定有哪些頁、每頁第一眼放什麼、哪些東西收起來、頁面之間怎麼走。已確認採用，畫面照它畫完了。</p>')
    A('<div class="stats"><div><strong>9</strong><span>側欄入口（原本 19）</span></div><div><strong>%d</strong><span>頁</span></div><div><strong>3～5</strong><span>每頁第一層放幾件事</span></div><div><strong>1</strong><span>每頁主按鈕數</span></div></div>' % page_count())
    A("</section>")
    # decisions
    A('<section id="decide"><h2>已確認的改變</h2><p>這四件事和方向 B 的設計不一樣，已在 2026-11-28 確認採用。</p><div class="decide">')
    for t, d in DECISIONS:
        A("<article><h3>%s</h3><p>%s</p></article>" % (e(t), e(d)))
    A("</div></section>")
    # rules
    A('<section id="rules"><h2>設計規則</h2><ul class="rules">')
    for r in RULES:
        A("<li>%s</li>" % e(r))
    A("</ul>")
    A("<h3>東西放在第幾層</h3>")
    A(table(["層", "位置", "放什麼"], LAYERS))
    A("</section>")
    # sitemap
    A('<section id="map"><h2>站點地圖</h2><p>左邊是新的側欄。虛線框的項目要先在「擴充功能」開啟才會出現。右邊是每個入口底下有哪些頁。</p>')
    A('<div class="navmap"><div class="side" aria-label="側欄示意">')
    for i, (name, kids) in enumerate(SIDEBAR):
        A('<div class="it%s">%s</div>' % (" on" if i == 0 else "", e(name)))
        for k in kids:
            A('<div class="sub">%s</div>' % e(k))
    A('<div class="sep"></div><div class="cap">開啟後才出現</div>')
    for x in SIDEBAR_EXT:
        A('<div class="ext">%s</div>' % e(x))
    A('<div class="sep"></div>')
    for x in SIDEBAR_FOOT:
        A('<div class="it">%s</div>' % e(x))
    A("</div>")
    A('<div class="tree">')
    for a in AREAS:
        A("<article><h3>%s</h3><ul>%s</ul></article>" % (
            e(a["name"]), "".join("<li>%s</li>" % e(p["name"]) for p in a["pages"])))
    A("</div></div></section>")
    # flows
    A('<section id="flows"><h2>主要流程</h2><p>六件常做的事，各自要經過哪幾頁。粗體是所在的頁面，下面是在那頁做的事。</p>')
    for title, steps in FLOWS:
        A('<div class="flow"><h3>%s</h3><ol class="steps">' % e(title))
        for page, act in steps:
            A("<li><b>%s</b><span>%s</span></li>" % (e(page), e(act)))
        A("</ol></div>")
    A("</section>")
    # areas
    for a in AREAS:
        A('<section id="a-%s">' % a["id"])
        A('<div class="area-head"><h2>%s</h2><span class="chip">%s</span></div>' % (e(a["name"]), e(a["place"])))
        A("<p>%s</p>" % e(a["note"]))
        A('<div class="pages">')
        for p in a["pages"]:
            A('<article class="pg">')
            A('<div><h3>%s</h3><div class="why">%s</div></div>' % (e(p["name"]), e(p["purpose"])))
            A('<div><div class="lbl">打開就看到</div>%s</div>' % ul(p["first"]))
            A('<div class="tk"><div class="lbl">收起來的</div>%s</div>' % ul(p["tucked"]))
            A('<div class="route"><span><b>從哪進來</b>　%s</span><span><b>會連到</b>　%s</span></div>' % (e(p["entry"]), e(p["links"])))
            A("</article>")
        A("</div></section>")
    # basis
    A('<section id="who"><h2>誰在用、常做什麼</h2>')
    A(table(["使用者", "背景", "主要任務"], ROLES))
    A("<p>使用者分類依規格第 5.1 節的角色和先前的五種身分審查整理。下表的頻率是設計時的假設，還沒有實際使用數據。</p>")
    A(table(["多常做", "任務", "在新架構的位置"], TASKS))
    A("</section>")
    A('<section id="sort"><h2>功能怎麼分組</h2><p>把規格的 449 條需求和十份增補當成卡片，照使用者會怎麼稱呼它們來分堆，得到六組。</p>')
    A(table(["組", "裡面有什麼", "放在哪"], SORT))
    A("</section>")
    A('<section id="ref"><h2>參考 ServerOS 的地方</h2><p>只參考頁面結構和互動方式，依據是 ServerOS panel 原始碼的側欄定義、頁面清單和專案慣例。沒有使用它的程式碼和品牌素材。</p>')
    A(table(["做法", "ServerOS 怎麼做", "我們怎麼用"], REFERENCE))
    A("</section>")
    A('<section id="cover"><h2>規格的功能都放在哪</h2>')
    A(table(["規格的功能（需求代號）", "新架構的位置"], COVERAGE))
    A("</section>")
    A("</main></div>")
    return "\n".join(H)


def main():
    os.makedirs(OUT, exist_ok=True)
    with open(os.path.join(OUT, "ia.md"), "w", encoding="utf-8") as f:
        f.write(build_md())
    with open(os.path.join(OUT, "ia.html"), "w", encoding="utf-8") as f:
        f.write(build_html())
    print("pages:", page_count())
    over = [(a["name"], p["name"], len(p["first"])) for a in AREAS for p in a["pages"] if len(p["first"]) > 5]
    print("first-layer over 5:", over)


if __name__ == "__main__":
    main()
