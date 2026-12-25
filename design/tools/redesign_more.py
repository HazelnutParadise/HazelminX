"""方向 E 第二批畫面：網站、資料庫、安全、活動、擴充功能、設定、登入，以及專案和主機剩下的分頁。

由 build_redesign.py 匯入。頁面依 design/redesign/ia.md。畫面上的名稱、數字都是示例資料。
"""
from redesign_ui import (a, adv, bare, btn, chart, chip, choices, field, fix, fixes, head, ic, kv, li, link, meter, mini, modal, more, nm, no,
                         note, onoff, panel, pick, savebar, select, shell, st, stats, stepbar, switch, table, tabs, tag, term, toast)

DASH = '<span class="mute">—</span>'


def M(s):
    return '<span class="mono">%s</span>' % s


def N(s):
    return '<span class="num">%s</span>' % s


def pills(*chips):
    return '<div class="pills">%s</div>' % "".join(chips)


def tb(cols, rows, **k):
    return panel("", table(cols, rows, **k), pad=False)


def lst(*items):
    return '<div class="list">%s</div>' % "".join(items)


def foot(*btns, hint=""):
    return '<div class="foot"><span class="l">%s</span>%s</div>' % (hint, "".join(btns))


def bar(left, *right):
    return '<div class="bar">%s<span class="sp"></span>%s</div>' % (left, "".join(right))


def searchbox(text):
    return '<label class="search">%s<span>%s</span></label>' % (ic("search"), text)


def add(text):
    return "<div>%s</div>" % btn(text, icon="plus")


HOST_PICK = pick("全部主機", ["hazel-tw-01", "hazel-us-03"])


# ================================================================ 登入、首次設定、狀態畫面

BRAND = '<div class="brand"><i aria-hidden="true"></i>HazelminX</div>'


def login():
    body = BRAND + head("登入", desc="hx.hazelnut.tw") + \
        '<div class="form">%s%s%s%s</div>' % (
            btn("用 Passkey 登入", "pri", "用指紋、臉或這台電腦的密碼", href=link("E-Home")),
            field("帳號", "tim@hazelnut.tw"),
            field("密碼", '<span class="mono mute">••••••••••</span>'),
            btn("登入", href=link("E-Home"))) + \
        adv("公司帳號、復原碼、忘記密碼", lst(
            li(ic("shield"), "用公司帳號登入", "", "", btn("前往", "sm")),
            li(ic("file"), "用復原碼登入", "手機不在身邊時用", "", btn("輸入", "sm")),
            li(ic("help"), "忘記密碼", "請另一位管理員幫你重設，或在伺服器上執行救援指令", "", btn("看步驟", "sm"))), "其他方式")
    return bare(body)


def setup():
    body = BRAND + head("先建立你的帳號", desc="大約 2 分鐘。之後可以再加其他人。") + stepbar(["管理員", "二次驗證", "第一台主機"], 0) + \
        '<div class="form">%s%s%s%s</div>' % (
            field("名字", "Tim"), field("Email", "tim@hazelnut.tw", "用來登入和收通知"),
            field("密碼", '<span class="mono mute">••••••••••••</span>', "至少 12 個字，現在這組夠長"),
            adv("對外網址與 HTTPS", field("網址", "hx.hazelnut.tw", "不填就先用 IP 連，之後再改", mono=True))) + \
        btn("下一步", "pri")
    return bare(body)


def state_empty():
    body = head("網站", desc="網址、HTTPS 和流量轉送。") + \
        '<div class="empty">%s<h2>還沒有網站入口</h2><p>網站入口把網址接到你的服務，也會自動處理 HTTPS。裝在哪一台，網址就指到那一台。</p><div class="bar">%s%s</div></div>' % (
            ic("globe"), btn("裝在 hazel-tw-01", "pri", "80 和 443 都空著，大約 1 分鐘", href=link("E-JobGateway")), pick("換一台", ["hazel-us-03"], cls="btn")) + \
        adv("會多一個容器、開哪些 Port", kv([("會安裝", "1 個容器，大約 60 MB"), ("會用到", "80 和 443"), ("不要了", "隨時可以移除，不影響專案")]), "會動到什麼")
    return shell("sites", body)


def state_error():
    body = head("專案", desc="你放到主機上的應用。") + \
        '<div class="empty">%s<h2>暫時讀不到專案清單</h2><p>HazelminX 伺服器沒有回應。你的專案不受影響，還在主機上跑。</p><div class="bar">%s<span class="mute">每 5 秒會自動再試，已經試了 3 次</span></div></div>' % (
            ic("warn"), btn("現在再試", "pri")) + \
        adv("給回報問題的人看", '<div class="log"><div class="e">GET /api/v1/projects 503 Service Unavailable</div><div class="d">request-id 01JDX3K8</div></div><div>%s</div>' % btn("複製", "sm", icon="copy"), "原始錯誤訊息")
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
    body = head("挑一個範本", [("專案", link("E-Projects")), ("新增", link("E-ProjectNew1")), ("範本", "")], desc="48 個都裝得下，你的主機還剩 4.7 GB 記憶體。") + \
        bar(pills(chip("全部", True, 48), chip("網站"), chip("資料庫"), chip("開發"), chip("監測"), chip("檔案")), searchbox("搜尋範本")) + \
        '<div class="cards">%s</div>' % cards
    return shell("projects", body)


def service():
    rm = ["重啟", "看日誌", "開終端機", "停止"]
    reps = table([("副本", ""), ("狀態", ""), ("CPU", "hm"), ("記憶體", "hm"), ("已執行", "hl"), ("", "act")], [
        [nm("shop-web-1", board="E-Container"), st("ok", "運作中"), mini(41), mini(55), "18 小時", more(rm)],
        [nm("shop-web-2", board="E-Container"), st("ok", "運作中"), mini(36), mini(51), "18 小時", more(rm)],
        [nm("shop-web-3", board="E-Container"), st("ok", "運作中"), mini(38), mini(50), "18 小時", more(rm)],
    ])
    body = head("web", [("專案", link("E-Projects")), ("shop", link("E-Project")), ("web", "")], badge=st("ok", "運作中"),
                actions=btn("重啟", tip="一次重啟一個副本，網站不中斷", href=link("E-ConfirmService")) + more(["調整副本數", "停止"])) + \
        tabs([("概況", link("E-Service")), ("日誌", link("E-ProjectLogs")), ("終端機", link("E-HostTerminal")), ("檔案", link("E-HostFiles")), ("設定", link("E-ProjectSettings"))], 0) + \
        '<div class="grid2"><div class="stack">%s%s</div><div class="stack">%s%s</div></div>' % (
            panel("副本", reps, btn("加一個", "sm", "主機還放得下 4 個", icon="plus"), pad=False),
            adv("映像、變數、資源上限，唯讀", '<div class="code">image: hazelnut/shop:a41c9e2\nports: ["3000"]\nenv_file: .env\ndeploy:\n  replicas: 3\n  resources: { limits: { cpus: "2", memory: 1g } }</div>', "完整設定"),
            panel("基本資料", kv([("映像", M("hazelnut/shop:a41c9e2")), ("Port", "3000，只給專案內部"),
                              ("資料位置", "沒有，資料都在 db"), ("網址", a("shop.hazelnut.tw", "E-Site")), ("主機", a("hazel-tw-01", "E-Host"))])),
            panel("健康檢查", kv([("最近", st("ok", "通過")), ("看哪裡", M("GET /health")), ("多久一次", "每 10 秒")])))
    return shell("projects", body)


# ================================================================ 網站

SITE_TABS = [("網站", link("E-Sites")), ("憑證", link("E-Certs")), ("執行環境", link("E-Runtimes")), ("流量", link("E-Traffic"))]
CERT_FIX = fix("warn", "report.hazelnut.tw 的憑證 9 天後到期", "續期失敗 2 次", "到期後，訪客打開網站會看到「不安全」的警告。", "網址的 DNS 指到舊主機，改成 203.0.113.30 就會自動換新。",
               btn("看怎麼改", "pri", href=link("E-Certs")) + btn("改好了，再試"))


def sites():
    k = ["打開網站", "修改", "停用", "移除"]
    rows = [
        [nm(M("shop.hazelnut.tw"), board="E-Site"), a("shop › web", "E-Service"), st("ok", "還有 62 天"), st("ok", "擋下"), N("124,300"), more(k)],
        [nm(M("wiki.hazelnut.tw"), board="E-Site"), a("wiki › app", "E-Project"), st("ok", "還有 41 天"), st("off", "只記錄"), N("8,120"), more(k)],
        [nm(M("report.hazelnut.tw"), board="E-Site"), a("report › web", "E-Project"), st("warn", "還有 9 天"), st("ok", "擋下"), N("2,460"), more(k)],
        [nm(M("blog.hazelnut.tw"), board="E-Site"), a("blog › ghost", "E-Project"), st("off", "主機沒回應"), st("off", "關閉"), DASH, more(k)],
        [nm(M("docs.hazelnut.tw"), board="E-Site"), "靜態檔案", st("ok", "還有 77 天"), st("off", "關閉"), N("940"), more(k)],
    ]
    body = head("網站", desc="5 個網址，4 個正常。", actions=btn("新增網站", "pri", href=link("E-SiteNew"), icon="plus")) + tabs(SITE_TABS, 0) + fixes(CERT_FIX) + \
        bar(pills(chip("全部", True, 5), chip("快到期", count=1)), HOST_PICK) + \
        tb([("網址", ""), ("指到哪", ""), ("HTTPS", "hm"), (term("防護", "擋下來探漏洞、亂試密碼的請求"), "hl"), ("今天請求", "hl r"), ("", "act")], rows)
    return shell("sites", body)


