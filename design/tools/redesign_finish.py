"""方向 E 第三批畫面：ia.md 寫到「會連到」或「收起來」但前兩批還沒畫的頁面。

包括主機的容器分頁、部署詳細、排程詳細、備份詳細、檔案編輯器、磁碟精靈、網站與資料庫的其他分頁、
映像分頁，以及元件停止與載入中的狀態畫面。由 build_redesign.py 匯入，標題列由它傳進來。
畫面上的名稱、數字都是示例資料。
"""
from redesign_ui import (a, btn, chip, field, head, ic, kv, li, link, mini, more, nm, note, opts, panel, select, shell, st,
                         stepbar, table, tabs)
from redesign_more import DASH, M, N, db_head, foot, lst, pills, tb

# 網站詳細的分頁。沒有獨立畫的分頁連到內容相同的跨站頁面。
SITE_DETAIL_TABS = [("概況", link("E-Site")), ("轉送規則", link("E-SiteRoutes")), ("HTTPS", link("E-SiteHttps")),
                    ("防護", link("E-Waf")), ("流量", link("E-Traffic")), ("日誌", link("E-MonLogs")), ("設定", link("E-SiteSettings"))]
CT_TABS = [("容器", link("E-Containers")), ("映像", link("E-Images")), ("網路", link("E-Images")), ("儲存卷", link("E-Images"))]


def site_head(on, actions=""):
    return head("shop.hazelnut.tw", [("網站", link("E-Sites")), ("shop.hazelnut.tw", "")], badge=st("ok", "正常"),
                actions=actions or (btn("打開網站", "pri", icon="globe") + more("停用、移除"))) + tabs(SITE_DETAIL_TABS, on)


# ================================================================ 主機

def host_containers(host_head):
    rows = [
        [nm("shop-web-1", "shop", "E-Container"), st("ok", "運作中"), M("hazelnut/shop"), mini(38), mini(52), more("重啟、停止、看日誌")],
        [nm("shop-worker-1", "shop", "E-Container"), st("ok", "運作中"), M("hazelnut/shop"), mini(12), mini(30), more("重啟、停止、看日誌")],
        [nm("shop-db-1", "shop", "E-Container"), st("ok", "運作中"), M("postgres:16"), mini(9), mini(44), more("重啟、停止、看日誌")],
        [nm("wiki-app-1", "wiki", "E-Container"), st("ok", "運作中"), M("outline"), mini(6), mini(21), more("重啟、停止、看日誌")],
    ]
    body = host_head(1, btn("新增容器", "pri", icon="plus")) + \
        pills(chip("容器", True, 4), chip("映像", count=6), chip("網路", count=3), chip("儲存卷", count=5)) + \
        tb([("名稱", ""), ("狀態", ""), ("映像", "hm"), ("CPU", "hl"), ("記憶體", "hl"), ("", "act")], rows) + \
        '<p class="mute">只列出 hazel-tw-01 上的容器。%s</p>' % a("看全部主機", "E-Containers")
    return shell("hosts", body)


def file_edit(host_head):
    code = ('<div class="code"><span class="kw">services:</span>\n  web:\n    image: hazelnut/shop:a41c9e2\n'
            '    ports:\n      - "3000"\n    env_file: .env\n  worker:\n    image: hazelnut/shop:a41c9e2\n'
            '    command: npm run worker\n  db:\n    image: postgres:16\n    volumes:\n      - db:/var/lib/postgresql/data\n'
            '<span class="kw">volumes:</span>\n  db: {}</div>')
    body = host_head(2, btn("儲存", "pri", "存檔，不會自動重新部署") + more("下載、看歷史版本、還原")) + \
        '<div class="bar">%s%s<span class="sp"></span><span class="mute">YAML · 1.8 KB · 昨天 16:19 改過</span></div>' % (
            ic("file"), M("/srv/shop/compose.yml")) + \
        note("", "這個檔案屬於 shop 專案。改完要到專案按「部署」才會生效。%s" % a("打開 shop", "E-Project")) + \
        panel("", code)
    return shell("hosts", body)


def disk_wizard(host_head):
    body = host_head(5, "") + stepbar(["選磁碟", "怎麼用", "檢查並執行"], 1) + \
        panel("要怎麼用 sdb", opts([
            ("save", "格式化成一顆磁碟", "最簡單，壞了資料就沒了"),
            ("grid", "和其他磁碟組成 RAID", "壞一顆還能用，容量會變少"),
            ("shield", "加密", "開機後要輸入密碼才能用"),
        ]) + '<div class="form">%s<div class="frow">%s%s</div></div>' % (
            field("掛到哪", "/mnt/backup", mono=True),
            select("格式", "ext4"), select("開機時自動掛載", "要")) +
            '<div class="adv">%s進階：LVM、分割區大小、掛載選項</div>' % ic("right")) + \
        note("dng", "sdb 上的資料會全部清掉。這顆磁碟有壞軌，建議先換一顆再用。") + \
        foot(btn("上一步"), btn("下一步", "pri", href=link("E-Confirm")))
    return shell("hosts", body, narrow=True)


