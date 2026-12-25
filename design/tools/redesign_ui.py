"""方向 E（重新設計）畫板的外框、樣式與共用元件。

頁面清單與規則見 design/redesign/ia.md。這裡不引用 hxui.py，版面全部重寫；
只沿用版面掃描（scan_layout.py）認得的類別名稱：main、.panel、.row、.tw、.st、.btn、.chip、.modal。
"""
import re

FONT_LINK = ('<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Geist:wght@400;500;600;700'
             '&family=Geist+Mono:wght@400;500&family=Noto+Sans+TC:wght@400;500;700&display=swap">')

CSS = """
@font-face{font-family:"HX Punct";src:local("PingFang TC"),local("PingFangTC-Regular"),local("Noto Sans TC"),local("Microsoft JhengHei");unicode-range:U+3000-303F,U+FF00-FFEF}
body{margin:0}
.hb{--bg:#0B0C11;--panel:#13141B;--raised:#1B1D27;--line:#262935;--hair:#1D1F29;--ink:#F3F4F6;--muted:#A2A8B4;--faint:#8A91A0;--use:#6A7182;--edge:#363A49;
 --acc:#8B8DF8;--accbg:#5558E8;--accink:#FFFFFF;--accsoft:#1D1F3D;--ok:#34D399;--warn:#FBBF24;--dng:#F87171;--dngbg:#B93838;--info:#60A5FA;--scrim:rgba(4,5,8,.66);
 font-family:"HX Punct","Geist","Noto Sans TC","PingFang TC","Microsoft JhengHei",sans-serif;font-size:14px;line-height:1.55;color:var(--ink);background:var(--bg);color-scheme:dark;
 position:relative;display:grid;grid-template-columns:220px minmax(0,1fr);min-height:100vh;box-sizing:border-box;font-synthesis:none;line-break:strict;-webkit-font-smoothing:antialiased}
.hb.theme-light{--bg:#F6F7F9;--panel:#FFFFFF;--raised:#EEF0F4;--line:#DDE1E8;--hair:#EBEEF2;--ink:#12151C;--muted:#566070;--faint:#5E6878;--use:#8B94A4;--edge:#C6CCD6;
 --acc:#4338CA;--accbg:#4F46E5;--accink:#FFFFFF;--accsoft:#E8E9FD;--ok:#047857;--warn:#955A06;--dng:#B91C1C;--dngbg:#B91C1C;--info:#1D4ED8;--scrim:rgba(15,20,30,.38);color-scheme:light}
.hb *{box-sizing:border-box}
:where(.hb) a{color:inherit;text-decoration:none}
:where(.hb) :is(h1,h2,h3,p){margin:0;text-wrap:pretty}
:where(.hb) button{font:inherit;color:inherit}
.hb :is(a,button,summary,input,label):focus-visible,.hb label:has(input:focus-visible){outline:2px solid var(--acc);outline-offset:2px}
.hb svg.ic{width:16px;height:16px;flex:none;stroke:currentColor;fill:none;stroke-width:1.5;stroke-linecap:round;stroke-linejoin:round}
.mono{font-family:"Geist Mono",ui-monospace,Menlo,monospace;font-size:13px}
.num{font-variant-numeric:tabular-nums}
.mute{color:var(--muted)}
.lk{color:var(--acc);text-decoration:underline;text-decoration-thickness:1px;text-underline-offset:3px;text-decoration-color:color-mix(in srgb,var(--acc) 45%,transparent)}
.lk:hover{text-decoration-color:currentColor}
.term{border-bottom:1px dotted var(--faint);cursor:help;position:relative}
.term>span{display:none;position:absolute;left:0;top:calc(100% + 8px);width:max-content;max-width:260px;padding:8px 11px;border-radius:8px;background:var(--ink);color:var(--bg);font:400 12.5px/1.5 "HX Punct","Geist","Noto Sans TC",sans-serif;white-space:normal;z-index:30}
.term:hover>span,.term:focus>span{display:block}

/* 側欄：和頁面同一層底，不畫框，用間距分組 */
.side{padding:12px 10px 14px 12px;display:flex;flex-direction:column;gap:1px;position:sticky;top:0;align-self:start;height:100vh;overflow-y:auto;scrollbar-width:none}
.side>*{flex-shrink:0}
.brand{display:flex;align-items:center;gap:9px;padding:6px 10px 16px;font-weight:600;font-size:15px;letter-spacing:-.01em}
.brand i{width:20px;height:20px;border-radius:6px;background:var(--accbg);display:block}
.nav{display:flex;align-items:center;gap:10px;min-height:32px;padding:4px 10px;border-radius:8px;color:var(--muted);font-weight:500;cursor:pointer}
.nav:hover{color:var(--ink);background:color-mix(in srgb,var(--raised) 60%,transparent)}
.nav.on{background:var(--raised);color:var(--ink)}
.nav.on .ic{color:var(--acc)}
.nav .cnt{margin-left:auto;font-size:12px;color:var(--dng);font-weight:600}
.nav.sub{padding-left:36px;font-weight:400;font-size:13.5px;min-height:28px}
.nav.first{margin-top:14px}
.side .gap{flex:1;min-height:20px}
/* 側欄收合：只剩圖示，名稱改成滑過或停在上面時出現。手機沒有側欄，所以只在寬螢幕生效。 */
.navc{position:absolute;width:1px;height:1px;opacity:0;pointer-events:none}
.nav .shut{display:none}
@media (min-width:901px){
 .hb:has(>.navc:checked){grid-template-columns:56px minmax(0,1fr)}
 .navc:checked~.side{padding:12px 8px 14px;overflow:visible;z-index:10}
 .navc:checked~.side .brand{padding:6px 0 16px;justify-content:center;font-size:0;gap:0}
 .navc:checked~.side .nav{position:relative;justify-content:center;gap:0;padding:4px;font-size:0}
 .navc:checked~.side .nav.sub{display:none}
 .navc:checked~.side .nav .cnt{position:absolute;top:0;right:0;min-width:16px;padding:0 4px;border-radius:999px;background:var(--dngbg);color:#fff;font-size:10px;line-height:16px;text-align:center}
 .navc:checked~.side .nav[data-n]:is(:hover,:focus-visible)::after{content:attr(data-n);position:absolute;left:calc(100% + 8px);top:50%;transform:translateY(-50%);z-index:30;padding:5px 10px;border-radius:7px;background:var(--ink);color:var(--bg);font:500 12.5px/1.5 "HX Punct","Geist","Noto Sans TC",sans-serif;white-space:nowrap}
 .navc:checked~.side .open{display:none}
 .navc:checked~.side .shut{display:inline}
 .navc:focus-visible~.side .fold{outline:2px solid var(--acc);outline-offset:2px}
}

/* 頂列 */
.col{display:flex;flex-direction:column;min-width:0}
.top{height:54px;display:flex;align-items:center;gap:6px;padding:0 16px 0 4px}
.top>.mn.menu{display:none}
.search{display:flex;align-items:center;gap:8px;height:34px;padding:0 10px 0 12px;border:1px solid var(--line);border-radius:9px;color:var(--faint);background:var(--panel);width:min(360px,100%);min-width:0;white-space:nowrap}
a.search:hover{border-color:var(--edge);color:var(--muted)}
.search kbd,kbd{margin-left:auto;font:500 11px "Geist Mono",monospace;border:1px solid var(--line);border-radius:5px;padding:1px 5px;color:var(--faint)}
.top .sp{flex:1}
.ib{display:inline-flex;align-items:center;justify-content:center;gap:7px;min-width:32px;height:32px;padding:0 7px;border-radius:8px;border:1px solid transparent;background:none;color:var(--muted);cursor:pointer;position:relative;white-space:nowrap}
.ib:hover,.mn[open]>.ib{background:var(--raised);color:var(--ink)}
.ib .n{font-size:12.5px;font-weight:600;color:var(--dng)}
.ib.job{color:var(--ink);font-size:13px;padding:0 10px}
.avatar{flex:none;width:28px;height:28px;border-radius:50%;background:var(--raised);border:1px solid var(--line);display:flex;align-items:center;justify-content:center;font-size:11px;font-weight:600;color:var(--ink)}

/* 內容面：全部內容放在同一張面上，區塊之間用留白和細線分開，不再一格一格畫框 */
main{flex:1;background:var(--panel);border:1px solid var(--line);border-radius:14px;margin:0 10px 10px 0;padding:34px 44px 64px;min-width:0;display:flex;flex-direction:column}
main>.in{width:100%;max-width:1080px;margin:0 auto;display:flex;flex-direction:column;gap:28px;min-width:0;flex:1}
main.narrow>.in{max-width:680px}
.crumbs{display:flex;flex-wrap:wrap;gap:7px;color:var(--faint);font-size:13px;margin-bottom:-18px}
.crumbs a:hover{color:var(--ink)}
.head{display:flex;flex-wrap:wrap;align-items:flex-start;gap:12px 20px}
.head .tt{flex:1 1 300px;min-width:0;display:flex;flex-direction:column;gap:5px}
.head h1{font-size:26px;font-weight:600;line-height:1.3;letter-spacing:-.015em;display:flex;flex-wrap:wrap;align-items:center;gap:6px 14px}
.head p{color:var(--muted);font-size:15px;max-width:62ch}
.head h1 .st,.head h1 .chip{font-size:13.5px;font-weight:500;letter-spacing:0}
.acts{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
.btn{display:inline-flex;align-items:center;justify-content:center;gap:7px;height:34px;padding:0 14px;border-radius:9px;border:1px solid var(--edge);background:var(--raised);color:var(--ink);font-weight:500;white-space:nowrap;cursor:pointer}
.btn:hover{border-color:var(--faint)}
.btn:active{transform:translateY(1px)}
.btn.pri{background:var(--accbg);border-color:var(--accbg);color:var(--accink)}
.btn.pri:hover{background:color-mix(in srgb,var(--accbg) 88%,#000)}
.btn.dng{background:var(--dngbg);border-color:var(--dngbg);color:#fff}
.btn.sm{height:28px;padding:0 11px;font-size:13px;border-radius:8px}
.btn.off{color:var(--faint);background:none;border-style:dashed;cursor:not-allowed}
.tabs{display:flex;gap:22px;border-bottom:1px solid var(--line);overflow-x:auto;scrollbar-width:none;margin-top:-8px}
.tab{padding:9px 0 10px;color:var(--muted);font-weight:500;white-space:nowrap;border-bottom:2px solid transparent;margin-bottom:-1px;cursor:pointer}
.tab.on{color:var(--ink);border-bottom-color:var(--acc)}
.tab:hover{color:var(--ink)}
.pills{display:flex;flex-wrap:wrap;gap:6px;align-items:center}
.chip{display:inline-flex;align-items:center;gap:6px;height:28px;padding:0 11px;border-radius:8px;border:1px solid var(--line);background:none;color:var(--muted);font-size:13px;white-space:nowrap}
button.chip,label.chip,summary.chip{cursor:pointer}
button.chip:hover,label.chip:hover,summary.chip:hover{color:var(--ink);border-color:var(--edge)}
.chip.on{background:var(--accsoft);border-color:transparent;color:var(--acc)}
.chip b{font-weight:500;color:inherit;opacity:.75}
.tag{display:inline-flex;align-items:center;height:22px;padding:0 8px;border-radius:6px;background:var(--raised);color:var(--muted);font-size:12.5px;white-space:nowrap}
.tag.hot{background:var(--accsoft);color:var(--acc)}
.bar{display:flex;flex-wrap:wrap;gap:10px;align-items:center}
.bar .sp{flex:1}

/* 區塊 */
.panel{min-width:0;margin:0 -14px}
.panel>.ph{display:flex;flex-wrap:wrap;align-items:center;gap:6px 12px;padding:0 14px 10px;min-height:38px;border-bottom:1px solid var(--line)}
.panel>.ph h2{font-size:15px;font-weight:600;flex:1;min-width:0;letter-spacing:-.005em}
.panel>.pb{padding:16px 14px 0;display:flex;flex-direction:column;gap:16px}
.panel:not(:has(>.ph))>.pb{padding-top:0}
.grid2{display:grid;grid-template-columns:minmax(0,1.7fr) minmax(0,1fr);gap:32px 60px;align-items:start}
.grid2.eq{grid-template-columns:repeat(2,minmax(0,1fr))}
.stack{display:flex;flex-direction:column;gap:32px;min-width:0}
.split{display:grid;grid-template-columns:150px minmax(0,1fr);gap:44px;align-items:start}
.rail{display:flex;flex-direction:column;gap:1px;min-width:0;margin-left:-10px}
.rail .cap{font-size:12px;color:var(--faint);padding:10px 10px 4px}
.rail .cap:first-child{padding-top:0}
.rail.tree .nav{min-height:28px;font-size:13px;font-weight:400;font-family:"Geist Mono",monospace}

/* 就地切換：小分頁、左側小選單都真的能切 */
.sw{display:flex;flex-direction:column;gap:22px;min-width:0}
.sw.side-by{display:grid;grid-template-columns:150px minmax(0,1fr);gap:44px;align-items:start}
.sw input.r{position:absolute;opacity:0;width:1px;height:1px;pointer-events:none}
.sw label{position:relative}
.panes>.pane{display:none;flex-direction:column;gap:24px;min-width:0}
@@PANES@@
.lbs label.nav:has(input:checked){background:var(--raised);color:var(--ink)}
.lbs label.tab:has(input:checked){color:var(--ink);border-bottom-color:var(--acc)}
.lbs label.chip:has(input:checked){background:var(--accsoft);border-color:transparent;color:var(--acc)}

/* 狀態：顏色＋形狀＋文字 */
.st{display:inline-flex;align-items:center;gap:7px;white-space:nowrap}
.st i{width:8px;height:8px;flex:none;border-radius:50%;background:var(--faint)}
.st.ok i{background:var(--ok)}
.st.warn i{width:10px;height:9px;background:var(--warn);border-radius:0;clip-path:polygon(50% 0,100% 100%,0 100%)}
.st.dng i{background:var(--dng);border-radius:2px}
.st.off i{background:none;border:1.5px solid var(--faint)}
.st.run i{width:10px;height:10px;background:none;border:2px solid var(--info);border-right-color:transparent}
.st.warn{color:var(--warn)}.st.dng{color:var(--dng)}.st.off{color:var(--muted)}
@media (prefers-reduced-motion:no-preference){.st.run i{animation:hxspin 1.1s linear infinite}@keyframes hxspin{to{transform:rotate(360deg)}}}

/* 要處理的事：原因、影響、建議做法、一個按鈕 */
.fixes{border:1px solid var(--edge);border-radius:14px;background:var(--bg);min-width:0}
.fix{display:grid;grid-template-columns:18px minmax(0,1fr) auto;gap:4px 12px;padding:18px 20px;align-items:start}
.fix+.fix{border-top:1px solid var(--line)}
.fix>.st{height:24px}
.fix h3{font-size:15.5px;font-weight:600;line-height:24px}
.fix h3 small{font-size:13px;font-weight:400;color:var(--faint);margin-left:10px;white-space:nowrap}
.fix p{color:var(--muted)}
.fix p.do{color:var(--ink);margin-top:2px}
.fix p.do b{font-weight:500;color:var(--faint);margin-right:8px}
.fix .acts{align-self:center;flex-wrap:nowrap}
.good{display:flex;align-items:center;gap:10px;color:var(--muted)}

/* 數字列：一排，不畫格子 */
.stats{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));border-block:1px solid var(--line)}
.stat{padding:16px 20px;display:flex;flex-direction:column;gap:1px;min-width:0}
.stat+.stat{border-left:1px solid var(--hair)}
.stat:first-child{padding-left:0}
.stat .k{color:var(--muted);font-size:13px}
.stat .v{font-size:24px;font-weight:600;line-height:1.35;letter-spacing:-.02em}
.stat .v small{font-size:14px;font-weight:400;color:var(--muted);letter-spacing:0}
.stat .s{font-size:13px;color:var(--faint)}
a.stat:hover .k{color:var(--acc)}

/* 表格 */
.tw{min-width:0}
.tw.scroll{overflow-x:auto}
table.t{width:100%;border-collapse:collapse}
.t th{font-size:12.5px;font-weight:400;color:var(--faint);text-align:left;padding:9px 14px;white-space:nowrap;border-bottom:1px solid var(--hair)}
.t td{padding:11px 14px;border-bottom:1px solid var(--hair);vertical-align:middle;color:var(--muted)}
.t td:first-child,.t .nm,.t .st.ok{color:var(--ink)}
.t tr:last-child td{border-bottom:0}
.t tbody tr:hover{background:color-mix(in srgb,var(--raised) 55%,transparent)}
.t .nm{font-weight:500;display:block;min-width:72px}
a.nm:hover{color:var(--acc)}
.t .nm .ic{vertical-align:-3px;margin-right:4px;color:var(--faint)}
.t .nm small{display:block;font-weight:400;color:var(--faint);font-size:12.5px;overflow-wrap:anywhere}
.t .lk{color:inherit;text-decoration-color:var(--edge)}
.t .lk:hover{color:var(--acc)}
.t .r{text-align:right}
.t .mono,.t .num{white-space:nowrap}
.t .nm .mono{white-space:normal;overflow-wrap:anywhere}
.t td.act{width:1%;white-space:nowrap;text-align:right}
.t td.act .btn+*{margin-left:4px}
.t td.act>*{vertical-align:middle}
.pb>.tw,.pb .pane>.tw,.pb>.list,.pb .pane>.list{margin-inline:-14px}
.t tr.sel{background:var(--accsoft)}

/* 清單列 */
.list{display:flex;flex-direction:column}
.li{display:flex;flex-wrap:wrap;align-items:center;gap:6px 12px;padding:12px 14px;border-bottom:1px solid var(--hair)}
.li:last-child{border-bottom:0}
.li>.st:first-child,.li>.ic:first-child,.jstep>.st{width:16px;justify-content:center;flex:none}
.li .tx{flex:1 1 160px;min-width:0}
.li .tx b{font-weight:500;display:block}
.li .tx span{color:var(--muted);font-size:13px}
.li .tx b .lk{color:inherit;text-decoration-color:var(--edge)}
.li .when{color:var(--faint);font-size:13px;white-space:nowrap}
.li .no{width:22px;height:22px;border-radius:50%;border:1px solid var(--edge);display:inline-flex;align-items:center;justify-content:center;font-size:12px;color:var(--muted)}

/* 量表與圖：正常是灰色，偏高才上色 */
.meter{display:grid;grid-template-columns:64px minmax(60px,1fr) auto;gap:14px;align-items:center}
.meter .k{color:var(--muted)}
.meter .trk{height:6px;border-radius:99px;background:var(--raised);overflow:hidden}
.meter .trk b{display:block;height:100%;border-radius:99px;background:var(--use)}
.meter.warn .trk b,.mini.warn b{background:var(--warn)}.meter.dng .trk b,.mini.dng b{background:var(--dng)}
.meter .val{font-size:13px;white-space:nowrap}
.mini{display:inline-block;width:48px;height:4px;border-radius:99px;background:var(--raised);vertical-align:middle;margin-right:9px;overflow:hidden}
.mini b{display:block;height:100%;border-radius:99px;background:var(--use)}
.chart{position:relative;height:170px;padding-left:40px}
.chart svg{width:100%;height:100%;display:block}
.chart .y{position:absolute;left:0;font-size:11.5px;color:var(--faint);transform:translateY(-50%);font-variant-numeric:tabular-nums}
.cx{display:flex;justify-content:space-between;font-size:11.5px;color:var(--faint);padding:6px 0 0 40px;font-variant-numeric:tabular-nums}
.seg{display:flex;height:10px;gap:2px;border-radius:4px;overflow:hidden;background:var(--raised)}
.seg i{display:block;height:100%}
.keys{display:flex;flex-wrap:wrap;gap:8px 22px;color:var(--muted);font-size:13px}
.keys span{display:inline-flex;align-items:center;gap:8px;white-space:nowrap}
.keys i{width:10px;height:10px;border-radius:3px;flex:none}
.keys b{color:var(--ink);font-weight:500}

/* 欄位 */
.kv{display:grid;grid-template-columns:minmax(72px,auto) minmax(0,1fr);gap:9px 22px;margin:0}
.kv dt{color:var(--faint)}
.kv dd{margin:0;min-width:0;overflow-wrap:anywhere}
.form{display:flex;flex-direction:column;gap:20px}
.f{display:flex;flex-direction:column;gap:6px;min-width:0}
.f>label{font-weight:500}
.f .hint{color:var(--muted);font-size:13px}
.inp{display:flex;align-items:center;gap:8px;min-height:38px;padding:7px 12px;border:1px solid var(--edge);border-radius:9px;background:var(--bg);min-width:0;overflow-wrap:anywhere}
.inp.ph{color:var(--faint);border-style:dashed}
.inp .sp{flex:1}
.frow{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:20px 16px}
.opts{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px}
.opts.two{grid-template-columns:repeat(2,minmax(0,1fr))}
.opt{position:relative;border:1px solid var(--line);border-radius:11px;padding:13px 14px 13px 38px;display:flex;flex-direction:column;gap:2px;cursor:pointer}
.opt:hover{border-color:var(--edge)}
.opt::before{content:"";box-sizing:border-box;position:absolute;left:13px;top:17px;width:14px;height:14px;border-radius:50%;border:1.5px solid var(--faint)}
.opt input{position:absolute;opacity:0;pointer-events:none}
.opt:has(input:checked){border-color:var(--acc);background:var(--accsoft)}
.opt:has(input:checked)::before{border:4.5px solid var(--acc)}
.opt b{font-weight:500}
.opt span{color:var(--muted);font-size:13px}
.rec{color:var(--acc)!important;font-size:12.5px!important;font-weight:500;margin-left:8px}
.onoff{display:flex;align-items:flex-start;gap:14px;padding:12px 0;border-bottom:1px solid var(--hair);cursor:pointer}
.onoff:last-child{border-bottom:0}
.onoff div{flex:1;min-width:0}.onoff b{display:block;font-weight:500}.onoff span{color:var(--muted);font-size:13px}
.onoff input{appearance:none;flex:none;margin:2px 0 0;width:34px;height:20px;border-radius:99px;background:var(--edge);position:relative;cursor:pointer}
.onoff input::after{content:"";position:absolute;left:3px;top:3px;width:14px;height:14px;border-radius:50%;background:#fff}
.onoff input:checked{background:var(--accbg)}
.onoff input:checked::after{left:17px}

/* 可展開 */
.adv{border-top:1px solid var(--line)}
.adv>summary{display:flex;align-items:center;gap:8px;padding:12px 0 0;color:var(--muted);font-weight:500;cursor:pointer;list-style:none}
.adv>summary:hover{color:var(--ink)}
.adv>summary small{font-size:13px;font-weight:400;color:var(--faint)}
.adv>summary .ic{transition:transform .15s}
.adv[open]>summary .ic{transform:rotate(90deg)}
.adv>.bd{padding:16px 0 4px 24px;display:flex;flex-direction:column;gap:16px}
.hb summary::-webkit-details-marker{display:none}
.hb details:not([open])>:not(summary){display:none}

/* 步驟 */
.stepbar{display:grid;grid-template-columns:repeat(auto-fit,minmax(90px,1fr));gap:10px}
.stepbar span{border-top:3px solid var(--line);border-radius:2px;padding-top:9px;color:var(--faint);font-size:13.5px;min-width:0}
.stepbar span small{display:block;font-size:12.5px;color:var(--faint);overflow-wrap:anywhere}
.stepbar .on{color:var(--ink);font-weight:500;border-top-color:var(--accbg)}
.stepbar .done{color:var(--muted);border-top-color:var(--accbg)}
.foot{display:flex;flex-wrap:wrap;gap:8px;justify-content:flex-end;align-items:center;border-top:1px solid var(--line);padding-top:18px}
.foot .l{flex:1;color:var(--muted);font-size:13px;min-width:120px}
.savebar{position:sticky;bottom:12px;margin-top:auto;display:flex;flex-wrap:wrap;align-items:center;gap:8px 10px;padding:11px 12px 11px 18px;border:1px solid var(--edge);border-radius:12px;background:var(--raised)}
.savebar p{flex:1 1 220px;min-width:0}.savebar p b{font-weight:600}.savebar p span{color:var(--muted)}
.toast{position:sticky;bottom:18px;align-self:center;margin-top:auto;display:flex;align-items:center;gap:16px;padding:9px 10px 9px 18px;border-radius:12px;background:var(--ink);color:var(--bg);max-width:100%}
.toast button{border:0;background:none;font-weight:600;padding:5px 9px;border-radius:7px;cursor:pointer;text-decoration:underline;text-underline-offset:3px;white-space:nowrap}
.note{display:flex;gap:11px;align-items:flex-start;padding:13px 16px;border-radius:11px;background:var(--raised);min-width:0}
.note .ic{margin-top:3px;color:var(--faint)}
.note.warn .ic{color:var(--warn)}.note.dng .ic{color:var(--dng)}
.note p{min-width:0;flex:1}
.cmd{display:flex;align-items:center;gap:10px;padding:10px 10px 10px 14px;border-radius:10px;background:var(--bg);border:1px solid var(--edge)}
.cmd code{font-family:"Geist Mono",ui-monospace,monospace;font-size:13px;flex:1;min-width:0;overflow-wrap:anywhere}
.log{background:#08090D;color:#C9CED8;border:1px solid var(--line);border-radius:11px;padding:14px 16px;overflow-x:auto;font-family:"Geist Mono",ui-monospace,monospace;font-size:12.5px;line-height:1.75;scrollbar-width:thin}
.log div{white-space:pre}
.log .e{color:#F87171}.log .w{color:#FBBF24}.log .d{color:#8B92A1}.log .p{color:#34D399}
.log.term{min-height:380px}
.code{font-family:"Geist Mono",ui-monospace,monospace;font-size:13px;line-height:1.75;background:var(--bg);border:1px solid var(--edge);border-radius:11px;padding:12px 16px;white-space:pre-wrap;overflow-wrap:anywhere;min-height:92px}
.code .kw{color:var(--acc)}
.code .add{color:var(--ok)}.code .del{color:var(--dng)}
.empty{display:flex;flex-direction:column;align-items:flex-start;gap:12px;padding:36px 0 20px;max-width:560px}
.empty>.ic{width:26px!important;height:26px!important;color:var(--faint)}
.empty h2{font-size:20px;font-weight:600;letter-spacing:-.01em}
.empty p{color:var(--muted);font-size:15px}
.sk{display:block;height:12px;border-radius:5px;background:var(--raised)}
.cards{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:12px}
.card.panel{margin:0;border:1px solid var(--line);border-radius:12px;padding:16px;display:flex;flex-direction:column;gap:6px}
a.card.panel:hover{border-color:var(--edge);background:color-mix(in srgb,var(--raised) 40%,transparent)}
.card b{font-weight:600;display:flex;align-items:center;gap:9px}
.card b .ic{color:var(--faint)}
.card p{color:var(--muted);font-size:13px;flex:1}
.card .mute{font-size:12.5px;color:var(--faint)}
.card .bar{padding-top:6px}
.map{display:flex;align-items:stretch;flex-wrap:wrap;gap:10px 34px}
.map>div{flex:1 1 150px;position:relative;border:1px solid var(--line);border-radius:11px;padding:12px 14px;min-width:0}
.map>div+div::before{content:"→";position:absolute;left:-25px;top:50%;transform:translateY(-50%);color:var(--faint)}
.map b{display:block;font-weight:500;overflow-wrap:anywhere}.map span{font-size:13px;color:var(--muted)}

/* 選單 */
.mn{position:relative;display:inline-block;text-align:left}
.mn>summary{list-style:none}
.menu-pop{position:absolute;right:0;top:calc(100% + 6px);z-index:20;background:var(--raised);border:1px solid var(--edge);border-radius:11px;padding:5px;display:flex;flex-direction:column;min-width:172px;white-space:nowrap}
.mn.left>.menu-pop{right:auto;left:0}
.menu-pop :is(a,button,.it){display:flex;align-items:center;gap:10px;width:100%;padding:7px 10px;border:0;border-radius:7px;background:none;color:var(--ink);font:400 13.5px/1.45 inherit;font-family:inherit;text-align:left;cursor:pointer}
.menu-pop :is(a,button):hover{background:var(--line)}
.menu-pop .d{color:var(--dng)}
.menu-pop hr{border:0;border-top:1px solid var(--line);margin:4px 6px}
.menu-pop .cap{padding:6px 10px 4px;font-size:12px;color:var(--faint)}
.menu-pop.big{width:min(380px,calc(100vw - 32px));white-space:normal;padding:8px}
.menu-pop.big .li{padding:10px 8px;border-color:var(--line)}
.menu-pop.big .li :is(a,button){width:auto}
.menu-pop.big .btn{padding:0 11px;border:1px solid var(--edge);display:inline-flex}

/* 對話框、側邊面板 */
.scrim{position:absolute;inset:0;background:var(--scrim);display:flex;justify-content:center;align-items:flex-start;padding:96px 16px 40px;z-index:40}
.scrim.right{justify-content:flex-end;padding:10px}
.modal{background:var(--panel);border:1px solid var(--edge);border-radius:16px;width:min(540px,100%);display:flex;flex-direction:column;min-width:0}
.modal.wide{width:min(680px,100%)}
.modal.drawer{width:min(460px,100%)}
.modal>.mh{padding:20px 16px 0 24px;display:flex;align-items:flex-start;gap:12px}
.modal>.mh h2{font-size:18px;font-weight:600;flex:1;min-width:0;letter-spacing:-.01em;line-height:32px}
.modal>.mb{padding:12px 24px 22px;display:flex;flex-direction:column;gap:18px;min-width:0}
.modal>.mf{padding:14px 16px 14px 24px;border-top:1px solid var(--line);display:flex;flex-wrap:wrap;gap:8px;justify-content:flex-end;align-items:center}
.modal .panel{margin:0 -14px}
.modal .list{margin:0 -14px}
.modal>.list{margin:0;padding:0 10px}
.modal .li a:hover{color:var(--acc)}
.li.cur{background:var(--raised);border-radius:9px;border-color:transparent}
.joblist{display:flex;flex-direction:column;gap:12px}
.jstep{display:flex;gap:10px;align-items:center}
.jstep.no,.jstep.no .when{color:var(--faint)}
.jstep .when{margin-left:auto;color:var(--faint);font-size:13px;white-space:nowrap}

/* 登入 */
.hb.bare{grid-template-columns:minmax(0,1fr)}
main.auth{background:none;border:0;margin:0;padding:40px 20px;align-items:center;justify-content:center;min-height:100vh}
main.auth>.in{max-width:380px;flex:none;gap:24px}
main.auth .brand{padding:0}
main.auth .btn{height:40px}

/* 欄位隱藏：hl 在窄桌面收起，hm 在手機收起 */
@media (max-width:1180px){.hl{display:none}.grid2,.grid2.eq{grid-template-columns:minmax(0,1fr)}main{padding:28px 30px 56px}}
@media (max-width:900px){
 .hb{grid-template-columns:minmax(0,1fr)}
 .side{display:none}
 .top{padding:0 10px;height:60px}
 .top>.mn.menu{display:inline-block}
 .top .menu-pop.big{position:fixed;left:12px;right:12px;top:58px;width:auto}
 .top>a.search{width:44px;padding:0;justify-content:center;border-color:transparent;background:none}
 .top>a.search :is(span,kbd){display:none}
 .menunav{max-height:80vh;overflow-y:auto}
 .menunav .nav.first{margin-top:6px}
 main{margin:0;border-width:1px 0 0;border-radius:16px 16px 0 0;padding:22px 18px 56px}
 .hm{display:none!important}
 .frow,.opts.two,.sw.side-by,.split{grid-template-columns:minmax(0,1fr)}
 .sw.side-by,.split{gap:16px}
 .rail{flex-direction:row;overflow-x:auto;scrollbar-width:none;margin-left:0}
 .rail .nav{white-space:nowrap}
 .rail .cap{display:none}
 .stats{grid-template-columns:repeat(2,minmax(0,1fr))}
 .stat{padding:14px}.stat:nth-child(odd){padding-left:0;border-left:0}.stat:nth-child(n+3){border-top:1px solid var(--hair)}
 .t th,.t td{padding:11px 7px}
 .t th:first-child,.t td:first-child{padding-left:14px}
 .t th:last-child,.t td:last-child{padding-right:14px}
 .btn,.btn.sm,.chip,main.auth .btn{height:44px}
 .ib{min-width:44px;height:44px}
 .nav,.nav.sub,.rail.tree .nav{min-height:44px}
 .menu-pop :is(a,button){min-height:44px}
 .menu-pop:not(.big){position:fixed;left:12px!important;right:12px!important;top:auto;bottom:12px;z-index:60;padding:8px;border-radius:16px;box-shadow:0 0 0 100vmax rgba(0,0,0,.45);max-height:70vh;overflow:auto}
 .tab{padding:12px 0}
 .head h1{font-size:23px}
 .fix{padding:16px;grid-template-columns:14px minmax(0,1fr)}
 .fix .acts{grid-column:2;justify-self:start;margin-top:8px;flex-wrap:wrap}
 .map>div{flex-basis:100%}
 .map>div+div::before{content:"↓";left:50%;top:-22px;transform:none}.map{row-gap:26px}
 .scrim{padding:70px 12px 24px}
 .cmd{flex-wrap:wrap}
 .cmd code{flex-basis:100%}
}
"""
CSS = CSS.replace("@@PANES@@", "\n".join(
    ".sw:has(>.lbs>label:nth-child(%d) input:checked)>.panes>.pane:nth-child(%d){display:flex}" % (n, n) for n in range(1, 11)))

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
    "fold": "M2.5 3h11v10h-11zM6 3v10",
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
    "sun": "M8 5a3 3 0 100 6 3 3 0 000-6zM8 1.5v1M8 13.5v1M1.5 8h1M13.5 8h1M3.4 3.4l.7.7M11.9 11.9l.7.7M3.4 12.6l.7-.7M11.9 4.1l.7-.7",
    "term": "M2.5 3h11v10h-11zM5 6.5L7 8.5 5 10.5M8.5 10.5H11",
}