def site_new():
    checks = lst(
        li(st("ok", ""), "網址已指到 hazel-us-03", "report.hazelnut.tw 指到 203.0.113.30"),
        li(st("ok", ""), "80 和 443 可以從外面連到"))
    body = head("新增網站", [("網站", link("E-Sites")), ("新增", "")], desc="打完網址就會自動檢查，不用按按鈕。") + stepbar(["類型", "網址", "檢查"], 1, ["專案的服務"]) + \
        panel("別人怎麼連進來", '<div class="form">%s%s%s</div>' % (
            field("網址", "report.hazelnut.tw", mono=True), lst_in(checks),
            select("指到哪", "report › web", "Port 8080，自動找到的"))) + \
        panel("HTTPS", choices([("自動申請*", "免費憑證，到期前自動換新"), ("用自己的", "上傳，或從已有的憑證挑"), ("不用", "資料不加密，不建議")]) +
              adv("只給內網用、用 DNS 驗證", onoff([("只給內網用", "外面的人打不開", False), ("用 DNS 驗證", "80 連不進來，或要申請 *.hazelnut.tw 時用", False)]))) + \
        foot(btn("上一步"), btn("下一步", "pri", href=link("E-Site")))
    return shell("sites", body, narrow=True)


def lst_in(x):
    return x.replace('<div class="list">', '<div class="list" style="margin:-8px -14px 0">', 1)


def site_head(on, actions=""):
    return head("shop.hazelnut.tw", [("網站", link("E-Sites")), ("shop.hazelnut.tw", "")], badge=st("ok", "正常"),
                actions=(actions or btn("打開網站", icon="globe")) + more(["複製網址", "停用", "移除"])) + tabs(SITE_DETAIL_TABS, on)


SITE_DETAIL_TABS = [("概況", link("E-Site")), ("轉送規則", link("E-SiteRoutes")), ("HTTPS", link("E-SiteHttps")),
                    ("防護", link("E-Waf")), ("流量", link("E-Traffic")), ("日誌", link("E-MonLogs")), ("設定", link("E-SiteSettings"))]


def site():
    errs = lst(
        li(st("dng", ""), "POST /checkout", "500，14 次", "14:41", btn("看日誌", "sm", href=link("E-ProjectLogs"))),
        li(st("warn", ""), "GET /products/999", "404，38 次", "13:50"),
        li(st("ok", ""), "GET /wp-login.php", "已擋下 212 次", "14:20"))
    flow = '<div class="map"><div><b>訪客</b><span>今天 124,300 次請求</span></div><div><b>網站入口</b><span>HTTPS 有效，防護開著</span></div><div><b>shop › web</b><span>3 個副本都健康</span></div></div>'
    q = switch([("今天", chart([4, 3, 2, 3, 6, 9, 12, 11, 13, 12, 10, 8], 16, " 千", ["00:00", "04:00", "08:00", "12:00", "現在"])),
                ("7 天", chart([98, 104, 110, 101, 115, 119, 124], 160, " 千", ["11/23", "11/25", "11/27", "今天"])),
                ("30 天", chart([80, 84, 82, 90, 95, 93, 99, 104, 110, 124], 160, " 千", ["10/30", "11/09", "11/19", "今天"]))], label="時間範圍")
    body = site_head(0) + flow + \
        stats([("今天請求", "124,300", "比昨天多 8%", link("E-Traffic")), ("錯誤", "0.3<small>%</small>", "366 次", link("E-MonLogs")),
               ("回應時間", "84<small> 毫秒</small>", "一半的請求比這快", link("E-Traffic")), ("HTTPS", "62<small> 天後到期</small>", "會自動換新", link("E-SiteHttps"))]) + \
        '<div class="grid2">%s%s</div>' % (
            panel("請求量", q), panel("最近的錯誤", errs, pad=False))
    return shell("sites", body)


def certs():
    k = ["立刻換新", "下載"]
    rows = [
        [nm(M("report.hazelnut.tw")), "自動申請", st("warn", "還有 9 天"), st("dng", "續期失敗"), btn("再試", "sm") + more(k)],
        [nm(M("wiki.hazelnut.tw")), "自動申請", st("ok", "還有 41 天"), st("ok", "會自動換"), more(k)],
        [nm(M("shop.hazelnut.tw")), "自動申請", st("ok", "還有 62 天"), st("ok", "會自動換"), more(k)],
        [nm(M("*.hazelnut.lan"), "內網用"), "自己上傳", st("ok", "還有 301 天"), st("off", "要手動換"), more("換一張、下載、移除")],
    ]
    body = head("網站", desc="4 張憑證，1 張需要你動手。", actions=btn("新增憑證", "pri", icon="plus")) + tabs(SITE_TABS, 1) + fixes(
        fix("warn", "report.hazelnut.tw 換新失敗", "昨天 02:10", "還有 9 天到期。到期後，訪客會看到「不安全」的警告。",
            "到你的網域商，把 A 紀錄從 198.51.100.8 改成 " + M("203.0.113.30") + "。", btn("複製新的 IP", "pri", icon="copy") + btn("改好了，再試"))) + \
        tb([("網址", ""), ("來源", "hm"), ("到期", ""), ("續期", "hm"), ("", "act")], rows) + \
        '<p class="mute">憑證服務和 DNS 的帳號在 %s 改。</p>' % a("設定 › 連線", "E-Connections")
    return shell("sites", body)


def runtimes():
    k = "重啟、擴充套件、相依套件、重新建置、移除"
    rows = [
        [nm("PHP 8.3", M("8.3.12")), "docs.hazelnut.tw", st("ok", "執行中"), more(k)],
        [nm("PHP 7.4", M("7.4.33")), "沒有網站在用", st("warn", "已停止維護"), btn("移除", "sm", "沒有網站會受影響", href=link("E-ConfirmRuntime")) + more("重啟、擴充套件")],
        [nm("Node.js 22", M("22.11.0")), "status.hazelnut.tw", st("ok", "執行中"), more(k)],
    ]
    body = head("網站", desc="不用容器、直接在主機上跑的語言環境。", actions=btn("新增環境", "pri", icon="plus")) + tabs(SITE_TABS, 2) + \
        tb([("環境", ""), ("用在", "hm"), ("狀態", ""), ("", "act")], rows)
    return shell("sites", body)


def rank(rows):
    return table([("", ""), ("請求", "r"), ("占比", "hm")], [[n, N(v), mini(p)] for n, v, p in rows])


def traffic():
    rows = [
        [nm(M("shop.hazelnut.tw"), board="E-Site"), N("124,300"), N("0.3%"), N("3.8 GB")],
        [nm(M("wiki.hazelnut.tw"), board="E-Site"), N("8,120"), N("0.1%"), N("410 MB")],
        [nm(M("report.hazelnut.tw"), board="E-Site"), N("2,460"), st("warn", "2.1%"), N("96 MB")],
        [nm(M("docs.hazelnut.tw"), board="E-Site"), N("940"), N("0%"), N("22 MB")],
    ]
    q = switch([("今天", chart([5, 4, 3, 3, 7, 10, 13, 12, 14, 13, 11, 9], 16, " 千", ["00:00", "04:00", "08:00", "12:00", "現在"])),
                ("7 天", chart([106, 113, 119, 110, 124, 129, 136], 160, " 千", ["11/23", "11/25", "11/27", "今天"])),
                ("30 天", chart([88, 91, 90, 98, 103, 101, 108, 113, 120, 136], 160, " 千", ["10/30", "11/09", "11/19", "今天"]))], label="時間範圍")
    who = switch([("熱門路徑", rank([(M("/products"), "41,200", 30), (M("/"), "28,900", 21), (M("/cart"), "12,050", 9)])),
                  ("國家", rank([("台灣", "118,400", 87), ("日本", "9,800", 7), ("美國", "4,100", 3)])),
                  ("裝置", rank([("手機", "88,300", 65), ("電腦", "42,700", 31), ("其他", "4,820", 4)]))], label="分類")
    body = head("網站", desc="今天 135,820 次請求，錯誤 0.3%，比昨天多 7%。", actions=pick("全部網站", ["shop.hazelnut.tw", "wiki.hazelnut.tw", "report.hazelnut.tw"], cls="btn")) + tabs(SITE_TABS, 3) + \
        note("", "blog 的主機沒有回應，今天 14:29 之後的流量沒算進來。") + panel("請求量", q) + \
        '<div class="grid2 eq">%s%s</div>' % (
            panel("各網站", table([("網站", ""), ("請求", "r"), ("錯誤", "hm"), ("流量", "hm r")], rows), pad=False), panel("從哪來、看什麼", who)) + \
        '<p class="mute">有用 Cloudflare？%s，被它擋掉的流量也看得到。</p>' % a("連結帳號", "E-Connections")
    return shell("sites", body)


# ================================================================ 資料庫

