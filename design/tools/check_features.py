#!/usr/bin/env python3
"""檢查方向 E 的畫板有沒有漏掉 design/redesign/ia.md 列的功能，以及連結有沒有斷。

用法：python3 design/tools/check_features.py

每一條是「畫板：必須找得到的字」。用 | 分開的是同一個功能的不同說法，找到一個就算有。
改了畫面用字就改這裡，不要為了通過而刪掉一條。
"""
import html
import re
import sys
from pathlib import Path

SCREENS = Path(__file__).resolve().parent.parent / "redesign" / "screens"

FEATURES = {
    "Login": "Passkey;帳號;密碼;公司帳號;復原碼;忘記密碼",
    "Setup": "管理員;二次驗證;第一台主機;對外網址",
    "Search": "重啟 shop;部署 shop;看 shop 的日誌;專案;網站;容器",
    "Job": "取消部署;完整輸出;在背景繼續;第 3 步",
    "Confirm": "會改什麼;不受影響;反悔的話;前後差異",
    "ConfirmDanger": "會刪掉;輸入 wiki 確認;先備份一份",
    "NavFolded": "4 件事等你處理",
    "Home": "4 件事等你處理;建議;主機;專案;備份;更新;最近的活動;語言;切換深淺色;登出",
    "HomeEmpty": "加一台主機;部署第一個專案;開始備份;1Panel",
    "Projects": "有問題;已停止;依主機分組;依環境分組;選取多個;新增專案;重啟;停止;複製到新環境;移除",
    "ProjectNew1": "GitHub;範本;Compose 檔;映像;全部倉庫;全部範本;用建議值部署",
    "ProjectNew2": "名稱;主機;環境;.env;網址;HTTPS;Port;資料位置;資源上限;網路",
    "ProjectNew3": "檢查結果;改成內部;部署",
    "RepoPicker": "搜尋倉庫;分支;Compose 檔;手動輸入;指定版本|tag|commit",
    "Templates": "搜尋範本;資料庫;記憶體",
    "Project": "服務;CPU;記憶體;關係圖;目前的版本;正式環境;新增環境;重啟;停止;複製到新環境;打開網站",
    "ProjectDeploys": "回到這版;看原因;花費",
    "Deploy": "步驟;程式差異;完整輸出;更新並重試;只重試",
    "ProjectVars": "新增變數;上傳 .env;共用;機密;輪替|換一組;套用",
    "ProjectLogs": "搜尋日誌;worker;只看錯誤;最近 1 小時;下載;暫停",
    "ProjectSettings": "用途;一般;來源;自動部署;部署方式;Compose 檔;移除專案;健康檢查;批准;不中斷|滾動",
    "Service": "日誌;終端機;檔案;設定;Port;資料位置;完整設定;資源上限;健康檢查",
    "Sites": "新增網站;憑證;執行環境;流量;全部主機;防護",
    "StateEmpty": "還沒有網站入口;裝在",
    "SiteNew": "類型;自動申請;用自己的;只給內網;DNS 驗證",
    "Site": "轉送規則;HTTPS;防護;流量;日誌;設定;最近的錯誤",
    "SiteRoutes": "新增規則;健康檢查;分配方式;逾時;試試看",
    "SiteHttps": "到期;立刻換新;HSTS;上傳憑證;DNS 驗證",
    "SiteSettings": "Cloudflare;Tunnel;上傳上限;快取;壓縮;重新導向;標頭;以前的設定;換回|復原|還原",
    "Certs": "新增憑證;到期;來源",
    "Runtimes": "新增環境;擴充套件;依賴|相依套件;重新建置|重建",
    "Traffic": "請求量;錯誤;熱門路徑;國家;裝置;Cloudflare;沒算進來",
    "Databases": "裝一個新的;連接已經在跑的;連遠端的;連線",
    "Database": "複製連線字串;最慢的查詢;連線;上次備份",
    "DbData": "加篩選;新增一列;結構;索引;匯入;匯出;別人同時",
    "DbQuery": "執行;歷史查詢;匯出 CSV",
    "DbUsers": "新增帳號;權限;換密碼",
    "DbBackup": "立刻備份;還原;改設定",
    "DbSettings": "所有人;指定的 IP;升級;記憶體",
    "Hosts": "新增主機;選取多個;群組;加標籤;進入維護;重新開機;關機;移除",
    "HostNew": "複製;離線安裝包;代理;憑證;取個名字;重新產生代碼",
    "Host": "改看表格;CPU;記憶體;磁碟;網路;24 小時;7 天;30 天;GPU;最吃資源的程序;這台上的專案;重新開機;關機",
    "HostOffline": "重新連線;重新註冊;受影響的;最後收到的狀態",
    "HostContainers": "映像;網路;儲存卷;重啟;停止",
    "HostFiles": "上傳;新增;權限;擁有者;壓縮;解壓縮;分享;回收桶;歷史版本;複製到",
    "FileEdit": "歷史版本;下載;儲存",
    "HostTerminal": "常用指令;新分頁;以 tim 登入;下載紀錄",
    "HostSystem": "系統服務;套件;程序;使用者;SSH;時間與名稱;日誌;設定檔;簽章",
    "HostProcs": "搜尋程序;CPU 高的在前;記憶體多的在前;調整優先順序;結束程序;強制結束;不能動",
    "HostUsers": "一般帳號;系統帳號;怎麼登入;允許 sudo;取消 sudo;換密碼;改群組;停用;啟用;刪除;新增使用者;上次登入",
    "ConfirmProcKill": "會改什麼;會不會中斷;不受影響;反悔的話;取消;先請它自己結束",
    "ConfirmUserDelete": "會改什麼;會不會中斷;不受影響;反悔的話;取消;改成停用;連同家目錄",
    "HostDisks": "網路磁碟 SMB;網路磁碟 NFS;搬移資料;快照;RAID;LVM;加密;預設;被什麼用掉",
    "DiskWizard": "RAID;加密;LVM;格式",
    "HostNetwork": "新增規則;封鎖;網卡;IP;DNS;路由",
    "HostSettings": "用途;換一張;停用憑證;名稱;標籤;維護;容器引擎;Podman;重新註冊;變更紀錄;移除主機;只移除|不再管理;還原",
    "Containers": "新增容器;接管;映像;啟動;停止;重啟",
    "Images": "映像;網路;儲存卷;清理;拉取;刪除",
    "Container": "日誌;終端機;檔案;設定;打開 shop;Port",
    "Cron": "新增排程;腳本;下次;停用;立刻執行",
    "CronNew": "做什麼;什麼時候;失敗怎麼辦;Cron 寫法;還沒跑完;錯過;重試",
    "CronRun": "上次的輸出;執行紀錄;立刻執行",
    "Updates": "系統套件;容器映像;HazelminX;維護時段;依套件看;依主機看;不更新;照建議安裝",
    "Backups": "新增備份;沒備份;失敗;立刻備份;還原",
    "BackupNew": "備什麼;存哪裡;多久一次;留幾份;加密;壓縮;限速;一致",
    "BackupDest": "新增目的地;測試;金鑰|密碼;哪些主機|能用的主機",
    "BackupHistory": "還原;下載;驗證|檢查;試還原|演練",
    "BackupItem": "立刻備份;還原;試還原;修改",
    "Restore": "選哪份;還原到哪;會被蓋掉的;確認;只拿回幾個檔案;別",
    "Problems": "未處理;已知道;全部;靜音;建議",
    "Problem": "影響;經過;證據;照順序試;靜音",
    "MonLogs": "全部主機;全部來源;最近 3 小時;下載;存成常用",
    "MonRules": "新增規則;什麼時候通知;通知誰;改門檻|修改",
    "MonNotify": "新增管道;送測試;靜音時段;Webhook;Email",
    "Exposed": "封鎖;改來源;沒問題;資料庫;主機",
    "Waf": "模式;不要擋;規則更新;可信的代理;今天擋下",
    "LoginGuard": "解除;規則;永遠不擋;封鎖來源",
    "SshKeys": "新增金鑰;撤銷;主機指紋;選取多個",
    "Jobs": "進行中;失敗;取消;重試|再做一次;看輸出",
    "Audit": "匯出;搜尋紀錄;全部成員;- a41c9e2;+ 7be2f10",
    "Approvals": "批准;退回;影響;我送出的;已處理",
    "Extensions": "Kubernetes;AI 模型;API 代理;物件儲存;主機服務;開啟;會裝",
    "K8s": "新增叢集;應用;網路;儲存;節點;Helm;設定;YAML;升級;備份;排不上|排不進|為什麼沒跑|看原因",
    "AI": "下載模型;試聊;推論服務;上限;Hugging Face;Ollama;GPU|顯示卡",
    "ApiProxy": "新增服務;Token;用量;失敗;限速|每分鐘;路徑;匯入",
    "Buckets": "新增儲存桶;存取金鑰;設定;檔案",
    "HostServices": "DNS;DHCP;郵件;檔案分享;FTP;安裝;新增紀錄;以前的設定|設定檔|歷史版本|回到",
    "Members": "邀請;角色;公司帳號登入;登入規則;能管什麼;只能看;可以部署;管理主機;查帳;擁有者",
    "Connections": "GitHub;映像倉庫;範本來源;憑證;DNS;Cloudflare;代理",
    "Platform": "語言;時區;管理入口;更新;備份與復原;診斷包;關於;移除;保留",
    "Developer": "API Token;Webhook;AI 工具;匯出設定",
    "Migrate": "1Panel;OpenResty;接管現有的容器;預覽;掃描;挑要搬的;執行",
    "Account": "多久沒動作;保留我的 API Token;時區;個人資料;密碼;二次驗證;Passkey;復原碼;登入中的裝置;外觀",
    "Help": "想做什麼;帶我做;這些字是什麼意思;鍵盤;使用手冊;回報問題",
    "JobShop": "取消部署;完整輸出;在背景繼續", "JobBackup": "取消備份;完整輸出;在背景繼續", "JobGateway": "取消安裝;完整輸出;在背景繼續", "JobCron": "停止;完整輸出;在背景繼續", "JobRestore": "取消還原;完整輸出;在背景繼續",
    "StateLoading": "讀取中", "StateError": "現在再試;原始錯誤訊息", "StateStopped": "重新啟動;日誌",
}


