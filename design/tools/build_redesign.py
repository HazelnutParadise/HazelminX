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

import redesign_finish as finish_pages
import redesign_more as more_pages
from redesign_ui import (a, btn, chart, chip, dc_wrap, field, head, ic, kv, li, link, meter, mini, modal, more, nm, note,
                         opts, panel, plain_html, select, shell, st, stats, stepbar, table, tabs)

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "..", "redesign")


# ================================================================ 首頁

def home():
    todo = "".join([
        li(st("dng", ""), "hazel-jp-02 沒有回應", "上面有 1 個專案：blog", "12 分鐘前", btn("查看", "sm", href=link("E-Problem"))),
        li(st("dng", ""), "shop 部署失敗", "舊版還在運作，網站沒有中斷", "38 分鐘前", btn("查看", "sm", href=link("E-ProjectDeploys"))),
        li(st("warn", ""), "wiki 沒有備份", "資料只存在 hazel-tw-01", "", btn("設定", "sm", "設定這個專案的備份", href=link("E-BackupNew"))),
    ])
    busy = table(
        [("主機", ""), ("CPU", ""), ("記憶體", "hm"), ("磁碟", "hm")],
        [[nm("hazel-tw-01", board="E-Host"), mini(71, "warn"), mini(62), mini(48)],
         [nm("hazel-us-03", board="E-Host"), mini(24), mini(41), mini(83, "warn")]])
    recent = "".join([
        li(st("dng", ""), "部署 shop", "Tim · 失敗", "38 分鐘前"),
        li(st("ok", ""), "備份 report", "排程 · 完成", "2 小時前"),
        li(st("ok", ""), "更新 hazel-us-03 的 4 個套件", "Mei · 完成", "昨天"),
    ])
    body = head("午安，Tim", desc="3 件事要處理。") + stats([
        ("主機", "2<small> / 3 台正常</small>", "1 台沒有回應", link("E-Hosts")),
        ("專案", "3<small> / 5 個運作中</small>", "1 個部署失敗", link("E-Projects")),
        ("備份", "4<small> / 5 個有備份</small>", "上次 2 小時前", link("E-Backups")),
        ("更新", "3<small> 個安全更新</small>", "2 台主機", link("E-Updates")),
    ]) + panel("要處理的事", '<div class="list">%s</div>' % todo, a("全部問題", "E-Problems"), pad=False) + \
        '<div class="grid2 eq">%s%s</div>' % (
            panel("最忙的主機", busy, pad=False),
            panel("最近的活動", '<div class="list">%s</div>' % recent, a("全部", "E-Audit"), pad=False))
    return shell("home", body)


def home_empty():
    steps = "".join([
        li('<span class="chip on">1</span>', "加一台主機", "在主機上貼一行指令就好", "", btn("新增主機", "pri sm", href=link("E-HostNew"))),
        li('<span class="chip">2</span>', "部署第一個專案", "從 GitHub、範本或 Compose 檔", "", btn("新增專案", "sm off", "先加主機")),
        li('<span class="chip">3</span>', "設定備份", "決定存到哪、多久一次", "", btn("設定", "sm off", "先加主機")),
    ])
    body = head("歡迎使用 HazelminX", desc="照這三步，把第一個服務放上去。") + panel("", '<div class="list">%s</div>' % steps, pad=False)
    return shell("home", body, narrow=True, jobs=0)


# ================================================================ 專案

PROJ_TABS = [("概況", link("E-Project")), ("部署", link("E-ProjectDeploys")), ("變數", link("E-ProjectVars")),
             ("日誌", link("E-ProjectLogs")), ("設定", link("E-ProjectSettings"))]


def proj_head(on, actions=None):
    acts = actions if actions is not None else btn("部署", "pri", "部署 main 分支的最新版", href=link("E-Confirm")) + more("重啟、停止、複製到新環境")
    return head("shop", [("專案", link("E-Projects")), ("shop", "")], actions=acts,
                badge=st("warn", "部署失敗") + '<span class="chip">正式環境 %s</span>' % ic("down")) + tabs(PROJ_TABS, on)


def projects():
    rows = [
        [nm("shop", "GitHub · hazelnut/shop", "E-Project"), st("warn", "部署失敗"), "hazel-tw-01", '<span class="mono">shop.hazelnut.tw</span>', "38 分鐘前", more()],
        [nm("wiki", "範本 · Outline", "E-Project"), st("ok", "運作中"), "hazel-tw-01", '<span class="mono">wiki.hazelnut.tw</span>', "3 天前", more()],
        [nm("report", "GitHub · hazelnut/report", "E-Project"), st("ok", "運作中"), "hazel-us-03", '<span class="mono">report.hazelnut.tw</span>', "昨天", more()],
        [nm("blog", "範本 · Ghost", "E-Project"), st("off", "主機沒回應"), "hazel-jp-02", '<span class="mono">blog.hazelnut.tw</span>', "2 週前", more()],
        [nm("mail-relay", "Compose 檔", "E-Project"), st("off", "已停止"), "hazel-us-03", '<span class="mute">沒有網址</span>', "1 個月前", more()],
    ]
    body = head("專案", desc="你放到主機上的應用。", actions=btn("新增專案", "pri", href=link("E-ProjectNew1"), icon="plus")) + \
        '<div class="pills">%s%s%s</div>' % (chip("全部", True, 5), chip("有問題", count=2), chip("已停止", count=1)) + \
        panel("", table([("名稱", ""), ("狀態", ""), ("主機", "hm"), ("網址", "hl"), ("上次部署", "hm"), ("", "act")], rows), pad=False)
    return shell("projects", body)