DB_TABS = [("概況", link("E-Database")), ("資料", link("E-DbData")), ("查詢", link("E-DbQuery")), ("帳號", link("E-DbUsers")), ("備份", link("E-DbBackup")), ("設定", link("E-DbSettings"))]


def db_head(on, actions=""):
    return head("shop-db", [("資料庫", link("E-Databases")), ("shop-db", "")], badge=st("ok", "運作中"),
                actions=actions + more(["重啟", "升級版本", "立刻備份"])) + tabs(DB_TABS, on)


def databases():
    k = ["重啟", "立刻備份", "移除"]
    rows = [
        [nm("shop-db", "shop 專案", "E-Database"), "PostgreSQL 16", "hazel-tw-01", N("18.4 GB"), N("24"), more(k)],
        [nm("report-db", "report 專案", "E-Database"), "PostgreSQL 16", "hazel-us-03", N("690 GB"), N("6"), more(k)],
        [nm("wiki-db", "wiki 專案", "E-Database"), "MariaDB 11", "hazel-tw-01", N("2.1 GB"), N("3"), more(k)],
        [nm("cache", "shop 專案", "E-Database"), "Redis 7", "hazel-tw-01", N("412 MB"), N("11"), more(["重啟", "清空", "移除"])],
        [nm("analytics", "遠端連線", "E-Database"), "PostgreSQL 15", '<span class="mute">不在主機上</span>', DASH, N("1"), more(["修改連線", "移除"])],
    ]
    body = head("資料庫", desc="5 個都在運作。2 個對外開放，建議關掉。", actions=pick("新增資料庫", ["裝一個新的", "連接已經在跑的", "連遠端的"], cls="btn pri")) + fixes(
        fix("warn", "shop-db 和 cache 任何人都能試著連", "3 天前", "密碼被猜中的話，訂單和會員資料都會外洩。", "只留給 shop 專案內部用，網站不受影響。",
            btn("兩個都封鎖", "pri", href=link("E-ConfirmPorts")) + btn("看細節", href=link("E-Exposed")))) + \
        pills(chip("全部", True, 5), chip("PostgreSQL", count=3), chip("MariaDB", count=1), chip("Redis", count=1)) + \
        tb([("名稱", ""), ("種類", ""), ("主機", "hm"), ("大小", "hm r"), ("連線", "hl r"), ("", "act")], rows)
    return shell("db", body)


def database():
    slow = table([("查詢", ""), ("花費", "r"), ("次數", "hm r"), ("", "act")], [
        [nm(M("SELECT * FROM orders WHERE …"), "少了 created_at 的索引"), N("812 毫秒"), N("41"), btn("加索引", "sm", "會先顯示要執行的指令", href=link("E-DbQuery"))],
        [nm(M("UPDATE carts SET … WHERE …")), N("340 毫秒"), N("12"), btn("看查詢", "sm", href=link("E-DbQuery"))]])
    conns = table([("誰", ""), ("從哪", "hm"), ("在做什麼", ""), ("", "act")], [
        [M("shop_app"), "shop › web", "閒置", more(["中斷連線"])], [M("shop_app"), "shop › worker", M("SELECT …"), more(["中斷連線"])], [M("postgres"), M("198.51.100.77"), "閒置", more(["中斷連線"])]])
    body = db_head(0, btn("複製連線字串", icon="copy", tip="貼到程式裡就能用")) + '<div class="grid2"><div class="stack">%s</div><div class="stack">%s%s%s</div></div>' % (
        panel("正在發生的事", switch([("最慢的查詢", slow), ("連線 24", conns)], label="查詢與連線")),
        panel("連線資訊", kv([("主機", M("shop-db")), ("Port", M("5432")), ("資料庫", M("shop")), ("帳號", M("shop_app")),
                          ("密碼", '<span class="mono mute">••••••••</span> ' + btn("顯示", "sm"))])),
        panel("容量", meter("資料", 10, "18.4 / 192 GB") + meter("連線數", 24, "24 / 100")),
        panel("保護", lst(
            li(st("ok", ""), "上次備份今天 03:00", "每天一次", "", btn("看備份", "sm", href=link("E-DbBackup"))),
            li(st("warn", ""), "Port 5432 對外開放", "建議只給專案內部用", "", btn("封鎖", "sm", href=link("E-Confirm")))), pad=False))
    return shell("db", body)


def db_data():
    k = ["修改", "複製成新的一列", "刪除"]
    rows = [
        [M("20419"), M("u_8841"), N("1,280"), st("ok", "已付款"), "今天 14:21", more(k)],
        [M("20418"), M("u_1203"), N("460"), st("ok", "已付款"), "今天 14:11", more(k)],
        [M("20417"), M("u_5530"), N("2,940"), st("warn", "待付款"), "今天 13:58", more(k)],
        [M("20416"), M("u_0072"), N("780"), st("off", "已取消"), "今天 13:40", more(k)],
        [M("20415"), M("u_8841"), N("3,150"), st("ok", "已付款"), "今天 13:22", more(k)],
    ]
    main = bar(pills(pick("加篩選", ["status", "amount", "created_at"]), chip("最新的在前", True)), '<span class="mute num">第 1–50 筆，共 20,419 筆</span>', btn("上一頁", "sm off"), btn("下一頁", "sm")) + \
        tb([(M("id"), ""), (M("user_id"), "hm"), (M("amount"), "r"), (M("status"), ""), (M("created_at"), "hm"), ("", "act")], rows) + \
        '<p class="mute">點格子就能改，改完會先列出來讓你確認。別人同時改到同一列時會提醒你。</p>'

    def small(cols, data, total):
        return bar(pills(pick("加篩選", cols)), '<span class="mute num">%s</span>' % total) + \
            tb([(M(c), "" if i < 2 else "hm") for i, c in enumerate(cols)] + [("", "act")], [[M(v) for v in r] + [more(k)] for r in data])
    tables = [
        ("carts", small(["id", "user_id", "updated_at"], [["8812", "u_8841", "今天 14:20"], ["8811", "u_3307", "今天 14:02"]], "共 312 筆")),
        ("coupons", '<div class="empty"><p>還沒有這張表。部署 7be2f10 需要它，先跑一次資料庫更新就會建立。</p>%s</div>' % btn("看部署", href=link("E-ProjectDeploys"))),
        ("orders", main),
        ("order_items", small(["id", "order_id", "product_id"], [["51207", "20419", "p_118"], ["51206", "20418", "p_042"]], "共 51,207 筆")),
        ("products", small(["id", "name", "price"], [["p_118", "榛果可可醬", "320"], ["p_042", "烘焙榛果 500g", "460"]], "共 86 筆")),
        ("users", small(["id", "name", "created_at"], [["u_8841", "林怡君", "3 天前"], ["u_5530", "陳柏宇", "上週二"]], "共 9,214 筆"))]
    tree = switch([(t, '<div class="stack" style="gap:16px">%s</div>' % h) for t, h in tables], "nav", 2, "資料表")
    body = db_head(1, pick("工具", ["改結構", "索引", "匯入", "匯出"], cls="btn") + btn("新增一列", "pri", icon="plus")) + tree
    return shell("db", body)


def db_query():
    sql = '<span class="kw">SELECT</span> status, <span class="kw">count</span>(*) <span class="kw">AS</span> n\n<span class="kw">FROM</span> orders\n<span class="kw">WHERE</span> created_at &gt; now() - interval \'1 day\'\n<span class="kw">GROUP BY</span> status;'
    rows = [[M("已付款"), N("198")], [M("待付款"), N("11")], [M("已取消"), N("5")]]
    body = db_head(2, btn("執行", "pri", "⌘↵")) + \
        '<div class="stack" style="gap:12px"><div class="code" role="textbox" aria-label="查詢">%s</div>%s</div>' % (
            sql, bar(st("ok", "只有讀取，不會改到資料"), pick("歷史查詢", ["今天 13:20 orders", "昨天 users", "存起來的查詢"]), btn("存起來", "sm"))) + \
        panel("結果", table([(M("status"), ""), (M("n"), "r")], rows), '<span class="mute num">3 筆，18 毫秒</span>' + btn("匯出 CSV", "sm"), pad=False)
    return shell("db", body)


# ================================================================ 主機：終端機、設定、容器詳細、排程

def host_terminal(host_head):
    term_ = ('<div class="log term"><div><span class="p">tim@hazel-tw-01</span>:~$ df -h /</div>'
             '<div class="d">Filesystem      Size  Used Avail Use% Mounted on</div><div>/dev/nvme0n1p2  192G   92G  100G  48% /</div>'
             '<div><span class="p">tim@hazel-tw-01</span>:~$ docker ps -q | wc -l</div>'
             '<div>4</div>'
             '<div><span class="p">tim@hazel-tw-01</span>:~$ ▌</div></div>')
    body = host_head(3, pick("常用指令", ["看磁碟用量", "看最近的錯誤", "列出容器", "存一個新的"], cls="btn") + btn("新分頁", icon="plus")) + \
        '<div class="stack" style="gap:12px">%s%s</div>' % (
            bar(pills(chip("1", True), chip("2")), '<span class="mute">以 tim 登入，這段連線會留下紀錄</span>', btn("下載紀錄", "sm"), btn("放大", "sm")), term_)
    return shell("hosts", body)


