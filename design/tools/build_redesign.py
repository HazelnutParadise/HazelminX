#!/usr/bin/env python3
"""方向 E（重新設計）畫板產生器。頁面依 design/redesign/ia.md，一頁只做一件事。

用法：
  python3 design/tools/build_redesign.py --render-dir <dir>     產生畫板與可直接開的預覽
  python3 design/tools/build_redesign.py --render-dir <dir> --measure
      另外用 playwright 量每張畫板的高度，寫回畫板與 design/redesign/canvas.json

畫面上的主機、專案、數字都是示例資料。
"""
import argparse
import json
import os

import redesign_confirm as confirm_pages
import redesign_finish as finish_pages
import redesign_more as more_pages
from redesign_ui import (a, adv, btn, chart, chip, choices, dc_wrap, field, fix, fixes, folded, head, ic, kv, li, link, meter, mini, modal, more, nm, no,
                         note, onoff, over, panel, pick, plain_html, reset_ids, savebar, segments, select, shell, st, stats, stepbar, switch, table,
                         tabs, tag, term, toast)

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "..", "redesign")

# 畫面上的「現在」一律是 2026-11-29（日）14:41，所有相對時間都從這裡算。
DASH = '<span class="mute">—</span>'


def M(s):
    return '<span class="mono">%s</span>' % s


def N(s):
    return '<span class="num">%s</span>' % s


def pills(*c):
    return '<div class="pills">%s</div>' % "".join(c)


def lst(*items):
    return '<div class="list">%s</div>' % "".join(items)


def tb(cols, rows, **k):
    return panel("", table(cols, rows, **k), pad=False)


def foot(*btns, hint=""):
    return '<div class="foot"><span class="l">%s</span>%s</div>' % (hint, "".join(btns))


def searchbox(text):
    return '<label class="search">%s<span>%s</span></label>' % (ic("search"), text)


SNOOZE = ["靜音 1 小時", "靜音到明天", "標成已知道"]


# ================================================================ 首頁

def home():
    todo = fixes(
        fix("dng", "hazel-jp-02 沒有回應", "12 分鐘前", "上面的 blog 可能打不開。其他主機不受影響。", "先重新連線，連不上再照步驟檢查。",
            btn("重新連線", "pri") + btn("看步驟", href=link("E-HostOffline")) + more(SNOOZE)),
        fix("dng", "shop 部署失敗", "38 分鐘前", "網站沒有中斷，跑的還是上一版。", "新版少了一張資料表。先更新資料庫，再部署一次。",
            btn("看原因", href=link("E-Deploy")) + more(SNOOZE)),
        fix("warn", "hazel-us-03 的資料碟用了 83%", "2 天前", "照現在的速度，大約 19 天後會滿。", "沒在用的映像和舊日誌可以清掉 214 GB。",
            btn("清出空間", href=link("E-HostDisks")) + more(SNOOZE)),
        fix("warn", "wiki 沒有備份", "3 天前", "資料只存在 hazel-tw-01，主機壞了就救不回來。", "和其他專案一樣，每天 03:00 存到公司 S3。",
            btn("開始備份", href=link("E-BackupNew")) + more(SNOOZE)))
    where = table(
        [("主機", ""), ("上面的專案", ""), ("CPU", "hm"), ("記憶體", "hm"), ("磁碟", "hl")],
        [[nm("hazel-tw-01", board="E-Host"), a("shop", "E-Project") + "、" + a("wiki", "E-Project"), mini(71, "warn"), mini(62), mini(48)],
         [nm("hazel-us-03", board="E-Host"), a("report", "E-Project") + "、" + a("mail-relay", "E-Project"), mini(24), mini(41), mini(83, "warn")],
         [nm("hazel-jp-02", board="E-HostOffline"), a("blog", "E-Project"), st("dng", "沒有回應"), "", ""]])
    recent = lst(
        li(st("dng", ""), "部署 shop", "Tim，失敗", "38 分鐘前"),
        li(st("ok", ""), "備份 HazelminX 設定", "排程，完成", "今天 04:00"),
        li(st("ok", ""), "更新 hazel-us-03", "Mei，4 個套件", "昨天"))
    body = head("4 件事等你處理", desc="其他都正常：4 個網站開得起來，5 個專案有 4 個有備份。") + todo + stats([
        ("主機", "2<small> / 3 台正常</small>", "1 台沒有回應", link("E-Hosts")),
        ("專案", "3<small> / 5 個運作中</small>", "1 個停止，1 個主機沒回應", link("E-Projects")),
        ("備份", "4<small> / 5 個有備份</small>", "上次是今天 04:00", link("E-Backups")),
        ("更新", "3<small> 個安全更新</small>", "影響 2 台主機", link("E-Updates")),
    ]) + '<div class="grid2">%s%s</div>' % (
        panel("主機與專案", where, a("全部主機", "E-Hosts"), pad=False), panel("最近的活動", recent, a("全部", "E-Audit"), pad=False))
    return shell("home", body)


def home_empty():
    steps = lst(
        li(no(1), "加一台主機", "在主機上貼一行指令，不到 1 分鐘", "", btn("新增主機", "pri", href=link("E-HostNew"))),
        li(no(2), "部署第一個專案", "從 GitHub、範本、Compose 檔或映像", "", btn("新增專案", "off", "先加一台主機")),
        li(no(3), "開始備份", "選好存到哪，之後每天自動做", "", btn("設定備份", "off", "先部署一個專案")))
    other = lst(
        li(ic("up"), "從 1Panel 搬過來", "網站、資料庫、排程一起搬", "", btn("看怎麼搬", "sm", href=link("E-Migrate"))),
        li(ic("help"), "先看看再說", "用假資料逛一圈，不會動到任何主機", "", btn("開示範", "sm", href=link("E-Home"))))
    body = head("三步，把第一個服務放上去", desc="做完一步，下一步會自動打開。") + panel("", steps, pad=False) + panel("也可以先", other, pad=False)
    return shell("home", body, narrow=True, jobs=0, alerts=0)


# ================================================================ 專案

PROJ_TABS = [("概況", link("E-Project")), ("部署", link("E-ProjectDeploys")), ("變數", link("E-ProjectVars")),
             ("日誌", link("E-ProjectLogs")), ("設定", link("E-ProjectSettings"))]
PROJ_MORE = ["重啟", "停止", "看日誌", "複製到新環境", "移除"]
SHOP_MORE = [("重啟", "E-ConfirmRestart"), ("停止", "E-ConfirmStop"), "看日誌", "複製到新環境", ("移除", "E-ConfirmRemove")]


def proj_head(on, actions=None):
    acts = actions if actions is not None else btn("打開網站", icon="globe") + btn("部署", "pri", "部署 main 分支的最新版", href=link("E-ConfirmDeploy"))
    return head("shop", [("專案", link("E-Projects")), ("shop", "")], actions=acts + more(SHOP_MORE),
                badge=st("ok", "運作中") + pick("正式環境", ["測試環境", "新增環境"])) + tabs(PROJ_TABS, on)


def projects():
    rows = [
        [nm("shop", "GitHub，hazelnut/shop", "E-Project"), st("warn", "部署失敗"), "hazel-tw-01", M("shop.hazelnut.tw"), "38 分鐘前", btn("看原因", "sm", href=link("E-Deploy")) + more(SHOP_MORE)],
        [nm("wiki", "範本，Outline", "E-Project"), st("ok", "運作中"), "hazel-tw-01", M("wiki.hazelnut.tw"), "3 天前", more(["部署"] + PROJ_MORE[:-1] + [("移除", "E-ConfirmDanger")])],
        [nm("report", "GitHub，hazelnut/report", "E-Project"), st("run", "部署中"), "hazel-us-03", M("report.hazelnut.tw"), "剛剛", btn("看進度", "sm", href=link("E-Job")) + more(PROJ_MORE)],
        [nm("blog", "範本，Ghost", "E-Project"), st("off", "主機沒回應"), "hazel-jp-02", M("blog.hazelnut.tw"), "2 週前", btn("看主機", "sm", href=link("E-HostOffline")) + more(["搬到別台", "移除"])],
        [nm("mail-relay", "Compose 檔", "E-Project"), st("off", "已停止"), "hazel-us-03", '<span class="mute">沒有網址</span>', "1 個月前", btn("啟動", "sm", href=link("E-ConfirmStart")) + more(["看日誌", "複製到新環境", "移除"])],
    ]
    body = head("專案", desc="1 個部署失敗，1 個在沒有回應的主機上。", actions=btn("新增專案", "pri", href=link("E-ProjectNew1"), icon="plus")) + \
        '<div class="bar">%s<span class="sp"></span>%s%s</div>' % (
            pills(chip("全部", True, 5), chip("有問題", count=2), chip("已停止", count=1)),
            pick("不分組", ["依主機分組", "依環境分組"]), chip("選取多個")) + \
        tb([("名稱", ""), ("狀態", ""), ("主機", "hm"), ("網址", "hl"), ("上次部署", "hm"), ("", "act")], rows)
    return shell("projects", body)


