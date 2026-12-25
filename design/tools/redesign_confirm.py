"""方向 E 的變更確認與進度面板：每個會動到主機的按鈕，按下去看到的是那件事自己的內容。

每一張都疊在按鈕所在的頁面上，固定回答四件事：會改什麼、會不會中斷、什麼不受影響、反悔的話怎麼辦。
只有救不回來的動作才要求輸入名稱（need）。由 build_redesign.py 匯入，畫面上的名稱、數字都是示例資料。
"""
from redesign_ui import adv, btn, field, kv, link, modal, note, onoff, over, st

ADD, DEL = '<span class="add">+ %s</span>', '<span class="del">- %s</span>'


def diff(*lines):
    return '<div class="code" style="min-height:0">%s</div>' % "\n".join(lines)


# 名稱: (從哪一頁打開, 標題, 四件事, 進階內容或 None, 按鈕, 按下去到哪, 其他)
# 其他：warn 最上面的提醒；need 要輸入什麼才能按；kind 按鈕樣式；alt 另一個選擇 (字, 畫板)；opt 可以另外勾的 (字, 說明)
C = [
    # ---- 專案
    ("Deploy", "Project", "部署 shop？", ["main 的最新版 c91d3f0，換掉現在的 a41c9e2", "滾動更新，網站不中斷", "資料庫和上傳的檔案", "失敗會自動回到 a41c9e2，之後也能在「部署」換回來"],
     ("部署前會跑的指令、設定差異", diff(DEL % "image: hazelnut/shop:a41c9e2", ADD % "image: hazelnut/shop:c91d3f0", "npm run migrate")), "部署", "JobShop", {}),
    ("Restart", "Project", "重啟 shop？", ["3 個服務重新啟動，版本和設定不變", "滾動重啟，網站不中斷，大約 1 分鐘", "資料庫的資料", "不用反悔，重啟後和現在一樣"], None, "重啟", "Project", {}),
    ("Stop", "Project", "停止 shop？", ["3 個服務都停下來", "shop.hazelnut.tw 會打不開，直到你再啟動", "資料、設定和備份都留著", "隨時按「啟動」，大約 20 秒恢復"], None, "停止", "Projects", {}),
    ("Start", "Projects", "啟動 mail-relay？", ["用停止前的版本和設定啟動 1 個服務", "不會中斷別的東西", "其他專案", "隨時可以再停止"], None, "啟動", "Projects", {}),
    ("Rollback", "ProjectDeploys", "回到 19d07aa？", ["程式從 a41c9e2 換回 3 天前的 19d07aa", "滾動更新，網站不中斷", "資料庫維持現在的樣子，不會跟著回去", "再從部署紀錄換回 a41c9e2"],
     ("程式改了哪些檔案", diff(DEL % "src/cart/total.ts  Math.round(sum)", ADD % "src/cart/total.ts  Math.floor(sum)")), "回到這版", "Project", {"warn": "結帳金額四捨五入的修正會不見，因為它是在 a41c9e2 才加的。"}),
    ("Remove", "ProjectSettings", "移除 shop？", ["停掉並移除 3 個服務，資料保留", "shop.hazelnut.tw 會打不開", "資料庫、上傳的檔案和備份", "用保留的資料重新部署一次"], None, "移除 shop", "Projects", {"kind": "dng"}),
    ("Service", "Service", "重啟 web？", ["3 個副本滾動重啟", "網站不中斷，大約 40 秒", "worker 和資料庫", "不用反悔，重啟後和現在一樣"], None, "重啟", "Service", {}),
    ("Container", "Container", "重啟 shop-web-1？", ["只有這一個容器重新啟動，大約 10 秒", "網站不中斷，另外 2 個副本會接手", "shop 的其他容器", "不用反悔，重啟後和現在一樣"], None, "重啟", "Container", {}),
    ("Adopt", "Containers", "接管 old-nginx？", ["HazelminX 會記下它現在的設定，之後從這裡管理", "不會重啟它", "它的檔案、Port 和資料", "選「不再管理」，它會變回原本的樣子"], None, "接管", "Containers", {}),
    # ---- 主機
    ("HostRestart", "Host", "重新開機 hazel-tw-01？", ["整台主機重新開機，專案會自動啟動", "shop 和 wiki 會中斷約 2 分鐘", "另外 2 台主機", "送出後就停不下來了"], None, "重新開機", "Host", {"alt": ("排到今晚 03:00", "Host")}),
    ("HostOff", "Host", "關閉 hazel-tw-01？", ["整台主機關機", "shop 和 wiki 會打不開，直到它再開機", "資料都留在磁碟裡", "要到機房或主機商的後台才能開機"], None, "關機", "Hosts", {"kind": "dng", "warn": "HazelminX 沒辦法從遠端把它打開。只是想重新開機的話，不要選這個。", "alt": ("改成重新開機", "ConfirmHostRestart")}),
    ("HostRemove", "HostSettings", "不再管理 hazel-tw-01？", ["從清單拿掉這台，停用它的連線憑證", "shop 和 wiki 照常跑", "主機上的專案和資料", "用「新增主機」加回來，專案可以接管"], None, "移除主機", "Hosts", {"kind": "dng", "warn": "移除後，這台的備份和告警都會停。"}),
    ("HostRevoke", "HostSettings", "停用 hazel-tw-01 的憑證？", ["憑證立刻失效，HazelminX 不能再管理這台", "shop 和 wiki 照常跑，送給這台的工作都會停", "主機上的專案和資料", "救不回來，要在主機上換一把新金鑰再加回來"], None, "停用憑證", "", {"kind": "dng off", "need": ("輸入 hazel-tw-01 確認", "hazel", "這樣才不會選錯台"), "alt": ("改成進入維護", "HostSettings")}),
    ("Clean", "HostDisks", "清出 214 GB？", ["刪除 5 個沒在用的映像 38 GB、30 天前的日誌 176 GB", "不會中斷任何專案", "資料庫、應用資料、最近 30 天的日誌", "映像可以再拉回來，日誌刪了就沒了"],
     ("會刪掉的清單", diff(DEL % "映像 5 個，最後使用都在 60 天以前", DEL % "/mnt/data/logs/*  2026-10-29 以前")), "清出 214 GB", "Jobs", {"alt": ("只刪映像", "Jobs")}),
    ("Images", "Images", "清理沒在用的？", ["刪除 2 個映像和 1 個網路，空出 596 MB", "不會中斷任何專案", "儲存卷 test_data，裡面有資料，要自己決定", "映像可以再拉回來，網路可以重建"],
     ("會刪掉的清單", diff(DEL % "hazelnut/shop:19d07aa  409 MB", DEL % "nginx:1.25  187 MB", DEL % "old_net")), "清理", "Images", {}),
    ("Disk", "DiskWizard", "格式化 sdb？", ["整顆 4 TB 重新分割，格式是 ext4，掛到 /mnt/backup", "不會中斷任何專案", "系統碟和資料碟", "沒辦法反悔，上面原有的資料救不回來"],
     ("會執行的指令", diff("parted /dev/sdb mklabel gpt mkpart primary ext4 0% 100%", "mkfs.ext4 -L backup /dev/sdb1", "mount /dev/sdb1 /mnt/backup")), "格式化", "", {"kind": "dng off", "warn": "這顆有壞軌，隨時可能壞掉。建議先換一顆。", "need": ("輸入序號末 6 碼確認", "K7", "標籤貼在磁碟上，這樣才不會選錯顆")}),
    # ---- 程序與使用者
    ("ProcEnd", "HostProcs", "結束 python3？", ["請 python3（PID 48211）自己收尾並結束", "它正在做的事會停下來", "其他程序，以及它的檔案", "沒辦法退回，需要的話重新啟動那個程式"], None, "結束程序", "HostProcs", {"kind": "dng", "warn": "有些程式不會理會。它還在的話會告訴你，再決定要不要強制結束。"}),
    ("ProcKill", "HostProcs", "強制結束 python3？", ["立刻停掉 python3（PID 48211），不讓它收尾", "它正在做的事會停下來，還沒存的資料會不見", "其他程序，以及它的檔案", "沒辦法退回，需要的話重新啟動那個程式"], None, "強制結束", "HostProcs", {"kind": "dng", "alt": ("先請它自己結束", "ConfirmProcEnd")}),
    ("SudoAllow", "HostUsers", "允許 deploy 使用 sudo？", ["deploy 輸入自己的密碼後，可以用最高權限執行任何指令", "不會中斷", "密碼、群組和其他帳號", "隨時可以取消 sudo"], None, "允許 sudo", "HostUsers", {"warn": "拿到 sudo 等於能管理整台主機，只給需要的人。"}),
    ("SudoTake", "HostUsers", "取消 mei 的 sudo？", ["mei 不能再用最高權限執行指令", "不會中斷，正在執行的指令會做完", "密碼、群組和其他帳號", "隨時可以再允許 sudo"], None, "取消 sudo", "HostUsers", {}),
    ("UserOff", "HostUsers", "停用 intern？", ["intern 不能再登入，用 SSH 金鑰也不行", "不會中斷，已經登入的人和正在跑的程式會繼續", "檔案、群組和其他帳號", "隨時可以再啟用"], None, "停用", "HostUsers", {}),
    ("UserDelete", "HostUsers", "刪除 intern？", ["刪除帳號 intern", "不會中斷，沒有服務用這個帳號", "家目錄 /home/intern 和裡面的檔案", "救不回來，重建同名的帳號也不是原本那一個"], None, "刪除", "", {"kind": "dng off", "opt": ("連同家目錄一起刪除", "/home/intern，1.2 GB，也救不回來"), "need": ("輸入 intern 確認", "int", "這樣才不會刪錯人"), "alt": ("改成停用", "ConfirmUserOff")}),
    # ---- 網站、資料庫、安全
    ("Runtime", "Runtimes", "移除 PHP 7.4？", ["移除 PHP 7.4 和它的 6 個擴充套件", "不會中斷，沒有網站在用", "PHP 8.3 和 docs.hazelnut.tw", "按「新增環境」可以再裝回來"], None, "移除", "Runtimes", {"kind": "dng"}),
    ("SiteBack", "SiteSettings", "換回上週三的設定？", ["上傳上限從 50 MB 改回 20 MB", "網站不中斷，立刻生效", "網址、憑證和轉送規則", "目前這份也會留在「以前的設定」"],
     ("前後差異", diff(DEL % "上傳上限 50 MB", ADD % "上傳上限 20 MB")), "換回來", "SiteSettings", {}),
    ("Nginx", "StateStopped", "停掉 old-nginx？", ["停止佔住 443 的 old-nginx，再啟動網站入口", "old-nginx 上的東西會打不開", "shop、wiki 和 docs 會恢復", "到「容器」再把它啟動"], None, "停掉並啟動入口", "Sites", {}),
    ("Ports", "Databases", "封鎖 5432 和 6379？", ["防火牆多 2 條規則，擋掉外面連這 2 個 Port", "1 個外部連線會斷：198.51.100.77", "shop 和其他專案，它們走內部網路", "10 秒內按「復原」，之後在「網路」刪掉規則"],
     ("前後差異", diff(ADD % "deny in on eth0 to any port 5432 proto tcp", ADD % "deny in on eth0 to any port 6379 proto tcp")), "都封鎖", "Databases", {}),
    ("Cache", "Exposed", "封鎖 6379？", ["防火牆多 1 條規則，擋掉外面連 6379", "沒有外部連線，不會中斷", "用到 cache 的專案，它們走內部網路", "10 秒內按「復原」，之後在「網路」刪掉規則"],
     ("前後差異", diff(ADD % "deny in on eth0 to any port 6379 proto tcp")), "封鎖", "Exposed", {}),
    ("DbOnly", "DbSettings", "5432 改成只給 shop？", ["關掉對外的 5432，只留專案內部的連線", "1 個外部連線會斷：198.51.100.77", "shop 的 web 和 worker", "在這一頁改回「指定的 IP」"], None, "改成只給 shop", "DbSettings", {}),
    ("DbUpgrade", "DbSettings", "升級到 PostgreSQL 16.6？", ["從 16.4 換成 16.6，修正 3 個安全問題", "shop 會中斷約 20 秒", "資料和帳號", "升級前會先備份，失敗會自動換回 16.4"], None, "升級", "Jobs", {"alt": ("排到今晚 03:00", "DbSettings")}),
    ("Key", "SshKeys", "撤銷「舊桌機」的金鑰？", ["從 hazel-jp-02 拿掉這把金鑰", "那台電腦不能再登入，已經連著的會斷線", "Tim 的筆電和其他 2 把", "在那台電腦上重新加一把"], None, "撤銷", "SshKeys", {"kind": "dng", "warn": "hazel-jp-02 現在沒有回應，連上後才會真的拿掉。"}),
    # ---- 更新、備份、設定、活動、擴充
    ("Updates", "Updates", "安裝 3 個安全更新？", ["openssl、curl 現在裝，linux-image 排到今晚 03:00", "現在不中斷，今晚 hazel-tw-01 重新開機約 2 分鐘", "一般更新先不裝", "套件可以裝回舊版，今晚的排程可以取消"], None, "照建議安裝", "Jobs", {}),
    ("UpdatesAll", "Updates", "3 個安全更新全部現在裝？", ["openssl、curl、linux-image 都現在裝", "hazel-tw-01 會重新開機，shop 和 wiki 中斷約 2 分鐘", "hazel-us-03 不用重新開機", "套件可以裝回舊版，重新開機停不下來"], None, "全部現在裝", "Jobs", {"alt": ("重開機的今晚再裝", "ConfirmUpdates")}),
    ("Outline", "Updates", "wiki 更新到 0.81？", ["outline 從 0.80 換成 0.81", "wiki 會中斷約 30 秒", "其他專案", "失敗會自動換回 0.80"], None, "更新", "Jobs", {"warn": "wiki 還沒有備份，建議先備份一份。", "alt": ("先備份", "BackupNew")}),
    ("Platform", "Updates", "HazelminX 更新到 1.5.0？", ["從 1.4.2 換成 1.5.0，加入自動回滾", "管理畫面中斷約 30 秒，會自動重新連上", "所有網站和專案", "失敗會自動換回 1.4.2"], None, "更新", "Jobs", {}),
    ("Restore", "Restore", "還原 shop 到今天 03:00？", ["資料庫和上傳的檔案換成今天 03:00 的", "shop 會暫停約 8 分鐘", "變數、設定和網址", "開始前會先備份現在的狀態，可以再換回來"], None, "開始還原", "JobRestore", {"warn": "今天 03:00 之後的 214 筆訂單和 38 個檔案會不見。"}),
    ("Token", "Developer", "撤銷「舊腳本」？", ["這個 Token 馬上失效", "還在用它的程式會連不上，上次使用是 5 個月前", "部署機器人和監控面板", "撤銷後救不回來，但可以新增一個"], None, "撤銷", "Developer", {"kind": "dng"}),
    ("Uninstall", "Platform", "移除 HazelminX？", ["移除管理畫面、帳號、排程和告警", "這個畫面會關掉，備份不再執行", "3 台主機上的專案都繼續跑", "重新安裝後，用設定備份還原"], None, "移除", "", {"kind": "dng off", "need": ("輸入 HazelminX 確認", "Hazel", "這樣才不會按錯"), "alt": ("先下載設定備份", "BackupHistory")}),
    ("Approve", "Approvals", "批准部署 shop？", ["Mei 送出的 c91d3f0 會部署到正式環境", "滾動更新，網站不中斷", "資料庫的現有資料", "失敗會自動回到 a41c9e2"], None, "批准並部署", "JobShop", {}),
    ("ApproveRemove", "Approvals", "批准移除 hazel-jp-02？", ["從清單拿掉這台，停用它的連線憑證", "blog 會從清單消失，之後也不會再備份", "5 天前的 blog 備份還在", "主機恢復後，用「新增主機」加回來"], None, "批准移除", "Approvals", {"kind": "dng"}),
    ("K8s", "K8s", "辦公室叢集升級到 1.32？", ["3 個節點從 1.31 換成 1.32，一次一個", "應用不中斷，大約 15 分鐘", "應用的設定和資料", "升級前會先備份，不能直接降版，要用備份還原"], None, "升級", "Jobs", {"warn": "ocr-worker 現在就排不進去，升級後還是要另外處理。"}),
]
KEYS = ("會改什麼", "會不會中斷", "不受影響", "反悔的話")

