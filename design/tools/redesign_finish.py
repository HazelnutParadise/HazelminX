"""方向 E 第三批畫面：ia.md 寫到「會連到」或「收起來」但前兩批還沒畫的頁面。

包括主機的容器分頁、部署詳細、排程詳細、備份詳細、檔案編輯器、磁碟精靈、網站與資料庫的其他分頁、
映像分頁，以及元件停止與載入中的狀態畫面。由 build_redesign.py 匯入，標題列由它傳進來。
畫面上的名稱、數字都是示例資料。
"""
from redesign_ui import (a, adv, btn, chip, choices, field, fix, fixes, head, ic, kv, li, link, mini, more, nm, note, onoff, panel, pick,
                         savebar, select, shell, st, stepbar, switch, table, tabs)
from redesign_more import DASH, HOST_PICK, M, N, add, bar, db_head, foot, lst, pills, site_head, tb

CT_TABS = [("容器", link("E-Containers")), ("映像、網路、儲存卷", link("E-Images"))]
CT_MORE = ["重啟", "看日誌", "開終端機", "暫停", "停止"]


# ================================================================ 容器資源：主機分頁與跨主機頁共用

def res_images():
    k = ["看內容", "拉取新版", "刪除"]
    return tb([("映像", ""), ("主機", "hm"), ("大小", "hm r"), ("誰在用", ""), ("", "act")], [
        [nm(M("hazelnut/shop"), "a41c9e2"), "hazel-tw-01", N("412 MB"), "shop", more(k[:2])],
        [nm(M("postgres"), "16"), "hazel-tw-01、hazel-us-03", N("438 MB"), "shop、report", more(k[:2])],
        [nm(M("outline"), "0.80"), "hazel-tw-01", N("690 MB"), "wiki", more(k[:2])],
        [nm(M("hazelnut/shop"), "19d07aa"), "hazel-tw-01", N("409 MB"), '<span class="mute">沒在用</span>', btn("刪除", "sm") + more(k[:2])],
        [nm(M("nginx"), "1.25"), "hazel-us-03", N("187 MB"), '<span class="mute">沒在用</span>', btn("刪除", "sm") + more(k[:2])]])


def res_nets():
    return tb([("網路", ""), ("誰在用", ""), ("種類", "hm"), ("", "act")], [
        [nm(M("shop_default")), "shop", "bridge", more("看連著的容器")], [nm(M("wiki_default")), "wiki", "bridge", more("看連著的容器")],
        [nm(M("old_net")), '<span class="mute">沒在用</span>', "bridge", btn("刪除", "sm")]]) + add("新增網路")


def res_vols():
    k = ["瀏覽檔案", "立刻備份", "刪除"]
    return tb([("儲存卷", ""), ("誰在用", ""), ("大小", "hm r"), ("", "act")], [
        [nm(M("shop_db")), "shop › db", N("18.4 GB"), more(k[:2])], [nm(M("wiki_data")), "wiki", N("2.1 GB"), more(k[:2])],
        [nm(M("test_data")), '<span class="mute">沒在用</span>', N("640 MB"), more(k)]]) + add("新增儲存卷")


def host_containers(host_head):
    rows = [
        [nm("shop-web-1", "shop", "E-Container"), st("ok", "運作中"), M("hazelnut/shop"), mini(41), mini(55), more(CT_MORE)],
        [nm("shop-worker-1", "shop", "E-Container"), st("ok", "運作中"), M("hazelnut/shop"), mini(12), mini(30), more(CT_MORE)],
        [nm("shop-db-1", "shop", "E-Container"), st("ok", "運作中"), M("postgres:16"), mini(9), mini(44), more(CT_MORE)],
        [nm("wiki-app-1", "wiki", "E-Container"), st("ok", "運作中"), M("outline"), mini(6), mini(21), more(CT_MORE)],
    ]
    ct = tb([("名稱", ""), ("狀態", ""), ("映像", "hm"), ("CPU", "hl"), ("記憶體", "hl"), ("", "act")], rows)
    body = host_head(1, btn("新增容器", "pri", icon="plus")) + \
        switch([("容器 4", ct), ("映像 6", res_images()), ("網路 3", res_nets()), ("儲存卷 5", res_vols())], label="容器資源") + \
        '<p class="mute">這裡只有 hazel-tw-01 的。%s</p>' % a("看全部主機", "E-Containers")
    return shell("hosts", body)