# 每張確認框都要回答這四件事，也都要能取消。
CONFIRM = "會改什麼;會不會中斷;不受影響;反悔的話;取消"


def text(raw: str) -> str:
    """畫面上看得到、點得開或滑過會出現的字。拿掉每頁都有的側欄，免得側欄的字被算成這頁的功能。"""
    raw = re.sub(r"<style.*?</style>", "", raw, flags=re.S)
    raw = re.sub(r'<aside class="side".*?</aside>', "", raw, flags=re.S)
    raw = re.sub(r'<details class="mn left menu".*?</details>', "", raw, count=1, flags=re.S)
    tips = " ".join(re.findall(r'(?:title|aria-label)="([^"]+)"', raw))
    return re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", "", raw) + " " + tips))


def main() -> int:
    raw = {p.name[2:-8]: p.read_text(encoding="utf-8") for p in SCREENS.glob("E-*.dc.html")}
    FEATURES.update({n: CONFIRM for n in raw if n.startswith("Confirm") and n not in FEATURES})
    bad = ["沒有功能清單的畫板：" + n for n in sorted(set(raw) - set(FEATURES))]
    bad += ["少了畫板：" + n for n in sorted(set(FEATURES) - set(raw))]
    count = 0
    for name, items in FEATURES.items():
        body = text(raw.get(name, ""))
        for item in items.split(";"):
            count += 1
            if not any(w in body for w in item.split("|")):
                bad.append("%s：找不到「%s」" % (name, item))
    for name, page in raw.items():
        side = re.search(r'<aside class="side".*?</aside>', page, flags=re.S)
        if side:
            count += 1
            if "收合側欄" not in side.group(0) or 'id="navc"' not in page:
                bad.append("%s：側欄不能收合" % name)
        for target in set(re.findall(r'href="E-([\w-]+)\.dc\.html"', page)) - set(raw):
            bad.append("%s：連到不存在的 %s" % (name, target))
        for tgt in re.findall(r'<a [^>]*href="#"[^>]*>', page):
            bad.append("%s：沒有目的地的連結 %s" % (name, tgt[:80]))
    print("\n".join(bad))
    print("%d 張畫板、%d 項功能，%d 個問題" % (len(raw), count, len(bad)))
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