NEW_STEPS = ["來源", "設定", "檢查並部署"]


def new_head(cur, picked=(), desc=""):
    return head("新增專案", [("專案", link("E-Projects")), ("新增", "")], desc=desc) + stepbar(NEW_STEPS, cur, picked)


def project_new1():
    """選了哪一種來源，下面就換成那一種要填的東西，不用換頁。"""
    github = panel("最近更新的倉庫", choices([
        ("hazelnut/report", "3 天前更新，有 compose.yml"), ("hazelnut/landing", "2 個月前更新，有 Dockerfile")], two=True),
        a("全部倉庫", "E-RepoPicker"))
    tpl = panel("常用的範本", choices([
        ("WordPress", "網站和部落格"), ("Ghost", "部落格和電子報"), ("Outline", "團隊文件"), ("n8n", "自動化流程")], two=True),
        a("全部範本", "E-Templates"))
    compose = panel("Compose 檔", field("貼上內容", "services:<br>&nbsp;&nbsp;web:<br>&nbsp;&nbsp;&nbsp;&nbsp;image: nginx:1.27", "也可以把檔案拖進來。有寫錯會直接標出是哪一行。", mono=True),
                    btn("選擇檔案", "sm"))
    image = panel("映像", field("映像名稱", "ghcr.io/hazelnut/report:1.4", "私人映像要先連結倉庫帳號，在「設定」的「連線」。", mono=True))
    body = new_head(0, desc="挑一個來源，其他的我們會先填好。") + switch([
        (("GitHub", "挑一個倉庫，之後推送就自動部署"), github), (("範本", "現成的應用，例如 WordPress、Ghost"), tpl),
        (("Compose 檔", "上傳或貼上 docker-compose.yml"), compose), (("映像", "直接跑一個現成的映像"), image),
    ], kind="opt", label="程式從哪裡來") + \
        foot(btn("取消", href=link("E-Projects")), btn("用建議值部署", href=link("E-ProjectNew3"), tip="跳過設定，直接看檢查結果"), btn("下一步", "pri", href=link("E-ProjectNew2")))
    return shell("projects", body, narrow=True)


def repo_picker():
    rows = [
        [nm("hazelnut/report", "3 天前更新"), tag("私人"), btn("選這個", "sm pri", href=link("E-ProjectNew1"))],
        [nm("hazelnut/shop", "已經是專案 shop"), tag("私人"), btn("打開專案", "sm", href=link("E-Project"))],
        [nm("hazelnut/landing", "2 個月前更新"), tag("公開"), btn("選這個", "sm", href=link("E-ProjectNew1"))],
    ]
    m = modal("挑選倉庫",
              '<div class="bar">%s<label class="search" style="flex:1">%s<span>搜尋倉庫</span></label></div>' % (
                  pick("hazelnut", ["tim-lai", ("連結另一個帳號", "E-Connections")], cls="btn"), ic("search")) +
              table([("倉庫", ""), ("", "hm"), ("", "act")], rows) +
              '<div class="frow">%s%s</div>' % (select("分支", "main"), field("Compose 檔", "compose.yml", mono=True)) +
              adv("貼網址、指定版本", field("倉庫網址", "https://github.com/…", ph=True) + field("tag 或 commit", "不填就用分支的最新版", ph=True), "手動輸入") +
              '<p class="mute">找不到倉庫？%s</p>' % a("改 GitHub 能看到的倉庫", "E-Connections"),
              btn("取消", href=link("E-ProjectNew1")), "wide")
    return over(project_new1(), m)


def project_new2():
    env = field("變數", '<span>%s 把 .env 拖到這裡，或貼上內容</span>' % ic("up"), "已從倉庫的 .env.example 讀到 6 個，其中 2 個還沒有值", ph=True)
    body = new_head(1, ["hazelnut/report"], "都先填好了，看過沒問題就可以下一步。") + \
        panel("基本設定", '<div class="form">%s<div class="frow">%s%s</div>%s</div>' % (
            field("名稱", "report"), select("主機", "hazel-us-03", "最空的一台，CPU 24%"), select("環境", "正式環境"), env)) + \
        panel("還沒有值的變數", '<div class="form"><div class="frow">%s%s</div></div>' % (
            field(M("DATABASE_PASSWORD"), "自動產生一組", "只有這個專案看得到"), field(M("SMTP_PASSWORD"), "貼上密碼", "寄信用，之後再填也可以", ph=True))) + \
        panel("讓別人連得到", '<div class="form">%s%s</div>' % (
            field("網址", "report.hazelnut.tw", "HTTPS 會自動申請。不需要網址就留空。", mono=True),
            adv("Port、資料位置、資源上限、網路", '<div class="frow">%s%s%s%s</div>' % (
                field("Port", "8080", "從 Dockerfile 讀到的"), field("資料位置", M("/srv/report/data")),
                select("資源上限", "不限制", "也可以限制 CPU 和記憶體"), select("網路", "只給專案內部"))))) + \
        foot(btn("上一步", href=link("E-ProjectNew1")), btn("下一步", "pri", href=link("E-ProjectNew3")))
    return shell("projects", body, narrow=True)


def project_new3():
    checks = lst(
        li(st("warn", ""), "db 的 Port 5432 會對外開放", "任何人都能試著連你的資料庫。建議只給專案內部用。", "", btn("改成內部", "sm pri")),
        li(st("ok", ""), "Compose 檔可以用", "2 個服務：web、db"),
        li(st("ok", ""), "主機資源足夠", "大約要 1.2 GB 記憶體，還剩 4.7 GB"),
        li(st("ok", ""), "網址已指到這台主機", "report.hazelnut.tw 指到 203.0.113.30"))
    body = new_head(2, ["hazelnut/report", "hazel-us-03"], "4 項檢查過了 3 項，有 1 項建議先改。") + \
        panel("檢查結果", checks, pad=False) + \
        panel("按下部署後", kv([("來源", M("hazelnut/report") + " 的 main"), ("放到", "hazel-us-03，正式環境"),
                           ("網址", M("https://report.hazelnut.tw")), ("時間", "大約 3 分鐘"), ("失敗的話", "不會留下半套，可以直接改完再試")])) + \
        foot(btn("上一步", href=link("E-ProjectNew2")), btn("部署", "pri", href=link("E-Job")))
    return shell("projects", body, narrow=True)


SVC_MORE = ["重啟", "看日誌", "開終端機", "調整副本數", "停止"]


def project():
    svc = table(
        [("服務", ""), ("狀態", ""), ("CPU", "hm"), ("記憶體", "hm"), ("", "act")],
        [[nm("web", "3 個副本", "E-Service"), st("ok", "運作中"), mini(38), mini(52), more(SVC_MORE)],
         [nm("worker", "1 個副本", "E-Service"), st("ok", "運作中"), mini(12), mini(30), more(SVC_MORE)],
         [nm("db", "PostgreSQL 16", "E-Database"), st("ok", "運作中"), mini(9), mini(44), more(["重啟", "看日誌", "開終端機", "備份"])]])
    flow = '<div class="map"><div><b>shop.hazelnut.tw</b><span>網址，HTTPS 有效</span></div><div><b>web</b><span>3 個副本</span></div><div><b>db</b><span>worker 也會用到</span></div></div>'
    body = proj_head(0) + fixes(
        fix("dng", "最新一版沒有上線", "38 分鐘前", "網站沒有中斷，跑的還是上一版 a41c9e2。", "新版少了一張資料表。先更新資料庫，再部署一次。",
            btn("看原因", href=link("E-Deploy")))) + \
        '<div class="grid2"><div class="stack">%s</div><div class="stack">%s%s</div></div>' % (
            panel("服務", switch([("清單", svc), ("關係圖", flow)], label="檢視方式"), pad=True),
            panel("目前的版本", kv([("版本", M("a41c9e2")), ("說明", "修正結帳金額四捨五入"), ("部署", "Mei，昨天 16:20")]), a("全部版本", "E-ProjectDeploys")),
            panel("基本資料", kv([("網址", a("shop.hazelnut.tw", "E-Site")), ("主機", a("hazel-tw-01", "E-Host")),
                              ("來源", M("hazelnut/shop") + " 的 main"), ("自動部署", "推送時"), ("備份", a("今天 03:00", "E-BackupItem"))])))
    return shell("projects", body)