def project_new1():
    body = head("新增專案", [("專案", link("E-Projects")), ("新增", "")]) + stepbar(["來源", "設定", "檢查並部署"], 0) + \
        panel("程式從哪裡來", opts([
            ("git", "GitHub", "挑一個倉庫，之後推送就能自動部署"),
            ("grid", "範本", "現成的應用，例如 WordPress、Ghost"),
            ("file", "Compose 檔", "上傳或貼上 docker-compose.yml"),
            ("box", "映像", "直接跑一個現成的映像"),
        ]) + field("倉庫", '%shazelnut/report<span class="sp"></span><span class="mute">main</span>' % ic("git")) +
            '<div class="bar">%s<span class="mute">找到 1 個 Compose 檔：<span class="mono">compose.yml</span></span></div>' % btn("換一個", "sm", href=link("E-RepoPicker"))) + \
        '<p class="mute">想裝現成的應用？%s</p>' % a("看範本目錄", "E-Templates") + \
        '<div class="foot">%s%s</div>' % (btn("取消", href=link("E-Projects")), btn("下一步", "pri", href=link("E-ProjectNew2")))
    return shell("projects", body, narrow=True)


def repo_picker():
    rows = [
        [nm("hazelnut/report", "3 天前更新"), '<span class="chip">私人</span>', btn("選這個", "sm pri")],
        [nm("hazelnut/shop", "38 分鐘前更新"), '<span class="chip">私人</span>', btn("選這個", "sm")],
        [nm("hazelnut/landing", "2 個月前更新"), '<span class="chip">公開</span>', btn("選這個", "sm")],
    ]
    m = modal("挑選倉庫",
              '<div class="bar"><span class="chip on">%shazelnut %s</span><div class="search" style="flex:1">%s<span>搜尋倉庫</span></div></div>' % (ic("git"), ic("down"), ic("search")) +
              table([("倉庫", ""), ("", "hm"), ("", "act")], rows) +
              '<a class="mute" href="#">改用網址手動輸入</a>',
              btn("取消"), "wide")
    return shell("projects", project_new1_body_dim(), overlay='<div class="scrim">%s</div>' % m, narrow=True, minh=820)


def project_new1_body_dim():
    return head("新增專案", [("專案", link("E-Projects")), ("新增", "")]) + stepbar(["來源", "設定", "檢查並部署"], 0)


def project_new2():
    body = head("新增專案", [("專案", link("E-Projects")), ("新增", "")]) + stepbar(["來源", "設定", "檢查並部署"], 1) + \
        panel("基本設定", '<div class="form">%s<div class="frow">%s%s</div>%s</div>' % (
            field("名稱", "report"),
            select("主機", "hazel-us-03", "CPU 24%，記憶體 41%"),
            select("環境", "正式環境"),
            field("變數", '<span class="mute">%s 把 .env 拖到這裡，或貼上內容</span>' % ic("up"), "已讀到 6 個變數，其中 2 個是機密", ph=True))) + \
        panel("網址", '<div class="form">%s</div>' % field("網址", "report.hazelnut.tw", "HTTPS 會自動申請。也可以之後再設。", mono=True) +
              '<div class="adv">%s進階：Port、資料位置、資源上限、網路</div>' % ic("right")) + \
        '<div class="foot">%s%s</div>' % (btn("上一步", href=link("E-ProjectNew1")), btn("下一步", "pri", href=link("E-ProjectNew3")))
    return shell("projects", body, narrow=True)


def project_new3():
    checks = "".join([
        li(st("ok", ""), "Compose 檔可以用", "2 個服務：web、db"),
        li(st("ok", ""), "主機資源足夠", "需要約 1.2 GB 記憶體，剩 4.7 GB"),
        li(st("ok", ""), "網址已指到這台主機", "report.hazelnut.tw → 203.0.113.30"),
        li(st("warn", ""), "db 的 Port 5432 會對外開放", "建議只給專案內部用", "", btn("改成內部", "sm")),
    ])
    body = head("新增專案", [("專案", link("E-Projects")), ("新增", "")]) + stepbar(["來源", "設定", "檢查並部署"], 2) + \
        panel("檢查結果", '<div class="list">%s</div>' % checks, pad=False) + \
        panel("會做的事", kv([("來源", '<span class="mono">hazelnut/report</span> · main'), ("放到", "hazel-us-03 · 正式環境"),
                           ("網址", '<span class="mono">https://report.hazelnut.tw</span>'), ("預計", "約 3 分鐘")])) + \
        '<div class="foot">%s%s</div>' % (btn("上一步", href=link("E-ProjectNew2")), btn("部署", "pri", href=link("E-Job")))
    return shell("projects", body, narrow=True)


