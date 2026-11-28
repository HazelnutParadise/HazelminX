"""方向 E 第二批畫面：網站、資料庫、安全、活動、擴充功能、設定、登入，以及專案和主機剩下的分頁。

由 build_redesign.py 匯入。頁面依 design/redesign/ia.md。畫面上的名稱、數字都是示例資料。
"""
from redesign_ui import (a, bare, btn, chart, chip, field, head, ic, kv, li, link, meter, mini, more, nm, note,
                         panel, rail, select, shell, st, stats, stepbar, table, tabs)

DASH = '<span class="mute">—</span>'


def M(s):
    return '<span class="mono">%s</span>' % s


def N(s):
    return '<span class="num">%s</span>' % s


def pills(*chips):
    return '<div class="pills">%s</div>' % "".join(chips)


def tb(cols, rows):
    return panel("", table(cols, rows), pad=False)


def lst(*items):
    return '<div class="list">%s</div>' % "".join(items)


def foot(*btns):
    return '<div class="foot">%s</div>' % "".join(btns)


def split(side, main):
    return '<div class="split">%s<div class="stack">%s</div></div>' % (side, main)


def searchbox(text):
    return '<div class="search">%s<span>%s</span></div>' % (ic("search"), text)


# ================================================================ 登入、首次設定、狀態畫面

def login():
    body = '<div class="brand"><i aria-hidden="true"></i>HazelminX</div>' + \
        head("登入", desc="hx.hazelnut.tw") + \
        panel("", '<div class="form">%s%s%s</div>' % (
            field("帳號", "tim@hazelnut.tw"),
            field("密碼", '<span class="mono mute">••••••••••</span>'),
            btn("登入", "pri", href=link("E-Home"))) +
            '<div class="adv">%s</div>' % btn("用公司帳號登入", tip="透過公司的單一登入")) + \
        '<p class="mute">%s　·　%s</p>' % ('<a href="#">用復原碼登入</a>', '<a href="#">忘記密碼</a>')
    return bare(body)


def setup():
    body = '<div class="brand"><i aria-hidden="true"></i>HazelminX</div>' + \
        head("第一次設定", desc="建立第一個管理員，之後可以再加其他人。") + stepbar(["管理員", "二次驗證", "第一台主機"], 0) + \
        panel("", '<div class="form">%s%s%s</div>' % (
            field("名字", "Tim"), field("Email", "tim@hazelnut.tw"),
            field("密碼", '<span class="mono mute">••••••••••••</span>', "至少 12 個字")) +
            '<div class="adv">%s進階：對外網址與 HTTPS</div>' % ic("right")) + \
        foot(btn("下一步", "pri"))
    return bare(body)


def state_empty():
    body = head("網站", desc="網址、HTTPS 和流量轉送。") + \
        panel("", '<div class="empty">%s<h2>還沒有網站入口</h2><p>網站入口負責把網址接到你的服務，並處理 HTTPS。裝在哪一台，網址就指到那一台。</p>%s</div>' % (
            ic("globe"), btn("安裝入口", "pri", "在一台主機上安裝網站入口")))
    return shell("sites", body)


def state_error():
    body = head("專案", desc="你放到主機上的應用。") + \
        panel("", '<div class="empty">%s<h2>讀不到專案清單</h2><p>HazelminX 伺服器沒有回應。專案本身不受影響，還在主機上運作。</p>%s</div>' % (
            ic("warn"), btn("再試一次", "pri")) +
            '<div class="pb"><div class="adv">%s原始錯誤訊息</div></div>' % ic("right"))
    return shell("projects", body)


# ================================================================ 專案：範本目錄、服務詳細

def templates():
    cards = "".join('<a class="panel card" href="%s"><b>%s%s</b><p>%s</p><span class="mute">%s</span></a>' % (
        link("E-ProjectNew2"), ic(i), t, d, r) for i, t, d, r in [
        ("globe", "WordPress", "部落格與網站", "要 1 GB 記憶體"),
        ("file", "Ghost", "寫作與電子報", "要 1 GB 記憶體"),
        ("folder", "Nextcloud", "檔案同步與共享", "要 2 GB 記憶體"),
        ("git", "Gitea", "自己的 Git 伺服器", "要 512 MB 記憶體"),
        ("file", "Outline", "團隊知識庫", "要 1 GB 記憶體"),
        ("pulse", "Uptime Kuma", "網站監測", "要 256 MB 記憶體"),
        ("db", "PostgreSQL", "關聯式資料庫", "要 512 MB 記憶體"),
        ("shield", "Vaultwarden", "密碼管理", "要 256 MB 記憶體"),
    ])
    body = head("挑一個範本", [("專案", link("E-Projects")), ("新增", link("E-ProjectNew1")), ("範本", "")]) + \
        '<div class="bar">%s<span class="sp"></span>%s</div>' % (
            pills(chip("全部", True, 48), chip("網站"), chip("資料庫"), chip("開發"), chip("監測"), chip("檔案")), searchbox("搜尋範本")) + \
        '<div class="cards">%s</div>' % cards
    return shell("projects", body)


def service():
    reps = table([("副本", ""), ("狀態", ""), ("CPU", "hm"), ("記憶體", "hm"), ("已執行", "hl"), ("", "act")], [
        [nm("shop-web-1", board="E-Container"), st("ok", "運作中"), mini(41), mini(55), "18 小時", more("重啟、看日誌、開終端機")],
        [nm("shop-web-2", board="E-Container"), st("ok", "運作中"), mini(36), mini(51), "18 小時", more("重啟、看日誌、開終端機")],
        [nm("shop-web-3", board="E-Container"), st("ok", "運作中"), mini(38), mini(50), "18 小時", more("重啟、看日誌、開終端機")],
    ])
    body = head("web", [("專案", link("E-Projects")), ("shop", link("E-Project")), ("web", "")], badge=st("ok", "運作中"),
                actions=btn("重啟", "pri", "一次重啟一個副本，網站不中斷", href=link("E-Confirm")) + more("停止、調整副本數")) + \
        tabs([("概況", link("E-Service")), ("日誌", link("E-ProjectLogs")), ("終端機", link("E-HostTerminal")), ("檔案", link("E-HostFiles")), ("設定", link("E-ProjectSettings"))], 0) + \
        '<div class="grid2"><div class="stack">%s</div><div class="stack">%s</div></div>' % (
            panel("副本", reps, pad=False),
            panel("基本資料", kv([("映像", M("hazelnut/shop:a41c9e2")), ("Port", "3000，只給專案內部"),
                              ("資料位置", "沒有，資料都在 db"), ("網址", a("shop.hazelnut.tw", "E-Site"))])) +
            panel("健康檢查", kv([("看哪裡", M("GET /health")), ("多久一次", "每 10 秒"), ("最近", st("ok", "通過"))])))
    return shell("projects", body)