def project_deploys():
    back = "先和現在的版本比較，確認後才換"
    rows = [
        [nm("加入優惠券欄位", M("7be2f10"), "E-Deploy"), st("dng", "失敗"), "Tim", "38 分鐘前", N("1 分 21 秒"), btn("看原因", "sm", href=link("E-Deploy"))],
        [nm("修正結帳金額四捨五入", M("a41c9e2")), st("ok", "使用中"), "Mei", "昨天 16:20", N("2 分 40 秒"), more(["看輸出", "看程式差異"])],
        [nm("更新商品頁樣式", M("19d07aa")), st("off", "已換掉"), "Tim", "3 天前", N("2 分 55 秒"), btn("回到這版", "sm", back, href=link("E-ConfirmRollback"))],
        [nm("升級付款套件", M("c2e88b4")), st("off", "已換掉"), "Mei", "上週五", N("3 分 08 秒"), btn("回到這版", "sm", back, href=link("E-ConfirmRollback"))],
    ]
    body = proj_head(1) + fixes(
        fix("dng", "7be2f10 沒有上線", "38 分鐘前", "程式要用 coupons 資料表，但資料庫裡還沒有。已自動留在上一版。", "部署前先跑一次資料庫更新 " + M("npm run migrate") + "，之後每次部署都會先跑。",
            btn("更新並重試", "pri", "先跑資料庫更新，再部署同一版", href=link("E-JobShop")) + btn("看輸出", href=link("E-Deploy")))) + \
        panel("部署紀錄", table([("版本", ""), ("結果", ""), ("誰", "hm"), ("時間", "hm"), ("花費", "hl"), ("", "act")], rows), pad=False)
    return shell("projects", body)


def project_vars():
    dots = '<span class="mono mute">••••••••</span>'
    v = ["修改", "複製", "刪除"]
    sv = ["顯示", "換一組新的", "修改", "刪除"]
    rows = [
        [M("DATABASE_URL"), dots, "web、worker", more(sv)],
        [M("STRIPE_SECRET"), dots, "web", more(sv)],
        [M("SITE_NAME"), "榛果小舖", "web", more(v)],
        [M("LOG_LEVEL"), M("info"), "全部", more(v)],
        [M("SMTP_HOST"), M("mail.hazelnut.tw"), "worker", more(v)],
    ]
    cols = [("名稱", ""), ("值", ""), ("用在", "hm"), ("", "act")]
    shared = [[M("TZ"), M("Asia/Taipei"), "全部環境", more(v)], [M("COMPANY"), "榛果天堂", "全部環境", more(v)], [M("SENTRY_DSN"), dots, "全部環境", more(sv)]]
    body = proj_head(2, btn("上傳 .env", tip="用檔案一次更新多個變數") + btn("新增變數", "pri", icon="plus")) + \
        switch([("只給正式環境 5", tb(cols, rows)), ("各環境共用 3", tb(cols, shared)), ("機密 3", tb(cols, rows[:2] + shared[2:]))], label="變數範圍") + \
        savebar("改了 LOG_LEVEL", "套用時會依序重啟 web 和 worker，網站不中斷。", "套用")
    return shell("projects", body)


def project_logs():
    lines = [
        ("d", "14:41:03 web     GET /products 200 38ms"), ("d", "14:41:04 web     GET /cart 200 22ms"),
        ("w", "14:41:09 web     慢查詢 812ms SELECT * FROM orders WHERE …"), ("d", "14:41:11 worker  寄出訂單通知 #20418"),
        ("e", "14:41:15 web     POST /checkout 500 TypeError: amount is undefined"), ("d", "14:41:16 web     GET /health 200 2ms"),
        ("d", "14:41:20 web     GET /products/41 200 41ms"), ("d", "14:41:27 worker  寄出訂單通知 #20419"),
    ]
    log = '<div class="log">%s</div>' % "".join('<div class="%s">%s</div>' % l for l in lines)
    body = proj_head(3, "") + \
        '<div class="stack" style="gap:14px"><div class="bar">%s<span class="sp"></span>%s%s</div>%s<div class="bar">%s<span class="sp"></span>%s%s</div></div>' % (
            pills(chip("全部服務", True), chip("web"), chip("worker"), chip("db"), chip("只看錯誤", count=1)), searchbox("搜尋日誌"),
            pick("最近 1 小時", ["最近 15 分鐘", "最近 24 小時", "自己選時間"]), log,
            st("run", "即時更新中"), btn("暫停", "sm"), btn("下載", "sm"))
    return shell("projects", body)


def project_settings():
    auto = panel("什麼時候部署", '<div class="form">%s<div class="frow">%s%s</div></div>' % (
        choices([("推送時*", "main 有新的 commit 就部署"), ("定時檢查", "每 15 分鐘看一次有沒有新版"), ("手動", "按下「部署」才部署")]),
        select("連續推送時", "只部署最新的一版", "還沒開始的會跳過"),
        select("正式環境", "要先有人批准", "原本是「直接部署」")))
    general = panel("一般", '<div class="form">%s<div class="frow">%s%s%s</div></div>' % (field("名稱", "shop"), select("主機", "hazel-tw-01", "換主機會先搬資料，再切換網址"), select("預設環境", "正式環境"),
        select("正式環境的用途", "正式", "只影響標示，還有動手前的提醒會寫得更清楚")))
    src = panel("來源", '<div class="form">%s<div class="frow">%s%s</div></div>' % (
        field("倉庫", '%shazelnut/shop<span class="sp"></span>%s' % (ic("git"), a("換一個", "E-RepoPicker"))), select("分支", "main"), field("Compose 檔", "compose.yml", mono=True)))
    how = panel("怎麼換成新版", '<div class="form">%s%s</div>' % (
        choices([("滾動更新*", "一次換一個副本，過程不中斷"), ("先停再換", "會中斷約 20 秒，資源不夠時用")]),
        adv("健康檢查、等待時間、部署前要跑的指令", '<div class="frow">%s%s%s</div>' % (
            field("健康檢查", "GET /health", mono=True), field("等多久算失敗", "30 秒"), field("部署前先跑", "npm run migrate", mono=True)))))
    comp = panel("Compose 檔", '<div class="code"><span class="kw">services:</span>\n  web:\n    image: hazelnut/shop:a41c9e2\n    ports: ["3000"]\n  worker:\n    command: npm run worker\n  db:\n    image: postgres:16</div>',
                 pills(chip("圖形"), chip("原始檔", True)))
    rm = panel("移除專案", "<p>會停掉 3 個服務，shop.hazelnut.tw 也會打不開。</p>" + choices([
        ("保留資料*", "之後可以用同樣的資料重新部署"), ("連資料一起刪", "資料庫和上傳的檔案都會刪掉，備份不受影響")]) + '<div>%s</div>' % btn("移除 shop", "dng", href=link("E-ConfirmRemove")))
    body = proj_head(4, "") + switch([("一般", general), ("來源", src), ("自動部署", auto), ("部署方式", how), ("Compose 檔", comp), ("移除專案", rm)], "nav", 2, "設定分類") + \
        savebar("改了 1 項", "正式環境的部署之後會先到「活動 › 待批准」。")
    return shell("projects", body)


# ================================================================ 主機

HOST_TABS = [("概況", link("E-Host")), ("容器", link("E-HostContainers")), ("檔案", link("E-HostFiles")), ("終端機", link("E-HostTerminal")),
             ("系統", link("E-HostSystem")), ("磁碟", link("E-HostDisks")), ("網路", link("E-HostNetwork")), ("設定", link("E-HostSettings"))]
HOST_MORE = [("開終端機", "E-HostTerminal"), "進入維護", "加標籤", "重新開機", "關機", "移除"]
TW_MORE = [("開終端機", "E-HostTerminal"), "進入維護", "加標籤", ("重新開機", "E-ConfirmHostRestart"), ("關機", "E-ConfirmHostOff"), ("移除", "E-ConfirmHostRemove")]


def host_head(on, actions="", host="hazel-tw-01"):
    return head(host, [("主機", link("E-Hosts")), (host, "")],
                actions=actions + more(TW_MORE if host == "hazel-tw-01" else HOST_MORE), badge=st("ok", "正常")) + tabs(HOST_TABS, on)


def hosts():
    rows = [
        [nm("hazel-tw-01", "203.0.113.10，Ubuntu 24.04", "E-Host"), st("ok", "正常"), mini(71, "warn"), mini(62), mini(48), "shop、wiki", more(TW_MORE)],
        [nm("hazel-jp-02", "203.0.113.20，Debian 12", "E-HostOffline"), st("dng", "沒有回應"), '<span class="mute">12 分鐘前 18%</span>', DASH, DASH, "blog", btn("重新連線", "sm") + more(["看步驟", "靜音 1 小時", "移除"])],
        [nm("hazel-us-03", "203.0.113.30，Ubuntu 24.04", "E-Host"), st("ok", "正常"), mini(24), mini(41), mini(83, "warn"), "report、mail-relay", more(HOST_MORE)],
    ]
    body = head("主機", desc="2 台正常，1 台沒有回應。", actions=btn("新增主機", "pri", href=link("E-HostNew"), icon="plus")) + \
        '<div class="bar">%s<span class="sp"></span>%s%s</div>' % (
            pills(chip("全部", True, 3), chip("有問題", count=1)), pick("全部群組", ["正式環境", "測試環境", "管理群組"]), chip("選取多個")) + \
        tb([("名稱", ""), ("狀態", ""), ("CPU", "hm"), ("記憶體", "hl"), ("磁碟", "hl"), ("專案", "hm"), ("", "act")], rows)
    return shell("hosts", body)