def project():
    svc = table(
        [("服務", ""), ("狀態", ""), ("CPU", "hm"), ("記憶體", "hm"), ("", "act")],
        [[nm("web", "3 個副本", "E-Service"), st("ok", "運作中"), mini(38), mini(52), more("重啟、看日誌、開終端機")],
         [nm("worker"), st("ok", "運作中"), mini(12), mini(30), more("重啟、看日誌、開終端機")],
         [nm("db", "PostgreSQL 16"), st("ok", "運作中"), mini(9), mini(44), more("重啟、看日誌、開終端機")]])
    body = proj_head(0) + note("warn", "38 分鐘前的部署失敗了，目前跑的還是上一版。%s" % a("看原因", "E-ProjectDeploys")) + \
        '<div class="grid2"><div class="stack">%s</div><div class="stack">%s%s</div></div>' % (
            panel("服務", svc, pad=False),
            panel("基本資料", kv([("網址", a('<span class="mono">shop.hazelnut.tw</span>', "E-Site")), ("主機", a("hazel-tw-01", "E-Host")),
                              ("來源", '<span class="mono">hazelnut/shop</span> · main'), ("自動部署", "推送時")])),
            panel("目前的版本", kv([("版本", '<span class="mono">a41c9e2</span>'), ("說明", "修正結帳金額四捨五入"), ("部署", "昨天 16:20 · Mei")])))
    return shell("projects", body)


def project_deploys():
    rows = [
        ['<span class="mono">7be2f10</span>', nm("加入優惠券欄位", "Tim"), st("dng", "失敗"), "38 分鐘前", "1 分 12 秒", btn("看原因", "sm", href=link("E-Deploy"))],
        ['<span class="mono">a41c9e2</span>', nm("修正結帳金額四捨五入", "Mei"), st("ok", "使用中"), "昨天 16:20", "2 分 40 秒", ""],
        ['<span class="mono">19d07aa</span>', nm("更新商品頁樣式", "Tim"), st("off", "已換掉"), "3 天前", "2 分 55 秒", btn("回到這版", "sm", "把服務換回這個版本")],
        ['<span class="mono">c2e88b4</span>', nm("升級付款套件", "Mei"), st("off", "已換掉"), "上週五", "3 分 08 秒", btn("回到這版", "sm", "把服務換回這個版本")],
    ]
    fail = panel("7be2f10 為什麼失敗", note("dng", "web 啟動後沒有通過健康檢查，新版沒有上線。") +
                 '<div class="log"><div class="d">14:02:11 建置完成</div><div class="d">14:02:40 啟動 web（新版）</div>'
                 '<div class="e">14:03:10 Error: relation "coupons" does not exist</div><div class="w">14:03:23 健康檢查失敗 3 次，停止新版</div>'
                 '<div class="d">14:03:23 舊版繼續服務</div></div>',
                 btn("完整輸出", "sm") + btn("再試一次", "sm"))
    body = proj_head(1) + fail + \
        panel("部署紀錄", table([("版本", "hm"), ("說明", ""), ("結果", ""), ("時間", "hm"), ("花費", "hl"), ("", "act")], rows), pad=False)
    return shell("projects", body)


def project_vars():
    dots = '<span class="mono mute">••••••••</span>'
    rows = [
        ['<span class="mono">DATABASE_URL</span>', dots, "web、worker", more("顯示、修改、刪除")],
        ['<span class="mono">STRIPE_SECRET</span>', dots, "web", more("顯示、修改、刪除")],
        ['<span class="mono">SITE_NAME</span>', '<span class="mono">榛果小舖</span>', "web", more("修改、刪除")],
        ['<span class="mono">LOG_LEVEL</span>', '<span class="mono">info</span>', "全部", more("修改、刪除")],
        ['<span class="mono">SMTP_HOST</span>', '<span class="mono">mail.hazelnut.tw</span>', "worker", more("修改、刪除")],
    ]
    body = proj_head(2, btn("新增變數", "pri", icon="plus") + btn("上傳 .env", tip="用檔案一次更新多個變數")) + \
        '<div class="pills">%s%s%s</div>' % (chip("這個環境", True, 5), chip("各環境共用", count=3), chip("機密", count=2)) + \
        panel("", table([("名稱", ""), ("值", ""), ("用在", "hm"), ("", "act")], rows), pad=False) + \
        '<p class="mute">修改後要重新部署才會生效。</p>'
    return shell("projects", body)


def project_logs():
    lines = [
        ("d", "14:21:03 web    GET /products 200 38ms"), ("d", "14:21:04 web    GET /cart 200 22ms"),
        ("w", "14:21:09 web    慢查詢 812ms SELECT * FROM orders WHERE …"), ("d", "14:21:11 worker 寄出訂單通知 #20418"),
        ("e", "14:21:15 web    POST /checkout 500 TypeError: amount is undefined"), ("d", "14:21:16 web    GET /health 200 2ms"),
        ("d", "14:21:20 web    GET /products/41 200 41ms"), ("d", "14:21:27 worker 寄出訂單通知 #20419"),
    ]
    log = '<div class="log">%s</div>' % "".join('<div class="%s">%s</div>' % l for l in lines)
    body = proj_head(3, "") + \
        '<div class="bar"><div class="pills">%s%s%s%s</div><span class="sp"></span><div class="search">%s<span>搜尋日誌</span></div>%s</div>' % (
            chip("全部服務", True), chip("web"), chip("worker"), chip("db"), ic("search"), btn("最近 1 小時", "sm", icon="clock")) + \
        panel("", log + '<div class="bar">%s<span class="sp"></span>%s</div>' % (st("run", "即時更新中"), btn("下載", "sm")))
    return shell("projects", body)