# 名稱: (從哪一頁打開, 標題, 目前第幾步, 時間, [(步驟, 花費)], 日誌, 說明, 取消鈕, 取消說明, 完整輸出到哪, 在背景繼續到哪)
J = [
    ("JobShop", "Project", "部署 shop", 3, "已經 58 秒，大約還要 1 分鐘。", [("更新資料庫", "4 秒"), ("建置映像", "46 秒"), ("啟動新版並檢查", ""), ("切換流量", ""), ("停掉舊版", "")],
     ["啟動 web（新版）…", "等待健康檢查 1 / 3"], "如果失敗，會自動回到 a41c9e2。", "取消部署", "停止部署，舊版不受影響", "Deploy", "Project"),
    ("JobBackup", "BackupItem", "備份 shop", 2, "已經 40 秒，大約還要 3 分鐘。", [("匯出資料庫", "31 秒"), ("上傳到公司 S3", ""), ("檢查完整性", "")],
     ["已上傳 5.2 / 22.6 GB"], "備份時 shop 照常運作。", "取消備份", "不會留下半份備份", "BackupHistory", "BackupItem"),
    ("JobCron", "CronRun", "同步報表", 1, "剛開始，平常大約 2 分鐘。", [("執行 sync-report.sh", ""), ("記下結果", "")],
     ["開始同步報表", "連到 api…"], "這次不影響下次 06:00 的排程。", "停止", "停下這一次，排程不變", "CronRun", "CronRun"),
    ("JobGateway", "StateEmpty", "安裝網站入口", 2, "已經 12 秒，大約還要 40 秒。", [("下載", "9 秒"), ("裝在 hazel-tw-01", ""), ("檢查 80 和 443", "")],
     ["寫入設定", "啟動中…"], "裝好後會自動帶你去新增網站。", "取消安裝", "已經裝的會拿掉", "Jobs", "Sites"),
    ("JobRestore", "BackupHistory", "還原 shop", 2, "已經 1 分 10 秒，大約還要 7 分鐘。", [("備份現在的狀態", "52 秒"), ("換回資料庫和檔案", ""), ("啟動 shop 並檢查", "")],
     ["shop 已暫停", "還原 orders 9,120 / 20,205"], "還原時 shop 會暫停。如果失敗，會自動換回還原前的狀態。", "取消還原", "換回還原前的狀態", "Jobs", "BackupHistory"),
]