def host_new():
    m = modal("新增主機",
              '<p>用 root 登入那台主機，貼上這行：</p>'
              '<div class="cmd"><code>curl -fsSL https://hx.hazelnut.tw/install | sudo sh -s -- --code 7KQ2-M4XD</code>%s</div>' % btn("複製", "pri", icon="copy") +
              '<div class="joblist"><div class="jstep">%s<span>等那台主機連上來</span><span class="when">通常不到 1 分鐘</span></div>'
              '<div class="jstep no">%s<span>檢查系統和容器引擎</span></div><div class="jstep no">%s<span>幫它取個名字</span></div></div>' % (st("run", ""), st("off", ""), st("off", "")) +
              '<p class="mute">連上後這裡會自動往下走。代碼 15 分鐘內有效，只能用一次。</p>' +
              adv("主機不能上網、要走代理、自己的憑證", lst(
                  li(ic("save"), "離線安裝包", "下載後放到主機上執行", "", btn("下載", "sm")),
                  li(ic("globe"), "走代理或用自己的憑證", "指令會自動帶上設定", "", btn("設定", "sm"))), "連不上網路？"),
              btn("重新產生代碼") + btn("關閉", href=link("E-Hosts")))
    return over(hosts(), m)


def host():
    c = [30, 34, 31, 42, 55, 49, 61, 72, 68, 74, 70, 71]
    x = ["13:41", "13:56", "14:11", "14:26", "14:41"]
    left = panel("用量", meter("CPU", 71, "71%，8 核", "warn") + meter("記憶體", 62, "9.9 / 16 GB") + meter("磁碟", 48, "92 / 192 GB") + meter("網路", 20, "↓ 4.1 ↑ 1.3 MB/s")) + \
        panel("CPU 走勢", switch([
            ("1 小時", chart(c, 100, "%", x, 90)), ("24 小時", chart([22, 20, 18, 25, 41, 52, 48, 55, 60, 58, 66, 71], 100, "%", ["昨天 14:00", "20:00", "02:00", "08:00", "現在"], 90)),
            ("7 天", chart([38, 41, 36, 44, 39, 47, 52, 49, 58, 61, 63, 66], 100, "%", ["11/22", "11/24", "11/26", "11/28", "現在"], 90)),
            ("30 天", chart([31, 33, 30, 35, 34, 38, 40, 39, 44, 48, 52, 58], 100, "%", ["10/30", "11/06", "11/13", "11/21", "現在"], 90))], label="時間範圍") +
            adv("最近 1 小時，每 5 分鐘一筆", table([("時間", ""), ("CPU", "r")], [["13:%02d" % (46 + i * 5) if i < 3 else "14:%02d" % (i * 5 - 14), N("%d%%" % v)] for i, v in enumerate(c)]), "改看表格")) + \
        panel("最吃資源的程序", table([("程序", ""), ("CPU", "r"), ("記憶體", "r hm"), ("屬於", "hm"), ("", "act")], [
            [M("node"), N("38%"), N("1.6 GB"), a("shop", "E-Project"), more(["看日誌", "結束程序"])],
            [M("postgres"), N("9%"), N("3.1 GB"), a("shop", "E-Project"), more(["看日誌"])],
            [M("dockerd"), N("4%"), N("210 MB"), "系統", more(["看日誌"])]]), a("全部程序", "E-HostProcs"), pad=False)
    right = panel("這台上的專案", lst(
            li(st("ok", ""), a("shop", "E-Project"), "運作中，最新一版沒上線"), li(st("ok", ""), a("wiki", "E-Project"), "運作中，沒有備份")), pad=False) + \
        panel("基本資料", kv([("位址", M("203.0.113.10")), ("系統", "Ubuntu 24.04"), ("已開機", "41 天"), ("容器引擎", "Docker 27.3"), ("GPU", "沒有")]))
    body = host_head(0, btn("開終端機", icon="term", href=link("E-HostTerminal"))) + fixes(
        fix("warn", "3 個安全更新還沒裝", "今天", "其中 linux-image 裝完要重新開機，shop 和 wiki 會中斷約 2 分鐘。", "先裝不用重開機的 2 個，另一個排到今晚 03:00。",
            btn("看更新", href=link("E-Updates")))) + '<div class="grid2"><div class="stack">%s</div><div class="stack">%s</div></div>' % (left, right)
    return shell("hosts", body)


def host_offline():
    steps = lst(
        li(no(1), "看機器有沒有開著", "到主機商的後台確認電源和網路", "", btn("已經開著", "sm")),
        li(no(2), "重啟 HazelminX 代理", "用 SSH 登入後貼上這行：" + M("sudo systemctl restart hazelminx-agent"), "", btn("複製", "sm", icon="copy")),
        li(no(3), "重新註冊這台主機", "前兩步都沒用時再做，專案和資料都會留著", "", btn("重新註冊", "sm", href=link("E-HostNew"))))
    body = head("hazel-jp-02", [("主機", link("E-Hosts")), ("hazel-jp-02", "")], badge=st("dng", "沒有回應"),
                desc="從 14:29 開始收不到回報。機器還回應 ping，比較像是代理停了，不是整台壞掉。",
                actions=btn("重新連線", "pri", "每 30 秒也會自動試一次") + more(["靜音 1 小時", "進入維護", "移除"])) + \
        panel("照順序試", steps, st("run", "18 秒後自動再試"), pad=False) + \
        '<div class="grid2 eq">%s%s</div>' % (
            panel("受影響的", lst(li(st("off", ""), a("blog", "E-Project"), "不確定還在不在運作", "", btn("打開網站", "sm", "從外面看網站有沒有回應")),
                              li(ic("clock"), "更新和部署先排隊", "連上後會問你要不要繼續")), pad=False),
            panel("最後收到的狀態", kv([("時間", "今天 14:29"), ("CPU", "18%"), ("記憶體", "3.1 / 8 GB"), ("磁碟", "44 / 96 GB")])))
    return shell("hosts", body)


CT_MORE = ["重啟", "看日誌", "開終端機", "暫停", "停止"]


def containers():
    rows = [
        [nm("shop-web-1", "shop", "E-Container"), st("ok", "運作中"), "hazel-tw-01", mini(41), mini(55), more(CT_MORE)],
        [nm("shop-worker-1", "shop", "E-Container"), st("ok", "運作中"), "hazel-tw-01", mini(12), mini(30), more(CT_MORE)],
        [nm("shop-db-1", "shop", "E-Container"), st("ok", "運作中"), "hazel-tw-01", mini(9), mini(44), more(CT_MORE)],
        [nm("wiki-app-1", "wiki", "E-Container"), st("ok", "運作中"), "hazel-tw-01", mini(6), mini(21), more(CT_MORE)],
        [nm("old-nginx", "不是 HazelminX 建的"), st("off", "已停止"), "hazel-us-03", DASH, DASH, btn("接管", "sm", "交給 HazelminX 管理，不會重啟它", href=link("E-ConfirmAdopt")) + more(["啟動", "看日誌", "移除"])],
    ]
    body = head("容器", desc="4 個運作中，1 個停止。", actions=btn("新增容器", "pri", icon="plus")) + \
        tabs(finish_pages.CT_TABS, 0) + \
        '<div class="bar">%s<span class="sp"></span>%s</div>' % (pills(chip("全部", True, 5), chip("運作中", count=4), chip("已停止", count=1)),
                                                              pick("全部主機", ["hazel-tw-01", "hazel-us-03"])) + \
        tb([("名稱", ""), ("狀態", ""), ("主機", "hm"), ("CPU", "hl"), ("記憶體", "hl"), ("", "act")], rows)
    return shell("containers", body)


FILE_MORE = ["下載", "改名", "複製到別台主機", "權限與擁有者", "壓縮", "分享連結", "歷史版本", "刪除"]


def host_files():
    rows = [
        [nm(ic("folder") + "uploads"), DASH, "今天 13:58", M("www-data"), more(FILE_MORE)],
        [nm(ic("file") + "compose.yml", board="E-FileEdit"), N("1.8 KB"), "昨天 16:19", M("root"), more(["編輯"] + FILE_MORE)],
        [nm(ic("file") + ".env", board="E-FileEdit"), N("412 B"), "上週三", M("root"), more(["編輯"] + FILE_MORE)],
        [nm(ic("file") + "README.md", board="E-FileEdit"), N("2.3 KB"), "3 週前", M("root"), more(["編輯"] + FILE_MORE)],
    ]
    body = host_head(2, btn("上傳", icon="up", tip="也可以直接把檔案拖進來") + pick("新增", ["資料夾", "空白檔案", "從網址下載"], cls="btn pri")) + \
        '<div class="bar"><nav class="crumbs mono" style="margin:0;font-size:13.5px" aria-label="路徑"><a href="%s">/</a><a href="%s">srv</a><span>/</span><b style="color:var(--ink)">shop</b></nav>'\
        '<span class="sp"></span>%s%s</div>' % (link("E-HostFiles"), link("E-HostFiles"), searchbox("在這裡找"), more(["顯示隱藏檔", "解壓縮到這裡", "打開回收桶"])) + \
        tb([("名稱", ""), ("大小", "hm r"), ("修改時間", "hm"), ("擁有者", "hl"), ("", "act")], rows) + \
        '<p class="mute">刪掉的檔案會在回收桶留 30 天。</p>'
    return shell("hosts", body)