# ================================================================ 網站

SITE_TABS = [("網站", link("E-Sites")), ("憑證", link("E-Certs")), ("執行環境", link("E-Runtimes")), ("流量", link("E-Traffic"))]


def sites():
    rows = [
        [nm(M("shop.hazelnut.tw"), board="E-Site"), a("shop › web", "E-Service"), st("ok", "還有 62 天"), st("ok", "擋下"), N("124,300"), more("修改、停用、移除")],
        [nm(M("wiki.hazelnut.tw"), board="E-Site"), a("wiki › app", "E-Project"), st("ok", "還有 41 天"), st("off", "只記錄"), N("8,120"), more("修改、停用、移除")],
        [nm(M("report.hazelnut.tw"), board="E-Site"), a("report › web", "E-Project"), st("warn", "還有 9 天"), st("ok", "擋下"), N("2,460"), more("修改、停用、移除")],
        [nm(M("blog.hazelnut.tw"), board="E-Site"), a("blog › ghost", "E-Project"), st("off", "主機沒回應"), st("off", "關閉"), DASH, more("修改、停用、移除")],
        [nm(M("docs.hazelnut.tw"), board="E-Site"), "靜態檔案", st("ok", "還有 77 天"), st("off", "關閉"), N("940"), more("修改、停用、移除")],
    ]
    body = head("網站", desc="5 個網址，1 張憑證快到期。", actions=btn("新增網站", "pri", href=link("E-SiteNew"), icon="plus")) + tabs(SITE_TABS, 0) + \
        pills(chip("全部", True, 5), chip("快到期", count=1), chip("全部主機 %s" % ic("down"))) + \
        tb([("網址", ""), ("指到哪", ""), ("HTTPS", "hm"), ("防護", "hl"), ("今天請求", "hl r"), ("", "act")], rows)
    return shell("sites", body)


def site_new():
    checks = lst(
        li(st("ok", ""), "網址已指到 hazel-us-03", "report.hazelnut.tw → 203.0.113.30"),
        li(st("ok", ""), "80 和 443 可以從外面連到", ""))
    body = head("新增網站", [("網站", link("E-Sites")), ("新增", "")]) + stepbar(["類型", "網址", "檢查"], 1) + \
        panel("網址", '<div class="form">%s%s</div>' % (
            field("網址", "report.hazelnut.tw", mono=True),
            select("指到哪", "report › web", "Port 8080"))) + \
        panel("HTTPS", '<div class="opts">%s</div>' % "".join(
            '<div class="opt%s"><b>%s</b><span>%s</span></div>' % (" on" if i == 0 else "", t, s) for i, (t, s) in enumerate([
                ("自動申請", "免費憑證，到期前自動換新"), ("用自己的", "上傳或從已有的憑證挑"), ("不用", "只走 HTTP，不建議")])) +
            '<div class="adv">%s進階：只給內網用、用 DNS 驗證</div>' % ic("right")) + \
        panel("DNS 檢查", checks, pad=False) + \
        foot(btn("上一步"), btn("下一步", "pri", href=link("E-Site")))
    return shell("sites", body, narrow=True)


def site():
    errs = lst(
        li(st("dng", ""), "POST /checkout", "500 · 14 次", "14:21"),
        li(st("warn", ""), "GET /products/999", "404 · 38 次", "13:50"),
        li(st("warn", ""), "GET /wp-login.php", "已擋下 · 212 次", "今天"))
    body = head("shop.hazelnut.tw", [("網站", link("E-Sites")), ("shop.hazelnut.tw", "")], badge=st("ok", "正常"),
                actions=btn("打開網站", "pri", icon="globe") + more("停用、移除")) + \
        tabs([("概況", link("E-Site")), ("轉送規則", link("E-SiteRoutes")), ("HTTPS", link("E-SiteHttps")), ("防護", link("E-Waf")), ("流量", link("E-Traffic")), ("日誌", link("E-MonLogs")), ("設定", link("E-SiteSettings"))], 0) + \
        stats([("今天請求", "124,300", "比昨天多 8%", link("E-Traffic")), ("錯誤", "0.3<small>%</small>", "366 次", link("E-MonLogs")),
               ("回應時間", "84<small> 毫秒</small>", "中位數", link("E-Traffic")), ("HTTPS", "62<small> 天後到期</small>", "會自動換新", link("E-SiteHttps"))]) + \
        '<div class="grid2"><div class="stack">%s</div><div class="stack">%s%s</div></div>' % (
            panel("請求量", chart([4, 3, 2, 3, 6, 9, 12, 11, 13, 12, 10, 8], 16, " 千", ["00:00", "06:00", "12:00", "18:00", "現在"]),
                  pills(chip("今天", True), chip("7 天"), chip("30 天"))),
            panel("指到哪", kv([("服務", a("shop › web", "E-Service")), ("主機", a("hazel-tw-01", "E-Host")), ("Port", M("3000")), ("防護", "擋下可疑請求")])),
            panel("最近的錯誤", errs, pad=False))
    return shell("sites", body)


def certs():
    rows = [
        [nm(M("report.hazelnut.tw")), "自動申請", st("warn", "還有 9 天"), st("dng", "續期失敗"), btn("看原因", "sm")],
        [nm(M("wiki.hazelnut.tw")), "自動申請", st("ok", "還有 41 天"), st("ok", "會自動換"), more("立刻換新、下載")],
        [nm(M("shop.hazelnut.tw")), "自動申請", st("ok", "還有 62 天"), st("ok", "會自動換"), more("立刻換新、下載")],
        [nm(M("*.hazelnut.lan"), "內網用"), "自己上傳", st("ok", "還有 301 天"), st("off", "要手動換"), more("換一張、下載、移除")],
    ]
    body = head("網站", desc="4 張憑證，1 張續期失敗。", actions=btn("新增憑證", "pri", icon="plus")) + tabs(SITE_TABS, 1) + \
        tb([("網址", ""), ("來源", "hm"), ("到期", ""), ("續期", "hm"), ("", "act")], rows)
    return shell("sites", body)