def confirm(base, title, four, more, ok, to, x):
    kind = x.get("kind", "pri")
    foot = btn("取消", href=link("E-" + base))
    if "alt" in x:
        foot += btn(x["alt"][0], href=link("E-" + x["alt"][1]))
    foot += btn(ok, kind, "輸入完才能按" if "need" in x else "", href=link("E-" + to) if to else "")
    body = (note("warn", x["warn"]) if "warn" in x else "") + kv(list(zip(KEYS, four)))
    if more:
        body += adv(more[0], more[1], "看細節")
    if "opt" in x:
        body += onoff([(*x["opt"], False)])
    if "need" in x:
        body += field(*x["need"])
    return modal(title, body, foot)


def job(title, cur, when, steps, log, text, stop, tip, full, back):
    rows = "".join('<div class="jstep%s">%s<span>%s</span><span class="when">%s</span></div>' % (
        " no" if i > cur else "", st("ok" if i < cur else "run" if i == cur else "off", ""), n, "進行中" if i == cur else t)
        for i, (n, t) in enumerate(steps, 1))
    return modal(title, '<div><b>第 %d 步，共 %d 步</b><p class="mute">%s</p></div><div class="joblist">%s</div><div class="log">%s</div>'
                 '<p class="mute">可以關掉這裡去做別的事，完成時右上角會通知你。%s</p>' % (
                     cur, len(steps), when, rows, "".join('<div class="d">%s</div>' % s for s in log), text),
                 btn(stop, tip=tip) + btn("完整輸出", href=link("E-" + full)) + btn("在背景繼續", "pri", href=link("E-" + back)), "drawer")


# 畫布上一列最多 9 張，照用途分列：從這個名稱開始換到這一列。
ROWS = {"Deploy": "變更確認：專案與容器", "HostRestart": "變更確認：主機", "ProcEnd": "變更確認：程序與使用者", "Runtime": "變更確認：網站、資料庫、安全", "Updates": "變更確認：更新與備份", "Token": "變更確認：設定與活動"}


def boards(pages):
    """pages：畫板名稱 → 畫那一頁的函式。回傳 SCREENS 的列。"""
    out, row = [], ""
    for name, base, title, *rest in C:
        row = ROWS.get(name, row)
        out.append(("E-Confirm" + name, "確認 · " + title.rstrip("？"), lambda b=base, t=title, r=rest: over(pages["E-" + b](), confirm(b, t, *r)), row))
    for name, base, title, *rest in J:
        out.append(("E-" + name, "進度 · " + title, lambda b=base, t=title, r=rest: over(pages["E-" + b](), job(t, *r), right=True), "工作進度"))
    return out