def project_settings():
    side = "".join('<a class="nav%s" href="#">%s</a>' % (" on" if i == 2 else "", t) for i, t in enumerate(
        ["一般", "來源", "自動部署", "部署方式", "Compose 檔", "移除專案"]))
    form = panel("自動部署", '<div class="form">%s%s%s</div>' % (
        '<div class="opts">%s</div>' % "".join(
            '<div class="opt%s"><b>%s</b><span>%s</span></div>' % (" on" if i == 0 else "", t, s) for i, (t, s) in enumerate([
                ("推送時", "main 有新的 commit 就部署"), ("定時檢查", "每 15 分鐘看一次有沒有新版"), ("關閉", "只在按下「部署」時才部署")])),
        select("連續推送時", "只部署最新的一版", "前面還沒開始的會跳過"),
        select("正式環境", "直接部署", "也可以改成先經過批准"))) + '<div class="foot">%s</div>' % btn("儲存", "pri")
    body = proj_head(4, "") + '<div class="split"><nav class="rail" aria-label="設定分類">%s</nav><div class="stack">%s</div></div>' % (side, form)
    return shell("projects", body)


# ================================================================ 主機

HOST_TABS = [("概況", link("E-Host")), ("容器", link("E-HostContainers")), ("檔案", link("E-HostFiles")), ("終端機", link("E-HostTerminal")),
             ("系統", link("E-HostSystem")), ("磁碟", link("E-HostDisks")), ("網路", link("E-HostNetwork")), ("設定", link("E-HostSettings"))]


def host_head(on, actions=""):
    return head("hazel-tw-01", [("主機", link("E-Hosts")), ("hazel-tw-01", "")],
                actions=actions or more("重新開機、關機、進維護"), badge=st("ok", "正常")) + tabs(HOST_TABS, on)


def hosts():
    rows = [
        [nm("hazel-tw-01", "203.0.113.10 · Ubuntu 24.04", "E-Host"), st("ok", "正常"), mini(71, "warn"), mini(62), mini(48), '<span class="num">2</span>', more()],
        [nm("hazel-jp-02", "203.0.113.20 · Debian 12", "E-HostOffline"), st("dng", "沒有回應"), '<span class="mute">12 分鐘前 18%</span>', '<span class="mute">—</span>', '<span class="mute">—</span>', '<span class="num">1</span>', more()],
        [nm("hazel-us-03", "203.0.113.30 · Ubuntu 24.04", "E-Host"), st("ok", "正常"), mini(24), mini(41), mini(83, "warn"), '<span class="num">2</span>', more()],
    ]
    body = head("主機", desc="接進 HazelminX 的伺服器。", actions=btn("新增主機", "pri", href=link("E-HostNew"), icon="plus")) + \
        '<div class="pills">%s%s%s</div>' % (chip("全部", True, 3), chip("有問題", count=1), chip("群組 %s" % ic("down"))) + \
        panel("", table([("名稱", ""), ("狀態", ""), ("CPU", "hm"), ("記憶體", "hl"), ("磁碟", "hl"), ("專案", "hm r"), ("", "act")], rows), pad=False)
    return shell("hosts", body)


def host_new():
    m = modal("新增主機",
              '<p>用 root 登入那台主機，貼上這行指令。</p>'
              '<div class="cmd"><code>curl -fsSL https://hx.hazelnut.tw/install | sudo sh -s -- --code 7KQ2-M4XD</code>%s</div>' % btn("複製", "sm pri", icon="copy") +
              '<p class="mute">這組代碼 15 分鐘內有效，只能用一次。</p>' +
              '<div class="note">%s<p>等待主機連上…　通常不到 1 分鐘。</p></div>' % st("run", "") +
              '<a class="mute" href="#">主機不能上網？改用離線安裝包</a>',
              btn("關閉"))
    return shell("hosts", head("主機", desc="接進 HazelminX 的伺服器。"), overlay='<div class="scrim">%s</div>' % m, minh=760)


def host():
    left = panel("用量", meter("CPU", 71, "71% · 8 核", "warn") + meter("記憶體", 62, "9.9 / 16 GB") + meter("磁碟", 48, "92 / 192 GB") + meter("網路", 20, "↓ 4.1 ↑ 1.3 MB/s"),
                 '<div class="pills">%s%s%s</div>' % (chip("1 小時", True), chip("24 小時"), chip("7 天"))) + \
        panel("CPU", chart([30, 34, 31, 42, 55, 49, 61, 72, 68, 74, 70, 71], 100, "%", ["13:30", "13:45", "14:00", "14:15", "14:30"]))
    right = panel("要處理的事", '<div class="list">%s</div>' % li(st("warn", ""), "3 個安全更新", "其中 1 個要重新開機", "", btn("查看", "sm", href=link("E-Updates"))), pad=False) + \
        panel("這台上的專案", '<div class="list">%s%s</div>' % (
            li(st("warn", ""), a("shop", "E-Project"), "部署失敗，舊版運作中"), li(st("ok", ""), a("wiki", "E-Project"), "運作中")), pad=False) + \
        panel("基本資料", kv([("位址", '<span class="mono">203.0.113.10</span>'), ("系統", "Ubuntu 24.04"), ("已開機", "41 天"), ("容器引擎", "Docker 27.3")]))
    body = host_head(0) + '<div class="grid2"><div class="stack">%s</div><div class="stack">%s</div></div>' % (left, right)
    return shell("hosts", body)


