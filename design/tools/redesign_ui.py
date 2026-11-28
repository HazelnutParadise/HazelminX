"""方向 E（重新設計）畫板的外框、樣式與共用元件。

頁面清單與規則見 design/redesign/ia.md。這裡不引用 hxui.py，版面全部重寫；
只沿用版面掃描（scan_layout.py）認得的類別名稱：main、.panel、.row、.tw、.st、.btn、.chip、.modal。
"""
import re

FONT_LINK = ('<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Geist:wght@400;500;600;700'
             '&family=Geist+Mono:wght@400;500&family=Noto+Sans+TC:wght@400;500;700&display=swap">')

CSS = """
body{margin:0}
.hb{--bg:#0B0C11;--panel:#13141B;--raised:#1B1D27;--line:#262935;--hair:#1D1F29;--ink:#F3F4F6;--muted:#A2A8B4;--faint:#8A91A0;
 --acc:#8B8DF8;--accbg:#5558E8;--accink:#FFFFFF;--accsoft:#1D1F3D;--ok:#34D399;--warn:#FBBF24;--dng:#F87171;--dngbg:#B93838;--info:#60A5FA;--scrim:rgba(0,0,0,.6);
 font-family:"Geist","Noto Sans TC","PingFang TC","Microsoft JhengHei",sans-serif;font-size:14px;line-height:1.55;color:var(--ink);background:var(--bg);color-scheme:dark;
 position:relative;display:grid;grid-template-columns:228px minmax(0,1fr);min-height:100vh;box-sizing:border-box}
.hb.theme-light{--bg:#F6F7F9;--panel:#FFFFFF;--raised:#EEF0F4;--line:#DDE1E8;--hair:#EBEEF2;--ink:#12151C;--muted:#566070;--faint:#5E6878;
 --acc:#4338CA;--accbg:#4F46E5;--accink:#FFFFFF;--accsoft:#E8E9FD;--ok:#047857;--warn:#955A06;--dng:#B91C1C;--dngbg:#B91C1C;--info:#1D4ED8;--scrim:rgba(15,20,30,.4);color-scheme:light}
.hb *{box-sizing:border-box}
.hb a{color:inherit;text-decoration:none}
.hb h1,.hb h2,.hb h3,.hb p{margin:0}
.hb button{font:inherit;color:inherit}
.hb svg.ic{width:16px;height:16px;flex:none;stroke:currentColor;fill:none;stroke-width:1.6;stroke-linecap:round;stroke-linejoin:round}
.mono{font-family:"Geist Mono",ui-monospace,Menlo,monospace;font-size:13px}
.num{font-variant-numeric:tabular-nums}
.mute{color:var(--muted)}

/* 側欄 */
.side{background:var(--panel);border-right:1px solid var(--line);padding:14px 10px;display:flex;flex-direction:column;gap:2px}
.brand{display:flex;align-items:center;gap:9px;padding:6px 10px 14px;font-weight:600;font-size:15px}
.brand i{width:22px;height:22px;border-radius:6px;background:var(--accbg);display:block}
.nav{display:flex;align-items:center;gap:10px;padding:7px 10px;border-radius:8px;color:var(--muted);font-weight:500}
.nav:hover{background:var(--raised);color:var(--ink)}
.nav.on{background:var(--accsoft);color:var(--acc)}
.nav .cnt{margin-left:auto;font-size:12px;background:var(--raised);border-radius:999px;padding:0 7px;color:var(--ink)}
.nav.sub{padding-left:36px;font-weight:400;font-size:13.5px}
.side .gap{flex:1;min-height:16px}
.side .cap{font-size:12px;color:var(--faint);padding:12px 10px 4px}

/* 頂列 */
.col{display:flex;flex-direction:column;min-width:0}
.top{height:54px;display:flex;align-items:center;gap:10px;padding:0 24px;border-bottom:1px solid var(--line);background:var(--bg)}
.ib.menu{display:none}
.search{display:flex;align-items:center;gap:8px;height:34px;padding:0 12px;border:1px solid var(--line);border-radius:8px;color:var(--faint);background:var(--panel);width:min(340px,100%);min-width:0}
.search kbd{margin-left:auto;font:inherit;font-size:12px;border:1px solid var(--line);border-radius:5px;padding:0 5px}
.top .sp{flex:1}
.ib{display:inline-flex;align-items:center;justify-content:center;gap:6px;min-width:34px;height:34px;padding:0 8px;border-radius:8px;border:1px solid transparent;background:none;color:var(--muted);cursor:pointer;position:relative}
.ib:hover{background:var(--raised);color:var(--ink)}
.ib .dot{position:absolute;top:5px;right:5px;width:8px;height:8px;border-radius:50%;background:var(--dng)}
.ib.job{border-color:var(--line);color:var(--ink);font-size:13px}
.avatar{flex:none;width:30px;height:30px;border-radius:50%;background:var(--raised);display:flex;align-items:center;justify-content:center;font-size:12px;font-weight:600}

/* 內容 */
main{padding:28px 32px 56px;width:100%;max-width:1180px;margin:0 auto;display:flex;flex-direction:column;gap:20px;min-width:0}
main.narrow{max-width:760px}
.crumbs{display:flex;flex-wrap:wrap;gap:6px;color:var(--muted);font-size:13px}
.crumbs a:hover{color:var(--ink)}
.head{display:flex;flex-wrap:wrap;align-items:flex-start;gap:12px 16px}
.head .tt{flex:1 1 260px;min-width:0;display:flex;flex-direction:column;gap:4px}
.head h1{font-size:24px;font-weight:600;line-height:1.3;display:flex;flex-wrap:wrap;align-items:center;gap:10px}
.head p{color:var(--muted)}
.head h1 .st,.head h1 .chip{font-size:14px;font-weight:500}
.acts{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
.btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;height:34px;padding:0 14px;border-radius:8px;border:1px solid var(--line);background:var(--panel);color:var(--ink);font-weight:500;white-space:nowrap;cursor:pointer}
.btn:hover{background:var(--raised)}
.btn.pri{background:var(--accbg);border-color:var(--accbg);color:var(--accink)}
.btn.dng{background:var(--dngbg);border-color:var(--dngbg);color:#fff}
.btn.sm{height:28px;padding:0 10px;font-size:13px}
.btn.off{opacity:.5}
.tabs{display:flex;gap:2px;border-bottom:1px solid var(--line);overflow-x:auto}
.tab{padding:9px 14px;color:var(--muted);font-weight:500;white-space:nowrap;border-bottom:2px solid transparent;margin-bottom:-1px}
.tab.on{color:var(--ink);border-bottom-color:var(--acc)}
.tab:hover{color:var(--ink)}
.pills{display:flex;flex-wrap:wrap;gap:6px;align-items:center}
.chip{display:inline-flex;align-items:center;gap:6px;height:28px;padding:0 11px;border-radius:999px;border:1px solid var(--line);color:var(--muted);font-size:13px;white-space:nowrap}
.chip.on{background:var(--accsoft);border-color:transparent;color:var(--acc)}
.chip b{font-weight:500;color:inherit}
.bar{display:flex;flex-wrap:wrap;gap:10px;align-items:center}
.bar .sp{flex:1}

.panel{background:var(--panel);border:1px solid var(--line);border-radius:12px;min-width:0}
.panel>.ph{display:flex;flex-wrap:wrap;align-items:center;gap:8px 12px;padding:14px 18px;border-bottom:1px solid var(--hair)}
.panel>.ph h2{font-size:15px;font-weight:600;flex:1;min-width:0}
.panel>.pb{padding:16px 18px;display:flex;flex-direction:column;gap:14px}
.grid2{display:grid;grid-template-columns:minmax(0,1.6fr) minmax(0,1fr);gap:20px;align-items:start}
.grid2.eq{grid-template-columns:repeat(2,minmax(0,1fr))}
.stack{display:flex;flex-direction:column;gap:20px;min-width:0}
.split{display:grid;grid-template-columns:190px minmax(0,1fr);gap:24px;align-items:start}
.rail{display:flex;flex-direction:column;gap:2px;min-width:0}

/* 狀態 */
.st{display:inline-flex;align-items:center;gap:7px;white-space:nowrap}
.st i{width:9px;height:9px;flex:none;border-radius:50%;background:var(--faint)}
.st.ok i{background:var(--ok)}
.st.warn i{background:var(--warn);border-radius:0;clip-path:polygon(50% 0,100% 100%,0 100%)}
.st.dng i{background:var(--dng);border-radius:2px}
.st.off i{background:none;border:1.5px solid var(--faint)}
.st.run i{background:none;border:2px solid var(--info);border-right-color:transparent}
.st.warn{color:var(--warn)}.st.dng{color:var(--dng)}.st.off{color:var(--muted)}

/* 數字列 */
.stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:12px}
.stat{background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:14px 16px;display:flex;flex-direction:column;gap:2px;min-width:0}
.stat .k{color:var(--muted);font-size:13px}
.stat .v{font-size:26px;font-weight:600;line-height:1.25}
.stat .v small{font-size:14px;font-weight:400;color:var(--muted)}
.stat .s{font-size:13px}

/* 表格 */
.tw{overflow-x:auto}
table.t{width:100%;border-collapse:collapse}
.t th{font-size:12.5px;font-weight:500;color:var(--faint);text-align:left;padding:10px 16px;white-space:nowrap;border-bottom:1px solid var(--hair)}
.t td{padding:12px 16px;border-bottom:1px solid var(--hair);vertical-align:middle}
.t tr:last-child td{border-bottom:0}
.t tbody tr:hover{background:var(--raised)}
.t .nm{font-weight:500;display:block;min-width:72px}
.t .nm small{display:block;font-weight:400;color:var(--muted);font-size:12.5px;overflow-wrap:anywhere}
.t .r{text-align:right}
.t .mono,.t .num{white-space:nowrap}
.t .nm .mono{white-space:normal;overflow-wrap:anywhere}
.t td.act{width:1%;white-space:nowrap;text-align:right}
.t td.act .btn+.btn,.t td.act .btn+.ib{margin-left:6px}
.sel{background:var(--accsoft)}

/* 清單列 */
.list{display:flex;flex-direction:column}
.li{display:flex;flex-wrap:wrap;align-items:center;gap:8px 14px;padding:13px 18px;border-bottom:1px solid var(--hair)}
.li:last-child{border-bottom:0}
.li .tx{flex:1 1 160px;min-width:0}
.li .tx b{font-weight:500;display:block}
.li .tx span{color:var(--muted);font-size:13px}
.li .when{color:var(--muted);font-size:13px;white-space:nowrap}

/* 量表與圖 */
.meter{display:grid;grid-template-columns:72px minmax(60px,1fr) auto;gap:10px;align-items:center}
.meter .k{color:var(--muted);font-size:13px}
.meter .trk{height:8px;border-radius:99px;background:var(--raised);overflow:hidden}
.meter .trk b{display:block;height:100%;border-radius:99px;background:var(--acc)}
.meter.warn .trk b{background:var(--warn)}.meter.dng .trk b{background:var(--dng)}
.meter .val{font-size:13px;white-space:nowrap}
.mini{display:inline-block;width:64px;height:6px;border-radius:99px;background:var(--raised);vertical-align:middle;margin-right:8px;overflow:hidden}
.mini b{display:block;height:100%;background:var(--acc)}
.mini.warn b{background:var(--warn)}.mini.dng b{background:var(--dng)}
.chart{position:relative;height:150px;padding-left:38px}
.chart svg{width:100%;height:100%;display:block}
.chart .y{position:absolute;left:0;font-size:11.5px;color:var(--faint);transform:translateY(-50%)}
.cx{display:flex;justify-content:space-between;font-size:11.5px;color:var(--faint);padding:4px 0 0 38px}

/* 欄位 */
.kv{display:grid;grid-template-columns:minmax(90px,auto) minmax(0,1fr);gap:8px 18px;margin:0}
.kv dt{color:var(--muted)}
.kv dd{margin:0;min-width:0;overflow-wrap:anywhere}
.form{display:flex;flex-direction:column;gap:16px}
.f{display:flex;flex-direction:column;gap:6px;min-width:0}
.f label{font-weight:500;font-size:13.5px}
.f .hint{color:var(--muted);font-size:13px}
.inp{display:flex;align-items:center;gap:8px;min-height:36px;padding:6px 12px;border:1px solid var(--line);border-radius:8px;background:var(--bg);min-width:0;overflow-wrap:anywhere}
.inp.ph{color:var(--faint)}
.inp .sp{flex:1}
.frow{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px}
.opts{display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:10px}
.opt{border:1px solid var(--line);border-radius:10px;padding:12px 14px;display:flex;flex-direction:column;gap:2px;background:var(--panel)}
.opt.on{border-color:var(--acc);background:var(--accsoft)}
.opt b{font-weight:500;display:flex;align-items:center;gap:8px}
.opt span{color:var(--muted);font-size:13px}
.adv{display:flex;align-items:center;gap:8px;color:var(--muted);padding:10px 0 0;border-top:1px solid var(--hair);font-weight:500}
.stepbar{display:flex;flex-wrap:wrap;gap:8px 18px;counter-reset:s}
.stepbar span{counter-increment:s;display:inline-flex;align-items:center;gap:8px;color:var(--muted);white-space:nowrap}
.stepbar span::before{content:counter(s);width:22px;height:22px;border-radius:50%;border:1px solid var(--line);display:inline-flex;align-items:center;justify-content:center;font-size:12px}
.stepbar span.on{color:var(--ink);font-weight:500}
.stepbar span.on::before{background:var(--accbg);border-color:var(--accbg);color:#fff}
.stepbar span.done::before{content:"✓";background:var(--accsoft);border-color:transparent;color:var(--acc)}
.foot{display:flex;flex-wrap:wrap;gap:8px;justify-content:flex-end}
.note{display:flex;gap:10px;align-items:flex-start;padding:12px 14px;border-radius:10px;background:var(--raised);min-width:0}
.note.warn{color:var(--warn)}.note.dng{color:var(--dng)}
.note p{color:var(--ink);min-width:0}
.cmd{display:flex;align-items:center;gap:10px;padding:10px 12px;border-radius:8px;background:var(--bg);border:1px solid var(--line);overflow-x:auto}
.cmd code{font-family:"Geist Mono",ui-monospace,monospace;font-size:13px;white-space:nowrap;flex:1}
.log{background:#07080B;color:#D5D9E0;border-radius:10px;padding:12px 14px;overflow-x:auto;font-family:"Geist Mono",ui-monospace,monospace;font-size:12.5px;line-height:1.7}
.log div{white-space:pre}
.log .e{color:#F87171}.log .w{color:#FBBF24}.log .d{color:#7C8392}
.empty{display:flex;flex-direction:column;align-items:center;gap:10px;text-align:center;padding:44px 20px}
.empty h2{font-size:18px}
.empty p{color:var(--muted);max-width:44ch}
.tip{display:inline-block;background:var(--ink);color:var(--bg);font-size:12.5px;padding:4px 9px;border-radius:6px;white-space:nowrap}
.menu-pop{background:var(--panel);border:1px solid var(--line);border-radius:10px;padding:6px;display:inline-flex;flex-direction:column;min-width:170px;box-shadow:0 12px 32px rgba(0,0,0,.25)}
.menu-pop span{padding:7px 10px;border-radius:6px}
.menu-pop span.d{color:var(--dng)}
.menu-pop hr{border:0;border-top:1px solid var(--hair);margin:4px 0;width:100%}

/* 對話框、側邊面板 */
.scrim{position:absolute;inset:0;background:var(--scrim);display:flex;justify-content:center;align-items:flex-start;padding:84px 16px 40px;z-index:5}
.scrim.right{justify-content:flex-end;padding:0}
.modal{background:var(--panel);border:1px solid var(--line);border-radius:14px;width:min(560px,100%);display:flex;flex-direction:column;box-shadow:0 24px 60px rgba(0,0,0,.35);min-width:0}
.modal.wide{width:min(720px,100%)}
.modal.drawer{width:min(460px,100%);border-radius:0;border-width:0 0 0 1px;min-height:100%}
.modal>.mh{padding:18px 20px 0;display:flex;align-items:flex-start;gap:12px}
.modal>.mh h2{font-size:17px;font-weight:600;flex:1;min-width:0}
.modal>.mb{padding:16px 20px;display:flex;flex-direction:column;gap:14px;min-width:0}
.modal>.mf{padding:14px 20px;border-top:1px solid var(--hair);display:flex;flex-wrap:wrap;gap:8px;justify-content:flex-end}
.joblist{display:flex;flex-direction:column;gap:10px}
.jstep{display:flex;gap:10px;align-items:baseline}
.jstep .when{margin-left:auto;color:var(--muted);font-size:13px;white-space:nowrap}

/* 登入、卡片、終端機 */
.hb.bare{grid-template-columns:minmax(0,1fr)}
main.auth{max-width:440px;justify-content:center;min-height:100vh;padding-top:40px}
main.auth .brand{padding:0;font-size:17px}
.cards{display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:14px}
.card.panel{padding:16px;display:flex;flex-direction:column;gap:8px}
.card b{font-weight:600;display:flex;align-items:center;gap:8px}
.card p{color:var(--muted);font-size:13px;flex:1}
.card .bar{padding-top:4px}
.log.term{min-height:360px}
.log .p{color:#34D399}
.rail .cap{font-size:12px;color:var(--faint);padding:12px 10px 4px}
.rail .cap:first-child{padding-top:0}
.rail.tree .nav{padding:5px 10px;font-size:13.5px;font-weight:400}
.code{font-family:"Geist Mono",ui-monospace,monospace;font-size:13px;line-height:1.7;background:var(--bg);border:1px solid var(--line);border-radius:8px;padding:10px 12px;white-space:pre-wrap;overflow-wrap:anywhere;min-height:92px}
.code .kw{color:var(--acc)}

/* 欄位隱藏：hl 在窄桌面收起，hm 在手機收起 */
@media (max-width:1180px){.hl{display:none}.grid2,.grid2.eq{grid-template-columns:minmax(0,1fr)}}
@media (max-width:900px){
 .hb{grid-template-columns:minmax(0,1fr)}
 .split{grid-template-columns:minmax(0,1fr);gap:14px}
 .rail{flex-direction:row;overflow-x:auto}
 .rail .nav{white-space:nowrap}
 .rail .cap{display:none}
 .side{display:none}
 .ib.menu{display:inline-flex}
 .top{padding:0 14px}
 main{padding:20px 16px 48px}
 .hm{display:none}
 .frow{grid-template-columns:minmax(0,1fr)}
 .t th,.t td{padding:11px 9px}
 .t th:first-child,.t td:first-child{padding-left:14px}
 .t th:last-child,.t td:last-child{padding-right:14px}
 .head h1{font-size:21px}
 .scrim{padding:64px 12px 24px}
 .search span{display:none}
}
"""

