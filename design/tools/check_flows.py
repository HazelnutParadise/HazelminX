#!/usr/bin/env python3
"""實際點過方向 E 的畫板：主要流程每一步都看得到、點得到、停在該到的畫板；每個切換、選單、收合區都打得開且不超出畫面。

用法：python3 design/tools/check_flows.py <render-dir>
<render-dir> 是 build_redesign.py --render-dir 的輸出。桌面 1440 與手機 360 各跑一次，有問題時結束碼 1。需要 playwright。
"""
import asyncio, os, sys
from playwright.async_api import async_playwright

R = os.path.abspath(sys.argv[1])
# 流程: (從哪一頁開始, [(要點的東西, 應該到的畫板；None 表示不換頁或不檢查)])
FL={
"處理告警(鈴)":("E-Home",[('css=.top summary[title*="件事要處理"]',None),('.top .menu-pop.big >> a:has-text("看原因")',"E-Deploy"),('main a:has-text("更新並重試")',"E-JobShop"),('.modal a:has-text("在背景繼續")',"E-Project")]),
"加主機":("E-HomeEmpty",[('main a:has-text("新增主機")',"E-HostNew")]),
"GitHub 部署":("E-Projects",[('main a:has-text("新增專案")',"E-ProjectNew1"),('a:has-text("下一步")',"E-ProjectNew2"),('main a:has-text("下一步")',"E-ProjectNew3"),('main a.pri:has-text("部署")',"E-Job")]),
"還原":("E-BackupHistory",[('main .btn:has-text("還原") >> nth=0',"E-Restore"),('main a:has-text("下一步")',"E-ConfirmRestore"),('.modal a.pri',"E-JobRestore")]),
"封鎖 Port":("E-HostNetwork",[('main a:has-text("封鎖")',"E-Confirm"),('.modal a.pri',"E-Exposed")]),
"部署":("E-Project",[('main a.pri:has-text("部署")',"E-ConfirmDeploy"),('.modal a.pri',"E-JobShop")]),
"重啟":("E-Project",[('main summary[title="更多動作"]',None),('main .menu-pop >> a:has-text("重啟")',"E-ConfirmRestart"),('.modal a.pri',"E-Project")]),
"關機":("E-Host",[('main summary[title="更多動作"]',None),('main .menu-pop >> a:has-text("關機")',"E-ConfirmHostOff"),('.modal a:has-text("取消")',"E-Host")]),
"強制結束程序":("E-Host",[('main a:has-text("全部程序")',"E-HostProcs"),('main .pane:visible tr:has-text("python3") summary',None),('main .menu-pop:visible >> a:has-text("強制結束")',"E-ConfirmProcKill"),('.modal a:has-text("先請它自己結束")',"E-ConfirmProcEnd"),('.modal a.dng',"E-HostProcs")]),
"允許 sudo":("E-HostUsers",[('main .pane:visible tr:has-text("deploy") summary',None),('main .menu-pop:visible >> a:has-text("允許 sudo")',"E-ConfirmSudoAllow"),('.modal a.pri',"E-HostUsers")]),
"回滾":("E-ProjectDeploys",[('main a:has-text("回到這版")',"E-ConfirmRollback"),('.modal a.pri',"E-Project")]),
"批准":("E-Approvals",[('main .acts a:has-text("批准")',"E-ConfirmApprove"),('.modal a.pri',"E-JobShop")]),
"更新":("E-Home",[('main a.stat:has-text("更新")',"E-Updates"),('main a.pri',"E-ConfirmUpdates")]),
"備份 wiki":("E-Home",[('main a:has-text("開始備份")',"E-BackupNew"),('main a.pri',None)]),
"清空間":("E-Home",[('main a:has-text("清出空間")',"E-HostDisks"),('main a.pri',"E-ConfirmClean")]),
}
async def run(ctx,k,v,w,theme):
    pg=await ctx.new_page(); await pg.set_viewport_size({"width":w,"height":900}); n=v[0]
    try:
        await pg.goto(f"file://{R}/{n}-{theme}.html")
        for sel,to in v[1]:
            await pg.locator(sel).first.click(timeout=3000); await pg.wait_for_timeout(60)
            cur=os.path.basename(pg.url).rsplit("-",1)[0]
            if to and cur!=to: return f"壞了 {k}@{w}: {sel} → {cur}，應到 {to}"
        return f"ok {k}@{w} 共 {len(v[1])} 下，停在 {os.path.basename(pg.url)}"
    except Exception as e: return f"壞了 {k}@{w}: {sel}: {str(e)[:160]}"
    finally: await pg.close()