def runtimes():
    rows = [
        [nm("PHP 8.3", M("8.3.12")), "docs.hazelnut.tw", st("ok", "執行中"), more("重啟、擴充套件、移除")],
        [nm("PHP 7.4", M("7.4.33")), DASH, st("warn", "已停止維護"), more("重啟、擴充套件、移除")],
        [nm("Node.js 22", M("22.11.0")), "status.hazelnut.tw", st("ok", "執行中"), more("重啟、重新建置、移除")],
    ]
    body = head("網站", desc="不用容器、直接在主機上跑的語言環境。", actions=btn("新增環境", "pri", icon="plus")) + tabs(SITE_TABS, 2) + \
        tb([("環境", ""), ("用在", "hm"), ("狀態", ""), ("", "act")], rows)
    return shell("sites", body)


def traffic():
    rows = [
        [nm(M("shop.hazelnut.tw"), board="E-Site"), N("124,300"), mini(0), N("3.8 GB")],
        [nm(M("wiki.hazelnut.tw"), board="E-Site"), N("8,120"), mini(0), N("410 MB")],
        [nm(M("report.hazelnut.tw"), board="E-Site"), N("2,460"), mini(2), N("96 MB")],
        [nm(M("docs.hazelnut.tw"), board="E-Site"), N("940"), mini(0), N("22 MB")],
    ]
    body = head("網站", desc="今天 135,820 次請求，錯誤 0.3%。") + tabs(SITE_TABS, 3) + \
        '<div class="bar">%s<span class="sp"></span>%s</div>' % (pills(chip("今天", True), chip("7 天"), chip("30 天")), btn("全部網站", "sm", icon="down")) + \
        panel("請求量", chart([5, 4, 3, 3, 7, 10, 13, 12, 14, 13, 11, 9], 16, " 千", ["00:00", "06:00", "12:00", "18:00", "現在"])) + \
        panel("各網站", table([("網站", ""), ("請求", "r"), ("錯誤", "hm"), ("流量", "hm r")], rows), pad=False)
    return shell("sites", body)


# ================================================================ 資料庫

DB_TABS = [("概況", link("E-Database")), ("資料", link("E-DbData")), ("查詢", link("E-DbQuery")), ("帳號", link("E-DbUsers")), ("備份", link("E-DbBackup")), ("設定", link("E-DbSettings"))]


def db_head(on, actions=""):
    return head("shop-db", [("資料庫", link("E-Databases")), ("shop-db", "")], badge=st("ok", "運作中"),
                actions=actions or more("重啟、升級版本")) + tabs(DB_TABS, on)


def databases():
    rows = [
        [nm("shop-db", "shop 專案", "E-Database"), "PostgreSQL 16", "hazel-tw-01", N("690 GB"), N("24"), more("重啟、備份、移除")],
        [nm("report-db", "report 專案", "E-Database"), "PostgreSQL 16", "hazel-us-03", N("18 GB"), N("6"), more("重啟、備份、移除")],
        [nm("wiki-db", "wiki 專案", "E-Database"), "MariaDB 11", "hazel-tw-01", N("2.1 GB"), N("3"), more("重啟、備份、移除")],
        [nm("cache", "shop 專案", "E-Database"), "Redis 7", "hazel-tw-01", N("412 MB"), N("11"), more("重啟、清空、移除")],
        [nm("analytics", "遠端連線", "E-Database"), "PostgreSQL 15", '<span class="mute">不在主機上</span>', DASH, N("1"), more("修改連線、移除")],
    ]
    body = head("資料庫", desc="5 個資料庫，都在運作。", actions=btn("新增資料庫", "pri", "裝新的、連接已在跑的，或連遠端的", icon="plus")) + \
        pills(chip("全部", True, 5), chip("PostgreSQL", count=3), chip("MariaDB", count=1), chip("Redis", count=1)) + \
        tb([("名稱", ""), ("種類", ""), ("主機", "hm"), ("大小", "hm r"), ("連線", "hl r"), ("", "act")], rows)
    return shell("db", body)


def database():
    slow = table([("查詢", ""), ("花費", "r"), ("次數", "hm r")], [
        [M("SELECT * FROM orders WHERE …"), N("812 毫秒"), N("41")],
        [M("UPDATE carts SET … WHERE …"), N("340 毫秒"), N("12")]])
    body = db_head(0) + '<div class="grid2"><div class="stack">%s%s</div><div class="stack">%s%s</div></div>' % (
        panel("連線資訊", kv([("主機", M("shop-db")), ("Port", M("5432")), ("資料庫", M("shop")), ("帳號", M("shop_app")),
                          ("密碼", '<span class="mono mute">••••••••</span>')]), btn("複製連線字串", "sm", icon="copy")),
        panel("今天最慢的查詢", slow, pad=False),
        panel("容量", meter("資料", 46, "690 GB") + meter("連線數", 24, "24 / 100")),
        panel("保護", lst(
            li(st("ok", ""), "上次備份 2 小時前", "每天 03:00", "", btn("備份", "sm", href=link("E-Backups"))),
            li(st("warn", ""), "Port 5432 對外開放", "建議只給專案內部用", "", btn("查看", "sm", href=link("E-Exposed")))), pad=False))
    return shell("db", body)


def db_data():
    tree = rail([("cap", "資料表")] + ["carts", "coupons", "orders", "order_items", "products", "users"], 2, "資料表")
    tree = tree.replace('class="rail"', 'class="rail tree"')
    rows = [
        [M("20419"), M("u_8841"), N("1,280"), st("ok", "已付款"), "今天 14:21"],
        [M("20418"), M("u_1203"), N("460"), st("ok", "已付款"), "今天 14:11"],
        [M("20417"), M("u_5530"), N("2,940"), st("warn", "待付款"), "今天 13:58"],
        [M("20416"), M("u_0072"), N("780"), st("off", "已取消"), "今天 13:40"],
        [M("20415"), M("u_8841"), N("3,150"), st("ok", "已付款"), "今天 13:22"],
    ]
    main = '<div class="bar">%s<span class="sp"></span><span class="mute num">第 1–50 筆，共 20,419 筆</span></div>' % pills(chip("%s 加篩選" % ic("plus"))) + \
        tb([(M("id"), ""), (M("user_id"), "hm"), (M("amount"), "r"), (M("status"), ""), (M("created_at"), "hm")], rows)
    body = db_head(1, btn("新增一列", "pri", icon="plus") + more("改結構、匯入、匯出")) + split(tree, main)
    return shell("db", body)