def host_settings(host_head):
    gen = panel("一般", '<div class="form">%s<div class="frow">%s%s%s</div></div>' % (
        field("名稱", "hazel-tw-01"), field("標籤", tag("台灣") + tag("正式") + '<span class="mute">加一個</span>'), select("群組", "正式環境"),
        select("用途", "正式", "只影響標示，還有動手前的提醒會寫得更清楚")))
    mt = panel("維護", onoff([("維護中", "暫停告警和自動部署，上面的專案照常跑", False)]) + '<div class="frow">%s%s</div>' % (select("維護時段", "每天 03:00 到 05:00"), select("要重開機時", "等到維護時段")))
    eng = panel("容器引擎", choices([("Docker 27.3*", "目前使用中"), ("Podman", "不需要 root，換過去要重建容器")]) +
                adv("資料位置、日誌大小、映像加速", '<div class="frow">%s%s</div>' % (field("資料位置", "/var/lib/docker", mono=True), field("每個容器的日誌", "最多 50 MB"))))
    log = panel("HazelminX 在這台改過什麼", lst(
        li(st("ok", ""), "新增防火牆規則：允許 443", "Tim", "11/28 10:05", btn("看差異", "sm")),
        li(st("ok", ""), "安裝 Docker 27.3", "新增主機時", "10/19", btn("看差異", "sm"))), pad=False)
    rm = panel("移除主機", choices([
        ("只是不再管理*", "專案和資料都留著繼續跑"), ("連安裝的東西一起移除", "移除 HazelminX 裝的套件，專案會停掉"), ("完全還原", "把 HazelminX 改過的設定也換回來")]) +
        "<div>%s</div>" % btn("移除 hazel-tw-01", "dng", href=link("E-ConfirmHostRemove")))
    conn = panel("連線", lst(li(st("ok", ""), "憑證有效", "自動換新，還有 71 天", "", btn("換一張", "sm")), li(ic("server"), "重新註冊", "主機重灌後用", "", btn("重新註冊", "sm")),
        li(ic("shield"), "停用憑證", "懷疑憑證外流時用，這台會立刻連不回來", "", btn("停用憑證", "sm", href=link("E-ConfirmHostRevoke")))), pad=False)
    body = host_head(7) + switch([("一般", gen), ("維護", mt), ("容器引擎", eng), ("連線", conn), ("變更紀錄", log), ("移除主機", rm)], "nav", 0, "設定分類")
    return shell("hosts", body)


def container():
    body = head("shop-web-1", [("容器", link("E-Containers")), ("shop-web-1", "")], badge=st("ok", "運作中"),
                actions=btn("重啟", href=link("E-ConfirmContainer")) + more("暫停、停止、移除")) + \
        tabs([("概況", link("E-Container")), ("日誌", link("E-ProjectLogs")), ("終端機", link("E-HostTerminal")), ("檔案", link("E-HostFiles")), ("設定", link("E-ProjectSettings"))], 0) + \
        note("", "這個容器由 shop 專案管理。設定請到專案改，直接改這裡下次部署會被蓋掉。", btn("打開 shop", "sm", href=link("E-Project"))) + \
        '<div class="grid2"><div class="stack">%s%s</div><div class="stack">%s</div></div>' % (
            panel("用量", meter("CPU", 41, "41%，上限 2 核") + meter("記憶體", 55, "560 MB / 1 GB") + meter("網路", 12, "↓ 0.8 ↑ 0.3 MB/s")),
            panel("最近 1 小時的 CPU", chart([20, 24, 31, 28, 35, 44, 40, 38, 42, 45, 39, 41], 100, "%", ["13:41", "13:56", "14:11", "14:26", "14:41"])),
            panel("基本資料", kv([("主機", a("hazel-tw-01", "E-Host")), ("映像", M("hazelnut/shop:a41c9e2")), ("Port", "3000，只給專案內部"),
                              ("資料位置", "沒有"), ("已執行", "18 小時"), ("重啟次數", N("0"))])))
    return shell("containers", body)


def cron():
    k = ["立刻執行", "看紀錄", "修改", "停用", "刪除"]
    k = [("看紀錄", "E-CronRun") if x == "看紀錄" else x for x in k]
    rows = [
        [nm("同步報表", "腳本，sync-report.sh", "E-CronRun"), "hazel-us-03", "每週一 06:00", st("dng", "失敗"), "明天 06:00", btn("看原因", "sm", href=link("E-CronRun")) + more(k)],
        [nm("清掉舊的暫存檔", "腳本，clean-tmp.sh", "E-CronRun"), "hazel-tw-01", "每天 02:00", st("ok", "成功"), "明天 02:00", more(k)],
        [nm("重建搜尋索引", "在 shop › worker 裡執行", "E-CronRun"), "hazel-tw-01", "每小時", st("ok", "成功"), "15:00", more(k)],
        [nm("更新憑證", "系統原有的排程", "E-CronRun"), "hazel-us-03", "每天兩次", st("ok", "成功"), "今天 23:14", more(k)],
        [nm("寄出週報", "打一個網址", "E-CronRun"), "hazel-us-03", "每週五 17:00", st("off", "已停用"), DASH, btn("啟用", "sm") + more(["立刻執行", "修改", "刪除"])],
    ]
    t1 = bar(pills(chip("全部", True, 5), chip("失敗", count=1)), HOST_PICK) + \
        tb([("名稱", ""), ("主機", "hm"), ("多久一次", "hm"), ("上次", ""), ("下次", "hl"), ("", "act")], rows)
    t2 = tb([("腳本", ""), ("用在", ""), ("修改", "hm"), ("", "act")], [
        [nm(M("sync-report.sh")), "同步報表", "Mei，上個月", more("編輯、試跑、刪除")], [nm(M("clean-tmp.sh")), "清掉舊的暫存檔", "Tim，10/19", more("編輯、試跑、刪除")]]) + add("新增腳本")
    body = head("排程", desc="5 個排程，1 個上次失敗，明天 06:00 會再跑。", actions=btn("新增排程", "pri", icon="plus", href=link("E-CronNew"))) + switch([("排程 5", t1), ("腳本 2", t2)], "tab", 0, "排程與腳本")
    return shell("cron", body)


def cron_new():
    body = head("新增排程", [("排程", link("E-Cron")), ("新增", "")], desc="直接打「每天早上六點」，下面會跟著填好。") + stepbar(["做什麼", "什麼時候", "失敗怎麼辦"], 1, ["跑 sync-report.sh，在 hazel-us-03"]) + \
        panel("什麼時候", '<div class="form">%s%s%s</div>' % (
            field("用說的", "每週一早上六點"),
            kv([("看懂了", "每週一 06:00，台北時間"), ("接下來三次", "11/30、12/07、12/14"), ("Cron 寫法", M("0 6 * * 1"))]),
            adv("上一次還沒跑完、主機關著、重試", '<div class="frow">%s%s%s</div>' % (select("上一次還沒跑完", "這次先跳過"), select("錯過時間", "開機後補跑一次"), select("失敗時重試", "3 次，每次隔 5 分鐘"))))) + \
        foot(btn("上一步"), btn("下一步", "pri"))
    return shell("cron", body, narrow=True)


# ================================================================ 監控：日誌、規則、通知

MON_TABS = [("問題", link("E-Problems")), ("日誌", link("E-MonLogs")), ("規則", link("E-MonRules")), ("通知", link("E-MonNotify"))]


def mon_logs():
    lines = [
        ("e", "14:41:15 hazel-tw-01 shop/web     POST /checkout 500 TypeError: amount is undefined"),
        ("e", "14:03:10 hazel-tw-01 shop/web     Error: relation \"coupons\" does not exist"),
        ("e", "13:47:02 hazel-us-03 report/web   connect ECONNREFUSED report-db:5432"),
        ("e", "13:47:01 hazel-us-03 report/web   connect ECONNREFUSED report-db:5432"),
        ("e", "12:30:44 hazel-tw-01 postfix      fatal: bind 0.0.0.0 port 25: Address already in use"),
    ]
    log = '<div class="log">%s</div>' % "".join('<div class="%s">%s</div>' % l for l in lines)
    body = head("監控", desc="一次找全部主機、全部服務的日誌。") + tabs(MON_TABS, 1) + \
        '<div class="stack" style="gap:14px"><div class="inp">%serror<span class="sp"></span><span class="mute num">5 筆</span></div>%s%s%s</div>' % (
            ic("search"), bar(pills(HOST_PICK, pick("全部來源", ["shop", "report", "wiki", "系統"]), chip("只看錯誤", True)), pick("最近 3 小時", ["最近 15 分鐘", "今天", "自己選時間"])),
            log, bar('<span class="mute">hazel-jp-02 沒有回應，少了它 14:29 之後的日誌。</span>', btn("存成常用", "sm"), btn("這種錯誤通知我", "sm", href=link("E-MonRules")), btn("下載", "sm")))
    return shell("monitor", body)