_seq = [0]


def reset_ids():
    """每張畫板重新編號，產出的檔案才不會因為畫板順序改變而全部不同。"""
    _seq[0] = 0


def uid(prefix):
    _seq[0] += 1
    return "%s%d" % (prefix, _seq[0])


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
    dis = ' aria-disabled="true"' if "off" in kind.split() else ""
    return '<button type="button" class="%s"%s%s>%s</button>' % (cls, t, dis, inner)


# 選單項目按下去會到哪。沒列到的在畫板上是按鈕，不換頁。
GOTO = {
    "看日誌": "E-ProjectLogs", "開終端機": "E-HostTerminal",
    "還原": "E-Restore", "備份": "E-Backups", "升級版本": "E-DbSettings", "看規則": "E-Waf",
}
DANGER = ("移除", "刪除", "撤銷", "清空", "格式化", "結束程序", "強制結束")


def menu_items(items):
    """items：名稱、(名稱, 畫板)，或 ("cap", 說明)。會刪東西的一律排在最後、隔一條線、用紅字。"""
    safe, bad = [], []
    for it in items:
        if isinstance(it, tuple) and it[0] == "cap":
            safe.append('<span class="cap">%s</span>' % it[1])
            continue
        name, board = it if isinstance(it, tuple) else (it, GOTO.get(it, ""))
        d = name.startswith(DANGER)
        c = ' class="d"' if d else ""
        x = '<a%s href="%s">%s</a>' % (c, link(board), name) if board else '<button type="button"%s>%s</button>' % (c, name)
        (bad if d else safe).append(x)
    return "".join(safe) + ("<hr>" if safe and bad else "") + "".join(bad)