def db_query():
    sql = '<span class="kw">SELECT</span> status, <span class="kw">count</span>(*) <span class="kw">AS</span> n\n<span class="kw">FROM</span> orders\n<span class="kw">WHERE</span> created_at &gt; now() - interval \'1 day\'\n<span class="kw">GROUP BY</span> status;'
    rows = [[M("已付款"), N("198")], [M("待付款"), N("11")], [M("已取消"), N("5")]]
    body = db_head(2, btn("執行", "pri", "執行這段查詢") + more("歷史查詢、匯出結果")) + \
        panel("", '<div class="code" role="textbox" aria-label="查詢">%s</div>' % sql +
              '<div class="bar">%s<span class="sp"></span><span class="mute num">3 筆 · 18 毫秒</span></div>' % st("ok", "完成")) + \
        tb([(M("status"), ""), (M("n"), "r")], rows)
    return shell("db", body)


# ================================================================ 主機：終端機、設定、容器詳細、排程

def host_terminal(host_head):
    term = ('<div class="log term"><div><span class="p">tim@hazel-tw-01</span>:~$ df -h /mnt/data</div>'
            '<div class="d">Filesystem      Size  Used Avail Use% Mounted on</div><div>/dev/sda1       1.8T  1.5T  300G  83% /mnt/data</div>'
            '<div><span class="p">tim@hazel-tw-01</span>:~$ docker ps -q | wc -l</div>'
            '<div>4</div>'
            '<div><span class="p">tim@hazel-tw-01</span>:~$ ▌</div></div>')
    body = host_head(3, btn("新分頁", "pri", icon="plus") + more("常用指令、下載紀錄")) + \
        '<div class="bar">%s<span class="sp"></span><span class="mute">以 tim 登入 · 這段連線會留下紀錄</span></div>' % pills(chip("1", True), chip("2")) + term
    return shell("hosts", body)


def host_settings(host_head):
    side = rail(["一般", "維護", "容器引擎", "變更紀錄", "移除主機"], 0, "設定分類")
    form = panel("一般", '<div class="form">%s<div class="frow">%s%s</div></div>' % (
        field("名稱", "hazel-tw-01"),
        field("標籤", "%s%s" % (chip("台灣"), chip("正式"))),
        select("群組", "正式環境"))) + foot(btn("儲存", "pri"))
    body = host_head(7) + split(side, form)
    return shell("hosts", body)


def container():
    body = head("shop-web-1", [("容器", link("E-Containers")), ("shop-web-1", "")], badge=st("ok", "運作中"),
                actions=btn("重啟", "pri", href=link("E-Confirm")) + more("停止、暫停、移除")) + \
        tabs([("概況", link("E-Container")), ("日誌", link("E-ProjectLogs")), ("終端機", link("E-HostTerminal")), ("檔案", link("E-HostFiles")), ("設定", link("E-Project"))], 0) + \
        note("", "這個容器屬於 shop 專案。要改設定請到專案改，這裡改了下次部署會被蓋掉。%s" % a("打開 shop", "E-Project")) + \
        '<div class="grid2"><div class="stack">%s%s</div><div class="stack">%s</div></div>' % (
            panel("用量", meter("CPU", 41, "41% · 上限 2 核") + meter("記憶體", 55, "560 MB / 1 GB") + meter("網路", 12, "↓ 0.8 ↑ 0.3 MB/s")),
            panel("CPU", chart([20, 24, 31, 28, 35, 44, 40, 38, 42, 45, 39, 41], 100, "%", ["13:30", "13:45", "14:00", "14:15", "14:30"])),
            panel("基本資料", kv([("主機", a("hazel-tw-01", "E-Host")), ("映像", M("hazelnut/shop:a41c9e2")), ("Port", "3000，只給專案內部"),
                              ("資料位置", "沒有"), ("已執行", "18 小時"), ("重啟次數", N("0"))])))
    return shell("containers", body)


def cron():
    rows = [
        [nm("清掉舊的暫存檔", "腳本 · clean-tmp.sh"), "hazel-tw-01", "每天 02:00", st("ok", "成功"), "明天 02:00", more("立刻執行、修改、停用")],
        [nm("重建搜尋索引", "在 shop › worker 裡執行"), "hazel-tw-01", "每小時", st("ok", "成功"), "15:00", more("立刻執行、修改、停用")],
        [nm("同步報表", "腳本 · sync-report.sh"), "hazel-us-03", "每週一 06:00", st("dng", "失敗"), "下週一", btn("看原因", "sm", href=link("E-CronRun"))],
        [nm("更新憑證", "系統原有的排程"), "hazel-us-03", "每天兩次", st("ok", "成功"), "今天 23:14", more("立刻執行、修改、停用")],
        [nm("寄出週報", "打一個網址"), "hazel-us-03", "每週五 17:00", st("off", "已停用"), DASH, more("立刻執行、修改、啟用")],
    ]
    body = head("排程", desc="5 個排程，1 個上次失敗。", actions=btn("新增排程", "pri", icon="plus")) + \
        tabs([("排程", "#"), ("腳本", "#")], 0) + \
        pills(chip("全部", True, 5), chip("失敗", count=1), chip("全部主機 %s" % ic("down"))) + \
        tb([("名稱", ""), ("主機", "hm"), ("多久一次", "hm"), ("上次", ""), ("下次", "hl"), ("", "act")], rows)
    return shell("cron", body)


# ================================================================ 監控：日誌、規則、通知

MON_TABS = [("問題", link("E-Problems")), ("日誌", link("E-MonLogs")), ("規則", link("E-MonRules")), ("通知", link("E-MonNotify"))]


def mon_logs():
    lines = [
        ("e", "14:21:15 hazel-tw-01 shop/web     POST /checkout 500 TypeError: amount is undefined"),
        ("e", "14:03:10 hazel-tw-01 shop/web     Error: relation \"coupons\" does not exist"),
        ("e", "13:47:02 hazel-us-03 report/web   connect ECONNREFUSED report-db:5432"),
        ("e", "13:47:01 hazel-us-03 report/web   connect ECONNREFUSED report-db:5432"),
        ("e", "12:30:44 hazel-us-03 postfix      fatal: bind 0.0.0.0 port 25: Address already in use"),
    ]
    log = '<div class="log">%s</div>' % "".join('<div class="%s">%s</div>' % l for l in lines)
    body = head("監控", desc="跨主機、跨服務找日誌。") + tabs(MON_TABS, 1) + \
        '<div class="inp">%serror<span class="sp"></span><span class="mute num">5 筆</span></div>' % ic("search") + \
        '<div class="bar">%s<span class="sp"></span>%s</div>' % (
            pills(chip("全部主機 %s" % ic("down")), chip("全部來源 %s" % ic("down")), chip("只看錯誤", True)), btn("最近 3 小時", "sm", icon="clock")) + \
        panel("", log + '<div class="bar"><span class="mute">沒有更早的了</span><span class="sp"></span>%s%s</div>' % (btn("存成常用", "sm"), btn("下載", "sm")))
    return shell("monitor", body)