def file_edit(host_head):
    code = ('<div class="code"><span class="kw">services:</span>\n  web:\n    image: hazelnut/shop:a41c9e2\n'
            '    ports:\n      - "3000"\n    env_file: .env\n  worker:\n    image: hazelnut/shop:a41c9e2\n'
            '    command: npm run worker\n  db:\n    image: postgres:16\n    volumes:\n      - db:/var/lib/postgresql/data\n'
            '<span class="kw">volumes:</span>\n  db: {}</div>')
    body = host_head(2, btn("歷史版本", icon="clock", tip="可以比較，再換回來") + btn("下載")) + \
        '<div class="stack" style="gap:12px">%s%s</div>' % (
            bar('<nav class="crumbs mono" style="margin:0;font-size:13.5px" aria-label="路徑"><a href="%s">srv</a><span>/</span><a href="%s">shop</a><span>/</span><b style="color:var(--ink)">compose.yml</b></nav>' % (link("E-HostFiles"), link("E-HostFiles")),
                st("ok", "格式正確"), '<span class="mute">YAML，1.8 KB</span>'), code) + \
        savebar("改了 1 行", "儲存後，要重新部署 shop 才會生效。", "儲存並部署")
    return shell("hosts", body)


def disk_wizard(host_head):
    body = host_head(5, "", host="hazel-us-03") + head("開始使用備份碟", desc="sdb，4 TB。到最後一步按下執行之前，不會動到磁碟。") + stepbar(["選磁碟", "怎麼用", "檢查並執行"], 1, ["sdb，4 TB"]) + \
        note("dng", "這顆磁碟有壞軌，建議先換一顆。真的要用，請不要只存這一份。") + \
        panel("怎麼用", '<div class="form">%s<div class="frow">%s%s%s</div>%s</div>' % (
            choices([("一顆獨立的磁碟*", "最簡單，壞了資料就沒了"), ("和其他磁碟組 RAID", "壞一顆還能用，容量會變少"), ("加密", "開機後要輸入密碼才能用")]),
            field("掛到哪", "/mnt/backup", mono=True), select("格式", "ext4"), select("開機時自動掛載", "要"),
            adv("LVM、分割區大小、掛載選項", '<div class="frow">%s%s</div>' % (select("LVM", "不用"), field("分割區", "整顆用滿")) + field("掛載選項", "defaults,noatime", mono=True)))) + \
        foot(btn("上一步"), btn("下一步", "pri", href=link("E-ConfirmDisk")), hint="sdb 上原有的資料會清掉")
    return shell("hosts", body, narrow=True)


# ================================================================ 映像、網路、儲存卷

def images():
    body = head("容器", desc="2 個映像、1 個網路、1 個儲存卷沒在用。",
                actions=btn("拉取映像") + btn("清理沒在用的", tip="先列出會刪的東西，儲存卷不會自動刪", href=link("E-ConfirmImages"))) + \
        tabs(CT_TABS, 1) + bar(pills(chip("全部", True), chip("沒在用", count=4)), HOST_PICK) + \
        switch([("映像 6", res_images()), ("網路 3", res_nets()), ("儲存卷 5", res_vols())], label="容器資源")
    return shell("containers", body)


# ================================================================ 專案：部署詳細