def host_offline():
    body = head("hazel-jp-02", [("主機", link("E-Hosts")), ("hazel-jp-02", "")], badge=st("dng", "沒有回應"),
                actions=btn("再試一次", "pri", "重新連線這台主機")) + \
        note("dng", "12 分鐘前開始連不上。下面的資料是最後一次收到的。") + \
        '<div class="grid2 eq">%s%s</div>' % (
            panel("受影響的", '<div class="list">%s</div>' % li(st("off", ""), a("blog", "E-Project"), "不確定還在不在運作", "", btn("打開網站", "sm", "從外面看網站有沒有回應")), pad=False),
            panel("可以先試的", '<div class="list">%s%s%s</div>' % (
                li('<span class="chip">1</span>', "從主機商的後台看機器有沒有開著", ""),
                li('<span class="chip">2</span>', "用 SSH 登入，重啟 HazelminX 代理", '<span class="mono">sudo systemctl restart hazelminx-agent</span>'),
                li('<span class="chip">3</span>', "還是不行，重新註冊這台主機", "", "", btn("重新註冊", "sm"))), pad=False)) + \
        panel("最後收到的狀態", kv([("時間", "今天 14:09"), ("CPU", "18%"), ("記憶體", "3.1 / 8 GB"), ("磁碟", "44 / 96 GB")]))
    return shell("hosts", body)


def containers():
    rows = [
        [nm("shop-web-1", "shop", "E-Container"), st("ok", "運作中"), "hazel-tw-01", mini(38), mini(52), more("重啟、停止、看日誌")],
        [nm("shop-worker-1", "shop", "E-Project"), st("ok", "運作中"), "hazel-tw-01", mini(12), mini(30), more("重啟、停止、看日誌")],
        [nm("shop-db-1", "shop", "E-Project"), st("ok", "運作中"), "hazel-tw-01", mini(9), mini(44), more("重啟、停止、看日誌")],
        [nm("wiki-app-1", "wiki", "E-Project"), st("ok", "運作中"), "hazel-tw-01", mini(6), mini(21), more("重啟、停止、看日誌")],
        [nm("old-nginx", "不是 HazelminX 建的"), st("off", "已停止"), "hazel-us-03", '<span class="mute">—</span>', '<span class="mute">—</span>', btn("接管", "sm", "交給 HazelminX 管理")],
    ]
    body = head("容器", desc="所有主機上的容器。", actions=btn("新增容器", "pri", icon="plus")) + \
        tabs([("容器", link("E-Containers")), ("映像", link("E-Images")), ("網路", link("E-Images")), ("儲存卷", link("E-Images"))], 0) + \
        '<div class="pills">%s%s%s</div>' % (chip("全部主機 %s" % ic("down"), True), chip("運作中", count=4), chip("已停止", count=1)) + \
        panel("", table([("名稱", ""), ("狀態", ""), ("主機", "hm"), ("CPU", "hl"), ("記憶體", "hl"), ("", "act")], rows), pad=False)
    return shell("containers", body)


def host_files():
    rows = [
        [nm("%s uploads" % ic("folder")), '<span class="mute">—</span>', "今天 13:58", '<span class="mono">www-data</span>', more()],
        [nm("%s compose.yml" % ic("file"), board="E-FileEdit"), '<span class="num">1.8 KB</span>', "昨天 16:19", '<span class="mono">root</span>', more()],
        [nm("%s .env" % ic("file")), '<span class="num">412 B</span>', "上週三", '<span class="mono">root</span>', more()],
        [nm("%s README.md" % ic("file")), '<span class="num">2.3 KB</span>', "3 週前", '<span class="mono">root</span>', more()],
    ]
    body = host_head(2, btn("新增", "pri", icon="plus") + btn("上傳", icon="up")) + \
        '<div class="inp mono">/ opt / hazelminx / projects / <b>shop</b></div>' + \
        panel("", table([("名稱", ""), ("大小", "hm r"), ("修改時間", "hm"), ("擁有者", "hl"), ("", "act")], rows), pad=False)
    return shell("hosts", body)


def host_system():
    side = "".join('<a class="nav%s" href="#">%s</a>' % (" on" if i == 1 else "", t) for i, t in enumerate(
        ["套件", "系統服務", "程序", "使用者", "SSH", "時間與名稱", "日誌"]))
    rows = [
        [nm("docker", "容器引擎"), st("ok", "執行中"), "開機啟動", more("重啟、停止、看日誌")],
        [nm("hazelminx-agent", "HazelminX 代理"), st("ok", "執行中"), "開機啟動", more("重啟、看日誌")],
        [nm("ssh", "遠端登入"), st("ok", "執行中"), "開機啟動", more("重啟、停止、看日誌")],
        [nm("cron", "排程"), st("ok", "執行中"), "開機啟動", more("重啟、停止、看日誌")],
        [nm("postfix", "郵件"), st("dng", "啟動失敗"), "開機啟動", btn("看原因", "sm")],
        [nm("bluetooth", "藍牙"), st("off", "已停止"), "不啟動", more("啟動、看日誌")],
    ]
    main = '<div class="bar"><div class="pills">%s%s%s</div><span class="sp"></span><div class="search">%s<span>搜尋服務</span></div></div>' % (
        chip("全部", True, 42), chip("失敗", count=1), chip("已停止", count=9), ic("search")) + \
        panel("", table([("服務", ""), ("狀態", ""), ("開機時", "hm"), ("", "act")], rows), pad=False)
    body = host_head(4) + '<div class="split"><nav class="rail" aria-label="系統分類">%s</nav><div class="stack">%s</div></div>' % (side, main)
    return shell("hosts", body)