def mon_rules():
    k, r_ = ["改門檻", "改通知誰", "停用", "刪除"], [
        ("主機沒有回應", "全部主機", "超過 2 分鐘", "Tim、Mei"), ("磁碟快滿了", "全部主機", "用超過 80%", "Tim"),
        ("記憶體快用完", "全部主機", "超過 90%，持續 10 分鐘", "Tim"), ("部署失敗", "全部專案", "每一次", "部署的人"),
        ("憑證快到期", "全部網站", "剩不到 14 天", "Tim"), ("備份失敗", "全部備份", "每一次", "Tim、Mei")]
    rows = [[nm(x), o, t, w, st("ok", "開"), more(k)] for x, o, t, w in r_] + [
        [nm("CPU 太忙"), "hazel-tw-01", "超過 95%，持續 15 分鐘", "Tim", st("off", "關"), btn("啟用", "sm") + more(["改門檻", "改通知誰", "刪除"])]]
    body = head("監控", desc="常用的規則已經幫你開好，過去 7 天通知了 4 次。", actions=btn("新增規則", "pri", icon="plus")) + tabs(MON_TABS, 2) + \
        tb([("看什麼", ""), ("對象", "hm"), ("什麼時候通知", ""), ("通知誰", "hl"), ("狀態", "hm"), ("", "act")], rows)
    return shell("monitor", body)


def mon_notify():
    k = ["修改", "停用", "刪除"]
    rows = [
        [nm("Email", "tim@hazelnut.tw、mei@hazelnut.tw"), "全部問題", st("ok", "14:31 送出"), btn("送測試", "sm") + more(k)],
        [nm("團隊聊天室", "Webhook"), "只有嚴重的", st("ok", "14:31 送出"), btn("送測試", "sm") + more(k)],
        [nm("值班手機", "Webhook"), "只有嚴重的", st("dng", "送不出去"), btn("送測試", "sm") + more(k)],
    ]
    body = head("監控", desc="告警會送到 3 個地方，1 個送不出去。", actions=btn("新增管道", "pri", icon="plus")) + tabs(MON_TABS, 3) + fixes(
        fix("dng", "值班手機收不到通知", "14:31", "剛才主機沒有回應，值班的人沒有收到。", "對方回 401，通常是金鑰過期。貼一把新的就好。", btn("換金鑰", "pri"))) + \
        tb([("管道", ""), ("送什麼", "hm"), ("上次", ""), ("", "act")], rows) + \
        panel("靜音時段", onoff([("晚上 23:00 到早上 07:00 只送嚴重的", "其他的早上一起送", True)]), btn("改時段", "sm"))
    return shell("monitor", body)


# ================================================================ 安全

SEC_TABS = [("對外開放", link("E-Exposed")), ("網站防護", link("E-Waf")), ("登入防護", link("E-LoginGuard")), ("SSH 金鑰", link("E-SshKeys"))]


def exposed():
    k = ["標成沒問題", "改來源"]
    rows = [
        [nm(M("6379"), "cache"), "資料庫", "hazel-tw-01", st("warn", "所有人"), btn("封鎖", "sm pri", "只留給專案內部使用", href=link("E-ConfirmCache")) + more(k)],
        [nm(M("22"), "SSH"), "遠端登入", "hazel-us-03", st("warn", "所有人"), btn("改來源", "sm", "只允許指定的 IP 連進來", href=link("E-HostNetwork")) + more(["標成沒問題"])],
        [nm(M("22"), "SSH"), "遠端登入", "hazel-tw-01", M("198.51.100.0<wbr>/24"), more(k)],
        [nm(M("80、443"), "網站入口"), "網站", "hazel-tw-01、hazel-us-03", "所有人", more(["改來源"])],
    ]
    body = head("安全", desc="還有 2 個 Port 不該對所有人開放。") + tabs(SEC_TABS, 0) + \
        pills(chip("全部", True, 4), chip("要處理", count=2), chip("資料庫", count=1), chip("已標成沒問題", count=1)) + \
        tb([(term("Port", "服務對外的門號。對所有人開放，代表任何人都能試著連。"), ""), ("用途", "hm"), ("主機", "hm"), ("對誰開放", ""), ("", "act")], rows) + \
        toast("已封鎖 5432，shop 不受影響")
    return shell("security", body)


def waf():
    def md(cur):
        return pick(cur, ["擋下", "只記錄", "關閉"])
    rows = [
        [nm(M("shop.hazelnut.tw"), board="E-Site"), st("ok", "擋下"), N("212"), md("改模式") + more(["看規則", "例外清單"])],
        [nm(M("report.hazelnut.tw"), board="E-Site"), st("ok", "擋下"), N("9"), md("改模式") + more(["看規則", "例外清單"])],
        [nm(M("wiki.hazelnut.tw"), board="E-Site"), st("off", "只記錄"), N("31"), btn("開始擋", "sm", "過去 7 天沒有誤判，可以放心開") + more(["看規則", "例外清單"])],
        [nm(M("docs.hazelnut.tw"), board="E-Site"), st("off", "關閉"), DASH, btn("開啟", "sm", "先只記錄，7 天後再問你要不要擋")],
    ]
    ex = btn("不要擋", "sm", "把這類請求加入例外")
    blocked = table([("請求", ""), ("為什麼擋", "hm"), ("來源", "hm"), ("時間", ""), ("", "act")], [
        [nm(M("GET /wp-login.php")), "掃描常見漏洞", M("192.0.2.41"), "14:20", ex],
        [nm(M("GET /.env")), "偷看設定檔", M("192.0.2.41"), "14:02", ex],
        [nm(M("POST /search")), "像是要偷改資料庫", M("198.51.100.9"), "13:51", ex]])
    body = head("安全", desc="今天擋下 221 個可疑請求。") + tabs(SEC_TABS, 1) + \
        tb([("網站", ""), ("模式", ""), ("今天擋下", "hm r"), ("", "act")], rows) + \
        panel("最近擋下的", blocked, a("全部", "E-MonLogs"), pad=False) + \
        adv("規則更新、可信的代理來源", lst(
            li(st("ok", ""), "規則是最新的", "每天 04:30 自動更新", "", btn("立刻檢查", "sm")),
            li(ic("shield"), "可信的代理", "Cloudflare 的位址會自動更新", "", btn("修改", "sm"))))
    return shell("security", body)


def login_guard():
    f = more(["永遠不擋", "改成永久封鎖"])
    rows = [
        [M("192.0.2.77"), "SSH 密碼錯 6 次", "hazel-us-03", "還有 52 分鐘", btn("解除", "sm") + f],
        [M("192.0.2.41"), "SSH 密碼錯 9 次", "hazel-us-03", "還有 3 小時", btn("解除", "sm") + f],
        [M("203.0.113.200"), "HazelminX 登入錯 5 次", "HazelminX 伺服器", "還有 8 分鐘", btn("解除", "sm") + f],
        [M("198.51.100.150"), "SSH 密碼錯 22 次", "hazel-tw-01", "永久", btn("解除", "sm") + more(["永遠不擋"])],
    ]
    t1 = tb([("來源", ""), ("原因", ""), ("哪台", "hm"), ("何時解除", "hm"), ("", "act")], rows)
    t2 = tb([("看什麼", ""), ("錯幾次就擋", ""), ("擋多久", "hm"), ("", "act")], [
        [nm("SSH", "全部主機"), "10 分鐘內 6 次", "1 小時，再犯加倍", more("修改、停用")], [nm("HazelminX 登入"), "5 分鐘內 5 次", "15 分鐘", more("修改")]]) + add("新增規則")
    t3 = tb([("來源", ""), ("說明", ""), ("", "act")], [[M("198.51.100.0/24"), "辦公室", more("修改、移除")], [M("203.0.113.0/24"), "自己的主機", more("修改、移除")]]) + add("新增來源")
    body = head("安全", desc="現在擋著 4 個一直試密碼的來源。你的 IP 198.51.100.24 在不擋清單裡。", actions=btn("封鎖來源", icon="plus")) + tabs(SEC_TABS, 2) + \
        switch([("封鎖名單 4", t1), ("規則 2", t2), ("永遠不擋 2", t3)], label="登入防護")
    return shell("security", body)


def ssh_keys():
    k = ["改能進的主機", "看指紋", "撤銷"]
    rows = [
        [nm("舊桌機", M("rsa …c310")), "Tim", "hazel-jp-02", st("warn", "8 個月前"), btn("撤銷", "sm", "撤銷後這台電腦就登入不了", href=link("E-ConfirmKey")) + more(["改能進的主機", "看指紋"])],
        [nm("Tim 的筆電", M("ed25519 …a4f2")), "Tim", "全部 3 台", "今天", more(k)],
        [nm("Mei 的筆電", M("ed25519 …09bc")), "Mei", "hazel-tw-01、hazel-us-03", "昨天", more(k)],
        [nm("部署機器人", M("ed25519 …77d1")), "沒有對應的人", "hazel-us-03", "3 天前", more(k)],
    ]
    body = head("安全", desc="4 把金鑰能登入主機，1 把很久沒用，建議撤銷。", actions=btn("新增金鑰", "pri", icon="plus")) + tabs(SEC_TABS, 3) + \
        bar(pills(chip("全部", True, 4), chip("很久沒用", count=1)), chip("選取多個"), btn("主機指紋", "sm")) + \
        tb([("金鑰", ""), ("誰的", "hm"), ("能進哪些主機", ""), ("上次使用", "hm"), ("", "act")], rows)
    return shell("security", body)


# ================================================================ 活動

ACT_TABS = [("工作", link("E-Jobs")), ("紀錄", link("E-Audit")), ("待批准", link("E-Approvals"))]