def host_system(on=0):
    sv = "重啟、停止、看日誌、改設定檔、開機不啟動"
    svc = '<div class="bar">%s<span class="sp"></span>%s</div>' % (pills(chip("全部", True, 42), chip("失敗", count=1), chip("已停止", count=9)), searchbox("搜尋服務")) + \
        tb([("服務", ""), ("狀態", ""), ("開機時", "hm"), ("", "act")], [
            [nm("postfix", "郵件"), st("dng", "啟動失敗"), "啟動", btn("看原因", "sm") + more("啟動、看日誌、改設定檔、開機不啟動")],
            [nm("docker", "容器引擎"), st("ok", "執行中"), "啟動", more(sv)],
            [nm("hazelminx-agent", "HazelminX 代理"), st("ok", "執行中"), "啟動", more("重啟、看日誌")],
            [nm("ssh", "遠端登入"), st("ok", "執行中"), "啟動", more(sv)],
            [nm("cron", "排程"), st("ok", "執行中"), "啟動", more(sv)],
            [nm("bluetooth", "藍牙"), st("off", "已停止"), "不啟動", more("啟動、看日誌、開機時啟動")]])
    pk = switch([("已安裝", tb([("套件", ""), ("版本", "hm"), ("", "act")], [
        [nm("curl"), M("8.5.0"), more("更新、移除")], [nm("openssl"), M("3.0.13"), btn("更新", "sm", href=link("E-Updates"))], [nm("vim"), M("9.1.0016"), more("更新、移除")]])),
        ("套件來源", tb([("來源", ""), ("簽章", "hm"), ("", "act")], [[nm("Ubuntu 官方", "noble main"), st("ok", "有效"), more("停用")], [nm("Docker", "download.docker.com"), st("ok", "有效"), more("停用、換簽章、移除")]]))], label="套件") + \
        '<div>%s</div>' % btn("安裝套件", icon="plus")
    end = [("結束程序", "E-ConfirmProcEnd"), ("強制結束", "E-ConfirmProcKill")]
    proc = '<div class="bar">%s<span class="sp"></span>%s</div>' % (pills(chip("CPU 高的在前", True), chip("記憶體多的在前")), searchbox("搜尋程序")) + \
        tb([("程序", ""), ("CPU", "r"), ("記憶體", "r hm"), ("使用者", "hm"), ("", "act")], [
            [nm("node", "PID 2211，在容器 shop-web-1 裡"), N("38%"), N("1.6 GB"), M("shop"), more("調整優先順序、結束程序、強制結束")],
            [nm("python3", "PID 48211，今天 09:20 啟動"), N("22%"), N("640 MB"), M("tim"), more(["調整優先順序"] + end)],
            [nm("postgres", "PID 2304，在容器 shop-db-1 裡"), N("9%"), N("3.1 GB"), M("postgres"), more("調整優先順序、結束程序、強制結束")],
            [nm("hazelminx-agent", "PID 812"), N("1%"), N("46 MB"), M("root"), more([("cap", "這是 HazelminX 自己的程序，不能動")])]])
    who = [("帳號", ""), ("怎麼登入", "hm"), ("能不能用 sudo", ""), ("上次登入", "hl"), ("", "act")]
    kept = more([("cap", "系統或服務要用這個帳號，不能動")])
    us = switch([
        ("一般帳號", tb(who, [
            [nm("tim"), "密碼、2 把 SSH 金鑰", "可以", "今天 09:15", more(["換密碼", "改群組", "停用", "刪除", ("cap", "sudo 是從群組來的，要改請按「改群組」")])],
            [nm("mei", "Mei Lin"), "密碼", "可以", "昨天 18:02", more(["換密碼", "改群組", ("取消 sudo", "E-ConfirmSudoTake"), "停用", "刪除"])],
            [nm("deploy"), "密碼、1 把 SSH 金鑰", "不行", "3 天前", more(["換密碼", "改群組", ("允許 sudo", "E-ConfirmSudoAllow"), "停用", "刪除"])],
            [nm("intern"), "密碼", "不行", "5 個月前", more(["換密碼", "改群組", "允許 sudo", ("停用", "E-ConfirmUserOff"), ("刪除", "E-ConfirmUserDelete")])],
            [nm("old-ci"), st("off", "已停用"), "不行", "沒有紀錄", more("換密碼、改群組、允許 sudo、啟用、刪除")]])),
        ("系統帳號", tb(who, [
            [nm("root"), "1 把 SSH 金鑰", "可以", "12 天前", more(["換密碼", ("cap", "root 只能換密碼")])],
            [nm("www-data"), st("off", "不能登入"), "不行", "沒有紀錄", kept],
            [nm("postfix"), st("off", "不能登入"), "不行", "沒有紀錄", kept]]) + '<p class="mute">另外 29 個由系統建立，都不能登入。</p>')], label="帳號種類") + \
        '<div>%s</div>' % btn("新增使用者", icon="plus")
    ssh = panel("SSH", onoff([("用密碼登入", "關掉後只能用金鑰，比較安全", False), ("root 直接登入", "關掉後要先用一般帳號登入", False)]) + '<div class="frow">%s</div>' % field("Port", "22") +
                '<p class="mute">誰的金鑰能進來，在 %s 管理。</p>' % a("安全 › SSH 金鑰", "E-SshKeys"))
    tm = panel("時間與名稱", '<div class="form"><div class="frow">%s%s</div>%s</div>' % (field("主機名稱", "hazel-tw-01"), select("時區", "Asia/Taipei"), onoff([("自動校時", "和 time.stdtime.gov.tw 同步，目前誤差 3 毫秒", True)])))
    lg = '<div class="log"><div class="e">12:30:44 postfix  fatal: bind 0.0.0.0 port 25: Address already in use</div><div class="d">12:30:45 systemd  postfix.service: Failed</div><div class="d">13:00:01 cron     session opened for user root</div></div>'
    body = host_head(4) + switch([("系統服務", svc), ("套件", pk), ("程序", proc), ("使用者", us), ("SSH", ssh), ("時間與名稱", tm), ("日誌", lg)], "nav", on, "系統分類")
    return shell("hosts", body)


def host_disks():
    rows = [
        [nm("系統碟", "/，ext4"), M("nvme0n1"), mini(31), N("60 / 192 GB"), st("ok", "健康"), more(["建立快照", "檢查", "調整大小"])],
        [nm("資料碟", "/mnt/data，xfs"), M("sda"), mini(83, "warn"), N("1.5 / 1.8 TB"), st("ok", "健康"), more(["搬移資料", "建立快照", "檢查", "卸載"])],
        [nm("備份碟", "還沒使用"), M("sdb"), DASH, N("4 TB"), st("warn", "有壞軌"), btn("開始使用", "sm", "格式化、組 RAID 或加密", href=link("E-DiskWizard")) + more(["檢查"])],
    ]
    use = segments([("資料庫", 38, "#5682BB", "690 GB"), ("應用資料", 17, "#AF711F", "310 GB"), ("容器映像", 10, "#B55B9A", "180 GB"), ("其他", 18, "var(--use)", "320 GB"), ("還能用", 17, "var(--raised)", "300 GB")])
    body = host_head(5, pick("新增掛載", ["本機磁碟", "網路磁碟 SMB", "網路磁碟 NFS"], cls="btn pri"), host="hazel-us-03") + fixes(
        fix("warn", "資料碟大約 19 天後會滿", "2 天前", "滿了之後 report 的資料庫會停止寫入，報表不會再更新。", "先清掉沒在用的 5 個映像和 30 天前的日誌，可以空出 214 GB。",
            btn("清出 214 GB", "pri", "先列出會刪的東西，確認後才刪", href=link("E-ConfirmClean")) + btn("搬到別顆"))) + \
        tb([("名稱", ""), ("裝置", "hl"), ("已用", ""), ("容量", "hm r"), ("健康", "hm"), ("", "act")], rows) + \
        panel("資料碟被什麼用掉", use) + \
        adv("應用資料放哪、RAID、LVM、加密", lst(
            li(ic("folder"), "新專案的資料預設放在 /mnt/data", "只影響之後新增的專案", "", btn("改位置", "sm")),
            li(ic("grid"), "把幾顆磁碟組在一起", "RAID、LVM 或加密", "", btn("開精靈", "sm", href=link("E-DiskWizard")))))
    return shell("hosts", body)