# ================================================================ 容器：映像分頁

def images():
    rows = [
        [nm(M("hazelnut/shop"), "a41c9e2"), "hazel-tw-01", N("412 MB"), "shop", more("刪除、看內容")],
        [nm(M("postgres"), "16"), "hazel-tw-01、hazel-us-03", N("438 MB"), "shop、report", more("刪除、看內容")],
        [nm(M("outline"), "0.80"), "hazel-tw-01", N("690 MB"), "wiki", more("刪除、看內容")],
        [nm(M("hazelnut/shop"), "19d07aa"), "hazel-tw-01", N("409 MB"), '<span class="mute">沒在用</span>', btn("刪除", "sm")],
        [nm(M("nginx"), "1.25"), "hazel-us-03", N("187 MB"), '<span class="mute">沒在用</span>', btn("刪除", "sm")],
    ]
    body = head("容器", desc="6 個映像，2 個沒在用，佔了 596 MB。",
                actions=btn("清理", "pri", "刪掉沒有容器在用的映像", href=link("E-Confirm")) + more("拉取映像")) + \
        tabs(CT_TABS, 1) + pills(chip("全部主機 %s" % ic("down"), True), chip("沒在用", count=2)) + \
        tb([("映像", ""), ("主機", "hm"), ("大小", "hm r"), ("誰在用", ""), ("", "act")], rows)
    return shell("containers", body)


# ================================================================ 專案：部署詳細

def deploy():
    steps = "".join('<div class="jstep">%s<span>%s</span><span class="when">%s</span></div>' % s for s in [
        (st("ok", ""), "抓取程式碼", "6 秒"), (st("ok", ""), "建置映像", "58 秒"),
        (st("dng", ""), "啟動新版並檢查", "失敗"), (st("off", ""), "切換流量", "沒有執行"), (st("off", ""), "停掉舊版", "沒有執行")])
    log = '<div class="log">%s</div>' % "".join('<div class="d">%s</div>' % t for t in [
        "14:21:02 啟動 web（新版）", "14:21:09 Error: column \"coupon_code\" does not exist",
        "14:21:40 健康檢查 3 次都失敗", "14:21:41 停掉新版，舊版 a41c9e2 繼續運作"])
    diff = kv([("程式", "7be2f10 加入優惠券欄位（Tim）"), ("和上一版比", "改了 4 個檔案"), ("變數", "沒有改"), ("Compose 檔", "沒有改")])
    body = head("部署 7be2f10", [("專案", link("E-Projects")), ("shop", link("E-Project")), ("部署", link("E-ProjectDeploys")), ("7be2f10", "")],
                badge=st("dng", "失敗"), actions=btn("再試一次", "pri", "用同一個版本重新部署", href=link("E-Job")) + more("下載輸出")) + \
        note("", "新版沒有通過健康檢查，網站一直用舊版 a41c9e2，沒有中斷。") + \
        '<div class="grid2"><div class="stack">%s%s</div><div class="stack">%s</div></div>' % (
            panel("步驟", '<div class="joblist">%s</div>' % steps), panel("輸出", log),
            panel("這次改了什麼", diff, '<div class="adv">%s看程式差異</div>' % ic("right")))
    return shell("projects", body)


# ================================================================ 排程詳細

def cron_run():
    runs = table([("時間", ""), ("結果", ""), ("花多久", "hm r"), ("", "act")], [
        ["11/25 06:00", st("dng", "失敗"), N("4 秒"), btn("看輸出", "sm")],
        ["11/18 06:00", st("ok", "成功"), N("2 分 10 秒"), more("看輸出")],
        ["11/11 06:00", st("ok", "成功"), N("2 分 02 秒"), more("看輸出")],
    ])
    log = '<div class="log"><div class="d">06:00:01 開始同步報表</div><div class="d">06:00:04 curl: (6) Could not resolve host: report-api</div>'\
          '<div class="d">06:00:04 結束，代碼 6</div></div>'
    body = head("同步報表", [("排程", link("E-Cron")), ("同步報表", "")], badge=st("dng", "上次失敗"),
                actions=btn("立刻執行", "pri", href=link("E-Job")) + more("修改、停用、刪除")) + \
        '<div class="grid2"><div class="stack">%s%s</div><div class="stack">%s</div></div>' % (
            panel("上次的輸出", log), panel("執行紀錄", runs, pad=False),
            panel("設定", kv([("做什麼", M("sync-report.sh")), ("在哪跑", a("hazel-us-03", "E-Host")), ("多久一次", "每週一 06:00"),
                            ("失敗時", "通知 Tim，不重試"), ("上次沒跑到", "主機開機後補跑一次")])))
    return shell("cron", body)