async def inter(ctx,name,w):
    """每頁：切換列每一格都切得動、有內容；每個選單、收合區都打得開且不超出畫面。"""
    pg=await ctx.new_page(); await pg.set_viewport_size({"width":w,"height":900}); await pg.goto(f"file://{R}/{name}-dark.html"); 
    r=await pg.evaluate("""()=>{const bad=[];let n=0;
      for(const sw of document.querySelectorAll('.sw')){[...sw.querySelectorAll(':scope>.lbs>label')].forEach((l,i)=>{l.click();n++;
        const vis=[...sw.querySelectorAll(':scope>.panes>.pane')].map(p=>getComputedStyle(p).display!='none');
        if(vis.filter(Boolean).length!=1||!vis[i])bad.push('切換 '+l.textContent);
        else if(sw.querySelectorAll(':scope>.panes>.pane')[i].innerText.trim().length<2)bad.push('空的 '+l.textContent);
        if(document.documentElement.scrollWidth>innerWidth)bad.push('切到 '+l.textContent+' 後變寬 '+document.documentElement.scrollWidth)});
        sw.querySelector(':scope>.lbs>label')?.click()}
      for(const d of document.querySelectorAll('details')){ if(!d.getClientRects().length)continue; d.open=true;n++;
        const p=d.querySelector(':scope>:not(summary)');const b=p.getBoundingClientRect();
        if(b.width<2)bad.push('打不開 '+(d.querySelector('summary').title||d.querySelector('summary').textContent));
        else if(b.left<-1||b.right>innerWidth+1)bad.push('選單超出畫面 '+(d.querySelector('summary').title||d.querySelector('summary').textContent)+' '+Math.round(b.left)+'..'+Math.round(b.right));
        d.open=false}
      return [n,bad]}""")
    await pg.close(); return name,w,r
async def fold(ctx,name):
    """側欄收合：收成圖示、內容變寬、滑過看得到名稱、鍵盤也能操作，再按一次會展開。"""
    pg=await ctx.new_page(); await pg.set_viewport_size({"width":1440,"height":900}); await pg.goto(f"file://{R}/{name}-dark.html")
    w=lambda q:pg.evaluate("q=>document.querySelector(q).getBoundingClientRect().width",q)
    tip=lambda:pg.evaluate("()=>getComputedStyle(document.querySelector('.side .nav:nth-of-type(2)'),'::after').content")
    try:
        await pg.evaluate("()=>scrollTo(0,document.body.scrollHeight)")
        if not await pg.evaluate("()=>{const b=document.querySelector('.side .fold').getBoundingClientRect();return b.top>=0&&b.bottom<=innerHeight}"): return "壞了 側欄收合：捲動後按鈕不在畫面上"
        a,m=await w(".side"),await w("main"); await pg.locator(".side .fold").click()
        if not (await w(".side")<80<a and await w("main")>m+100): return "壞了 側欄收合：寬度沒變"
        if "收合" in await pg.locator(".side .fold").inner_text(): return "壞了 側欄收合：按鈕沒有改成展開"
        await pg.locator(".side .nav:nth-of-type(2)").hover()
        if "專案" not in await tip(): return "壞了 側欄收合：滑過沒有名稱"
        await pg.locator("#navc").focus(); await pg.keyboard.press("Space")
        if await w(".side")!=a: return "壞了 側欄收合：鍵盤展不開"
        return "ok 側欄收合與展開"
    except Exception as e: return f"壞了 側欄收合: {str(e)[:160]}"
    finally: await pg.close()
async def main():
    fails=0
    async with async_playwright() as p:
        b=await p.chromium.launch(); ctx=await b.new_context(reduced_motion="reduce")
        for x in await asyncio.gather(*[run(ctx,k,v,w,"dark") for k,v in FL.items() for w in (1440,360)]):
            print(x); fails+=x.startswith("壞了")
        x=await fold(ctx,"E-Home"); print(x); fails+=x.startswith("壞了")
        g=asyncio.Semaphore(10)
        async def q(n,w):
            async with g: return await inter(ctx,n,w)
        names=sorted(f[:-10] for f in os.listdir(R) if f.endswith("-dark.html")); tot=0
        for n,w,(c,bad) in await asyncio.gather(*[q(n,w) for n in names for w in (1440,360)]):
            tot+=c
            if bad:
                fails+=1; print("壞了",n,w,bad[:6])
        print("%d 條流程、%d 次互動，%d 個問題"%(len(FL),tot,fails))
        await b.close()
    return 1 if fails else 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