def host_network():
    rows = [
        [M("5432"), nm("shop 資料庫", "容器直接開的"), "所有人", st("warn", "對外開放"), btn("封鎖", "sm", "只留給專案內部使用", href=link("E-Confirm"))],
        [M("22"), nm("SSH"), "只有 198.51.100.0/24", st("ok", "允許"), more("修改、停用、刪除")],
        [M("80、443"), nm("網站"), "所有人", st("ok", "允許"), more("修改、停用、刪除")],
        [M("其他"), nm("沒列到的 Port"), "所有人", st("off", "擋下"), ""],
    ]
    fw = tb([("Port", ""), ("用途", ""), ("誰能連", "hm"), ("狀態", ""), ("", "act")], rows)
    nic = tb([("網卡", ""), ("IP", ""), ("流量", "hm"), ("", "act")], [
        [nm("eth0", "對外"), M("203.0.113.10"), "↓ 4.1 ↑ 1.3 MB/s", more("改 IP、停用")], [nm("eth1", "內網"), M("10.0.0.10"), "↓ 0.6 ↑ 0.9 MB/s", more("改 IP、停用")]]) + \
        panel("DNS 與路由", kv([("DNS", M("1.1.1.1、8.8.8.8")), ("預設路由", M("203.0.113.1")), ("改錯了怎麼辦", "60 秒內沒按「保留」就自動換回來")]), btn("修改", "sm"))
    body = host_head(6, btn("新增規則", "pri", icon="plus")) + switch([("防火牆", fw), ("網卡與 DNS", nic)], label="網路")
    return shell("hosts", body)


def updates():
    k = ["看改了什麼", "這版先跳過", "一律不更新"]
    rows = [
        [nm("openssl", "3.0.13 → 3.0.15"), tag("安全", True), "hazel-tw-01、hazel-us-03", "不用", more(k)],
        [nm("curl", "8.5.0 → 8.5.0-2"), tag("安全", True), "hazel-us-03", "不用", more(k)],
        [nm("linux-image", "6.8.0-45 → 6.8.0-48"), tag("安全", True), "hazel-tw-01", st("warn", "要重開機"), more(k)],
        [nm("git", "2.43.0 → 2.43.2"), tag("一般"), "hazel-tw-01、hazel-us-03", "不用", more(k)],
        [nm("vim", "9.1.0016 → 9.1.0020"), tag("一般"), "hazel-us-03", "不用", more(k)],
    ]
    pk = fixes(fix("warn", "3 個安全更新", "今天發現", "有 1 個裝完要重新開機，hazel-tw-01 上的 shop 和 wiki 會中斷約 2 分鐘。", "2 個現在裝，要重開機的排到今晚 03:00。",
                   btn("照建議安裝", "pri", href=link("E-ConfirmUpdates")) + btn("全部現在裝", href=link("E-ConfirmUpdatesAll")))) + \
        '<div class="bar">%s<span class="sp"></span>%s</div>' % (pills(chip("全部", True, 12), chip("安全", count=3), chip("要重開機", count=1)), pick("依套件看", ["依主機看"])) + \
        tb([("套件", ""), ("種類", ""), ("主機", "hm"), ("重開機", "hl"), ("", "act")], rows)
    im = tb([("映像", ""), ("用在", "hm"), ("", "act")], [
        [nm("postgres", "16.4 → 16.6"), a("shop", "E-Project"), btn("更新", "sm", href=link("E-ConfirmDbUpgrade")) + more(k)], [nm("outline", "0.80 → 0.81"), a("wiki", "E-Project"), btn("更新", "sm", href=link("E-ConfirmOutline")) + more(k)]])
    hx = panel("HazelminX", kv([("目前", "1.4.2"), ("新版", "1.5.0，加入自動回滾"), ("更新時", "網站不受影響，管理畫面會中斷約 30 秒"), ("失敗的話", "自動換回 1.4.2")]) + '<div>%s</div>' % btn("更新到 1.5.0", "pri", href=link("E-ConfirmPlatform")))
    body = head("更新", desc="2 台主機有 12 個更新。hazel-jp-02 沒有回應，先跳過。",
                actions=btn("維護時段", icon="clock", tip="每天 03:00 到 05:00") + btn("重新檢查")) + switch([("系統套件 12", pk), ("容器映像 2", im), ("HazelminX 1", hx)], "tab", 0, "更新種類")
    return shell("updates", body)


# ================================================================ 備份

BK_TABS = [("項目", link("E-Backups")), ("目的地", link("E-BackupDest")), ("紀錄", link("E-BackupHistory"))]
BK_MORE = ["立刻備份", "還原", "修改", "停用", "刪除"]


def backups():
    rows = [
        [nm("shop", "專案與資料庫", "E-BackupItem"), "每天 03:00", st("ok", "今天 03:00"), "公司 S3", more(BK_MORE)],
        [nm("report", "專案與資料庫", "E-BackupItem"), "每天 03:30", st("ok", "今天 03:30"), "公司 S3", more(BK_MORE)],
        [nm("blog", "專案", "E-BackupItem"), "每週二", st("ok", "5 天前"), "公司 S3", more(BK_MORE)],
        [nm("mail-relay", "專案", "E-BackupItem"), "每天 03:15", st("ok", "今天 03:15"), "公司 S3", more(BK_MORE)],
        [nm("HazelminX 設定", "平台本身", "E-BackupItem"), "每天 04:00", st("ok", "今天 04:00"), "公司 S3、NAS", more(BK_MORE)],
        [nm("wiki", "專案與資料庫"), DASH, st("warn", "沒有備份"), DASH, btn("開始備份", "sm", href=link("E-BackupNew"))],
    ]
    body = head("備份", desc="5 樣有備份，1 樣還沒有。", actions=btn("新增備份", "pri", href=link("E-BackupNew"), icon="plus")) + tabs(BK_TABS, 0) + fixes(
        fix("warn", "wiki 還沒有備份", "3 天前新增", "資料只存在 hazel-tw-01，主機壞了就救不回來。", "和其他專案一樣，每天 03:00 存到公司 S3，留 14 份。",
            btn("照建議開始", "pri") + btn("自己設定", href=link("E-BackupNew")))) + \
        pills(chip("全部", True, 6), chip("沒備份", count=1), chip("失敗", count=0)) + \
        tb([("備什麼", ""), ("多久一次", "hm"), ("上次", ""), ("存在哪", "hl"), ("", "act")], rows)
    return shell("backup", body)


def backup_new():
    body = head("新增備份", [("備份", link("E-Backups")), ("新增", "")], desc="最後一步，按下建立就開始。") + stepbar(["備什麼", "存哪裡", "多久一次"], 2, ["wiki 的檔案和資料", "公司 S3"]) + \
        panel("多久一次", '<div class="form">%s<div class="frow">%s%s</div>%s</div>' % (
            choices([("每天*", "凌晨 03:00"), ("每週", "週日凌晨"), ("自己設定", "選時間，或用 Cron 寫法")]),
            select("時間", "03:00", "這時候流量最少"), select("留幾份", "最近 14 份", "更舊的會自動刪掉"),
            adv("加密、壓縮、限速、資料一致", onoff([
                ("加密", "只有這個 HazelminX 能打開", True), ("壓縮", "大約省下一半空間", True), ("限制上傳速度", "避免備份時網站變慢", False),
                ("備份時暫停寫入", "資料最完整，但 wiki 會有約 10 秒不能存檔", False)])))) + \
        panel("建立之後", kv([("第一次", "現在就先備一份，大約 2 分鐘"), ("之後", "每天 03:00"), ("大概會用", "15 GB")])) + \
        foot(btn("上一步"), btn("建立", "pri", href=link("E-Backups")))
    return shell("backup", body, narrow=True)


def backup_dest():
    rows = [
        [nm("公司 S3", "s3.ap-northeast-1，hazelnut-backup"), "S3", N("412 GB"), st("ok", "今天 03:41"), more("測試連線、換金鑰、限制能用的主機、移除")],
        [nm("NAS", "sftp://nas.hazelnut.lan/backup"), "SFTP", N("1.2 / 8 TB"), st("ok", "今天 04:02"), more("測試連線、換密碼、限制能用的主機、移除")],
        [nm("舊的 Google Drive", "沒有備份在用"), "Google Drive", DASH, st("warn", "授權過期"), btn("重新授權", "sm") + more("移除")],
    ]
    body = head("備份", desc="3 個存放的地方，1 個授權過期。", actions=btn("新增目的地", "pri", icon="plus")) + tabs(BK_TABS, 1) + \
        tb([("名稱", ""), ("種類", "hm"), ("已用", "hm r"), ("上次測試", ""), ("", "act")], rows)
    return shell("backup", body)


REC_MORE = ["下載", "檢查完整性", "試還原到空的地方", "刪除"]