ICONS = {
    "home": "M3 8l5-4.5L13 8v5H3z",
    "box": "M2.5 5L8 2l5.5 3v6L8 14l-5.5-3zM2.5 5L8 8l5.5-3M8 8v6",
    "globe": "M8 2a6 6 0 100 12A6 6 0 008 2zM2 8h12M8 2c2 2 2 10 0 12M8 2c-2 2-2 10 0 12",
    "db": "M3 4c0-1.1 2.2-2 5-2s5 .9 5 2-2.2 2-5 2-5-.9-5-2zM3 4v8c0 1.1 2.2 2 5 2s5-.9 5-2V4M3 8c0 1.1 2.2 2 5 2s5-.9 5-2",
    "server": "M2.5 3h11v4h-11zM2.5 9h11v4h-11zM5 5h.01M5 11h.01",
    "save": "M3 3h8l2 2v8H3zM5 3v3h5V3M5 13V9h6v4",
    "pulse": "M1.5 8h3l2-4.5 3 9 2-4.5h3",
    "shield": "M8 2l5 2v4c0 3-2.2 5-5 6-2.8-1-5-3-5-6V4z",
    "clock": "M8 2a6 6 0 100 12A6 6 0 008 2zM8 5v3l2 1.5",
    "grid": "M3 3h4v4H3zM9 3h4v4H9zM3 9h4v4H3zM9 9h4v4H9z",
    "gear": "M8 5.5a2.5 2.5 0 100 5 2.5 2.5 0 000-5zM8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.4 3.4l1.4 1.4M11.2 11.2l1.4 1.4M3.4 12.6l1.4-1.4M11.2 4.8l1.4-1.4",
    "help": "M8 2a6 6 0 100 12A6 6 0 008 2zM6.3 6.3a1.8 1.8 0 113 1.4c-.7.5-1.3.9-1.3 1.8M8 11.5h.01",
    "search": "M7 2.5a4.5 4.5 0 100 9 4.5 4.5 0 000-9zM10.5 10.5L14 14",
    "bell": "M4 11V7a4 4 0 118 0v4l1 1.5H3zM6.5 14h3",
    "plus": "M8 3v10M3 8h10",
    "more": "M3.5 8h.01M8 8h.01M12.5 8h.01",
    "menu": "M2.5 4h11M2.5 8h11M2.5 12h11",
    "x": "M4 4l8 8M12 4l-8 8",
    "copy": "M5.5 5.5h7v7h-7zM3.5 10.5v-7h7",
    "down": "M4 6l4 4 4-4",
    "right": "M6 4l4 4-4 4",
    "git": "M5 3.5a1.5 1.5 0 100 3 1.5 1.5 0 000-3zM5 9.5a1.5 1.5 0 100 3 1.5 1.5 0 000-3zM11 5.5a1.5 1.5 0 100 3 1.5 1.5 0 000-3zM5 6.5v3M11 8.5c0 1.5-2 2-6 2",
    "file": "M4 2h5l3 3v9H4zM9 2v3h3",
    "folder": "M2 4h4l1.5 1.5H14V13H2z",
    "up": "M8 13V3M4 7l4-4 4 4",
    "warn": "M8 2.5l6 10.5H2zM8 6.5v3M8 11.5h.01",
    "check": "M3 8.5l3 3 7-7",
    "term": "M2.5 3h11v10h-11zM5 6.5L7 8.5 5 10.5M8.5 10.5H11",
}