def deploy():
    steps = "".join('<div class="jstep%s">%s<span>%s</span><span class="when">%s</span></div>' % s for s in [
        ("", st("ok", ""), "抓取程式碼", "8 秒"), ("", st("ok", ""), "建置映像", "29 秒"),
        ("", st("dng", ""), "啟動新版並檢查", "43 秒後失敗"), (" no", st("off", ""), "切換流量", "沒有執行"), (" no", st("off", ""), "停掉舊版", "沒有執行")])
    log = '<div class="log">%s</div>' % "".join('<div class="%s">%s</div>' % x for x in [
        ("d", "14:02:11 建置完成"), ("d", "14:02:40 啟動 web（新版）"), ("e", '14:03:10 Error: relation "coupons" does not exist'),
        ("w", "14:03:23 健康檢查失敗 3 次，停止新版"), ("d", "14:03:23 舊版 a41c9e2 繼續服務")])
    diff = '<div class="code"><span class="add">+ const coupon = await db.coupons.find(code)</span>\n<span class="del">- const total = cart.total</span>\n<span class="add">+ const total = cart.total - coupon.amount</span></div>'
    body = head("部署 7be2f10", [("專案", link("E-Projects")), ("shop", link("E-Project")), ("部署", link("E-ProjectDeploys")), ("7be2f10", "")],
                badge=st("dng", "失敗"), desc="網站沒有中斷，一直用上一版 a41c9e2。", actions=more(["下載輸出", "複製連結"])) + fixes(
        fix("dng", "資料庫少了 coupons 資料表", "14:03", "新版一啟動就要讀它，讀不到就停了。這一版有帶建立它的檔案，只是還沒執行。",
            "先跑 " + M("npm run migrate") + "，再部署同一版。shop-db 會先自動備份。",
            btn("更新並重試", "pri", href=link("E-JobShop")) + btn("只重試"))) + \
        '<div class="grid2"><div class="stack">%s%s</div><div class="stack">%s</div></div>' % (
            panel("步驟", '<div class="joblist">%s</div>' % steps), panel("關鍵的幾行", log, btn("完整輸出", "sm")),
            panel("這次改了什麼", kv([("程式", "加入優惠券欄位，Tim"), ("和上一版比", "改了 4 個檔案"), ("變數", "沒有改"), ("Compose 檔", "沒有改")]) + adv("4 個檔案", diff, "程式差異")))
    return shell("projects", body)


# ================================================================ 排程詳細

def cron_run():
    runs = table([("時間", ""), ("結果", ""), ("花多久", "hm r"), ("", "act")], [
        ["11/23 06:00", st("dng", "失敗"), N("4 秒"), btn("看輸出", "sm")],
        ["11/16 06:00", st("ok", "成功"), N("2 分 10 秒"), btn("看輸出", "sm")],
        ["11/09 06:00", st("ok", "成功"), N("2 分 02 秒"), btn("看輸出", "sm")]])
    log = '<div class="log"><div class="d">06:00:01 開始同步報表</div><div class="e">06:00:04 curl: (6) Could not resolve host: report-api</div>'\
          '<div class="d">06:00:04 結束，代碼 6</div></div>'
    body = head("同步報表", [("排程", link("E-Cron")), ("同步報表", "")], badge=st("dng", "上次失敗"), desc="下次是明天 06:00。",
                actions=more([("修改", "E-CronNew"), "停用", "刪除"])) + fixes(
        fix("dng", "找不到 report-api 這個位址", "11/23 06:00", "上週的報表沒有同步。", "report 專案把服務改名成 api 了，腳本裡的位址也要改。",
            btn("改腳本", "pri", href=link("E-FileEdit")) + btn("立刻執行", tip="改好後先試一次", href=link("E-JobCron")))) + \
        '<div class="grid2"><div class="stack">%s%s</div><div class="stack">%s</div></div>' % (
            panel("上次的輸出", log), panel("執行紀錄", runs, pad=False),
            panel("設定", kv([("做什麼", M("sync-report.sh")), ("在哪跑", a("hazel-us-03", "E-Host")), ("多久一次", "每週一 06:00"),
                            ("失敗時", "通知 Tim，不重試"), ("沒跑到時", "主機開機後補跑一次")]), a("修改", "E-CronNew")))
    return shell("cron", body)


# ================================================================ 備份詳細

RB = ["下載", "檢查完整性", "試還原到空的地方", "刪除"]


def backup_item():
    g = lambda: btn("還原", "sm", href=link("E-Restore")) + more(RB)
    runs = table([("時間", ""), ("大小", "r"), ("結果", ""), ("", "act")], [
        ["今天 03:00", N("22.6 GB"), st("ok", "成功"), g()], ["昨天 03:00", N("22.4 GB"), st("ok", "成功"), g()], ["11/27 03:00", N("22.1 GB"), st("ok", "成功"), g()]])
    body = head("shop 的備份", [("備份", link("E-Backups")), ("shop", "")], badge=st("ok", "正常"), desc="上次今天 03:00，下次明天 03:00。最多會丟失一天的資料。",
                actions=btn("立刻備份", "pri", href=link("E-JobBackup")) + more("修改、停用、刪除")) + \
        '<div class="grid2"><div class="stack">%s%s</div><div class="stack">%s</div></div>' % (
            panel("最近幾份", runs, a("全部紀錄", "E-BackupHistory"), pad=False),
            note("", "上次試還原是 11/15，成功。建議每個月試一次，確定真的救得回來。", btn("試還原", "sm")),
            panel("設定", kv([("備什麼", "shop 專案的檔案和 shop-db"), ("存在哪", a("公司 S3", "E-BackupDest")),
                            ("多久一次", "每天 03:00"), ("留幾份", "每天的 7 份，每週的 4 份"), ("加密", "有，金鑰在 " + a("設定 › 平台", "E-Platform"))]), a("修改", "E-BackupNew")))
    return shell("backup", body)