def mon_rules():
    rows = [
        [nm("主機沒有回應"), "全部主機", "超過 2 分鐘", "Tim、Mei", st("ok", "開"), more("修改、停用")],
        [nm("磁碟快滿了"), "全部主機", "用超過 80%", "Tim", st("ok", "開"), more("修改、停用")],
        [nm("記憶體快用完"), "全部主機", "超過 90% 持續 10 分鐘", "Tim", st("ok", "開"), more("修改、停用")],
        [nm("部署失敗"), "全部專案", "每一次", "按部署的人", st("ok", "開"), more("修改、停用")],
        [nm("憑證快到期"), "全部網站", "剩不到 14 天", "Tim", st("ok", "開"), more("修改、停用")],
        [nm("備份失敗"), "全部備份", "每一次", "Tim、Mei", st("ok", "開"), more("修改、停用")],
        [nm("CPU 太忙"), "hazel-tw-01", "超過 95% 持續 15 分鐘", "Tim", st("off", "關"), more("修改、啟用")],
    ]
    body = head("監控", desc="什麼情況要通知你。這些規則已經先建好，可以直接改。", actions=btn("新增規則", "pri", icon="plus")) + tabs(MON_TABS, 2) + \
        tb([("看什麼", ""), ("對象", "hm"), ("門檻", ""), ("通知誰", "hl"), ("狀態", "hm"), ("", "act")], rows)
    return shell("monitor", body)


def mon_notify():
    rows = [
        [nm("Email", "tim@hazelnut.tw、mei@hazelnut.tw"), "全部問題", st("ok", "14:11 送出"), btn("送測試", "sm") + more("修改、停用")],
        [nm("團隊聊天室", "Webhook"), "只有嚴重的", st("ok", "14:11 送出"), btn("送測試", "sm") + more("修改、停用")],
        [nm("值班手機", "Webhook"), "只有嚴重的", st("dng", "送不出去"), btn("送測試", "sm") + more("修改、停用")],
    ]
    body = head("監控", desc="告警要送到哪。", actions=btn("新增管道", "pri", icon="plus") + more("靜音時段")) + tabs(MON_TABS, 3) + \
        tb([("管道", ""), ("送什麼", "hm"), ("上次", ""), ("", "act")], rows)
    return shell("monitor", body)


# ================================================================ 安全

SEC_TABS = [("對外開放", link("E-Exposed")), ("網站防護", link("E-Waf")), ("登入防護", link("E-LoginGuard")), ("SSH 金鑰", link("E-SshKeys"))]


def exposed():
    rows = [
        [nm(M("5432"), "shop-db"), "資料庫", "hazel-tw-01", st("warn", "所有人"), btn("封鎖", "sm", "只留給專案內部使用", href=link("E-Confirm"))],
        [nm(M("6379"), "cache"), "資料庫", "hazel-tw-01", st("warn", "所有人"), btn("封鎖", "sm", "只留給專案內部使用", href=link("E-Confirm"))],
        [nm(M("22"), "SSH"), "遠端登入", "hazel-tw-01", M("198.51.100.0/24"), more("修改")],
        [nm(M("22"), "SSH"), "遠端登入", "hazel-us-03", st("warn", "所有人"), btn("限制", "sm", "只允許指定來源", href=link("E-HostNetwork"))],
        [nm(M("80、443"), "網站入口"), "網站", "hazel-tw-01、hazel-us-03", "所有人", more("標成沒問題")],
    ]
    body = head("安全", desc="3 個 Port 不該對所有人開放。") + tabs(SEC_TABS, 0) + \
        pills(chip("全部", True, 5), chip("要處理", count=3), chip("資料庫", count=2), chip("已標成沒問題", count=1)) + \
        tb([("Port", ""), ("用途", "hm"), ("主機", "hm"), ("對誰開放", ""), ("", "act")], rows)
    return shell("security", body)


def waf():
    rows = [
        [nm(M("shop.hazelnut.tw"), board="E-Site"), st("ok", "擋下"), N("212"), more("改模式、看規則")],
        [nm(M("report.hazelnut.tw"), board="E-Site"), st("ok", "擋下"), N("9"), more("改模式、看規則")],
        [nm(M("wiki.hazelnut.tw"), board="E-Site"), st("off", "只記錄"), N("31"), more("改模式、看規則")],
        [nm(M("docs.hazelnut.tw"), board="E-Site"), st("off", "關閉"), DASH, btn("開啟", "sm")],
    ]
    blocked = table([("時間", ""), ("來源", "hm"), ("請求", ""), ("原因", "hm"), ("", "act")], [
        ["14:20", M("192.0.2.41"), nm(M("GET /wp-login.php")), "掃描常見漏洞", btn("不要擋", "sm", "把這類請求加入例外")],
        ["14:02", M("192.0.2.41"), nm(M("GET /.env")), "偷看設定檔", btn("不要擋", "sm", "把這類請求加入例外")],
        ["13:51", M("198.51.100.9"), nm(M("POST /search")), "像是 SQL 注入", btn("不要擋", "sm", "把這類請求加入例外")],
    ])
    body = head("安全", desc="今天擋下 221 個可疑請求。", actions=more("規則更新、可信的代理來源")) + tabs(SEC_TABS, 1) + \
        tb([("網站", ""), ("模式", ""), ("今天擋下", "hm r"), ("", "act")], rows) + \
        panel("最近擋下的", blocked, a("全部", "E-Site"), pad=False)
    return shell("security", body)


def login_guard():
    rows = [
        [M("192.0.2.77"), "SSH 密碼錯 6 次", "hazel-us-03", "還有 52 分鐘", btn("解除", "sm")],
        [M("192.0.2.41"), "SSH 密碼錯 9 次", "hazel-us-03", "還有 3 小時", btn("解除", "sm")],
        [M("203.0.113.200"), "HazelminX 登入錯 5 次", "HazelminX 伺服器", "還有 8 分鐘", btn("解除", "sm")],
        [M("198.51.100.150"), "SSH 密碼錯 22 次", "hazel-tw-01", "永久", btn("解除", "sm")],
    ]
    body = head("安全", desc="現在擋著 4 個一直試密碼的來源。") + tabs(SEC_TABS, 2) + \
        pills(chip("封鎖名單", True, 4), chip("規則"), chip("永遠不擋", count=2)) + \
        tb([("來源", ""), ("原因", ""), ("哪台", "hm"), ("何時解除", "hm"), ("", "act")], rows)
    return shell("security", body)