def ic(name):
    return '<svg class="ic" viewBox="0 0 16 16" aria-hidden="true"><path d="%s"/></svg>' % ICONS[name]


def st(kind, text):
    return '<span class="st %s"><i aria-hidden="true"></i>%s</span>' % (kind, text)


def btn(text, kind="", tip="", href="", icon=""):
    cls = "btn" + (" " + kind if kind else "")
    t = ' title="%s"' % tip if tip else ""
    inner = (ic(icon) if icon else "") + text
    if href:
        return '<a class="%s" href="%s"%s>%s</a>' % (cls, href, t, inner)
    return '<button type="button" class="%s"%s>%s</button>' % (cls, t, inner)


def more(tip="更多動作"):
    return '<button type="button" class="ib" title="%s" aria-label="%s">%s</button>' % (tip, tip, ic("more"))


def chip(text, on=False, count=None):
    c = (" <b class=\"num\">%s</b>" % count) if count is not None else ""
    return '<span class="chip%s">%s%s</span>' % (" on" if on else "", text, c)


def mini(pct, kind=""):
    return '<span class="mini %s" aria-hidden="true"><b style="width:%d%%"></b></span><span class="num">%d%%</span>' % (kind, pct, pct)


def meter(label, pct, text, kind=""):
    return ('<div class="meter %s"><span class="k">%s</span><span class="trk" role="img" aria-label="%s %d%%"><b style="width:%d%%"></b></span>'
            '<span class="val num">%s</span></div>') % (kind, label, label, pct, pct, text)