# ================================================================ 網站詳細的分頁

def site_routes():
    k = ["修改", "往上移", "往下移", "刪除"]
    rows = [
        [M("/static"), "靜態檔案", M("/srv/shop/public"), st("ok", "正常"), more(k)],
        [M("/api"), a("shop › web", "E-Service"), "3 個副本", st("ok", "健康"), more(k)],
        [M("/"), a("shop › web", "E-Service"), "3 個副本", st("ok", "健康"), more(k)],
    ]
    body = site_head(1, btn("新增規則", "pri", icon="plus")) + \
        tb([("網址開頭", ""), ("轉到", ""), ("後端", "hm"), ("狀態", ""), ("", "act")], rows) + \
        '<p class="mute">由上往下比對，先符合的先用。</p>' + \
        panel("試試看會轉到哪", bar('<div class="inp mono" style="flex:1 1 260px">https://shop.hazelnut.tw/api/orders</div>', '<span>轉到 <b>shop › web</b>，用第 2 條</span>')) + \
        adv("分配方式、健康檢查、逾時", '<div class="frow">%s%s%s%s</div>' % (select("多個副本怎麼分", "輪流"), field("健康檢查", "GET /health", mono=True), field("多久沒回應算逾時", "30 秒"), select("副本壞掉時", "自動跳過，好了再加回來")))
    return shell("sites", body)


def site_https():
    body = site_head(2, btn("立刻換新", tip="平常不用按，到期前 30 天會自動換")) + \
        '<div class="grid2 eq">%s%s</div>' % (
            panel("憑證", kv([("狀態", st("ok", "有效")), ("到期", "2027 年 1 月 30 日，還有 62 天"), ("下次換新", "2026 年 12 月 31 日，自動"), ("來源", "Let's Encrypt"), ("驗證方式", "HTTP")])),
            panel("連線方式", onoff([("一律用 HTTPS", "打 http 的人會自動轉過來", True), ("記住只用 HTTPS（HSTS）", "瀏覽器 1 年內都不會再走 http", True)]) + select("最低版本", "TLS 1.2", "2014 年以後的瀏覽器都能用"))) + \
        adv("自己上傳憑證、用 DNS 驗證", choices([("自動申請*", "免費，自動換新"), ("自己上傳", "要記得自己換"), ("用 DNS 驗證", "要先連結 DNS 帳號")]))
    return shell("sites", body)


def site_settings():
    form = panel("訪客 IP 從哪裡來", choices([
        ("直接連線", "訪客直接連到這台主機"), ("Cloudflare*", "偵測到你在用。讀出真正的訪客 IP"), ("Tunnel", "從 Cloudflare Tunnel 讀")], 1)) + \
        panel("傳輸", '<div class="form"><div class="frow">%s%s%s</div>%s%s</div>' % (
            field("上傳上限", "80 MB", "原本是 50 MB"), select("快取", "靜態檔案 7 天"), select("重新導向", "www 轉到不帶 www"),
            onoff([("壓縮", "傳得更快，省流量", True)]),
            adv("自訂標頭", '<div class="frow">%s%s</div>' % (field("名稱", "X-Frame-Options", mono=True), field("值", "SAMEORIGIN", mono=True))))) + \
        panel("以前的設定", lst(
            li(st("ok", ""), "目前的設定", "Tim，昨天 16:20"),
            li(st("off", ""), "上傳上限還是 20 MB 的時候", "Mei，上週三", "", btn("比較", "sm", "先看差在哪，再決定要不要換回來", href=link("E-ConfirmSiteBack")))), pad=False)
    body = site_head(6) + form + savebar("上傳上限 50 MB 改成 80 MB", "立刻生效，網站不中斷。")
    return shell("sites", body)


# ================================================================ 資料庫的其他分頁