def backup_history():
    rb = btn("還原", "sm", href=link("E-Restore")) + more(REC_MORE)
    rows = [
        [nm("HazelminX 設定"), "今天 04:00", N("38 MB"), st("ok", "完成"), rb],
        [nm("report"), "今天 03:30", N("1.4 GB"), st("ok", "完成"), rb],
        [nm("shop"), "今天 03:00", N("22.6 GB"), st("ok", "完成"), rb],
        [nm("shop"), "昨天 03:00", N("22.4 GB"), st("ok", "完成"), rb],
        [nm("blog"), "11/24 03:00", N("3.1 GB"), st("ok", "完成"), rb],
    ]
    body = head("備份", desc="最近 7 天都成功。") + tabs(BK_TABS, 2) + \
        '<div class="bar">%s<span class="sp"></span>%s%s</div>' % (pills(chip("全部", True), chip("失敗", count=0)), pick("全部項目", ["shop", "report", "blog", "HazelminX 設定"]), pick("最近 7 天", ["最近 30 天", "全部時間"])) + \
        tb([("項目", ""), ("時間", ""), ("大小", "hm r"), ("結果", "hm"), ("", "act")], rows)
    return shell("backup", body)


def restore():
    over = lst(
        li(st("warn", ""), "shop 的資料庫", "今天 03:00 之後的 214 筆訂單會不見"),
        li(st("warn", ""), "上傳的檔案", "今天 03:00 之後新增的 38 個檔案會不見"),
        li(st("ok", ""), "變數與設定", "和現在一樣，不會變"))
    body = head("還原 shop", [("備份", link("E-Backups")), ("紀錄", link("E-BackupHistory")), ("還原", "")], desc="還沒開始，現在離開什麼都不會變。") + \
        stepbar(["選哪份", "還原到哪", "會蓋掉什麼", "確認"], 2, ["今天 03:00", "原本的位置"]) + \
        panel("會被蓋掉的", over, pad=False) + \
        note("", "還原前會先把現在的狀態也備一份。還原錯了，可以再換回來。") + \
        panel("不想蓋掉？", lst(
            li(ic("server"), "還原到另一個地方", "放在旁邊對照，現在的 shop 繼續跑", "", btn("改放別處", "sm")),
            li(ic("file"), "只拿回幾個檔案", "從這份備份裡挑", "", btn("挑檔案", "sm"))), pad=False) + \
        foot(btn("上一步"), btn("下一步", "pri", href=link("E-ConfirmRestore")), hint="shop 會暫停約 8 分鐘")
    return shell("backup", body, narrow=True)


# ================================================================ 監控

def problems():
    body = head("監控", desc="4 件事要處理，最嚴重的在最上面。") + tabs(more_pages.MON_TABS, 0) + \
        pills(chip("未處理", True, 4), chip("已知道", count=1), chip("全部", count=23)) + fixes(
            fix("dng", a("hazel-jp-02 沒有回應", "E-Problem"), "12 分鐘前", "blog 可能打不開。", "先重新連線，連不上再照步驟檢查。", btn("重新連線", "pri") + btn("看步驟", href=link("E-Problem")) + more(SNOOZE)),
            fix("dng", a("shop 部署失敗", "E-Deploy"), "38 分鐘前", "網站沒有中斷，跑的還是上一版。", "先更新資料庫，再部署一次。", btn("更新並重試", href=link("E-JobShop")) + more(SNOOZE)),
            fix("warn", a("hazel-us-03 的資料碟用了 83%", "E-HostDisks"), "2 天前", "大約 19 天後會滿。", "清掉沒在用的映像和舊日誌，可以空出 214 GB。", btn("清出空間", href=link("E-HostDisks")) + more(SNOOZE)),
            fix("warn", a("wiki 沒有備份", "E-Backups"), "3 天前", "資料只存在一台主機上。", "每天 03:00 存到公司 S3。", btn("開始備份", href=link("E-BackupNew")) + more(SNOOZE)))
    return shell("monitor", body)


def problem():
    body = head("hazel-jp-02 沒有回應", [("監控", link("E-Problems")), ("問題", "")], badge=st("dng", "12 分鐘"),
                desc="比較像是 HazelminX 代理停了：機器還回應 ping，但 SSH 連不上。",
                actions=btn("重新連線", "pri") + more(SNOOZE)) + \
        panel("照順序試", lst(
            li(no(1), "看主機還活著嗎", "到主機商的後台確認電源和網路", "", btn("打開主機", "sm", href=link("E-HostOffline"))),
            li(no(2), "確認 blog 還能不能看", "從外面打開網站", "", btn("打開網站", "sm"))), pad=False) + \
        '<div class="grid2 eq">%s%s</div>' % (
            panel("影響", lst(
                li(st("off", ""), a("blog", "E-Project"), "不確定還在不在運作"),
                li(st("ok", ""), "其他 4 個專案", "不在這台上，沒有影響")), pad=False),
            panel("經過", lst(
                li(st("off", ""), "Mei 看過了", "", "14:35"), li(st("ok", ""), "通知了 Tim 和 Mei", "Email", "14:31"),
                li(st("dng", ""), "收不到回報", "", "14:29")), pad=False)) + \
        adv("最後回報、連線測試的原始結果", kv([("最後回報", "今天 14:29:12"), ("ping", "有回應，38 毫秒"), ("SSH", M("connect to port 22: Connection refused"))]), "證據")
    return shell("monitor", body)


# ================================================================ 全站共用

def confirm():
    m = modal("封鎖 5432 對外連線？",
              kv([("會改什麼", "hazel-tw-01 的防火牆多一條規則，擋掉外面連 5432"),
                  ("不受影響", "shop 的 web 和 worker，它們走內部網路"),
                  ("會斷線", "1 個外部連線：" + M("198.51.100.77")),
                  ("反悔的話", "10 秒內按「復原」，之後在「網路」刪掉規則")]) +
              adv("看會寫進主機的內容", '<div class="code"><span class="add">+ deny in on eth0 to any port 5432 proto tcp</span></div>', "前後差異"),
              btn("取消", href=link("E-HostNetwork")) + btn("封鎖", "pri", href=link("E-Exposed")))
    return over(host_network(), m)


def confirm_danger():
    """刪了救不回來的才用這一種：先說會失去什麼，再要求輸入名稱。"""
    m = modal("移除 wiki 和它的資料？",
              note("dng", "wiki 沒有備份。刪掉之後，412 篇文件救不回來。") +
              kv([("會刪掉", "2 個服務、2.1 GB 資料、wiki.hazelnut.tw 的設定"), ("不受影響", "同一台上的 shop"), ("還有誰在用", "Mei 今天 11:38 開過")]) +
              field("輸入 wiki 確認", "wi", "這樣才不會按錯"),
              btn("先備份一份", "pri", "備份完會再回來這裡", href=link("E-BackupNew")) + btn("取消", href=link("E-Projects")) + btn("刪除", "off", "名稱輸入完才能按"))
    return over(projects(), m)


def job():
    steps = "".join('<div class="jstep%s">%s<span>%s</span><span class="when">%s</span></div>' % s for s in [
        ("", st("ok", ""), "抓取程式碼", "8 秒"), ("", st("ok", ""), "建置映像", "1 分 02 秒"),
        ("", st("run", ""), "啟動新版並檢查", "進行中"), (" no", st("off", ""), "切換流量", ""), (" no", st("off", ""), "停掉舊版", "")])
    m = modal("部署 report",
              '<div><b>第 3 步，共 5 步</b><p class="mute">已經 1 分 24 秒，大約還要 1 分鐘。</p></div>' +
              '<div class="joblist">%s</div>' % steps +
              '<div class="log"><div class="d">啟動 web（新版）…</div><div class="d">等待健康檢查 2 / 3</div></div>' +
              '<p class="mute">可以關掉這裡去做別的事，完成時右上角會通知你。如果失敗，會自動回到上一版。</p>',
              btn("取消部署", tip="停止部署，舊版不受影響") + btn("完整輸出", href=link("E-Deploy")) + btn("在背景繼續", "pri", href=link("E-Projects")), "drawer")
    return over(projects(), m, right=True)


def search():
    acts = "".join([
        '<div class="li row cur">%s<div class="tx"><b>重啟 shop</b><span>滾動重啟，網站不中斷</span></div><kbd>↵</kbd></div>' % ic("up"),
        li(ic("up"), a("部署 shop", "E-ConfirmDeploy"), "main 的最新版"), li(ic("term"), a("看 shop 的日誌", "E-ProjectLogs"), "最近 1 小時")])
    res = "".join([
        li(ic("box"), a("shop", "E-Project"), "專案，hazel-tw-01", "", st("ok", "運作中")),
        li(ic("globe"), a("shop.hazelnut.tw", "E-Site"), "網站，指到 shop", "", st("ok", "正常")),
        li(ic("grid"), a("shop-web-1", "E-Container"), "容器，hazel-tw-01", "", st("ok", "運作中")),
        li(ic("save"), a("shop 的備份", "E-BackupItem"), "備份，每天 03:00", "", st("ok", "今天 03:00"))])
    m = ('<div class="modal wide" role="dialog" aria-label="搜尋"><div class="mb" style="padding:14px 14px 8px"><div class="inp">%s重啟 shop<span class="sp"></span><kbd>esc</kbd></div></div>'
         '<div class="mb" style="padding:4px 24px"><span class="mute">可以直接做</span></div><div class="list">%s</div>'
         '<div class="mb" style="padding:12px 24px 4px"><span class="mute">找到的東西</span></div><div class="list">%s</div>'
         '<div class="mf" style="justify-content:flex-start"><span class="mute"><kbd>↑</kbd> <kbd>↓</kbd> 選擇　<kbd>↵</kbd> 執行或打開</span></div></div>') % (ic("search"), acts, res)
    return over(home(), m)