def host_disks():
    rows = [
        [nm("系統碟", "/ · ext4"), '<span class="mono">nvme0n1</span>', mini(48), '<span class="num">92 / 192 GB</span>', st("ok", "健康"), more("檢查、調整大小")],
        [nm("資料碟", "/mnt/data · xfs"), '<span class="mono">sda</span>', mini(83, "warn"), '<span class="num">1.5 / 1.8 TB</span>', st("ok", "健康"), more("檢查、卸載")],
        [nm("備份碟", "沒有掛載"), '<span class="mono">sdb</span>', '<span class="mute">—</span>', '<span class="num">4 TB</span>', st("warn", "有壞軌"), btn("設定", "sm", "格式化、組 RAID 或加密", href=link("E-DiskWizard"))],
    ]
    use = "".join([meter("shop 資料庫", 46, "690 GB"), meter("wiki 檔案", 21, "310 GB"), meter("容器映像", 12, "180 GB"), meter("其他", 4, "320 GB")])
    body = host_head(5, btn("新增掛載", "pri", "掛載磁碟或網路磁碟", icon="plus") + more("格式化、建立 RAID、搬移資料")) + \
        panel("", table([("名稱", ""), ("裝置", "hl"), ("已用", ""), ("容量", "hm r"), ("健康", "hm"), ("", "act")], rows), pad=False) + \
        panel("資料碟被誰用掉", use)
    return shell("hosts", body)


def host_network():
    rows = [
        ['<span class="mono">22</span>', nm("SSH"), "只有 198.51.100.0/24", st("ok", "允許"), more("修改、刪除")],
        ['<span class="mono">80、443</span>', nm("網站"), "所有人", st("ok", "允許"), more("修改、刪除")],
        ['<span class="mono">5432</span>', nm("shop 資料庫", "容器直接開的"), "所有人", st("warn", "對外開放"), btn("封鎖", "sm", "只留給專案內部使用", href=link("E-Confirm"))],
        ['<span class="mono">其他</span>', nm("沒列到的 Port"), "所有人", st("off", "拒絕"), ""],
    ]
    body = host_head(6, btn("新增規則", "pri", icon="plus")) + \
        '<div class="pills">%s%s</div>' % (chip("防火牆", True), chip("網卡與 DNS")) + \
        panel("", table([("Port", ""), ("用途", ""), ("誰能連", "hm"), ("狀態", ""), ("", "act")], rows), pad=False)
    return shell("hosts", body)


def updates():
    rows = [
        [nm("openssl", "3.0.13 → 3.0.15"), '<span class="chip on">安全</span>', "hazel-tw-01、hazel-us-03", "不用", more("暫不更新")],
        [nm("linux-image", "6.8.0-45 → 6.8.0-48"), '<span class="chip on">安全</span>', "hazel-tw-01", st("warn", "要重開機"), more("暫不更新")],
        [nm("curl", "8.5.0 → 8.5.0-2"), '<span class="chip on">安全</span>', "hazel-us-03", "不用", more("暫不更新")],
        [nm("git", "2.43.0 → 2.43.2"), '<span class="chip">一般</span>', "hazel-tw-01、hazel-us-03", "不用", more("暫不更新")],
        [nm("vim", "9.1.0016 → 9.1.0020"), '<span class="chip">一般</span>', "hazel-us-03", "不用", more("暫不更新")],
    ]
    body = head("更新", desc="2 台主機有 12 個更新。hazel-jp-02 沒有回應，查不到。",
                actions=btn("套用安全更新", "pri", "安裝 3 個安全更新", href=link("E-Confirm")) + more("維護時段、重新檢查")) + \
        tabs([("系統套件", "#"), ("容器映像", "#"), ("HazelminX", "#")], 0) + \
        '<div class="pills">%s%s%s</div>' % (chip("全部", True, 12), chip("安全", count=3), chip("要重開機", count=1)) + \
        panel("", table([("套件", ""), ("種類", ""), ("主機", "hm"), ("重開機", "hl"), ("", "act")], rows), pad=False)
    return shell("updates", body)


# ================================================================ 備份

BK_TABS = [("項目", link("E-Backups")), ("目的地", link("E-BackupDest")), ("紀錄", link("E-BackupHistory"))]


def backups():
    rows = [
        [nm("shop", "專案與資料庫", "E-BackupItem"), "每天 03:00", st("ok", "2 小時前"), "公司 S3", more("立刻備份、修改、停用")],
        [nm("report", "專案與資料庫"), "每天 03:30", st("ok", "2 小時前"), "公司 S3", more("立刻備份、修改、停用")],
        [nm("blog", "專案"), "每週日", st("warn", "5 天前"), "公司 S3", more("立刻備份、修改、停用")],
        [nm("HazelminX 設定", "平台本身"), "每天 04:00", st("ok", "1 小時前"), "公司 S3、NAS", more("立刻備份、修改、停用")],
        [nm("wiki", "專案"), '<span class="mute">沒有設定</span>', st("off", "沒有備份"), '<span class="mute">—</span>', btn("設定", "sm", href=link("E-BackupNew"))],
    ]
    body = head("備份", desc="5 樣東西裡有 4 樣有備份。", actions=btn("新增備份", "pri", href=link("E-BackupNew"), icon="plus")) + tabs(BK_TABS, 0) + \
        '<div class="pills">%s%s%s</div>' % (chip("全部", True, 5), chip("沒備份", count=1), chip("失敗", count=0)) + \
        panel("", table([("備什麼", ""), ("多久一次", "hm"), ("上次", ""), ("存在哪", "hl"), ("", "act")], rows), pad=False)
    return shell("backup", body)