def jobs():
    k = ["看輸出", "再做一次"]
    rows = [
        [nm("部署 report", "第 3 步，共 5 步", "E-Job"), a("report", "E-Project"), st("run", "進行中"), "Tim", "1 分鐘前", btn("看進度", "sm", href=link("E-Job")) + more(["取消"])],
        [nm("部署 shop", "已留在上一版", "E-Deploy"), a("shop", "E-Project"), st("dng", "失敗"), "Tim", "38 分鐘前", btn("看原因", "sm", href=link("E-Deploy")) + more(k)],
        [nm("備份 HazelminX 設定"), "HazelminX 設定", st("ok", "完成"), "排程", "今天 04:00", more(k)],
        [nm("備份 shop"), a("shop", "E-Project"), st("ok", "完成"), "排程", "今天 03:00", more(k)],
        [nm("更新 hazel-us-03", "4 個套件"), a("hazel-us-03", "E-Host"), st("ok", "完成"), "Mei", "昨天", more(k)],
    ]
    body = head("活動", desc="1 件正在做，1 件失敗。") + tabs(ACT_TABS, 0) + \
        pills(chip("全部", True), chip("進行中", count=1), chip("失敗", count=1)) + \
        tb([("做什麼", ""), ("對象", "hm"), ("狀態", ""), ("誰按的", "hl"), ("時間", "hm"), ("", "act")], rows)
    return shell("activity", body)


def audit():
    def d(text, diff=""):
        return '<details class="adv" style="border:0"><summary style="padding:0;color:var(--ink)">%s%s</summary><div class="bd" style="padding:8px 0 0 24px"><div class="code" style="min-height:0">%s</div></div></details>' % (ic("right"), text, diff)
    rows = [
        [d("部署 7be2f10", '<span class="del">- a41c9e2</span>\n<span class="add">+ 7be2f10</span>\n失敗，已回到 a41c9e2'), "Tim", a("shop", "E-Project"), "今天 14:02"],
        [d("改了變數 STRIPE_SECRET", '<span class="del">- ••••4f1a</span>\n<span class="add">+ ••••92cd</span>'), "Mei", a("shop", "E-Project"), "今天 11:40"],
        [d("登入", "從 198.51.100.24，用 Passkey"), "Tim", "HazelminX 伺服器", "今天 09:15"],
        [d("套用更新", "git、vim、curl、tzdata"), "Mei", a("hazel-us-03", "E-Host"), "昨天 17:30"],
        [d("部署 a41c9e2", '<span class="del">- 19d07aa</span>\n<span class="add">+ a41c9e2</span>'), "Mei", a("shop", "E-Project"), "昨天 16:20"],
        [d("新增防火牆規則", '<span class="add">+ allow in 443/tcp</span>'), "Tim", a("hazel-us-03", "E-Host"), "昨天 10:05"],
    ]
    body = head("活動", desc="誰在什麼時候改了什麼。點一列看前後差異。", actions=btn("匯出")) + tabs(ACT_TABS, 1) + \
        bar(pills(pick("全部成員", ["Tim", "Mei", "阿哲", "排程"]), pick("最近 7 天", ["今天", "最近 30 天", "自己選時間"]), chip("只看變更")), searchbox("搜尋紀錄")) + \
        tb([("做了什麼", ""), ("誰", ""), ("對象", "hm"), ("時間", "hm")], rows)
    return shell("activity", body)


def approvals():
    yes = lambda board: btn("退回", tip="可以寫一句原因") + btn("批准", "pri", href=link(board))
    mine = '<div class="empty" style="padding:12px 0"><p>你沒有送出、還在等的變更。</p></div>'
    done = lst(li(st("ok", ""), "調整 shop 的副本數，2 改 3", "你批准了", "昨天"), li(st("off", ""), "開放 6379 對外", "你退回了：改走內網", "上週四"))
    wait = '<section class="fixes">' + "".join('<article class="fix row">%s<div><h3>%s<small>%s</small></h3><p>%s</p><p class="do"><b>影響</b>%s</p></div><div class="acts">%s</div></article>' % x for x in [
        (st("warn", ""), "部署 shop 到正式環境", "Mei，20 分鐘前", "版本 c91d3f0，修正優惠券資料表", "滾動更新，網站不中斷。失敗會自動回到上一版。", yes("E-ConfirmApprove")),
        (st("warn", ""), "移除主機 hazel-jp-02", "Mei，昨天", "這台沒有回應，想先拿掉", "上面的 blog 會一起停掉，它有 5 天前的備份。", yes("E-ConfirmApproveRemove"))]) + "</section>"
    body = head("活動", desc="2 件變更在等你點頭。") + tabs(ACT_TABS, 2) + switch([("等我批准 2", wait), ("我送出的 0", mine), ("已處理", panel("", done, pad=False))], label="待批准")
    return shell("activity", body)


# ================================================================ 擴充功能

def extensions():
    def sw(name, desc, icon, board, on=False, need=""):
        act = btn("打開", "sm", href=link(board)) + more(["關閉"]) if on else btn("開啟", "sm", "會先列出要裝什麼，確認後才動手", href=link(board))
        return li(ic(icon), name, desc, st("ok", "已開啟") if on else need, act)
    body = head("擴充功能", desc="需要再開。開啟後會出現在左邊的選單，關掉不會刪資料。") + panel("", lst(
        sw("Kubernetes", "管理叢集，或在主機上建一個", "grid", "E-K8s", True),
        sw("AI 模型", "下載模型、試聊、開成服務", "box", "E-AI", need="會裝 Ollama"),
        sw("API 代理", "把內部服務用 Token 開給別人用", "globe", "E-ApiProxy", need="不用另外裝"),
        sw("物件儲存", "自己架一個 S3 相容的儲存空間", "save", "E-Buckets", need="會裝 1 個容器"),
        sw("主機服務", "DNS、DHCP、郵件、檔案分享、FTP", "server", "E-HostServices", need="不用另外裝")), pad=False)
    return shell("ext", body)


def k8s():
    clusters = tb([("名稱", ""), ("狀態", ""), ("節點", "hm r"), ("應用", "hm r"), ("CPU", "hl"), ("", "act")], [
        [nm("辦公室叢集", "K3s 1.31，由 HazelminX 建立"), st("ok", "正常"), N("3"), N("12"), mini(44), more("升級、備份、改 YAML、移除")],
        [nm("測試叢集", "連接現有的"), st("warn", "1 個節點沒回應"), N("2"), N("5"), mini(18), btn("看原因", "sm") + more("重新連接、移除")]])
    y = ["看日誌", "調整副本數", "改 YAML", "重啟", "移除"]
    parts = switch([
        ("概況", kv([("版本", "K3s 1.31"), ("節點", "3 個都正常"), ("應用", "12 個，11 個正常"), ("記憶體", "18 / 48 GB")])),
        ("應用", table([("應用", ""), ("狀態", ""), ("副本", "hm r"), ("", "act")], [[nm("intranet"), st("ok", "正常"), N("2 / 2"), more(y)], [nm("ocr-worker"), st("warn", "排不進去"), N("0 / 1"), btn("看原因", "sm", "每個節點的記憶體都不夠 8 GB") + more(y)]])),
        ("網路", table([("入口", ""), ("指到", ""), ("", "act")], [[M("intranet.hazelnut.lan"), "intranet", more("修改、改 YAML、移除")]])),
        ("儲存", table([("名稱", ""), ("大小", "r"), ("誰在用", "hm"), ("", "act")], [[M("intranet-data"), N("20 GB"), "intranet", more("加大、改 YAML、移除")]])),
        ("節點", table([("節點", ""), ("CPU", ""), ("記憶體", "hm"), ("", "act")], [[nm("node-a"), mini(52), mini(61), more("暫停排入、清空、移除")], [nm("node-b"), mini(38), mini(47), more("暫停排入、清空、移除")]])),
        ("Helm", table([("名稱", ""), ("版本", ""), ("", "act")], [[nm("cert-manager"), M("1.16.2"), more("升級、回到上一版、移除")]]) + add("安裝 Chart")),
        ("設定", lst(li(st("ok", ""), "上次備份今天 02:00", "每天一次", "", btn("立刻備份", "sm", href=link("E-Jobs"))), li(ic("up"), "可以升級到 1.32", "一次升一個節點，應用不中斷", "", btn("升級", "sm", href=link("E-ConfirmK8s")))))], label="叢集分頁")
    body = head("Kubernetes", desc="2 個叢集，1 個節點沒有回應。", actions=pick("新增叢集", ["連接現有的", "在主機上建一個 K3s"], cls="btn pri")) + clusters + panel("辦公室叢集", parts)
    return shell("k8s", body)