def ssh_keys():
    rows = [
        [nm("Tim 的筆電", M("ed25519 …a4f2")), "Tim", "全部 3 台", "今天", more("改能進的主機、撤銷")],
        [nm("Mei 的筆電", M("ed25519 …09bc")), "Mei", "hazel-tw-01、hazel-us-03", "昨天", more("改能進的主機、撤銷")],
        [nm("部署機器人", M("ed25519 …77d1")), "沒有對應的人", "hazel-us-03", "3 天前", more("改能進的主機、撤銷")],
        [nm("舊桌機", M("rsa …c310")), "Tim", "hazel-jp-02", st("warn", "8 個月前"), btn("撤銷", "sm", href=link("E-Confirm"))],
    ]
    body = head("安全", desc="4 把金鑰能登入主機。1 把很久沒用了。", actions=btn("新增金鑰", "pri", icon="plus")) + tabs(SEC_TABS, 3) + \
        tb([("金鑰", ""), ("誰的", "hm"), ("能進哪些主機", ""), ("上次使用", "hm"), ("", "act")], rows)
    return shell("security", body)


# ================================================================ 活動

ACT_TABS = [("工作", link("E-Jobs")), ("紀錄", link("E-Audit")), ("待批准", link("E-Approvals"))]


def jobs():
    rows = [
        [nm("部署 report", "第 3 步，共 5 步", "E-Job"), a("report", "E-Project"), st("run", "進行中"), "Tim", "1 分鐘前", btn("查看", "sm", href=link("E-Job"))],
        [nm("部署 shop"), a("shop", "E-Project"), st("dng", "失敗"), "Tim", "38 分鐘前", btn("看原因", "sm", href=link("E-ProjectDeploys"))],
        [nm("備份 HazelminX 設定"), "HazelminX 設定", st("ok", "完成"), "排程", "今天 04:00", more("看輸出")],
        [nm("備份 shop"), a("shop", "E-Project"), st("ok", "完成"), "排程", "今天 03:00", more("看輸出")],
        [nm("更新 hazel-us-03", "4 個套件"), a("hazel-us-03", "E-Host"), st("ok", "完成"), "Mei", "昨天", more("看輸出")],
    ]
    body = head("活動", desc="1 件工作正在做，1 件失敗。") + tabs(ACT_TABS, 0) + \
        pills(chip("全部", True), chip("進行中", count=1), chip("失敗", count=1)) + \
        tb([("做什麼", ""), ("對象", "hm"), ("狀態", ""), ("誰按的", "hl"), ("時間", "hm"), ("", "act")], rows)
    return shell("activity", body)


def audit():
    rows = [
        ["今天 14:02", "Tim", nm("部署", "版本 7be2f10"), a("shop", "E-Project"), more("看前後差異")],
        ["今天 11:40", "Mei", nm("改了變數", "STRIPE_SECRET"), a("shop", "E-Project"), more("看前後差異")],
        ["今天 09:15", "Tim", nm("登入", "從 198.51.100.24"), "HazelminX 伺服器", ""],
        ["昨天 17:30", "Mei", nm("套用更新", "4 個套件"), a("hazel-us-03", "E-Host"), more("看前後差異")],
        ["昨天 16:20", "Mei", nm("部署", "版本 a41c9e2"), a("shop", "E-Project"), more("看前後差異")],
        ["昨天 10:05", "Tim", nm("新增防火牆規則", "允許 443"), a("hazel-us-03", "E-Host"), more("看前後差異")],
    ]
    body = head("活動", desc="誰在什麼時候改了什麼。", actions=more("匯出")) + tabs(ACT_TABS, 1) + \
        '<div class="bar">%s<span class="sp"></span>%s</div>' % (
            pills(chip("全部成員 %s" % ic("down"), True), chip("最近 7 天"), chip("只看變更")), searchbox("搜尋紀錄")) + \
        tb([("時間", ""), ("誰", ""), ("做了什麼", ""), ("對象", "hm"), ("", "act")], rows)
    return shell("activity", body)


def approvals():
    items = lst(
        li(st("warn", ""), "部署 shop 到正式環境", "Mei 送出 · 版本 c91d3f0 · 修正優惠券資料表", "20 分鐘前",
           btn("退回", "sm") + btn("批准", "sm pri", href=link("E-Confirm"))),
        li(st("warn", ""), "移除主機 hazel-jp-02", "Mei 送出 · 上面的 blog 會一起停掉", "昨天",
           btn("退回", "sm") + btn("批准", "sm pri", href=link("E-Confirm"))))
    body = head("活動", desc="2 件變更在等你點頭。") + tabs(ACT_TABS, 2) + \
        pills(chip("等我批准", True, 2), chip("我送出的", count=0), chip("已處理")) + \
        panel("", items, pad=False) + '<p class="mute">點那一列可以先看會改什麼、影響誰。</p>'
    return shell("activity", body)


# ================================================================ 擴充功能

def extensions():
    cards = "".join('<div class="panel card"><b>%s%s</b><p>%s</p><div class="bar">%s<span class="sp"></span>%s</div></div>' % (
        ic(i), t, d, s, b) for i, t, d, s, b in [
        ("grid", "Kubernetes", "管理叢集，或在主機上建一個。", st("ok", "已開啟"), btn("打開", "sm", href=link("E-K8s"))),
        ("box", "AI 模型", "下載模型、試聊、開成服務。", st("off", "沒開"), btn("開啟", "sm pri", "會先顯示要裝什麼", href=link("E-AI"))),
        ("globe", "API 代理", "把內部服務用 Token 開給別人用。", st("off", "沒開"), btn("開啟", "sm pri", "會先顯示要裝什麼", href=link("E-ApiProxy"))),
        ("save", "物件儲存", "自己架一個 S3 相容的儲存空間。", st("off", "沒開"), btn("開啟", "sm pri", "會先顯示要裝什麼", href=link("E-Buckets"))),
        ("server", "主機服務", "DNS、DHCP、郵件、檔案分享這類服務。", st("off", "沒開"), btn("開啟", "sm pri", "會先顯示要裝什麼", href=link("E-HostServices"))),
    ])
    body = head("擴充功能", desc="不是每個人都用得到的功能。開啟後會出現在左邊的選單。") + '<div class="cards">%s</div>' % cards
    return shell("ext", body)