def db_users():
    k = ["複製連線字串", "換密碼", "改權限", "刪除"]
    rows = [
        [nm(M("shop_app")), "讀寫", "shop 專案", "今天", more(k)],
        [nm(M("report_ro")), "只能讀", "report 專案", "昨天", more(k)],
        [nm(M("postgres")), "管理員", '<span class="mute">系統帳號</span>', "上週", more(k[:2])],
    ]
    body = db_head(3, btn("新增帳號", "pri", icon="plus")) + \
        tb([("帳號", ""), ("權限", ""), ("誰在用", "hm"), ("上次登入", "hl"), ("", "act")], rows) + \
        '<p class="mute">換密碼時，用到它的專案會一起更新變數，不用自己改。</p>'
    return shell("db", body)


def db_backup():
    g = lambda: btn("還原", "sm", href=link("E-Restore")) + more(RB)
    rows = [["今天 03:00", N("4.1 GB"), st("ok", "成功"), g()], ["昨天 03:00", N("4.1 GB"), st("ok", "成功"), g()], ["11/27 03:00", N("4.0 GB"), st("ok", "成功"), g()]]
    body = db_head(4, btn("立刻備份", "pri", href=link("E-JobBackup"))) + \
        note("", "跟著 shop 專案一起備份，每天 03:00 存到公司 S3。", btn("改設定", "sm", href=link("E-BackupItem"))) + \
        tb([("時間", ""), ("大小", "r"), ("結果", ""), ("", "act")], rows)
    return shell("db", body)


def db_settings():
    body = db_head(5) + \
        panel("誰能連", choices([("只給 shop 專案*", "外面完全連不到"), ("指定的 IP", "例如辦公室，走加密連線"), ("所有人", "不建議，會一直有人來試密碼")], 2) +
              note("warn", "現在所有人都能試著連 5432。改成只給 shop，網站不受影響。", btn("改成只給 shop", "sm", href=link("E-ConfirmDbOnly")))) + \
        panel("版本", kv([("目前", "PostgreSQL 16.4"), ("新版", "16.6，修正 3 個安全問題"), ("升級時", "先自動備份，中斷約 20 秒"), ("失敗的話", "自動換回 16.4")]) + "<div>%s</div>" % btn("升級到 16.6", href=link("E-ConfirmDbUpgrade"))) + \
        adv("記憶體、最多連線數、設定檔", '<div class="frow">%s%s</div>' % (field("快取記憶體", "4 GB", "主機有 16 GB，建議四分之一"), field("最多連線數", "100", "現在用了 24")) + "<div>%s</div>" % btn("編輯 postgresql.conf", "sm", href=link("E-FileEdit")))
    return shell("db", body)


# ================================================================ 狀態畫面

def state_stopped():
    body = head("網站", desc="hazel-tw-01 上的 3 個網站現在打不開。") + fixes(
        fix("dng", "hazel-tw-01 的網站入口停了", "4 分鐘前", "shop、wiki 和 docs 都打不開。專案本身還在跑，資料沒有問題。", "重新啟動，大約 5 秒。已經自動試過 1 次。",
            btn("重新啟動", "pri", "大約 5 秒，恢復後回到網站清單", href=link("E-Sites")))) + \
        adv("最後 3 行", '<div class="log"><div class="d">14:37:02 reload configuration</div><div class="e">14:37:02 bind() to 0.0.0.0:443 failed: Address already in use</div><div class="d">14:37:02 exit 1</div></div><p>443 被 old-nginx 佔住了。重啟沒用的話，先停掉它。</p><div>%s</div>' % btn("停掉 old-nginx", "sm", href=link("E-ConfirmNginx")), "停止前的日誌")
    return shell("sites", body)


def state_loading():
    def sk(w):
        return '<span class="sk" style="width:%dpx"></span>' % w
    rows = [[sk(120), sk(56), sk(80), sk(80), sk(80)] for _ in range(3)]
    body = head("主機", desc="正在向 3 台主機要最新的狀態。", actions=btn("新增主機", "pri", href=link("E-HostNew"), icon="plus")) + \
        bar(st("run", "讀取中"), '<span class="mute">超過 10 秒會告訴你是哪一台沒回應</span>') + \
        '<div aria-busy="true">%s</div>' % tb([("名稱", ""), ("狀態", ""), ("CPU", "hm"), ("記憶體", "hl"), ("磁碟", "hl")], rows)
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