def ai():
    t1 = tb([("模型", ""), ("大小", "hm r"), ("在哪台", "hm"), ("狀態", ""), ("", "act")], [
        [nm("llama3.2", "3B，Ollama"), N("2.0 GB"), "hazel-tw-01", st("ok", "服務中"), btn("試聊", "sm") + more("停止服務、刪除")],
        [nm("qwen2.5-coder", "7B，Ollama"), N("4.7 GB"), "hazel-tw-01", st("off", "沒在用"), btn("試聊", "sm") + more("開成服務、刪除")],
        [nm("bge-m3", "文字向量，Hugging Face"), N("2.3 GB"), "hazel-us-03", st("run", "下載中 62%"), more("暫停、取消下載")]]) + \
        meter("空間", 45, "9 / 20 GB") + '<p class="mute">上限 20 GB，滿了會先問你要刪哪個。%s</p>' % a("改上限", "E-HostDisks")
    t2 = panel("和 llama3.2 試聊", '<p class="mute">你：用一句話介紹榛果。</p><p>榛果是一種香氣濃、常用在巧克力和烘焙裡的堅果。</p><p class="mute num">1.2 秒，每秒 38 個字</p>' + field("訊息", "想問什麼？", ph=True) + bar(pick("llama3.2", ["qwen2.5-coder"]), btn("清空", "sm"), btn("送出", "sm pri")))
    t3 = tb([("服務", ""), ("跑在", "hm"), ("狀態", ""), ("", "act")], [[nm("llama3.2", M("http://hazel-tw-01:11434")), "CPU，4 核", st("ok", "服務中"), more([("用 Token 開給別人", "E-ApiProxy"), "改用 GPU", "停止服務"])]])
    body = head("AI 模型", desc="3 個模型，1 個正在下載。", actions=btn("下載模型", "pri", "從 Ollama 或 Hugging Face 找", icon="plus")) + switch([("模型 3", t1), ("試聊", t2), ("推論服務 1", t3)], "tab", 0, "AI 模型")
    return shell("ai", body)


def api_proxy():
    k = ["限速與用量上限", "允許的路徑", "停用", "移除"]
    t1 = tb([("服務", ""), ("使用者", "hm r"), ("今天呼叫", "r"), ("狀態", "hm"), ("", "act")], [
        [nm("報表匯出", "轉到 report › web"), N("1"), N("42"), st("warn", "錯誤偏多"), btn("看原因", "sm") + more(k)],
        [nm("聊天模型", "轉到 llama3.2"), N("4"), N("18,240"), st("ok", "正常"), more(k)],
        [nm("訂單查詢", "轉到 shop › web"), N("2"), N("3,105"), st("ok", "正常"), more(k)]])
    t2 = tb([("使用者", ""), ("能用", ""), ("本月用量", "hm"), ("", "act")], [
        [nm("App 團隊", M("sk-…8f2a")), "聊天模型", mini(61), more("換一把、改上限、撤銷")], [nm("會計系統", M("sk-…c04e")), "訂單查詢、報表匯出", mini(8), more("換一把、改上限、撤銷")]]) + add("新增使用者")
    t3 = panel("呼叫次數", chart([12, 14, 13, 17, 16, 19, 21], 24, " 千", ["11/23", "11/25", "11/27", "今天"]), btn("匯出", "sm"))
    t4 = tb([("時間", ""), ("服務", ""), ("原因", ""), ("", "act")], [["14:12", "報表匯出", "report 沒有在 30 秒內回應", btn("看日誌", "sm", href=link("E-MonLogs"))], ["13:47", "報表匯出", "連不到 report-db", btn("看日誌", "sm", href=link("E-MonLogs"))]])
    body = head("API 代理", desc="3 個服務，今天 21,387 次呼叫。", actions=btn("匯入") + btn("新增服務", "pri", icon="plus")) + \
        switch([("服務 3", t1), ("使用者與 Token 2", t2), ("用量", t3), ("失敗 2", t4)], "tab", 0, "API 代理")
    return shell("apiproxy", body)


def buckets():
    k = ["瀏覽檔案", "存取金鑰", "設定", "移除"]
    rows = [
        [nm("backup"), N("412 GB"), N("1,204"), "只有自己", more(k)],
        [nm("shop-uploads"), N("38 GB"), N("52,310"), "只有自己", more(k)],
        [nm("public-assets"), N("1.2 GB"), N("840"), st("warn", "所有人可讀"), more(["改成只有自己"] + k)],
    ]
    one = switch([
        ("檔案", table([("名稱", ""), ("大小", "r"), ("修改", "hm"), ("", "act")], [[nm(ic("folder") + "products"), DASH, "今天", more("改名、刪除")], [nm(ic("file") + "banner.webp"), N("184 KB"), "昨天", more("下載、分享連結、刪除")]])),
        ("存取金鑰", table([("金鑰", ""), ("能做什麼", ""), ("", "act")], [[nm("shop", M("AKHZ…7Q2D")), "讀寫", more("換一把、撤銷")]]) + add("新增金鑰")),
        ("設定", onoff([("所有人可讀", "知道網址的人都能看到檔案", False), ("保留舊版本", "蓋掉或刪掉的檔案留 30 天", True)]))], label="儲存桶分頁")
    body = head("物件儲存", desc="3 個儲存桶，用了 451 GB。1 個所有人都能讀。", actions=btn("新增儲存桶", "pri", icon="plus")) + \
        tb([("名稱", ""), ("大小", "r"), ("物件數", "hm r"), ("誰能讀", "hm"), ("", "act")], rows) + panel("shop-uploads", one) + \
        '<p class="mute">可以拿來當 %s。</p>' % a("備份的目的地", "E-BackupDest")
    return shell("buckets", body)


def host_services():
    k = "設定、看設定檔歷史、重啟、停止、移除"
    rows = [
        [nm("DNS", "內網的名稱解析"), "hazel-tw-01", st("ok", "執行中"), "3 個網域", more(k)],
        [nm("DHCP", "分配內網 IP"), "hazel-tw-01", st("ok", "執行中"), "41 台裝置", more(k)],
        [nm("檔案分享", "SMB"), "hazel-us-03", st("ok", "執行中"), "2 個資料夾", more(k)],
        [nm("郵件", "收發信"), DASH, st("off", "沒有安裝"), DASH, btn("安裝", "sm", "會先檢查 25 Port 有沒有被擋")],
        [nm("FTP", "傳檔"), DASH, st("off", "沒有安裝"), DASH, btn("安裝", "sm", "只有舊設備需要時才裝")],
    ]
    dns = table([("紀錄", ""), ("種類", "hm"), ("指到", ""), ("", "act")], [
        [M("nas.hazelnut.lan"), "A", M("10.0.0.20"), more("修改、刪除")], [M("printer.hazelnut.lan"), "A", M("10.0.0.31"), more("修改、刪除")]])
    body = head("主機服務", desc="直接跑在主機上、不放進容器的服務。3 個執行中。") + \
        pills(chip("全部", True, 5), chip("已安裝", count=3)) + \
        tb([("服務", ""), ("主機", "hm"), ("狀態", ""), ("內容", "hl"), ("", "act")], rows) + \
        panel("DNS：hazelnut.lan", dns, btn("新增紀錄", "sm", icon="plus"), pad=False)
    return shell("hostsvc", body)


# ================================================================ 設定

SET_ITEMS = [("成員", "E-Members"), ("連線", "E-Connections"), ("平台", "E-Platform"), ("開發者", "E-Developer"), ("搬家", "E-Migrate")]


def settings(on, title, desc, main, actions="", end=""):
    side = '<nav class="rail" aria-label="設定">%s</nav>' % "".join(
        '<a class="nav%s" href="%s">%s</a>' % (" on" if i == on else "", link(b), t) for i, (t, b) in enumerate(SET_ITEMS))
    body = head(title, [("設定", link("E-Members")), (title, "")], desc=desc, actions=actions) + '<div class="split">%s<div class="stack" style="gap:24px">%s</div></div>' % (side, main) + end
    return shell("settings", body)


def members():
    k = ["改角色", "改能管什麼", "登出他的裝置", "移除"]
    t1 = tb([("名字", ""), ("角色", ""), ("能管什麼", "hm"), ("上次登入", "hl"), ("", "act")], [
        [nm("Tim", "tim@hazelnut.tw"), "擁有者", "全部", "今天 09:15", more(["改角色"])],
        [nm("Mei", "mei@hazelnut.tw"), "管理主機", "全部", "今天 11:38", more(k)],
        [nm("阿哲", "che@hazelnut.tw"), "可以部署", "只有 shop、report", "上週四", more(k)],
        [nm("會計師", "audit@example.com"), "查帳", "全部", "上個月", more(k)],
        [nm("lin@hazelnut.tw", "邀請還沒接受"), "只能看", "全部", DASH, btn("重寄", "sm") + more(["複製邀請連結", "取消邀請"])]])
    t2 = tb([("角色", ""), ("能做什麼", ""), ("人數", "hm r")], [
        [nm("只能看"), "看得到，改不了", N("1")], [nm("可以部署"), "部署、看日誌、改變數", N("1")], [nm("管理主機"), "再加上主機、網路、備份", N("1")], [nm("查帳"), "只看活動紀錄，可以匯出", N("1")], [nm("擁有者"), "什麼都可以，包括成員和平台", N("1")]]) + add("自己定一個角色")
    t3 = panel("公司帳號登入", onoff([("用公司帳號登入", "支援 Google、Microsoft Entra、Okta 和其他 OIDC", False)]) + "<div>%s</div>" % btn("開始設定"))
    t4 = panel("登入規則", onoff([("每個人都要開二次驗證", "還有 1 個人沒開：阿哲。會給 7 天時間", True), ("只允許這些 IP 登入", "你現在的 IP 會自動加進去，不會把自己鎖在外面", False)]) + '<div class="frow">%s</div>' % select("多久沒動要重新登入", "7 天"))
    return settings(0, "成員", "4 個人，1 個邀請還沒接受。", switch([("成員 5", t1), ("角色", t2), ("公司帳號登入", t3), ("登入規則", t4)], label="成員設定"), btn("邀請", "pri", icon="plus"))