def help_panel():
    m = modal("說明",
              '<label class="search" style="width:100%%">%s<span>想做什麼？例如「換網址」</span></label>' % ic("search") +
              panel("在這一頁可以", lst(
                  li(ic("plus"), "把新的應用放上來", "", "", btn("帶我做", "sm", href=link("E-ProjectNew1"))),
                  li(ic("clock"), "回到之前的版本", "", "", btn("帶我做", "sm", href=link("E-ProjectDeploys"))),
                  li(ic("globe"), "換網址或加 HTTPS", "", "", btn("帶我做", "sm", href=link("E-SiteNew")))), pad=False) +
              panel("這些字是什麼意思", kv([
                  ("專案", "你放上來的一個應用，可以有好幾個服務"), ("映像", "打包好的程式，主機照著它跑"), ("副本", "同一個服務同時跑幾份，壞一份還有別份"), ("Port", "服務對外的門號，例如 443 是網站")])) +
              panel("鍵盤", kv([("<kbd>⌘K</kbd>", "搜尋，或直接打要做的事"), ("<kbd>⌘S</kbd>", "儲存"), ("<kbd>?</kbd>", "打開這裡")])),
              btn("使用手冊") + btn("回報問題"), "drawer")
    return over(projects(), m, minh=940, right=True)


# ================================================================ 畫板表

SCREENS = [
    # 名稱, 標題, 函式, 列
    ("E-Home", "首頁", home, "首頁與共用"),
    ("E-HomeEmpty", "首頁 · 還沒有主機", home_empty, "首頁與共用"),
    ("E-Search", "搜尋", search, "首頁與共用"),
    ("E-Confirm", "變更確認", confirm, "首頁與共用"),
    ("E-ConfirmDanger", "變更確認 · 救不回來的", confirm_danger, "首頁與共用"),
    ("E-Help", "說明", help_panel, "首頁與共用"),
    ("E-Job", "工作面板", job, "首頁與共用"),
    ("E-Projects", "專案清單", projects, "專案"),
    ("E-ProjectNew1", "新增專案 · 來源", project_new1, "專案"),
    ("E-RepoPicker", "挑選 GitHub 倉庫", repo_picker, "專案"),
    ("E-ProjectNew2", "新增專案 · 設定", project_new2, "專案"),
    ("E-ProjectNew3", "新增專案 · 檢查並部署", project_new3, "專案"),
    ("E-Project", "專案 · 概況", project, "專案詳細"),
    ("E-ProjectDeploys", "專案 · 部署", project_deploys, "專案詳細"),
    ("E-ProjectVars", "專案 · 變數", project_vars, "專案詳細"),
    ("E-ProjectLogs", "專案 · 日誌", project_logs, "專案詳細"),
    ("E-ProjectSettings", "專案 · 設定", project_settings, "專案詳細"),
    ("E-Hosts", "主機清單", hosts, "主機"),
    ("E-HostNew", "新增主機", host_new, "主機"),
    ("E-Host", "主機 · 概況", host, "主機"),
    ("E-HostOffline", "主機沒有回應", host_offline, "主機"),
    ("E-Containers", "容器", containers, "主機"),
    ("E-HostFiles", "主機 · 檔案", host_files, "主機詳細"),
    ("E-HostSystem", "主機 · 系統", host_system, "主機詳細"),
    ("E-HostProcs", "主機 · 系統 · 程序", lambda: host_system(2), "主機詳細"),
    ("E-HostUsers", "主機 · 系統 · 使用者", lambda: host_system(3), "主機詳細"),
    ("E-HostDisks", "主機 · 磁碟", host_disks, "主機詳細"),
    ("E-HostNetwork", "主機 · 網路", host_network, "主機詳細"),
    ("E-Updates", "更新", updates, "主機詳細"),
    ("E-Backups", "備份 · 項目", backups, "備份"),
    ("E-BackupNew", "新增備份", backup_new, "備份"),
    ("E-BackupDest", "備份 · 目的地", backup_dest, "備份"),
    ("E-BackupHistory", "備份 · 紀錄", backup_history, "備份"),
    ("E-Restore", "還原", restore, "備份"),
    ("E-Problems", "監控 · 問題", problems, "監控"),
    ("E-Problem", "問題詳細", problem, "監控"),
]
# 第二批：需要主機標題列的兩頁在這裡把 host_head 傳進去。
for _name, _title, _fn, _row in more_pages.MORE:
    if _name in ("E-HostTerminal", "E-HostSettings"):
        _fn = (lambda f: lambda: f(host_head))(_fn)
    SCREENS.append((_name, _title, _fn, _row))
# 第三批：ia.md 寫到會連過去、前兩批還沒畫的頁面。
for _name, _title, _fn, _row, _hh in finish_pages.FINISH:
    if _hh:
        _fn = (lambda f: lambda: f(host_head))(_fn)
    SCREENS.append((_name, _title, _fn, _row))

# 側欄收合：和首頁是同一頁，只差側欄。
SCREENS.append(("E-NavFolded", "側欄收合", lambda: folded(home()), "登入與狀態"))

# 第四批：每個動作自己的確認框與進度面板。
SCREENS += confirm_pages.boards({_n: _f for _n, _t, _f, _r in SCREENS})

W, XSTEP, GAP = 1440, 1960, 160


def measure(render):
    from playwright.sync_api import sync_playwright
    hs = {}
    with sync_playwright() as p:
        b = p.chromium.launch()
        pg = b.new_page(viewport={"width": W, "height": 900})
        for name, _, _, _ in SCREENS:
            pg.goto("file://%s/%s-light.html" % (render, name))
            pg.wait_for_timeout(200)
            hs[name] = pg.evaluate("document.documentElement.scrollHeight")
        b.close()
    return hs


def canvas(hs):
    boards, notes, order = {}, {}, []
    rows = []
    for name, title, _, row in SCREENS:
        if not rows or rows[-1][0] != row:
            rows.append((row, []))
        rows[-1][1].append((name, title))
    y = 0
    for i, (row, items) in enumerate(rows):
        notes["e-row-%d" % i] = {"fill": "blue", "page": "redesign", "text": row, "w": 360, "x": -480, "y": y}
        for j, (name, title) in enumerate(items):
            boards[name + ".dc.html"] = {"expand": "fill", "h": hs[name], "is_interactive": True, "page": "redesign",
                                         "title": title, "w": W, "x": j * XSTEP, "y": y}
            order.append(name + ".dc.html")
        y += max(hs[n] for n, _ in items) + GAP
    notes["e-intro"] = {"fill": "yellow", "page": "redesign", "w": 520, "x": 0, "y": -300,
                        "text": "方向 E：照 design/redesign/ia.md 從頭畫的版面。側欄 9 個入口，一頁只做一件事、只有一個主按鈕。清單裡的頁面都畫了，共 %d 張。擴充功能的畫板假設那一項已經開啟。主機、專案和數字都是示例資料。" % len(SCREENS) + ""}
    return {"page": {"id": "redesign", "name": "方向 E 重新設計"}, "boards": boards, "notes": notes, "order": order}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--render-dir", required=True)
    ap.add_argument("--measure", action="store_true")
    args = ap.parse_args()
    out = os.path.join(OUT, "screens")
    render = os.path.abspath(args.render_dir)
    os.makedirs(out, exist_ok=True)
    os.makedirs(render, exist_ok=True)
    bodies = {}
    for name, title, fn, _ in SCREENS:
        reset_ids()
        bodies[name] = fn()
        for theme in ("dark", "light"):
            with open(os.path.join(render, "%s-%s.html" % (name, theme)), "w", encoding="utf-8") as f:
                f.write(plain_html("HazelminX " + title, bodies[name], theme))
    hs = measure(render) if args.measure else dict((n, 900) for n, _, _, _ in SCREENS)
    for name, title, _, _ in SCREENS:
        with open(os.path.join(out, name + ".dc.html"), "w", encoding="utf-8") as f:
            f.write(dc_wrap("HazelminX " + title, bodies[name], W, hs[name]))
    if args.measure:
        with open(os.path.join(OUT, "canvas.json"), "w", encoding="utf-8") as f:
            json.dump(canvas(hs), f, ensure_ascii=False, indent=1)
    print("built", len(SCREENS), "boards →", os.path.abspath(out), "| measured" if args.measure else "")


if __name__ == "__main__":
    main()