def backup_new():
    body = head("新增備份", [("備份", link("E-Backups")), ("新增", "")]) + stepbar(["備什麼", "存哪裡", "多久一次"], 2) + \
        panel("多久一次", '<div class="form">%s<div class="frow">%s%s</div></div>' % (
            '<div class="opts">%s</div>' % "".join('<div class="opt%s"><b>%s</b><span>%s</span></div>' % (" on" if i == 0 else "", t, s) for i, (t, s) in enumerate(
                [("每天", "凌晨 03:00"), ("每週", "週日凌晨"), ("自己設定", "用 Cron 寫法")])),
            select("時間", "03:00"), select("留幾份", "最近 14 份", "更舊的會自動刪掉")) +
            '<div class="adv">%s進階：加密、壓縮、限速、備份時要不要暫停寫入</div>' % ic("right")) + \
        panel("會做的事", kv([("備什麼", "wiki 的檔案和資料"), ("存哪裡", "公司 S3"), ("下一次", "明天 03:00")])) + \
        '<div class="foot">%s%s</div>' % (btn("上一步"), btn("建立", "pri", href=link("E-Backups")))
    return shell("backup", body, narrow=True)


def backup_dest():
    rows = [
        [nm("公司 S3", "s3.ap-northeast-1 · hazelnut-backup"), "S3", '<span class="num">412 GB</span>', st("ok", "今天 03:41"), more("測試、換金鑰、移除")],
        [nm("NAS", "sftp://nas.hazelnut.lan/backup"), "SFTP", '<span class="num">1.2 / 8 TB</span>', st("ok", "今天 04:02"), more("測試、換密碼、移除")],
        [nm("舊的 Google Drive", "backup@hazelnut.tw"), "Google Drive", '<span class="mute">—</span>', st("dng", "授權過期"), btn("重新授權", "sm")],
    ]
    body = head("備份", desc="備份要存到哪。", actions=btn("新增目的地", "pri", icon="plus")) + tabs(BK_TABS, 1) + \
        panel("", table([("名稱", ""), ("種類", "hm"), ("已用", "hm r"), ("上次測試", ""), ("", "act")], rows), pad=False)
    return shell("backup", body)


def backup_history():
    rows = [
        ["今天 04:00", nm("HazelminX 設定"), '<span class="num">38 MB</span>', st("ok", "完成"), btn("還原", "sm", href=link("E-Restore")) + more("下載、檢查")],
        ["今天 03:30", nm("report"), '<span class="num">1.4 GB</span>', st("ok", "完成"), btn("還原", "sm", href=link("E-Restore")) + more("下載、檢查")],
        ["今天 03:00", nm("shop"), '<span class="num">22.6 GB</span>', st("ok", "完成"), btn("還原", "sm", href=link("E-Restore")) + more("下載、檢查")],
        ["昨天 03:00", nm("shop"), '<span class="num">22.4 GB</span>', st("ok", "完成"), btn("還原", "sm", href=link("E-Restore")) + more("下載、檢查")],
        ["上週日", nm("blog"), '<span class="num">3.1 GB</span>', st("ok", "完成"), btn("還原", "sm", href=link("E-Restore")) + more("下載、檢查")],
    ]
    body = head("備份", desc="每一次備份的結果。") + tabs(BK_TABS, 2) + \
        '<div class="pills">%s%s%s</div>' % (chip("全部項目 %s" % ic("down"), True), chip("最近 7 天"), chip("失敗", count=0)) + \
        panel("", table([("時間", ""), ("項目", ""), ("大小", "hm r"), ("結果", "hm"), ("", "act")], rows), pad=False)
    return shell("backup", body)


def restore():
    over = "".join([
        li(st("warn", ""), "shop 的資料庫", "今天 03:00 之後的 214 筆訂單會不見"),
        li(st("warn", ""), "上傳的檔案", "今天 03:00 之後新增的 38 個檔案會不見"),
        li(st("ok", ""), "環境變數與設定", "和現在一樣，不會變"),
    ])
    body = head("還原 shop", [("備份", link("E-Backups")), ("紀錄", link("E-BackupHistory")), ("還原", "")]) + \
        stepbar(["選哪份", "還原到哪", "會蓋掉什麼", "確認"], 2) + \
        panel("這些會被蓋掉", '<div class="list">%s</div>' % over, pad=False) + \
        note("", "還原前會先自動備份現在的狀態，還原錯了可以再換回來。") + \
        panel("這次還原", kv([("備份", "今天 03:00 · 22.6 GB"), ("還原到", "原本的位置 · hazel-tw-01"), ("期間", "shop 會暫停約 8 分鐘")])) + \
        '<div class="foot">%s%s</div>' % (btn("上一步"), btn("下一步", "pri", href=link("E-Confirm")))
    return shell("backup", body, narrow=True)


# ================================================================ 監控

def problems():
    rows = [
        [st("dng", ""), nm("hazel-jp-02 沒有回應", "主機", "E-Problem"), "12 分鐘", btn("查看", "sm", href=link("E-Problem")) + more("先靜音、標成已知道")],
        [st("dng", ""), nm("shop 部署失敗", "專案", "E-ProjectDeploys"), "38 分鐘", btn("查看", "sm", href=link("E-ProjectDeploys")) + more("先靜音、標成已知道")],
        [st("warn", ""), nm("hazel-us-03 資料碟用了 83%", "主機", "E-HostDisks"), "2 天", btn("查看", "sm", href=link("E-HostDisks")) + more("先靜音、標成已知道")],
    ]
    body = head("監控", desc="現在有 3 件事不對。") + \
        tabs(more_pages.MON_TABS, 0) + \
        '<div class="pills">%s%s%s</div>' % (chip("未處理", True, 3), chip("已知道", count=1), chip("全部")) + \
        panel("", table([("", ""), ("什麼事", ""), ("多久了", "hm"), ("", "act")], rows), pad=False)
    return shell("monitor", body)