def more(items, tip="更多動作"):
    """「⋯」選單，點得開。items 是清單，或用「、」隔開的文字。"""
    if isinstance(items, str):
        items = items.split("、")
    return ('<details class="mn" name="mn"><summary class="ib" title="%s" aria-label="%s">%s</summary>'
            '<div class="menu-pop">%s</div></details>') % (tip, tip, ic("more"), menu_items(items))


def pick(text, items, on=False, cls="chip"):
    """下拉篩選，點得開。"""
    return ('<details class="mn left" name="mn"><summary class="%s%s">%s%s</summary><div class="menu-pop">%s</div></details>') % (
        cls, " on" if on else "", text, ic("down"), menu_items(items))


def chip(text, on=False, count=None):
    c = (" <b class=\"num\">%s</b>" % count) if count is not None else ""
    return '<button type="button" class="chip%s"%s>%s%s</button>' % (" on" if on else "", ' aria-pressed="true"' if on else "", text, c)


def tag(text, hot=False):
    return '<span class="tag%s">%s</span>' % (" hot" if hot else "", text)


def term(word, explain):
    """專有名詞：滑過或聚焦時用白話解釋。"""
    return '<span class="term" tabindex="0">%s<span role="tooltip">%s</span></span>' % (word, explain)


def mini(pct, kind=""):
    return '<span class="mini %s" aria-hidden="true"><b style="width:%d%%"></b></span><span class="num">%d%%</span>' % (kind, pct, pct)