def chart(points, ymax, unit, xlabels):
    n = len(points)
    pts = " ".join("%.1f,%.1f" % (i * 100.0 / (n - 1), 40 - p * 40.0 / ymax) for i, p in enumerate(points))
    ys = "".join('<span class="y" style="top:%d%%">%s%s</span>' % (t, v, unit)
                 for t, v in ((2, ymax), (48, ymax // 2), (94, 0)))
    xs = "".join("<span>%s</span>" % x for x in xlabels)
    return ('<div><div class="chart">%s<svg viewBox="0 0 100 40" preserveAspectRatio="none" role="img" aria-label="趨勢圖">'
            '<path d="M0 20H100M0 0.3H100M0 39.7H100" stroke="var(--hair)" stroke-width="1" vector-effect="non-scaling-stroke" fill="none"/>'
            '<polygon points="0,40 %s 100,40" fill="var(--accsoft)"/>'
            '<polyline points="%s" fill="none" stroke="var(--acc)" stroke-width="2" vector-effect="non-scaling-stroke"/></svg></div>'
            '<div class="cx">%s</div></div>') % (ys, pts, pts, xs)


def kv(items):
    return '<dl class="kv">' + "".join("<dt>%s</dt><dd>%s</dd>" % i for i in items) + "</dl>"


def panel(title, body, action="", pad=True):
    ph = '<div class="ph"><h2>%s</h2>%s</div>' % (title, action) if title else ""
    return '<section class="panel">%s%s</section>' % (ph, '<div class="pb">%s</div>' % body if pad else body)


def table(cols, rows, sel=None):
    """cols: [(標題, 類別)]；rows: 每列是儲存格 HTML 的清單。類別可用 hl、hm、r、act。"""
    th = "".join('<th class="%s">%s</th>' % (c, t) for t, c in cols)
    trs = []
    for i, r in enumerate(rows):
        tds = "".join('<td class="%s">%s</td>' % (cols[j][1], cell) for j, cell in enumerate(r))
        trs.append('<tr class="row%s">%s</tr>' % (" sel" if sel == i else "", tds))
    return '<div class="tw"><table class="t"><thead><tr>%s</tr></thead><tbody>%s</tbody></table></div>' % (th, "".join(trs))


def stats(items):
    out = []
    for k, v, s, href in items:
        out.append('<a class="stat" href="%s"><span class="k">%s</span><span class="v num">%s</span><span class="s">%s</span></a>' % (href, k, v, s))
    return '<div class="stats">' + "".join(out) + "</div>"


def tabs(items, on):
    return '<nav class="tabs" aria-label="分頁">' + "".join(
        '<a class="tab%s" href="%s">%s</a>' % (" on" if i == on else "", h, t) for i, (t, h) in enumerate(items)) + "</nav>"


def head(title, crumbs=None, desc="", actions="", badge=""):
    c = ""
    if crumbs:
        c = '<div class="crumbs">' + " <span>›</span> ".join(
            ('<a href="%s">%s</a>' % (h, t)) if h else "<span>%s</span>" % t for t, h in crumbs) + "</div>"
    d = "<p>%s</p>" % desc if desc else ""
    a = '<div class="acts">%s</div>' % actions if actions else ""
    return '%s<div class="head"><div class="tt"><h1>%s%s</h1>%s</div>%s</div>' % (c, title, badge, d, a)


def field(label, value, hint="", ph=False, mono=False):
    h = '<span class="hint">%s</span>' % hint if hint else ""
    return '<div class="f"><label>%s</label><div class="inp%s%s">%s</div>%s</div>' % (
        label, " ph" if ph else "", " mono" if mono else "", value, h)


def select(label, value, hint=""):
    return field(label, '%s<span class="sp"></span>%s' % (value, ic("down")), hint)


def opts(items, on=0):
    return '<div class="opts">' + "".join(
        '<div class="opt%s"><b>%s%s</b><span>%s</span></div>' % (" on" if i == on else "", ic(icn), t, s)
        for i, (icn, t, s) in enumerate(items)) + "</div>"


def stepbar(names, cur):
    return '<div class="stepbar">' + "".join(
        '<span class="%s">%s</span>' % ("on" if i == cur else ("done" if i < cur else ""), n) for i, n in enumerate(names)) + "</div>"


def note(kind, text):
    return '<div class="note %s">%s<p>%s</p></div>' % (kind, ic("warn" if kind else "help"), text)


def modal(title, body, footer, cls=""):
    return ('<div class="modal %s" role="dialog" aria-label="%s"><div class="mh"><h2>%s</h2>'
            '<button type="button" class="ib" aria-label="關閉" title="關閉">%s</button></div><div class="mb">%s</div>'
            '<div class="mf">%s</div></div>') % (cls, title, title, ic("x"), body, footer)


# 擴充功能開啟後才出現在側欄。畫板只在那個功能自己的頁面把它畫出來。
EXT = {
    "k8s": ("Kubernetes", "grid", "E-K8s"),
    "ai": ("AI 模型", "box", "E-AI"),
    "apiproxy": ("API 代理", "globe", "E-ApiProxy"),
    "buckets": ("物件儲存", "save", "E-Buckets"),
    "hostsvc": ("主機服務", "server", "E-HostServices"),
}

NAV = [
    ("home", "首頁", "home", "E-Home", None),
    ("projects", "專案", "box", "E-Projects", None),
    ("sites", "網站", "globe", "E-Sites", None),
    ("db", "資料庫", "db", "E-Databases", None),
    ("hosts", "主機", "server", "E-Hosts", [("containers", "容器", "E-Containers"), ("cron", "排程", "E-Cron"), ("updates", "更新", "E-Updates")]),
    ("backup", "備份", "save", "E-Backups", None),
    ("monitor", "監控", "pulse", "E-Problems", "3"),
    ("security", "安全", "shield", "E-Exposed", None),
    ("activity", "活動", "clock", "E-Jobs", None),
]


def link(board):
    return board + ".dc.html" if board else "#"


def shell(active, body, overlay="", narrow=False, minh=None, jobs=1):
    s = ['<aside class="side" aria-label="主選單"><div class="brand"><i aria-hidden="true"></i>HazelminX</div>']
    for key, name, icon, board, extra in NAV:
        on = " on" if active == key else ""
        cnt = '<span class="cnt num">%s</span>' % extra if isinstance(extra, str) else ""
        s.append('<a class="nav%s" href="%s">%s%s%s</a>' % (on, link(board), ic(icon), name, cnt))
        if isinstance(extra, list):
            for k2, n2, b2 in extra:
                s.append('<a class="nav sub%s" href="%s">%s</a>' % (" on" if active == k2 else "", link(b2), n2))
    if active in EXT:
        n, icon, board = EXT[active]
        s.append('<a class="nav on" href="%s">%s%s</a>' % (link(board), ic(icon), n))
    s.append('<div class="gap"></div>')
    for key, icon, name, board in (("ext", "grid", "擴充功能", "E-Extensions"), ("settings", "gear", "設定", "E-Members"), ("help", "help", "說明", "")):
        s.append('<a class="nav%s" href="%s">%s%s</a>' % (" on" if active == key else "", link(board), ic(icon), name))
    s.append("</aside>")
    job = ('<a class="ib job" href="%s" title="進行中的工作">%s<span class="num">%d</span></a>' % (link("E-Job"), st("run", ""), jobs)) if jobs else ""
    top = ('<header class="top"><button type="button" class="ib menu" aria-label="選單" title="選單">%s</button>'
           '<a class="search" href="%s" title="搜尋主機、專案、網站">%s<span>搜尋</span><kbd>⌘K</kbd></a><span class="sp"></span>%s'
           '<a class="ib" href="%s" title="3 個問題" aria-label="3 個問題">%s<span class="dot"></span></a>'
           '<a class="avatar" href="%s" title="我的帳號">TL</a></header>') % (ic("menu"), link("E-Search"), ic("search"), job, link("E-Problems"), ic("bell"), link("E-Account"))
    style = ' style="min-height:%dpx"' % minh if minh else ""
    return ('<div class="hb theme-{{theme}}"%s>%s<div class="col">%s<main%s>%s</main></div>%s</div>') % (
        style, "".join(s), top, ' class="narrow"' if narrow else "", body, overlay)


def bare(body):
    """沒有側欄和頂列的頁面：登入、首次設定。"""
    return '<div class="hb bare theme-{{theme}}"><main class="auth">%s</main></div>' % body


def a(text, board):
    return '<a href="%s">%s</a>' % (link(board), text)


def nm(text, sub="", board=""):
    s = "<small>%s</small>" % sub if sub else ""
    inner = '%s%s' % (text, s)
    return '<a class="nm" href="%s">%s</a>' % (link(board), inner) if board else '<span class="nm">%s%s</span>' % (text, s)


def li(status, title, sub, when="", action=""):
    return ('<div class="li row">%s<div class="tx"><b>%s</b><span>%s</span></div>%s%s</div>') % (
        status, title, sub, '<span class="when">%s</span>' % when if when else "", action)


def rail(items, on, label="分類"):
    """左側小選單。items 裡的字串是連結名稱，("cap", 文字) 是分組標題，(名稱, 畫板) 是有連結的項目。"""
    out, i = [], 0
    for it in items:
        if isinstance(it, tuple) and it[0] == "cap":
            out.append('<span class="cap">%s</span>' % it[1])
            continue
        name, board = it if isinstance(it, tuple) else (it, "")
        out.append('<a class="nav%s" href="%s">%s</a>' % (" on" if i == on else "", link(board), name))
        i += 1
    return '<nav class="rail" aria-label="%s">%s</nav>' % (label, "".join(out))


def dc_wrap(title, body, width, height):
    return """<!doctype html>
<html lang="zh-Hant-TW">
<head>
<meta charset="utf-8">
<title>%s</title>
<script src="./support.js"></script>
</head>
<body>
<x-dc>
<helmet>
%s
<style>%s</style>
</helmet>
%s
</x-dc>
<script type="text/x-dc" data-dc-script data-props='{"light":{"editor":"boolean","default":false,"section":"主題"},"$preview":{"width":%d,"height":%d}}'>
class Component extends DCLogic {
  renderVals() {
    const light = this.props.light ?? false;
    return { theme: light ? 'light' : 'dark' };
  }
}
</script>
</body>
</html>
""" % (title, FONT_LINK, CSS, body, width, height)


def plain_html(title, body, theme):
    body = body.replace("{{theme}}", theme)
    body = re.sub(r'href="(E-[\w-]+)\.dc\.html"', lambda m: 'href="%s-%s.html"' % (m.group(1), theme), body)
    return ('<!doctype html><html lang="zh-Hant-TW"><head><meta charset="utf-8">'
            '<meta name="viewport" content="width=device-width, initial-scale=1"><title>%s</title>%s<style>%s</style></head><body>%s</body></html>') % (
        title, FONT_LINK, CSS, body)