def problem():
    body = head("hazel-jp-02 沒有回應", [("監控", link("E-Problems")), ("問題", "")], badge=st("dng", "12 分鐘"),
                actions=btn("打開主機", "pri", href=link("E-HostOffline")) + more("先靜音、標成已知道")) + \
        '<div class="grid2 eq">%s%s</div>' % (
            panel("發生什麼事", "<p>HazelminX 從 14:09 開始收不到這台主機的回報。</p>" +
                  kv([("最後回報", "今天 14:09"), ("從外面連", "SSH 連不上，ping 有回應")])),
            panel("影響", '<div class="list">%s%s</div>' % (
                li(st("off", ""), a("blog", "E-Project"), "不確定還在不在運作"),
                li(st("ok", ""), "其他 4 個專案", "不在這台上，沒有影響")), pad=False)) + \
        panel("接下來", '<div class="list">%s%s</div>' % (
            li('<span class="chip">1</span>', "看主機還活著嗎", "到主機商後台確認，或照主機頁的步驟排查", "", btn("打開主機", "sm", href=link("E-HostOffline"))),
            li('<span class="chip">2</span>', "確認 blog 還能不能看", "從外面打開網站", "", btn("打開網站", "sm"))), pad=False) + \
        panel("經過", '<div class="list">%s%s%s</div>' % (
            li(st("dng", ""), "收不到回報", "", "14:09"), li(st("warn", ""), "已通知 Tim、Mei", "Email", "14:11"),
            li(st("off", ""), "Mei 看過了", "", "14:15")), pad=False)
    return shell("monitor", body)


# ================================================================ 全站共用

def confirm():
    m = modal("封鎖 5432 對外連線",
              kv([("會改什麼", "hazel-tw-01 的防火牆多一條規則：擋掉外面連 5432"),
                  ("影響", "shop 的 web、worker 不受影響，它們走內部網路"),
                  ("會斷線", "現在有 1 個外部連線：198.51.100.77"),
                  ("回復", "隨時可以在 網路 › 防火牆 刪掉這條規則")]) +
              '<div class="adv">%s看前後差異</div>' % ic("right"),
              btn("取消") + btn("封鎖", "dng"))
    return shell("hosts", host_head(6) + '<div class="pills">%s%s</div>' % (chip("防火牆", True), chip("網卡與 DNS")),
                 overlay='<div class="scrim">%s</div>' % m, minh=760)


def job():
    steps = "".join('<div class="jstep">%s<span>%s</span><span class="when">%s</span></div>' % s for s in [
        (st("ok", ""), "抓取程式碼", "8 秒"), (st("ok", ""), "建置映像", "1 分 02 秒"),
        (st("run", ""), "啟動新版並檢查", "進行中"), (st("off", ""), "切換流量", ""), (st("off", ""), "停掉舊版", "")])
    m = modal("部署 report",
              '<div class="bar">%s<span class="sp"></span><span class="mute">已經 1 分 24 秒</span></div>' % st("run", "第 3 步，共 5 步") +
              '<div class="joblist">%s</div>' % steps +
              '<div class="log"><div class="d">啟動 web（新版）…</div><div class="d">等待健康檢查 2 / 3</div></div>' +
              '<p class="mute">可以關掉這個面板，部署不會中斷。</p>',
              btn("取消部署", tip="停止部署，舊版不受影響") + btn("完整輸出"), "drawer")
    return shell("projects", head("report", [("專案", link("E-Projects")), ("report", "")], badge=st("run", "部署中")) + tabs(PROJ_TABS, 0),
                 overlay='<div class="scrim right">%s</div>' % m, minh=820)


def search():
    res = "".join([
        li(ic("box"), a("shop", "E-Project"), "專案 · hazel-tw-01", "", st("warn", "部署失敗")),
        li(ic("globe"), "shop.hazelnut.tw", "網站 · 指到 shop", "", st("ok", "正常")),
        li(ic("box"), "shop-web-1", "容器 · hazel-tw-01", "", st("ok", "運作中")),
        li(ic("save"), "shop 的備份", "備份 · 每天 03:00", "", st("ok", "2 小時前")),
    ])
    acts = "".join([li(ic("up"), "部署 shop", "動作", "", ""), li(ic("term"), "看 shop 的日誌", "動作", "", "")])
    m = ('<div class="modal wide" role="dialog" aria-label="搜尋"><div class="mb"><div class="inp">%sshop<span class="sp"></span><kbd class="mute">esc</kbd></div></div>'
         '<div class="list">%s</div><div class="mb" style="padding-bottom:6px"><span class="mute">可以做的事</span></div><div class="list">%s</div>'
         '<div class="mf" style="justify-content:flex-start"><span class="mute">↑↓ 選擇　↵ 打開</span></div></div>') % (ic("search"), res, acts)
    return shell("home", head("午安，Tim", desc="3 件事要處理。"), overlay='<div class="scrim">%s</div>' % m, minh=760)


# ================================================================ 畫板表

SCREENS = [
    # 名稱, 標題, 函式, 列
    ("E-Home", "首頁", home, "首頁與共用"),
    ("E-HomeEmpty", "首頁 · 還沒有主機", home_empty, "首頁與共用"),
    ("E-Search", "搜尋", search, "首頁與共用"),
    ("E-Confirm", "變更確認", confirm, "首頁與共用"),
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