# ================================================================ 備份詳細

def backup_item():
    runs = table([("時間", ""), ("大小", "r"), ("結果", ""), ("", "act")], [
        ["今天 03:00", N("2.4 GB"), st("ok", "成功"), btn("還原", "sm", href=link("E-Restore"))],
        ["昨天 03:00", N("2.4 GB"), st("ok", "成功"), more("還原、下載、驗證")],
        ["11/27 03:00", N("2.3 GB"), st("ok", "成功"), more("還原、下載、驗證")],
    ])
    body = head("shop 的備份", [("備份", link("E-Backups")), ("shop", "")], badge=st("ok", "2 小時前成功"),
                actions=btn("立刻備份", "pri", href=link("E-Job")) + more("修改、停用、刪除")) + \
        '<div class="grid2"><div class="stack">%s</div><div class="stack">%s</div></div>' % (
            panel("最近幾份", runs, a("全部紀錄", "E-BackupHistory"), pad=False),
            panel("設定", kv([("備什麼", "shop 專案的檔案和 shop-db"), ("存在哪", a("公司 S3", "E-BackupDest")),
                            ("多久一次", "每天 03:00"), ("留幾份", "每天的留 7 份，每週的留 4 份"), ("加密", "有，金鑰在設定 › 平台")])))
    return shell("backup", body)


# ================================================================ 網站詳細的分頁

def site_routes():
    rows = [
        [M("/"), a("shop › web", "E-Service"), "3 個副本", st("ok", "健康"), more("修改、刪除")],
        [M("/api"), a("shop › web", "E-Service"), "3 個副本", st("ok", "健康"), more("修改、刪除")],
        [M("/static"), "靜態檔案", M("/srv/shop/public"), st("ok", "正常"), more("修改、刪除")],
    ]
    body = site_head(1, btn("新增規則", "pri", icon="plus")) + \
        tb([("路徑", ""), ("轉到", ""), ("後端", "hm"), ("狀態", ""), ("", "act")], rows) + \
        '<div class="adv">%s進階：負載分配方式、健康檢查、逾時</div>' % ic("right")
    return shell("sites", body)


def site_https():
    body = site_head(2, btn("立刻換新", "pri", "重新申請憑證")) + \
        '<div class="grid2 eq">%s%s</div>' % (
            panel("憑證", kv([("狀態", st("ok", "有效")), ("到期", "2027 年 1 月 30 日，還有 62 天"), ("來源", "自動申請"),
                            ("驗證方式", "HTTP"), ("自動換新", "到期前 30 天")])),
            panel("設定", kv([("一律用 HTTPS", "開"), ("HSTS", "開，1 年"), ("最低版本", "TLS 1.2")]),
                  '<div class="adv">%s進階：自己上傳憑證、DNS 驗證</div>' % ic("right")))
    return shell("sites", body)


def site_settings():
    form = panel("訪客 IP 從哪裡來", opts([
        ("globe", "直接連線", "訪客直接連到這台主機"),
        ("shield", "Cloudflare", "從 Cloudflare 給的標頭讀出真正的 IP"),
        ("server", "Tunnel", "從 Cloudflare Tunnel 讀"),
    ], 1)) + panel("其他", kv([("上傳上限", "50 MB"), ("壓縮", "開"), ("快取", "靜態檔案 7 天"), ("重新導向", "www → 不帶 www")]),
                   '<div class="adv">%s進階：自訂標頭</div>' % ic("right")) + \
        panel("回到上一版設定", lst(
            li(st("ok", ""), "目前的設定", "Tim · 昨天 16:20"),
            li(st("off", ""), "改上傳上限 20 MB → 50 MB 之前", "Mei · 上週三", "", btn("回到這版", "sm", href=link("E-Confirm")))), pad=False)
    body = site_head(6, btn("儲存", "pri", href=link("E-Confirm"))) + form
    return shell("sites", body)


# ================================================================ 資料庫的其他分頁