def k8s():
    rows = [
        [nm("辦公室叢集", "K3s 1.31 · 由 HazelminX 建立"), st("ok", "正常"), N("3"), N("12"), mini(44), more("升級、備份、移除")],
        [nm("測試叢集", "連接現有的"), st("warn", "1 個節點沒回應"), N("2"), N("5"), mini(18), more("重新連接、移除")],
    ]
    body = head("Kubernetes", desc="2 個叢集。", actions=btn("新增叢集", "pri", "連接現有的，或在主機上建一個", icon="plus")) + \
        tb([("名稱", ""), ("狀態", ""), ("節點", "hm r"), ("應用", "hm r"), ("CPU", "hl"), ("", "act")], rows)
    return shell("k8s", body)


def ai():
    rows = [
        [nm("llama3.2", "3B · Ollama"), N("2.0 GB"), "hazel-tw-01", st("ok", "服務中"), btn("試聊", "sm") + more("停止服務、刪除")],
        [nm("qwen2.5-coder", "7B · Ollama"), N("4.7 GB"), "hazel-tw-01", st("off", "沒在用"), btn("試聊", "sm") + more("開成服務、刪除")],
        [nm("bge-m3", "文字向量 · Hugging Face"), N("2.3 GB"), "hazel-us-03", st("run", "下載中 62%"), more("取消下載")],
    ]
    body = head("AI 模型", desc="3 個模型，用了 9 GB。", actions=btn("下載模型", "pri", icon="plus")) + \
        tabs([("模型", "#"), ("試聊", "#"), ("推論服務", "#")], 0) + \
        tb([("模型", ""), ("大小", "hm r"), ("在哪台", "hm"), ("狀態", ""), ("", "act")], rows)
    return shell("ai", body)


def api_proxy():
    rows = [
        [nm("聊天模型", "轉到 llama3.2"), N("4"), N("18,240"), st("ok", "正常"), more("修改、停用")],
        [nm("訂單查詢", "轉到 shop › web"), N("2"), N("3,105"), st("ok", "正常"), more("修改、停用")],
        [nm("報表匯出", "轉到 report › web"), N("1"), N("42"), st("warn", "錯誤偏多"), btn("查看", "sm")],
    ]
    body = head("API 代理", desc="3 個服務，今天 21,387 次呼叫。", actions=btn("新增服務", "pri", icon="plus")) + \
        tabs([("服務", "#"), ("使用者與 Token", "#"), ("用量", "#"), ("失敗", "#")], 0) + \
        tb([("服務", ""), ("使用者", "hm r"), ("今天呼叫", "r"), ("狀態", "hm"), ("", "act")], rows)
    return shell("apiproxy", body)


def buckets():
    rows = [
        [nm("backup"), N("412 GB"), N("1,204"), "只有自己", more("金鑰、設定、移除")],
        [nm("shop-uploads"), N("38 GB"), N("52,310"), "只有自己", more("金鑰、設定、移除")],
        [nm("public-assets"), N("1.2 GB"), N("840"), st("warn", "所有人可讀"), more("金鑰、設定、移除")],
    ]
    body = head("物件儲存", desc="3 個儲存桶，用了 451 GB。", actions=btn("新增儲存桶", "pri", icon="plus")) + \
        tb([("名稱", ""), ("大小", "r"), ("物件數", "hm r"), ("誰能讀", "hm"), ("", "act")], rows)
    return shell("buckets", body)


def host_services():
    rows = [
        [nm("DNS", "內網的名稱解析"), "hazel-tw-01", st("ok", "執行中"), "3 個網域", more("設定、停止、移除")],
        [nm("DHCP", "分配內網 IP"), "hazel-tw-01", st("ok", "執行中"), "41 台裝置", more("設定、停止、移除")],
        [nm("檔案分享", "SMB"), "hazel-us-03", st("ok", "執行中"), "2 個資料夾", more("設定、停止、移除")],
        [nm("郵件", "收發信"), DASH, st("off", "沒有安裝"), DASH, btn("安裝", "sm")],
        [nm("FTP", "傳檔"), DASH, st("off", "沒有安裝"), DASH, btn("安裝", "sm")],
    ]
    body = head("主機服務", desc="直接跑在主機上、不放進容器的服務。") + \
        pills(chip("全部", True, 5), chip("已安裝", count=3)) + \
        tb([("服務", ""), ("主機", "hm"), ("狀態", ""), ("內容", "hl"), ("", "act")], rows)
    return shell("hostsvc", body)


# ================================================================ 設定

SET_ITEMS = [("成員", "E-Members"), ("連線", "E-Connections"), ("平台", "E-Platform"), ("開發者", "E-Developer"), ("搬家", "E-Migrate")]


def settings(on, title, desc, main, actions=""):
    body = head(title, [("設定", link("E-Members")), (title, "")], desc=desc, actions=actions) + split(rail(SET_ITEMS, on, "設定"), main)
    return shell("settings", body)


def members():
    rows = [
        [nm("Tim", "tim@hazelnut.tw"), "擁有者", "全部", "今天 09:15", more("改角色、移除")],
        [nm("Mei", "mei@hazelnut.tw"), "管理主機", "全部", "今天 11:38", more("改角色、移除")],
        [nm("阿哲", "che@hazelnut.tw"), "可以部署", "只有 shop、report", "上週四", more("改角色、移除")],
        [nm("會計師", "audit@example.com"), "查帳", "全部", "上個月", more("改角色、移除")],
        [nm("lin@hazelnut.tw", "邀請還沒接受"), "只能看", "全部", DASH, btn("重寄", "sm")],
    ]
    main = tabs([("成員", "#"), ("角色", "#"), ("公司帳號登入", "#"), ("登入規則", "#")], 0) + \
        tb([("名字", ""), ("角色", ""), ("能管什麼", "hm"), ("上次登入", "hl"), ("", "act")], rows)
    return settings(0, "成員", "誰能進來、能做什麼。", main, btn("邀請", "pri", icon="plus"))


def connections():
    side = pills(chip("GitHub", True, 2), chip("映像倉庫", count=1), chip("範本來源", count=1), chip("憑證與 DNS", count=2), chip("Cloudflare", count=0))
    rows = [
        [nm("hazelnut", "組織 · 3 個倉庫可用"), st("ok", "已連結"), "shop、report", more("改能用的倉庫、移除")],
        [nm("tim-lai", "個人 · 全部倉庫"), st("warn", "授權快過期"), "沒有專案在用", btn("重新授權", "sm")],
    ]
    main = side + tb([("帳號", ""), ("狀態", ""), ("誰在用", "hm"), ("", "act")], rows) + \
        '<div class="adv">%s進階：出站代理與自訂憑證</div>' % ic("right")
    return settings(1, "連線", "HazelminX 連到外面的帳號。", main, btn("連結 GitHub", "pri", icon="plus"))