def meter(label, pct, text, kind=""):
    return ('<div class="meter %s"><span class="k">%s</span><span class="trk" role="img" aria-label="%s %d%%"><b style="width:%d%%"></b></span>'
            '<span class="val num">%s</span></div>') % (kind, label, label, pct, pct, text)


def chart(points, ymax, unit, xlabels, limit=None, label="趨勢圖"):
    n = len(points)
    pts = " ".join("%.1f,%.1f" % (i * 100.0 / (n - 1), 40 - p * 40.0 / ymax) for i, p in enumerate(points))
    ys = "".join('<span class="y" style="top:%d%%">%s%s</span>' % (t, v, unit)
                 for t, v in ((2, ymax), (50, ymax // 2), (98, 0)))
    xs = "".join("<span>%s</span>" % x for x in xlabels)
    lim = ""
    if limit:
        y = 40 - limit * 40.0 / ymax
        lim = '<path d="M0 %.1fH100" stroke="var(--warn)" stroke-width="1" stroke-dasharray="4 4" vector-effect="non-scaling-stroke" fill="none"/>' % y
    return ('<div><div class="chart">%s<svg viewBox="0 0 100 40" preserveAspectRatio="none" role="img" aria-label="%s">'
            '<path d="M0 20H100M0 0.3H100M0 39.7H100" stroke="var(--hair)" stroke-width="1" vector-effect="non-scaling-stroke" fill="none"/>'
            '<polygon points="0,40 %s 100,40" fill="var(--accsoft)" opacity=".6"/>%s'
            '<polyline points="%s" fill="none" stroke="var(--acc)" stroke-width="1.75" stroke-linejoin="round" vector-effect="non-scaling-stroke"/></svg></div>'
            '<div class="cx">%s</div></div>') % (ys, label, pts, lim, pts, xs)


def segments(items):
    """分段橫條加圖例。items：(名稱, 百分比, 顏色, 數值)。"""
    bar = "".join('<i style="width:%d%%;background:%s"></i>' % (p, c) for _, p, c, _ in items)
    keys = "".join('<span><i style="background:%s"></i>%s <b class="num">%s</b></span>' % (c, n, v) for n, _, c, v in items)
    return '<div class="seg" role="img" aria-label="容量分布">%s</div><div class="keys">%s</div>' % (bar, keys)


def kv(items):
    return '<dl class="kv">' + "".join("<dt>%s</dt><dd>%s</dd>" % i for i in items) + "</dl>"


def panel(title, body, action="", pad=True):
    ph = '<div class="ph"><h2>%s</h2>%s</div>' % (title, action) if title else ""
    return '<section class="panel">%s%s</section>' % (ph, '<div class="pb">%s</div>' % body if pad else body)


def table(cols, rows, sel=None, scroll=False):
    """cols: [(標題, 類別)]；rows: 每列是儲存格 HTML 的清單。類別可用 hl、hm、r、act。"""
    th = "".join('<th class="%s">%s</th>' % (c, t or '<span aria-label="動作"></span>') for t, c in cols)
    trs = []
    for i, r in enumerate(rows):
        tds = "".join('<td class="%s">%s</td>' % (cols[j][1], cell) for j, cell in enumerate(r))
        trs.append('<tr class="row%s">%s</tr>' % (" sel" if sel == i else "", tds))
    return '<div class="tw%s"><table class="t"><thead><tr>%s</tr></thead><tbody>%s</tbody></table></div>' % (
        " scroll" if scroll else "", th, "".join(trs))


def stats(items):
    out = []
    for k, v, s, href in items:
        out.append('<a class="stat" href="%s"><span class="k">%s</span><span class="v num">%s</span><span class="s">%s</span></a>' % (href, k, v, s))
    return '<div class="stats">' + "".join(out) + "</div>"


def tabs(items, on):
    return '<nav class="tabs" aria-label="分頁">' + "".join(
        '<a class="tab%s" href="%s"%s>%s</a>' % (" on" if i == on else "", h, ' aria-current="page"' if i == on else "", t)
        for i, (t, h) in enumerate(items)) + "</nav>"


def switch(items, kind="chip", on=0, label="切換"):
    """就地切換。items：[(名稱, 內容 HTML)]。kind 是 chip、tab、nav（左側小選單）或 opt（單選卡，名稱寫成 (名稱, 說明)）。"""
    g = uid("sw")
    lbs = "".join('<label class="%s"><input class="r" type="radio" name="%s"%s>%s</label>' % (
        kind, g, " checked" if i == on else "", "<b>%s</b><span>%s</span>" % t if kind == "opt" else t)
                  for i, (t, _) in enumerate(items))
    panes = "".join('<div class="pane">%s</div>' % h for _, h in items)
    wrap = {"chip": "pills", "tab": "tabs", "nav": "rail", "opt": "opts two"}[kind]
    return '<div class="sw%s"><div class="lbs %s" role="radiogroup" aria-label="%s">%s</div><div class="panes">%s</div></div>' % (
        " side-by" if kind == "nav" else "", wrap, label, lbs, panes)


def head(title, crumbs=None, desc="", actions="", badge=""):
    c = ""
    if crumbs:
        c = '<nav class="crumbs" aria-label="位置">' + "<span>/</span>".join(
            ('<a href="%s">%s</a>' % (h, t)) if h else "<span>%s</span>" % t for t, h in crumbs) + "</nav>"
    d = "<p>%s</p>" % desc if desc else ""
    a = '<div class="acts">%s</div>' % actions if actions else ""
    return '%s<div class="head"><div class="tt"><h1>%s%s</h1>%s</div>%s</div>' % (c, title, badge, d, a)


def field(label, value, hint="", ph=False, mono=False):
    h = '<span class="hint">%s</span>' % hint if hint else ""
    return '<div class="f"><label>%s</label><div class="inp%s%s">%s</div>%s</div>' % (
        label, " ph" if ph else "", " mono" if mono else "", value, h)


def select(label, value, hint=""):
    return field(label, '%s<span class="sp"></span>%s' % (value, ic("down")), hint)


def choices(items, on=0, two=False):
    """單選卡，整張可以點。items：[(名稱, 選了會怎樣)]；名稱結尾加 * 標成建議。"""
    g = uid("op")
    out = []
    for i, (t, s) in enumerate(items):
        rec = '<span class="rec">建議</span>' if t.endswith("*") else ""
        out.append('<label class="opt"><input type="radio" name="%s"%s><b>%s%s</b><span>%s</span></label>' % (
            g, " checked" if i == on else "", t.rstrip("*"), rec, s))
    return '<div class="opts%s">%s</div>' % (" two" if two else "", "".join(out))


def onoff(items):
    """開關。items：[(名稱, 開了會怎樣, 預設開不開)]。"""
    return "<div>%s</div>" % "".join(
        '<label class="onoff"><div><b>%s</b><span>%s</span></div><input type="checkbox" role="switch"%s></label>' % (
            t, s, " checked" if y else "") for t, s, y in items)


def adv(names, body, title="進階"):
    """收合區，點得開。names 先寫出裡面有什麼，不用打開才知道。"""
    return '<details class="adv"><summary>%s%s<small>%s</small></summary><div class="bd">%s</div></details>' % (ic("right"), title, names, body)


def stepbar(names, cur, picked=()):
    """步驟列。picked 是前面幾步選了什麼，直接寫在步驟下面，不用回頭看。"""
    out = []
    for i, n in enumerate(names):
        p = "<small>%s</small>" % picked[i] if i < len(picked) and picked[i] else ""
        out.append('<span class="%s"%s>%s%s</span>' % ("on" if i == cur else ("done" if i < cur else ""), ' aria-current="step"' if i == cur else "", n, p))
    return '<div class="stepbar" aria-label="步驟">%s</div>' % "".join(out)


def note(kind, text, action=""):
    return '<div class="note %s">%s<p>%s</p>%s</div>' % (kind, ic("warn" if kind else "help"), text, action)


def fix(kind, title, when, why, do, actions):
    """一件要處理的事：發生什麼、影響什麼、建議怎麼做，旁邊就是那個動作。"""
    return ('<article class="fix row">%s<div><h3>%s<small>%s</small></h3><p>%s</p><p class="do"><b>建議</b>%s</p></div>'
            '<div class="acts">%s</div></article>') % (st(kind, ""), title, when, why, do, actions)


def fixes(*items):
    return '<section class="fixes" aria-label="要處理的事">%s</section>' % "".join(items)


def toast(text, undo="復原"):
    return '<div class="toast" role="status"><span>%s</span><button type="button">%s</button></div>' % (text, undo)


def savebar(what, then, label="儲存"):
    return ('<div class="savebar" role="region" aria-label="還沒儲存的修改"><p><b>%s</b>　<span>%s</span></p>%s%s</div>') % (
        what, then, btn("放棄"), btn(label, "pri", "⌘S"))


def modal(title, body, footer, cls=""):
    return ('<div class="modal %s" role="dialog" aria-label="%s"><div class="mh"><h2>%s</h2>'
            '<button type="button" class="ib" aria-label="關閉" title="關閉（Esc）">%s</button></div><div class="mb">%s</div>'
            '<div class="mf">%s</div></div>') % (cls, title, title, ic("x"), body, footer)


# 擴充功能開啟後才出現在側欄。畫板只在那個功能自己的頁面把它畫出來。
EXT = {
    "k8s": ("Kubernetes", "grid", "E-K8s"),
    "ai": ("AI 模型", "box", "E-AI"),
    "apiproxy": ("API 代理", "globe", "E-ApiProxy"),
    "buckets": ("物件儲存", "save", "E-Buckets"),
    "hostsvc": ("主機服務", "server", "E-HostServices"),
}

# 用間距分成四組：總覽、放上去的東西、跑它們的機器、保護與紀錄。
NAV = [
    ("home", "首頁", "home", "E-Home", None),
    ("projects", "專案", "box", "E-Projects", "first"),
    ("sites", "網站", "globe", "E-Sites", None),
    ("db", "資料庫", "db", "E-Databases", None),
    ("hosts", "主機", "server", "E-Hosts", [("containers", "容器", "E-Containers"), ("cron", "排程", "E-Cron"), ("updates", "更新", "E-Updates")]),
    ("backup", "備份", "save", "E-Backups", "first"),
    ("monitor", "監控", "pulse", "E-Problems", "4"),
    ("security", "安全", "shield", "E-Exposed", None),
    ("activity", "活動", "clock", "E-Jobs", None),
]


def link(board):
    return board + ".dc.html" if board else "#"


def nav_html(active, alerts=4):
    s = []
    for key, name, icon, board, extra in NAV:
        cls = (" on" if active == key else "") + (" first" if extra == "first" or key == "hosts" else "")
        cnt = '<span class="cnt num" title="%d 件事要處理">%d</span>' % (alerts, alerts) if extra == "4" and alerts else ""
        cur = ' aria-current="page"' if active == key else ""
        s.append('<a class="nav%s" href="%s" data-n="%s"%s>%s%s%s</a>' % (cls, link(board), name, cur, ic(icon), name, cnt))
        if isinstance(extra, list):
            for k2, n2, b2 in extra:
                s.append('<a class="nav sub%s" href="%s">%s</a>' % (" on" if active == k2 else "", link(b2), n2))
    if active in EXT:
        n, icon, board = EXT[active]
        s.append('<a class="nav on first" href="%s" data-n="%s">%s%s</a>' % (link(board), n, ic(icon), n))
    s.append('<div class="gap"></div>')
    for key, icon, name, board in (("ext", "grid", "擴充功能", "E-Extensions"), ("settings", "gear", "設定", "E-Members"), ("help", "help", "說明", "E-Help")):
        s.append('<a class="nav%s" href="%s" data-n="%s">%s%s</a>' % (" on" if active == key else "", link(board), name, ic(icon), name))
    return "".join(s)


# 側欄收合：勾選框放在側欄前面，畫板不用寫程式也能真的收合。手機的選單沒有這一項。
FOLD = '<input class="navc" id="navc" type="checkbox" aria-label="收合側欄">'


def fold():
    return ('<label class="nav fold" for="navc" data-n="展開側欄">%s<span class="open">收合側欄</span><span class="shut">展開側欄</span></label>') % ic("fold")


def folded(page):
    """同一頁，側欄收合的樣子。"""
    return page.replace('id="navc"', 'id="navc" checked', 1)


def bell(alerts=4):
    """鈴：打開就是要處理的事，和首頁同一份，不用換頁就能處理。"""
    if not alerts:
        return ('<details class="mn" name="mn"><summary class="ib" title="沒有要處理的事" aria-label="沒有要處理的事">%s</summary>'
                '<div class="menu-pop"><span class="cap">沒有要處理的事</span></div></details>') % ic("bell")
    rows = "".join([
        li(st("dng", ""), "hazel-jp-02 沒有回應", "12 分鐘前", "", btn("重新連線", "sm")),
        li(st("dng", ""), "shop 部署失敗", "38 分鐘前", "", btn("看原因", "sm", href=link("E-Deploy"))),
        li(st("warn", ""), "資料碟用了 83%", "hazel-us-03", "", btn("清出空間", "sm", href=link("E-HostDisks"))),
        li(st("warn", ""), "wiki 沒有備份", "3 天前", "", btn("開始備份", "sm", href=link("E-BackupNew"))),
    ])
    return ('<details class="mn" name="mn"><summary class="ib" title="4 件事要處理" aria-label="4 件事要處理">%s<span class="n num">4</span></summary>'
            '<div class="menu-pop big"><span class="cap">要處理的事</span><div class="list">%s</div><hr><a href="%s">看全部</a></div></details>') % (
        ic("bell"), rows, link("E-Problems"))


def me():
    return ('<details class="mn" name="mn"><summary class="ib" title="我的帳號" aria-label="我的帳號"><span class="avatar">TL</span></summary>'
            '<div class="menu-pop"><span class="cap">tim@hazelnut.tw</span><a href="%s">我的帳號</a>'
            '<button type="button" onClick="{{flip}}">切換深淺色</button><button type="button">語言：繁體中文</button>'
            '<hr><a href="%s">登出</a></div></details>') % (link("E-Account"), link("E-Login"))


def shell(active, body, overlay="", narrow=False, minh=None, jobs=1, alerts=4):
    job = ('<a class="ib job" href="%s" title="正在部署 report，點開看進度">%s<span class="num">%d 件進行中</span></a>' % (link("E-Job"), st("run", ""), jobs)) if jobs else ""
    burger = ('<details class="mn left menu" name="mn"><summary class="ib" aria-label="選單" title="選單">%s</summary>'
              '<div class="menu-pop big menunav">%s</div></details>') % (ic("menu"), nav_html(active, alerts))
    top = ('<header class="top">%s<a class="search" href="%s" title="搜尋，或直接打要做的事" aria-label="搜尋">%s<span>搜尋，或打「重啟 shop」</span><kbd>⌘K</kbd></a>'
           '<span class="sp"></span>%s%s%s</header>') % (burger, link("E-Search"), ic("search"), job, bell(alerts), me())
    style = ' style="min-height:max(100vh,%dpx)"' % minh if minh else ""
    return ('<div class="hb theme-{{theme}}"%s>%s<aside class="side" aria-label="主選單"><div class="brand"><i aria-hidden="true"></i>HazelminX</div>%s%s</aside>'
            '<div class="col">%s<main%s><div class="in">%s</div></main></div>%s</div>') % (
        style, FOLD, nav_html(active, alerts), fold(), top, ' class="narrow"' if narrow else "", body, overlay)


def over(page, dialog, minh=900, right=False):
    """把對話框疊在真的頁面上：看得到是從哪裡打開的。"""
    page = page.replace('<div class="hb theme-{{theme}}"', '<div class="hb theme-{{theme}}" style="min-height:max(100vh,%dpx)"' % minh, 1)
    return page[:-len("</div>")] + '<div class="scrim%s">%s</div></div>' % (" right" if right else "", dialog)


def bare(body):
    """沒有側欄和頂列的頁面：登入、首次設定。"""
    return '<div class="hb bare theme-{{theme}}"><main class="auth"><div class="in">%s</div></main></div>' % body


def a(text, board):
    return '<a class="lk" href="%s">%s</a>' % (link(board), text)


def nm(text, sub="", board=""):
    s = "<small>%s</small>" % sub if sub else ""
    inner = '%s%s' % (text, s)
    return '<a class="nm" href="%s">%s</a>' % (link(board), inner) if board else '<span class="nm">%s%s</span>' % (text, s)


def li(status, title, sub="", when="", action=""):
    s = "<span>%s</span>" % sub if sub else ""
    return ('<div class="li row">%s<div class="tx"><b>%s</b>%s</div>%s%s</div>') % (
        status, title, s, '<span class="when">%s</span>' % when if when else "", action)


def no(n):
    return '<span class="no num">%s</span>' % n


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
  state = { flipped: false };
  renderVals() {
    const light = (this.props.light ?? false) !== this.state.flipped;
    return { theme: light ? 'light' : 'dark', flip: () => this.setState({ flipped: !this.state.flipped }) };
  }
}
</script>
</body>
</html>
""" % (title, FONT_LINK, CSS, body, width, height)


def plain_html(title, body, theme):
    body = body.replace("{{theme}}", theme)
    body = body.replace('onClick="{{flip}}"', "onclick=\"document.querySelector('.hb').classList.toggle('theme-light')\"")
    body = re.sub(r'href="(E-[\w-]+)\.dc\.html"', lambda m: 'href="%s-%s.html"' % (m.group(1), theme), body)
    return ('<!doctype html><html lang="zh-Hant-TW"><head><meta charset="utf-8">'
            '<meta name="viewport" content="width=device-width, initial-scale=1"><title>%s</title>%s<style>%s</style></head><body>%s</body></html>') % (
        title, FONT_LINK, CSS, body)