def connections():
    gh = tb([("帳號", ""), ("狀態", ""), ("誰在用", "hm"), ("", "act")], [
        [nm("tim-lai", "個人，全部倉庫"), st("warn", "授權快過期"), "沒有專案在用", btn("重新授權", "sm") + more("移除")],
        [nm("hazelnut", "組織，3 個倉庫可用"), st("ok", "已連結"), "shop、report", more("改能用的倉庫、移除")]]) + add("連結 GitHub")
    reg = tb([("倉庫", ""), ("狀態", ""), ("誰在用", "hm"), ("", "act")], [[nm("ghcr.io", "tim-lai"), st("ok", "可以用"), "shop", more("測試、換密碼、移除")]]) + add("新增映像倉庫")
    tpl = tb([("來源", ""), ("範本", "r"), ("更新", "hm"), ("", "act")], [[nm("HazelminX 官方"), N("48"), "今天 04:00", more("立刻更新、停用")]]) + add("新增來源")
    dns = tb([("帳號", ""), ("用來", ""), ("狀態", "hm"), ("", "act")], [
        [nm("Let's Encrypt", "tim@hazelnut.tw"), "申請憑證", st("ok", "可以用"), more("換信箱")], [nm("Gandi", "hazelnut.tw"), "DNS 驗證", st("ok", "可以用"), more("換金鑰、移除")]]) + add("新增帳號")
    cf = '<div class="empty" style="padding:8px 0"><h2>還沒連 Cloudflare</h2><p>連結後可以看到被它擋掉的流量，也能用 Tunnel 把網站放出去，不用開 Port。</p>%s</div>' % btn("連結 Cloudflare", "pri")
    main = switch([("GitHub 2", gh), ("映像倉庫 1", reg), ("範本來源 1", tpl), ("憑證與 DNS 2", dns), ("Cloudflare", cf)], label="連線種類") + \
        adv("出站代理、自訂憑證", '<div class="frow">%s%s</div>' % (field("代理", "http://proxy:3128", "公司網路要走代理時填", ph=True), field("自訂 CA 憑證", "貼上或上傳", ph=True)))
    return settings(1, "連線", "HazelminX 連到外面的帳號。移除前會先列出誰在用。", main)


def platform():
    gen = panel("一般", '<div class="form">%s<div class="frow">%s%s</div></div>' % (
        field("名稱", "榛果的 HazelminX", "顯示在登入頁和通知信"), select("語言", "繁體中文"), select("時區", "Asia/Taipei")))
    ent = panel("管理入口", '<div class="form">%s%s</div>' % (field("網址", "hx.hazelnut.tw", "改錯了，10 分鐘內沒登入會自動換回來", mono=True), onoff([("HTTPS", "憑證自動換新，還有 58 天", True), ("只給內網連", "外面的人連登入頁都看不到", False)])))
    up = panel("更新", kv([("目前", "1.4.2"), ("新版", "1.5.0，加入自動回滾")]) + onoff([("自動安裝修正版", "在維護時段裝，失敗自動換回來", True)]) + "<div>%s</div>" % btn("更新到 1.5.0", href=link("E-Updates")))
    bk = panel("備份與復原", lst(li(st("ok", ""), "HazelminX 設定", "今天 04:00 存到公司 S3、NAS", "", btn("還原", "sm", href=link("E-Restore"))), li(ic("file"), "復原金鑰", "換機器時要用到，請存在別的地方", "", btn("下載", "sm"))), pad=False)
    ab = panel("關於", kv([("版本", "1.4.2"), ("安裝", "2026 年 10 月 19 日"), ("授權", "看開源授權清單")]))
    main = switch([("一般", gen), ("管理入口", ent), ("更新", up), ("備份與復原", bk), ("關於", ab)], label="平台設定") + \
        adv("資料保留多久、診斷包、回傳使用資訊、移除", '<div class="frow">%s%s</div>' % (select("日誌留多久", "30 天"), select("監控數據留多久", "90 天")) +
            onoff([("回傳使用資訊", "只有功能使用次數，沒有名稱和內容", False)]) + lst(
                li(ic("file"), "診斷包", "回報問題時附上，密碼會自動遮掉", "", btn("產生", "sm")), li(ic("x"), "移除 HazelminX", "專案會留在主機上繼續跑", "", btn("移除", "sm", href=link("E-ConfirmUninstall")))))
    return settings(2, "平台", "HazelminX 伺服器本身的設定。", main, end=savebar("改了名稱", "儲存後立刻生效，不用重啟。"))


def developer():
    tk = tb([("名稱", ""), ("能做什麼", ""), ("上次使用", "hm"), ("到期", "hl"), ("", "act")], [
        [nm("舊腳本", M("hzx_…b9f4")), "管理主機", st("warn", "5 個月前"), "不會過期", btn("撤銷", "sm", href=link("E-ConfirmToken")) + more("換一把")],
        [nm("部署機器人", M("hzx_…7d1a")), "可以部署，只有 shop", "今天", "不會過期", more("換一把、撤銷")],
        [nm("監控面板", M("hzx_…02ce")), "只能看", "昨天", "還有 21 天", more("換一把、撤銷")]]) + add("新增 Token")
    wh = tb([("送到", ""), ("什麼時候", ""), ("上次", "hm"), ("", "act")], [[nm(M("https://ci.hazelnut.tw/hook")), "部署完成或失敗", st("ok", "14:03"), btn("送測試", "sm") + more("修改、看紀錄、刪除")]]) + add("新增 Webhook")
    mcp = '<p>讓 Claude、Cursor 這類工具直接問「shop 為什麼變慢」。預設只能看，要動手的事會先到「待批准」。</p><div class="cmd"><code>claude mcp add hazelminx https://hx.hazelnut.tw/mcp</code>%s</div>' % btn("複製", icon="copy") + \
        onoff([("可以提出變更", "還是要你批准才會執行", False)])
    main = switch([("API Token 3", tk), ("Webhook 1", wh), ("AI 工具連線", mcp)], label="開發者") + '<div class="bar"><span class="mute">想把整套設定存進 Git？</span>%s</div>' % btn("匯出設定", "sm")
    return settings(3, "開發者", "給程式和 AI 工具用的入口。1 個 Token 很久沒用了。", main)


def migrate():
    items = lst(
        li(ic("up"), "從 1Panel 匯入", "網站、資料庫、排程", "約 10 分鐘", btn("開始", "sm")),
        li(ic("globe"), "搬 OpenResty 網站", "讀現有的設定檔，轉成這裡的網站", "約 5 分鐘", btn("開始", "sm")),
        li(ic("box"), "接管現有的容器", "在主機上找到 1 個：old-nginx", "約 1 分鐘", btn("開始", "sm", href=link("E-Containers"))))
    main = panel("從哪裡搬", items, pad=False) + panel("每一種都是這四步", stepbar(["掃描", "挑要搬的", "看預覽", "執行"], -1) + '<p class="mute">前三步不會改到任何東西。原本的服務會一直跑，到你按下切換為止。</p>')
    return settings(4, "搬家", "從別的工具搬進來，舊的不用先關。", main)


def account():
    me_ = panel("個人資料", '<div class="form"><div class="frow">%s%s</div></div>' % (field("名字", "Tim"), field("Email", "tim@hazelnut.tw")))
    pw = panel("密碼", '<div class="form">%s%s<div>%s</div></div>' % (field("現在的密碼", "", ph=True), field("新密碼", "", "至少 12 個字。改完其他裝置會登出", ph=True) + onoff([("保留我的 API Token", "沒開的話，換密碼時會一起撤銷", False)]), btn("換密碼")))
    two = panel("二次驗證", lst(
        li(st("ok", ""), "Passkey：Tim 的筆電", "今天 09:15 用過", "", more("改名、移除")),
        li(st("ok", ""), "驗證器 App", "2026 年 10 月設定", "", more("重新設定、移除")),
        li(st("ok", ""), "復原碼", "還剩 8 組", "", btn("重新產生", "sm", "舊的會全部失效"))), btn("新增 Passkey", "sm", icon="plus"), pad=False)
    dev = panel("登入中的裝置", lst(
        li(st("ok", ""), "這台，Mac 上的 Safari", "198.51.100.24", "現在"), li(st("off", ""), "iPhone", "198.51.100.31", "昨天", btn("登出", "sm"))), btn("登出其他裝置", "sm"), pad=False) + \
        panel("自動登出", '<div class="frow">%s</div>' % select("多久沒動作就登出", "跟平台一樣，8 小時"))
    look = panel("外觀與時區", '<div class="form">%s%s</div>' % (choices([("跟著系統*", "白天淺色，晚上深色"), ("深色", ""), ("淺色", "")]), '<div class="frow">%s%s</div>' % (select("語言", "繁體中文"), select("時區", "跟著這台裝置，台北", "畫面上的時間用這個時區"))))
    body = head("我的帳號", desc="tim@hazelnut.tw，擁有者") + switch([("個人資料", me_), ("密碼", pw), ("二次驗證", two), ("登入中的裝置", dev), ("外觀與時區", look)], "nav", 2, "帳號分類")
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
    ("E-CronNew", "新增排程", cron_new, "主機補充"),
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