def platform():
    main = pills(chip("一般", True), chip("管理入口"), chip("更新"), chip("備份與復原"), chip("關於")) + \
        panel("一般", '<div class="form">%s<div class="frow">%s%s</div></div>' % (
            field("名稱", "榛果的 HazelminX", "顯示在登入頁和通知信"),
            select("語言", "繁體中文"), select("時區", "Asia/Taipei"))) + \
        '<div class="adv">%s進階：資料保留多久、診斷包、回傳使用資訊、移除 HazelminX</div>' % ic("right") + \
        foot(btn("儲存", "pri"))
    return settings(2, "平台", "HazelminX 伺服器本身的設定。", main)


def developer():
    rows = [
        [nm("部署機器人", M("hzx_…7d1a")), "可以部署 · 只有 shop", "今天", "不會過期", more("換一把、撤銷")],
        [nm("監控面板", M("hzx_…02ce")), "只能看", "昨天", "還有 21 天", more("換一把、撤銷")],
        [nm("舊腳本", M("hzx_…b9f4")), "管理主機", st("warn", "5 個月前"), "不會過期", btn("撤銷", "sm", href=link("E-Confirm"))],
    ]
    main = pills(chip("API Token", True, 3), chip("Webhook", count=1), chip("AI 工具連線", count=0)) + \
        tb([("名稱", ""), ("能做什麼", ""), ("上次使用", "hm"), ("到期", "hl"), ("", "act")], rows)
    return settings(3, "開發者", "給程式和 AI 工具用的入口。", main, btn("新增 Token", "pri", icon="plus") + more("匯出設定"))


def migrate():
    items = lst(
        li(ic("up"), "從 1Panel 匯入", "把網站、資料庫、排程搬進來", "", btn("開始", "sm pri")),
        li(ic("globe"), "搬 OpenResty 網站", "讀現有的設定檔，轉成這裡的網站", "", btn("開始", "sm")),
        li(ic("box"), "接管現有的容器", "已在主機上跑的容器，交給 HazelminX 管", "", btn("開始", "sm", href=link("E-Containers"))))
    main = panel("", items, pad=False) + '<p class="mute">每一項都會先掃描、讓你挑要搬的、預覽結果，確認後才動手。</p>'
    return settings(4, "搬家", "從別的工具搬進來。", main)


def account():
    side = rail(["個人資料", "密碼", "二次驗證", "登入中的裝置", "外觀"], 2, "帳號分類")
    main = panel("二次驗證", lst(
        li(st("ok", ""), "驗證器 App", "2025 年 3 月設定", "", more("重新設定、移除")),
        li(st("ok", ""), "Passkey · Tim 的筆電", "上次使用今天 09:15", "", more("改名、移除")),
        li(st("off", ""), "復原碼", "還剩 8 組沒用過", "", btn("重新產生", "sm"))), btn("新增 Passkey", "sm pri", icon="plus"), pad=False)
    body = head("我的帳號", desc="tim@hazelnut.tw · 擁有者") + split(side, main)
    return shell("", body)


# (名稱, 標題, 函式, 列)；需要主機標題列的兩頁由 build_redesign.py 補上。
MORE = [
    ("E-Login", "登入", login, "登入與狀態"),
    ("E-Setup", "首次設定", setup, "登入與狀態"),
    ("E-StateEmpty", "狀態 · 還沒安裝", state_empty, "登入與狀態"),
    ("E-StateError", "狀態 · 讀取失敗", state_error, "登入與狀態"),
    ("E-Templates", "範本目錄", templates, "專案補充"),
    ("E-Service", "服務詳細", service, "專案補充"),
    ("E-Sites", "網站清單", sites, "網站"),
    ("E-SiteNew", "新增網站", site_new, "網站"),
    ("E-Site", "網站詳細", site, "網站"),
    ("E-Certs", "網站 · 憑證", certs, "網站"),
    ("E-Runtimes", "網站 · 執行環境", runtimes, "網站"),
    ("E-Traffic", "網站 · 流量", traffic, "網站"),
    ("E-Databases", "資料庫清單", databases, "資料庫"),
    ("E-Database", "資料庫 · 概況", database, "資料庫"),
    ("E-DbData", "資料庫 · 資料", db_data, "資料庫"),
    ("E-DbQuery", "資料庫 · 查詢", db_query, "資料庫"),
    ("E-HostTerminal", "主機 · 終端機", host_terminal, "主機補充"),
    ("E-HostSettings", "主機 · 設定", host_settings, "主機補充"),
    ("E-Container", "容器詳細", container, "主機補充"),
    ("E-Cron", "排程", cron, "主機補充"),
    ("E-MonLogs", "監控 · 日誌", mon_logs, "監控補充"),
    ("E-MonRules", "監控 · 規則", mon_rules, "監控補充"),
    ("E-MonNotify", "監控 · 通知", mon_notify, "監控補充"),
    ("E-Exposed", "安全 · 對外開放", exposed, "安全"),
    ("E-Waf", "安全 · 網站防護", waf, "安全"),
    ("E-LoginGuard", "安全 · 登入防護", login_guard, "安全"),
    ("E-SshKeys", "安全 · SSH 金鑰", ssh_keys, "安全"),
    ("E-Jobs", "活動 · 工作", jobs, "活動"),
    ("E-Audit", "活動 · 紀錄", audit, "活動"),
    ("E-Approvals", "活動 · 待批准", approvals, "活動"),
    ("E-Extensions", "擴充功能", extensions, "擴充功能"),
    ("E-K8s", "Kubernetes", k8s, "擴充功能"),
    ("E-AI", "AI 模型", ai, "擴充功能"),
    ("E-ApiProxy", "API 代理", api_proxy, "擴充功能"),
    ("E-Buckets", "物件儲存", buckets, "擴充功能"),
    ("E-HostServices", "主機服務", host_services, "擴充功能"),
    ("E-Members", "設定 · 成員", members, "設定"),
    ("E-Connections", "設定 · 連線", connections, "設定"),
    ("E-Platform", "設定 · 平台", platform, "設定"),
    ("E-Developer", "設定 · 開發者", developer, "設定"),
    ("E-Migrate", "設定 · 搬家", migrate, "設定"),
    ("E-Account", "我的帳號", account, "設定"),
]