def db_users():
    rows = [
        [nm(M("shop")), "讀寫", "shop 專案", "今天", more("換密碼、改權限、刪除")],
        [nm(M("report_ro")), "只能讀", "report 專案", "昨天", more("換密碼、改權限、刪除")],
        [nm(M("postgres")), "管理員", '<span class="mute">系統帳號</span>', "上週", more("換密碼")],
    ]
    body = db_head(3, btn("新增帳號", "pri", icon="plus")) + \
        tb([("帳號", ""), ("權限", ""), ("誰在用", "hm"), ("上次登入", "hl"), ("", "act")], rows)
    return shell("db", body)


def db_backup():
    rows = [
        ["今天 03:00", N("1.9 GB"), st("ok", "成功"), btn("還原", "sm", href=link("E-Restore"))],
        ["昨天 03:00", N("1.9 GB"), st("ok", "成功"), more("還原、下載、驗證")],
        ["11/27 03:00", N("1.8 GB"), st("ok", "成功"), more("還原、下載、驗證")],
    ]
    body = db_head(4, btn("立刻備份", "pri", href=link("E-Job"))) + \
        note("", "shop-db 跟著 shop 專案一起備份，每天 03:00，存在公司 S3。%s" % a("改備份設定", "E-BackupItem")) + \
        tb([("時間", ""), ("大小", "r"), ("結果", ""), ("", "act")], rows)
    return shell("db", body)


def db_settings():
    body = db_head(5, btn("儲存", "pri", href=link("E-Confirm"))) + \
        '<div class="grid2 eq">%s%s</div>' % (
            panel("對外開放", kv([("目前", st("ok", "只給專案內部")), ("Port", M("5432")), ("外面能不能連", "不能")]),
                  btn("開放給外面", "sm", "會在防火牆打開 5432，建議只開給固定 IP", href=link("E-Exposed"))),
            panel("版本", kv([("目前", "PostgreSQL 16.4"), ("有新版", "16.6，修正 3 個安全問題")]),
                  btn("升級", "sm", "升級前會先備份一次", href=link("E-Confirm")))) + \
        '<div class="adv">%s進階：記憶體、最多連線數、設定檔</div>' % ic("right")
    return shell("db", body)


# ================================================================ 狀態畫面

def state_stopped():
    body = head("網站", desc="網址、HTTPS 和流量轉送。") + \
        panel("", '<div class="empty">%s<h2>網站入口停止了</h2><p>hazel-tw-01 上的網站入口 4 分鐘前停止，上面 3 個網站現在打不開。專案本身還在運作。</p>%s</div>' % (
            ic("warn"), btn("重新啟動", "pri", "重新啟動 hazel-tw-01 的網站入口", href=link("E-Job"))) +
            '<div class="pb"><div class="adv">%s停止前的最後幾行日誌</div></div>' % ic("right"))
    return shell("sites", body)


def state_loading():
    sk = '<span class="mute">讀取中…</span>'
    rows = [[sk, DASH, DASH, DASH, DASH] for _ in range(4)]
    body = head("主機", desc="正在向 3 台主機要最新的狀態。") + \
        '<div class="bar">%s<span class="mute">通常 1～2 秒。超過 10 秒會改成顯示是哪一台沒回應。</span></div>' % st("run", "讀取中") + \
        tb([("名稱", ""), ("狀態", ""), ("CPU", "hm"), ("記憶體", "hl"), ("磁碟", "hl")], rows)
    return shell("hosts", body)


# (名稱, 標題, 函式, 列, 要不要主機標題列)
FINISH = [
    ("E-StateStopped", "狀態 · 元件停止", state_stopped, "登入與狀態", False),
    ("E-StateLoading", "狀態 · 載入中", state_loading, "登入與狀態", False),
    ("E-Deploy", "部署詳細", deploy, "專案補充", False),
    ("E-SiteRoutes", "網站 · 轉送規則", site_routes, "網站", False),
    ("E-SiteHttps", "網站 · HTTPS", site_https, "網站", False),
    ("E-SiteSettings", "網站 · 設定", site_settings, "網站", False),
    ("E-DbUsers", "資料庫 · 帳號", db_users, "資料庫", False),
    ("E-DbBackup", "資料庫 · 備份", db_backup, "資料庫", False),
    ("E-DbSettings", "資料庫 · 設定", db_settings, "資料庫", False),
    ("E-HostContainers", "主機 · 容器", host_containers, "主機補充", True),
    ("E-FileEdit", "檔案編輯器", file_edit, "主機補充", True),
    ("E-DiskWizard", "磁碟精靈", disk_wizard, "主機補充", True),
    ("E-Images", "容器 · 映像", images, "主機補充", False),
    ("E-CronRun", "排程詳細", cron_run, "主機補充", False),
    ("E-BackupItem", "備份詳細", backup_item, "備份", False),
]
