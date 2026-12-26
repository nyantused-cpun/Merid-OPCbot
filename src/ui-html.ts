/**
 * Warm-paper "安静的数据纸" single-page UI for Merid-OPCbot local live tables.
 *
 * Boss-friendly plain-language experience (zero accounting jargon on the surface):
 *   - Centralized 「待老板确认（N 条）」 WeChat-bill style action bar right at the top.
 *   - Every confirmation card speaks plain human Chinese + exact "点完后会发生什么数字变化" preview
 *     + ONE clear primary ink button (`确认记账` / `确认抵扣` / `确认算公司支出` / `封存本季账本`).
 *   - Professional double-entry journal lines, account codes, source triples, and draft versions
 *     are preserved 100% intact inside a collapsed `<details>查看专业会计分录（给代账/会计看）</details>`.
 *   - Zero external CDN, zero external fonts, zero blue-purple gradients.
 */

export function renderUiHtml(csrfToken: string): string {
  const safeToken = csrfToken.replace(/[^a-zA-Z0-9_-]/g, '');
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="opc-csrf" content="${safeToken}">
<title>Merid-OPCbot · 本地活表</title>
<style>
:root{
  color-scheme:light;
  --panel:#FAF9F6;
  --card:#FFFFFF;
  --raised:#FFFFFF;
  --sunken:#F1EFE9;
  --ink:#1F1E1C;
  --text-2:#4D4B46;
  --text-3:#6B6861;
  --text-inv:#FAF9F6;
  --accent:#C9662A;
  --accent-text:#9A4716;
  --accent-ring:rgba(201,102,42,0.18);
  --accent-line:rgba(201,102,42,0.48);
  --fill-subtle:rgba(31,30,28,0.045);
  --fill-hover:rgba(31,30,28,0.065);
  --line-soft:rgba(31,30,28,0.075);
  --line-strong:rgba(31,30,28,0.13);
  --shadow-card:0 0 0 1px rgba(31,30,28,0.075),0 1px 2px rgba(31,30,28,0.03);
  --shadow-raised:0 0 0 1px rgba(31,30,28,0.09),0 12px 32px rgba(20,19,17,0.12);
  --ok:#286E44;
  --ok-bg:rgba(40,110,68,0.09);
  --warn:#8A5A00;
  --warn-bg:rgba(138,90,0,0.10);
  --bad:#B4304E;
  --bad-bg:rgba(180,48,78,0.085);
  --scrim:rgba(20,19,17,0.32);
  --font-sans:"Segoe UI Variable Text",-apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei UI","Microsoft YaHei",sans-serif;
  --font-mono:"JetBrains Mono","SF Mono","Cascadia Mono",Consolas,"PingFang SC","Microsoft YaHei UI",monospace;
  --r-xs:4px;--r-sm:8px;--r-md:12px;--r-lg:14px;--r-pill:999px;
}
*{box-sizing:border-box}
html,body{margin:0;padding:0;min-height:100%}
body{
  background:var(--panel);
  color:var(--ink);
  font-family:var(--font-sans);
  font-size:14px;
  line-height:22px;
  font-weight:400;
  font-synthesis:none;
  -webkit-font-smoothing:antialiased;
  overflow-y:scroll;
}
::selection{background:rgba(201,102,42,0.18)}
:focus-visible{outline:none;box-shadow:0 0 0 1px var(--accent-line),0 0 0 4px var(--accent-ring)}
.tnum{font-variant-numeric:tabular-nums}
.mono{font-family:var(--font-mono);font-size:12px}
.num{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
.meta{color:var(--text-3);font-size:12px;line-height:18px}

/* Topbar */
.topbar{
  position:sticky;top:0;z-index:20;
  background:rgba(250,249,246,0.95);
  backdrop-filter:blur(8px);
  box-shadow:0 1px 0 var(--line-soft);
}
.topbar-inner{
  max-width:1280px;margin:0 auto;padding:12px 24px 0;
  display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap;
}
.brand{display:flex;align-items:baseline;gap:10px;padding-bottom:10px}
.brand-name{font-size:16px;font-weight:600;letter-spacing:0.02em;color:var(--ink)}
.brand-sub{font-size:12px;color:var(--text-3)}
.status-pill{
  display:inline-flex;align-items:center;gap:6px;cursor:pointer;border:0;
  padding:5px 12px;border-radius:var(--r-pill);font-family:var(--font-sans);
  background:var(--fill-subtle);font-size:12px;color:var(--text-2);
  margin-bottom:10px;transition:background 120ms;
}
.status-pill:hover{background:var(--fill-hover)}
.status-pill.has-todo{background:var(--bad-bg);color:var(--bad);font-weight:500}
.dot{width:7px;height:7px;border-radius:99px;background:#286E44;display:inline-block}
.dot.pending{background:#B4304E;box-shadow:0 0 0 3px rgba(180,48,78,0.16)}
.tabs{
  max-width:1280px;margin:0 auto;padding:0 24px;
  display:flex;gap:4px;
}
.tab{
  position:relative;appearance:none;background:transparent;border:0;
  padding:10px 14px 12px;cursor:pointer;
  font-family:var(--font-sans);font-size:13px;font-weight:500;letter-spacing:0.02em;
  color:var(--text-2);border-radius:var(--r-sm) var(--r-sm) 0 0;
  transition:color 120ms,background 120ms;
  display:inline-flex;align-items:center;gap:6px;
}
.tab:hover{color:var(--ink);background:var(--fill-subtle)}
.tab.active{color:var(--ink);font-weight:600}
.tab.active::after{
  content:"";position:absolute;left:12px;right:12px;bottom:0;height:2px;
  background:var(--accent);border-radius:2px;
}
.tab-badge{
  display:inline-flex;align-items:center;justify-content:center;
  min-width:18px;height:18px;padding:0 5px;border-radius:99px;
  background:var(--bad-bg);color:var(--bad);font-size:11px;font-weight:600;
  font-variant-numeric:tabular-nums;
}

/* Main */
.container{max-width:1280px;margin:0 auto;padding:20px 24px 64px;display:flex;flex-direction:column;gap:18px}
.view{display:none;flex-direction:column;gap:18px}
.view.active{display:flex}

/* Centralized Boss Todo Inbox (WeChat-bill style plain-language cards) */
.todo-hub{
  background:var(--card);border-radius:var(--r-md);
  box-shadow:0 0 0 1px rgba(180,48,78,0.16),0 2px 8px rgba(31,30,28,0.04);
  padding:16px 20px;display:flex;flex-direction:column;gap:12px;
}
.todo-hub.clean{
  box-shadow:var(--shadow-card);padding:12px 18px;
}
.todo-hub-head{
  display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;
}
.todo-hub-title{
  display:flex;align-items:center;gap:8px;font-size:15px;font-weight:600;color:var(--ink);margin:0;
}
.todo-list{display:flex;flex-direction:column;gap:10px}
.bill-card{
  background:var(--sunken);border-radius:var(--r-md);
  padding:14px 16px;display:flex;flex-direction:column;gap:8px;
}
.bill-main{
  display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap;
}
.bill-info{display:flex;flex-direction:column;gap:3px;flex:1;min-width:260px}
.bill-tag-row{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.bill-headline{font-size:15px;line-height:22px;font-weight:600;color:var(--ink)}
.bill-impact{font-size:12.5px;line-height:19px;color:var(--ok);font-weight:500}
.bill-impact.warn{color:var(--warn)}
.bill-actions{display:flex;align-items:center;gap:8px;flex-shrink:0}
.pro-details{
  border-radius:var(--r-sm);background:rgba(255,255,255,0.62);
  padding:6px 10px;
}
.pro-details summary{
  cursor:pointer;font-size:12px;color:var(--text-3);font-weight:500;user-select:none;
  list-style-position:inside;
}
.pro-details summary:hover{color:var(--text-2)}
.pro-details[open]{padding:8px 12px 10px}
.pro-details-body{margin-top:8px;display:flex;flex-direction:column;gap:6px;font-size:12px;color:var(--text-2)}

/* Cards & Sunken */
.card{
  background:var(--card);border-radius:var(--r-md);
  box-shadow:var(--shadow-card);padding:20px;
}
.card-header{
  display:flex;align-items:center;justify-content:space-between;gap:12px;
  margin-bottom:14px;flex-wrap:wrap;
}
.card-title{font-size:15px;font-weight:600;letter-spacing:0.02em;margin:0}
.sunken{
  background:var(--sunken);border-radius:var(--r-sm);padding:12px 14px;
}

/* KPI Grid */
.kpi-grid{
  display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:14px;
}
.kpi{
  background:var(--card);border-radius:var(--r-md);box-shadow:var(--shadow-card);
  padding:16px 18px;display:flex;flex-direction:column;gap:4px;
}
.kpi-label{font-size:12px;font-weight:500;color:var(--text-3);letter-spacing:0.03em}
.kpi-val{font-size:24px;line-height:32px;font-weight:600;letter-spacing:0.01em;color:var(--ink);font-variant-numeric:tabular-nums}
.kpi-val.positive{color:var(--ok)}
.kpi-val.negative{color:var(--bad)}
.kpi-note{font-size:12px;color:var(--text-3)}

/* Toolbar & Inputs */
.toolbar-left,.toolbar-right{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
input[type="text"],input[type="date"],input[type="month"],input[type="number"],select,textarea{
  appearance:none;background:var(--card);color:var(--ink);
  font-family:var(--font-sans);font-size:13px;line-height:20px;
  padding:6px 10px;border-radius:var(--r-sm);border:0;
  box-shadow:0 0 0 1px var(--line-strong);
  min-height:32px;
}
textarea{min-height:80px;resize:vertical}
input:focus,select:focus,textarea:focus{outline:none;box-shadow:0 0 0 1px var(--accent-line),0 0 0 4px var(--accent-ring)}

/* Buttons */
.btn{
  appearance:none;border:0;cursor:pointer;
  font-family:var(--font-sans);font-size:13px;font-weight:500;line-height:20px;
  padding:6px 13px;border-radius:var(--r-sm);min-height:32px;
  display:inline-flex;align-items:center;justify-content:center;gap:6px;
  transition:background 120ms,box-shadow 120ms,opacity 120ms;
  background:var(--fill-subtle);color:var(--ink);
  box-shadow:0 0 0 1px var(--line-soft);
  white-space:nowrap;text-decoration:none;
}
.btn:hover{background:var(--fill-hover);box-shadow:0 0 0 1px var(--line-strong)}
.btn:disabled{opacity:0.45;cursor:not-allowed}
.btn-primary{background:var(--ink);color:var(--text-inv);box-shadow:none}
.btn-primary:hover{background:#32302C;box-shadow:none}
.btn-danger{background:var(--bad-bg);color:var(--bad);box-shadow:0 0 0 1px rgba(180,48,78,0.18)}
.btn-danger:hover{background:rgba(180,48,78,0.14)}
.btn-sm{padding:5px 11px;min-height:29px;font-size:12.5px}
.btn-ghost{background:transparent;box-shadow:none;color:var(--text-2);padding:4px 8px}
.btn-ghost:hover{background:var(--fill-subtle);color:var(--ink);box-shadow:none}

/* Badges */
.badge{
  display:inline-flex;align-items:center;gap:4px;
  padding:2px 7px;border-radius:var(--r-xs);
  font-size:11px;line-height:16px;font-weight:500;letter-spacing:0.02em;
  background:var(--fill-subtle);color:var(--text-2);white-space:nowrap;
}
.badge-ok{background:var(--ok-bg);color:var(--ok)}
.badge-warn{background:var(--warn-bg);color:var(--warn)}
.badge-bad{background:var(--bad-bg);color:var(--bad)}

/* Tables */
.table-wrap{overflow-x:auto;border-radius:var(--r-sm);box-shadow:0 0 0 1px var(--line-soft)}
table{width:100%;border-collapse:collapse;background:var(--card)}
thead th{
  background:var(--sunken);color:var(--text-2);
  font-size:12px;line-height:18px;font-weight:600;letter-spacing:0.03em;
  text-align:left;padding:10px 12px;white-space:nowrap;
  box-shadow:inset 0 -1px 0 var(--line-soft);
}
thead th.num{text-align:right}
tbody td{
  padding:11px 12px;font-size:13px;line-height:20px;color:var(--ink);
  box-shadow:inset 0 -1px 0 rgba(31,30,28,0.05);
  vertical-align:middle;
}
tbody tr:last-child td{box-shadow:none}
tbody tr.clickable{cursor:pointer;transition:background 120ms}
tbody tr.clickable:hover{background:var(--fill-subtle)}
.empty{padding:26px 16px;text-align:center;color:var(--text-3);font-size:13px}

/* Dropzone & Notices */
.dropzone{
  border-radius:var(--r-md);padding:18px 20px;
  background:var(--sunken);text-align:center;
  box-shadow:inset 0 0 0 1.5px rgba(31,30,28,0.16);
  transition:background 140ms,box-shadow 140ms;
}
.dropzone.dragover{
  background:rgba(201,102,42,0.08);
  box-shadow:inset 0 0 0 1.5px var(--accent);
}
.notice{
  padding:10px 14px;border-radius:var(--r-sm);font-size:12.5px;line-height:20px;
  background:var(--warn-bg);color:var(--warn);
}
.notice-neutral{background:var(--sunken);color:var(--text-2)}

/* Drawer & Modal */
.scrim{
  position:fixed;inset:0;z-index:40;background:var(--scrim);
  display:none;align-items:stretch;justify-content:flex-end;
}
.scrim.open{display:flex}
.drawer{
  width:min(680px,95vw);margin:10px;border-radius:var(--r-lg);
  background:var(--raised);box-shadow:var(--shadow-raised);
  display:flex;flex-direction:column;overflow:hidden;
}
.drawer-head{
  padding:14px 18px;display:flex;align-items:center;justify-content:space-between;
  box-shadow:inset 0 -1px 0 var(--line-soft);flex-shrink:0;
}
.drawer-title{font-size:16px;font-weight:600;margin:0;letter-spacing:0.01em}
.drawer-body{padding:18px;overflow-y:auto;display:flex;flex-direction:column;gap:16px;flex:1}
.modal-scrim{
  position:fixed;inset:0;z-index:60;background:var(--scrim);
  display:none;align-items:center;justify-content:center;padding:16px;
}
.modal-scrim.open{display:flex}
.modal{
  width:min(560px,100%);border-radius:var(--r-lg);
  background:var(--raised);box-shadow:var(--shadow-raised);
  overflow:hidden;display:flex;flex-direction:column;max-height:90vh;
}
.modal-head{padding:16px 20px;box-shadow:inset 0 -1px 0 var(--line-soft)}
.modal-head h3{margin:0;font-size:16px;font-weight:600}
.modal-body{padding:18px 20px;overflow-y:auto;display:flex;flex-direction:column;gap:12px}
.modal-foot{
  padding:14px 20px;display:flex;justify-content:flex-end;gap:8px;
  box-shadow:inset 0 1px 0 var(--line-soft);background:var(--panel);
}
.kv-grid{display:grid;grid-template-columns:108px 1fr;gap:8px 12px;font-size:13px}
.kv-k{color:var(--text-3)}
.kv-v{color:var(--ink);overflow-wrap:anywhere}
.field-row{display:flex;flex-direction:column;gap:5px}
.field-row label{font-size:12px;font-weight:500;color:var(--text-2)}
.raw-text{
  font-family:var(--font-sans);font-size:13.5px;line-height:22px;
  white-space:pre-wrap;overflow-wrap:anywhere;margin:0;
}
.finding{
  background:var(--sunken);border-radius:var(--r-sm);padding:12px 14px;
  display:flex;flex-direction:column;gap:6px;
}
.toast{
  position:fixed;bottom:20px;left:50%;transform:translateX(-50%);
  z-index:80;background:var(--ink);color:var(--text-inv);
  padding:9px 16px;border-radius:var(--r-pill);font-size:13px;
  box-shadow:0 8px 24px rgba(20,19,17,0.22);display:none;
}
.toast.show{display:block}
.batch-bar{
  display:flex;align-items:center;gap:10px;flex-wrap:wrap;
  padding:10px 14px;border-radius:var(--r-sm);background:var(--sunken);
}
.four-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:12px}
.prop-card{
  background:var(--sunken);border-radius:var(--r-sm);padding:12px 14px;
  display:flex;flex-direction:column;gap:6px;
}
.inline-form{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:10px}
.checkbox-inline{display:inline-flex;align-items:center;gap:6px;font-size:13px;cursor:pointer}
input[type="checkbox"]{accent-color:var(--accent);width:15px;height:15px;cursor:pointer}
</style>
</head>
<body>
<header class="topbar">
  <div class="topbar-inner">
    <div class="brand">
      <span class="brand-name">Merid-OPCbot</span>
      <span class="brand-sub" id="companySub">正在加载本地账套…</span>
    </div>
    <div style="display:flex;align-items:center;gap:8px;margin-bottom:10px;flex-wrap:wrap">
      <button type="button" class="btn btn-sm" id="btnCompanyProfile">公司档案</button>
      <button type="button" class="btn btn-sm" id="btnOpenTraces">AI 理解轨迹 <span class="badge" id="traceCountBadge" style="margin-left:2px">0</span></button>
      <button type="button" class="status-pill" id="liveStatus" style="margin-bottom:0" title="点击跳转到待老板确认清单">
        <span class="dot" id="liveDot"></span>
        <span id="liveText">本地直连 127.0.0.1</span>
      </button>
    </div>
  </div>
  <nav class="tabs" role="tablist" aria-label="核心活表">
    <button class="tab active" data-tab="crm" role="tab" aria-selected="true">
      客户（CRM）<span class="tab-badge" id="badgeCrm" style="display:none"></span>
    </button>
    <button class="tab" data-tab="contracts" role="tab" aria-selected="false">
      合同管理<span class="tab-badge" id="badgeContracts" style="display:none"></span>
    </button>
    <button class="tab" data-tab="expense" role="tab" aria-selected="false">
      发票池与费控<span class="tab-badge" id="badgeExpense" style="display:none"></span>
    </button>
    <button class="tab" data-tab="erp" role="tab" aria-selected="false">
      账本与电子档案（ERP）<span class="tab-badge" id="badgeErp" style="display:none"></span>
    </button>
  </nav>
</header>

<main class="container">
  <!-- Centralized Boss-Friendly Todo Hub (ALWAYS visible at top of workspace!) -->
  <section class="todo-hub clean" id="bossTodoHub" aria-label="待老板确认">
    <div class="todo-hub-head">
      <h2 class="todo-hub-title" id="bossTodoTitle">待老板确认（0 条）</h2>
      <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
        <span class="meta">AI 已提前帮你填好全部内容，你只需看大白话确认结果，不用懂借贷分录</span>
        <button type="button" class="btn btn-sm btn-ghost" id="btnToggleTodo">收起</button>
      </div>
    </div>
    <div class="todo-list" id="bossTodoList"></div>
  </section>

  <!-- TAB 1: CRM -->
  <section class="view active" id="view-crm" role="tabpanel">
    <div class="kpi-grid" id="crmKpis"></div>
    <div class="card">
      <div class="card-header">
        <div class="toolbar-left">
          <h2 class="card-title">客户与往来主体活表</h2>
          <input type="text" id="crmSearch" placeholder="按名称、别名或税号筛选" style="min-width:220px">
        </div>
        <div class="toolbar-right">
          <a class="btn btn-sm" href="/api/export/csv?kind=customers" download="crm_customers_profit.csv">导出 Excel 兼容表</a>
          <button class="btn btn-primary btn-sm" id="btnNewCustomer">新建客户</button>
        </div>
      </div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>客户名称</th>
              <th>阶段</th>
              <th>联系人</th>
              <th class="num">合同总额</th>
              <th class="num">已确认收入</th>
              <th class="num">已收款</th>
              <th class="num">已算公司支出</th>
              <th class="num">实际赚到（净利）</th>
              <th>信息状态</th>
            </tr>
          </thead>
          <tbody id="crmTableBody"></tbody>
        </table>
      </div>
    </div>
  </section>

  <!-- TAB 2: CONTRACTS -->
  <section class="view" id="view-contracts" role="tabpanel">
    <div class="card">
      <div class="card-header">
        <div class="toolbar-left">
          <h2 class="card-title">合同管理与法务 / 知产提醒</h2>
        </div>
        <div class="toolbar-right">
          <a class="btn btn-sm" href="/api/export/csv?kind=contracts" download="contracts_summary.csv">导出合同 CSV</a>
          <button class="btn btn-primary btn-sm" id="btnNewContract">新建合同</button>
        </div>
      </div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>合同标题</th>
              <th>关联客户</th>
              <th>状态</th>
              <th class="num">合同总额</th>
              <th class="num">已开票</th>
              <th class="num">已收款</th>
              <th class="num">还差多少没收</th>
              <th>进度</th>
              <th>法务提醒</th>
              <th>知产提醒</th>
            </tr>
          </thead>
          <tbody id="contractsTableBody"></tbody>
        </table>
      </div>
      <p class="meta" style="margin:12px 0 0">提示：法务自查绝不打绿灯、不自动改写合同原文；点击任一合同行可在右侧详情抽屉查看标红条款与软著/商标自查清单。</p>
    </div>
  </section>

  <!-- TAB 3: EXPENSE POOL -->
  <section class="view" id="view-expense" role="tabpanel">
    <div class="notice" id="profileMissingBanner" style="display:none">
      <strong>尚未设置本公司开票抬头与税号：</strong>目前上传发票无法自动核对抬头是否一致，请先点击右上角「公司档案」补齐（10 秒搞定）。
    </div>
    <div class="card" style="display:flex;flex-direction:column;gap:14px">
      <div class="card-header" style="margin-bottom:0">
        <h2 class="card-title">受控收票与发票池</h2>
        <div class="toolbar-right">
          <button class="btn btn-sm" id="btnScanMail">扫描本地邮件夹</button>
          <button class="btn btn-sm" id="btnAddPaper">登记纸质发票</button>
          <a class="btn btn-sm" href="/api/export/csv?kind=invoices" download="invoice_pool.csv">导出发票池 CSV</a>
        </div>
      </div>
      <div class="dropzone" id="xmlDropzone">
        <div style="font-weight:500;margin-bottom:4px">拖拽数电票 XML 文件到此处上传（保留官方原件与防篡改校验）</div>
        <div class="meta" style="margin-bottom:10px">支持标准及常见电子税务局 XML 格式；坏票或可疑文件自动拦进待排查列表</div>
        <input type="file" id="xmlFileInput" accept=".xml" multiple style="display:none">
        <button class="btn btn-sm" id="btnPickXml">选择本地 XML 文件</button>
      </div>
      <div class="batch-bar" id="batchBar">
        <span class="meta">已勾选 <strong id="selectedInvCount" class="tnum">0</strong> 张发票</span>
        <input type="text" id="batchTitle" placeholder="费用包名称，如：2月差旅与云服务" style="min-width:248px">
        <select id="batchPartySelect"><option value="">算到哪个客户项目（可选）</option></select>
        <button class="btn btn-primary btn-sm" id="btnCreateBatch" disabled>打包待报销</button>
      </div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th style="width:36px">选</th>
              <th>发票号码</th>
              <th>类型</th>
              <th>日期</th>
              <th>对方单位</th>
              <th>购买方抬头</th>
              <th class="num">不含税</th>
              <th class="num">税额</th>
              <th class="num">价税合计</th>
              <th>核对与预警</th>
              <th>所属费用包</th>
            </tr>
          </thead>
          <tbody id="invoiceTableBody"></tbody>
        </table>
      </div>
    </div>

    <div class="card">
      <div class="card-header">
        <h2 class="card-title">待确认费用包与报销记录</h2>
        <span class="meta">点「确认算公司支出并记账」一次完成报销并正式记入账本</span>
      </div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>费用包</th>
              <th>归属客户</th>
              <th>票数</th>
              <th class="num">不含税</th>
              <th class="num">合计金额</th>
              <th>状态</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody id="batchTableBody"></tbody>
        </table>
      </div>
    </div>
  </section>

  <!-- TAB 4: ERP & ARCHIVE -->
  <section class="view" id="view-erp" role="tabpanel">
    <div class="kpi-grid" id="erpKpis"></div>
    <div class="notice notice-neutral">这四个数字各自独立计算（签了合同 ≠ 已收钱 ≠ 已开发票 ≠ 还差多少），帮你一眼看清生意真相。</div>

    <div class="card">
      <div class="card-header" style="margin-bottom:0">
        <div>
          <h2 class="card-title">账本封存与导出</h2>
          <div class="meta">所有待确认记账单和回款抵扣已集中在页面顶部「待老板确认」，不重复展示</div>
        </div>
        <div class="toolbar-right">
          <button class="btn btn-sm" id="btnClosePeriod">封存本季账本</button>
          <a class="btn btn-sm" href="/api/export/csv?kind=summary" download="four_numbers_summary.csv">导出账表 CSV</a>
          <a class="btn btn-sm" href="/api/export/markdown" download="opc_full_summary.md">导出 Markdown 汇总</a>
        </div>
      </div>
    </div>

    <div class="card">
      <div class="card-header">
        <div>
          <h2 class="card-title">已正式记入账本（防误改锁定）</h2>
          <div class="meta">记进账本的记录不能直接删除或涂改；未封存期间点「撤回重记」可在后台留痕并前台清爽隐藏</div>
        </div>
        <label class="checkbox-inline" style="font-size:12px;color:var(--text-2)">
          <input type="checkbox" id="toggleShowWithdrawn">
          <span id="withdrawnToggleLabel">显示已撤回/冲正记录（给代账看）</span>
        </label>
      </div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>日期</th>
              <th>内容说明</th>
              <th>确认人</th>
              <th>状态</th>
              <th>专业分录（给代账/会计看）</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody id="postedTableBody"></tbody>
        </table>
      </div>
    </div>

    <div class="card" style="display:flex;flex-direction:column;gap:14px">
      <div class="card-header" style="margin-bottom:0">
        <div>
          <h2 class="card-title">月度电子会计档案袋（个人单套制就绪）</h2>
          <div class="meta">按月把业务单据、数电票原件 XML、正式记账记录和操作日志打包封存（建议留存 30 年）</div>
        </div>
        <div class="toolbar-right">
          <input type="month" id="archiveMonth" value="2026-02">
          <button class="btn btn-primary btn-sm" id="btnGenerateArchive">一键打包月度档案</button>
        </div>
      </div>
      <div class="notice">
        <strong>合规边界声明：</strong>已完成结构完整性与防篡改自检；正式执行单套制不留纸质件前，需确保原件来自电子税务局数字账户或经官方查验通道验真；纸质发票单独标注需另存纸质原件。
      </div>
      <div id="latestArchiveBox"></div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>档案袋 ID</th>
              <th>归档月份</th>
              <th>真实性</th>
              <th>完整性</th>
              <th>可用性</th>
              <th>安全性</th>
              <th class="num">纸质票</th>
              <th>生成时间</th>
              <th>导出与位置</th>
            </tr>
          </thead>
          <tbody id="archivesTableBody"></tbody>
        </table>
      </div>
    </div>
  </section>
</main>

<!-- Detail Drawer -->
<div class="scrim" id="drawerScrim" aria-hidden="true">
  <aside class="drawer" role="dialog" aria-modal="true" aria-labelledby="drawerTitle">
    <div class="drawer-head">
      <h3 class="drawer-title" id="drawerTitle">详情</h3>
      <button class="btn btn-ghost btn-sm" id="drawerClose" aria-label="关闭抽屉">×</button>
    </div>
    <div class="drawer-body" id="drawerBody"></div>
  </aside>
</div>

<!-- Confirmation / Form Modal -->
<div class="modal-scrim" id="modalScrim" aria-hidden="true">
  <div class="modal" role="dialog" aria-modal="true" aria-labelledby="modalTitle">
    <div class="modal-head"><h3 id="modalTitle">确认操作</h3></div>
    <div class="modal-body" id="modalBody"></div>
    <div class="modal-foot" id="modalFoot"></div>
  </div>
</div>

<div class="toast" id="toast" role="status" aria-live="polite"></div>

<script>
(() => {
  const CSRF = document.querySelector('meta[name="opc-csrf"]').getAttribute('content') || '';
  const state = {
    activeTab: 'crm',
    bootstrap: null,
    selectedInvoices: new Set(),
    lastModalFocus: null,
    todoCollapsed: false,
    todoShowAll: false,
    showWithdrawn: false,
  };

  function esc(v) {
    return String(v ?? '').replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  }
  function fmtMoney(v) {
    const n = Number(v ?? 0);
    if (!Number.isFinite(n)) return esc(v);
    return '¥' + n.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  function fmtLocalTime(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return String(iso).slice(0, 16).replace('T', ' ');
    const pad = (n) => String(n).padStart(2, '0');
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  }
  function setModalError(msg) {
    let box = document.getElementById('modalInlineErr');
    if (!box) {
      box = document.createElement('div');
      box.id = 'modalInlineErr';
      box.className = 'notice';
      box.style.background = 'var(--bad-bg)';
      box.style.color = 'var(--bad)';
      box.style.fontWeight = '500';
      document.getElementById('modalBody').prepend(box);
    }
    box.textContent = msg;
    box.style.display = msg ? 'block' : 'none';
  }
  function translateErr(msg) {
    const s = String(msg || '');
    if (s.includes('FOREIGN KEY constraint failed')) return '关联的季度或记录不存在，请先在「公司档案」补建对应季度';
    if (s.includes('draft entries remain')) return '当前季度还有待确认的记账单没处理完，请先处理后再封存';
    if (s.includes('closed or missing period')) return '所选日期不在未封存的季度范围内，请切换季度或补建账期';
    if (s.includes('already posted')) return '这笔已经记入账本，无需重复点击';
    if (s.includes('already been reversed')) return '这笔记录已经撤回过，不能重复撤回';
    return s;
  }
  function showToast(msg) {
    const el = document.getElementById('toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(showToast._t);
    showToast._t = setTimeout(() => el.classList.remove('show'), 2800);
  }
  async function api(url, opts = {}) {
    const headers = Object.assign({}, opts.headers || {});
    if (opts.method && opts.method !== 'GET') {
      headers['X-OPC-CSRF'] = CSRF;
      if (opts.body && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
    }
    const res = await fetch(url, Object.assign({}, opts, { headers }));
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || ('请求失败 HTTP ' + res.status));
    return data;
  }

  function switchTab(tab) {
    state.activeTab = tab;
    document.querySelectorAll('.tab').forEach((b) => {
      const on = b.dataset.tab === tab;
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    document.querySelectorAll('.view').forEach((v) => v.classList.toggle('active', v.id === 'view-' + tab));
  }
  document.querySelectorAll('.tab').forEach((b) => b.addEventListener('click', () => switchTab(b.dataset.tab)));
  document.getElementById('liveStatus').addEventListener('click', () => {
    state.todoCollapsed = false;
    document.getElementById('bossTodoList').style.display = 'flex';
    document.getElementById('btnToggleTodo').textContent = '收起';
    document.getElementById('bossTodoHub').scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
  document.getElementById('btnToggleTodo').addEventListener('click', () => {
    state.todoCollapsed = !state.todoCollapsed;
    document.getElementById('bossTodoList').style.display = state.todoCollapsed ? 'none' : 'flex';
    document.getElementById('btnToggleTodo').textContent = state.todoCollapsed ? '展开' : '收起';
  });
    document.getElementById('btnCompanyProfile').addEventListener('click', () => {
    const p = (state.bootstrap && state.bootstrap.profile) || {};
    const curInbox = (state.bootstrap && state.bootstrap.inboxDir) || '';
    const today = new Date().toISOString().slice(0, 10);
    openModal(
      '公司档案与本地设置',
      '<div class="field-row"><label>本公司全称（用于核对发票抬头）*</label><input id="pfName" type="text" value="' + esc(p.legal_name || '') + '" placeholder="如：示例一人科技有限公司"></div>'
        + '<div class="inline-form">'
        + '<div class="field-row"><label>纳税人识别号（税号）</label><input id="pfTax" type="text" value="' + esc(p.tax_id || '') + '"></div>'
        + '<div class="field-row"><label>纳税人类型</label><select id="pfType"><option value="small_scale"' + (p.taxpayer_type !== 'general' ? ' selected' : '') + '>小规模纳税人</option><option value="general"' + (p.taxpayer_type === 'general' ? ' selected' : '') + '>一般纳税人</option></select></div>'
        + '</div>'
        + '<div class="sunken" style="display:flex;flex-direction:column;gap:8px">'
        + '<label style="font-size:12px;font-weight:600;color:var(--text-2)">唯一白名单收票文件夹（AI 只能扫描此目录及其子目录，防越界）</label>'
        + '<div style="display:flex;gap:6px"><input id="pfInboxDir" type="text" value="' + esc(curInbox) + '" placeholder="粘贴本机收票目录绝对路径" style="flex:1"><button type="button" class="btn btn-sm" id="btnSaveInboxDir">保存收票目录</button></div>'
        + '</div>'
        + '<div class="sunken" style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap">'
        + '<span class="meta">如需补建某个日期所在季度账期：</span>'
        + '<div style="display:flex;gap:6px"><input id="pfPeriodDate" type="date" value="' + today + '"><button type="button" class="btn btn-sm" id="btnEnsurePeriod">补建该季度</button></div>'
        + '</div>',
      '<button class="btn" data-cancel onclick="window.__closeModal()">取消</button>'
        + '<button class="btn btn-primary" id="saveProfileBtn">保存公司档案</button>',
      false
    );
    document.getElementById('btnSaveInboxDir').addEventListener('click', async () => {
      try {
        const res = await api('/api/inbox-dir', {
          method: 'POST',
          body: JSON.stringify({ inboxDir: document.getElementById('pfInboxDir').value }),
        });
        setModalError('');
        showToast('白名单收票目录已保存：' + res.inboxDir);
        await refresh();
      } catch (e) { setModalError(translateErr(e.message)); }
    });
    document.getElementById('btnEnsurePeriod').addEventListener('click', async () => {
      try {
        const res = await api('/api/periods/ensure', {
          method: 'POST',
          body: JSON.stringify({ date: document.getElementById('pfPeriodDate').value }),
        });
        setModalError('');
        showToast('已就绪季度：' + res.period);
        await refresh();
      } catch (e) { setModalError(translateErr(e.message)); }
    });
    document.getElementById('saveProfileBtn').addEventListener('click', async () => {
      try {
        await api('/api/company-profile', {
          method: 'POST',
          body: JSON.stringify({
            legalName: document.getElementById('pfName').value,
            taxId: document.getElementById('pfTax').value,
            taxpayerType: document.getElementById('pfType').value,
          }),
        });
        closeModal();
        showToast('公司档案已保存，后续收票将自动核对抬头');
        await refresh();
      } catch (e) { setModalError(translateErr(e.message)); }
    });
  });

  function openDrawer(title, html) {
    document.getElementById('drawerTitle').textContent = title;
    document.getElementById('drawerBody').innerHTML = html;
    document.getElementById('drawerScrim').classList.add('open');
    document.getElementById('drawerScrim').setAttribute('aria-hidden', 'false');
  }
  function closeDrawer() {
    document.getElementById('drawerScrim').classList.remove('open');
    document.getElementById('drawerScrim').setAttribute('aria-hidden', 'true');
  }
  document.getElementById('drawerClose').addEventListener('click', closeDrawer);
  document.getElementById('drawerScrim').addEventListener('click', (e) => {
    if (e.target === e.currentTarget) closeDrawer();
  });

  function openModal(title, bodyHtml, footHtml, focusCancel = true) {
    state.lastModalFocus = document.activeElement;
    document.getElementById('modalTitle').textContent = title;
    document.getElementById('modalBody').innerHTML = bodyHtml;
    document.getElementById('modalFoot').innerHTML = footHtml;
    document.getElementById('modalScrim').classList.add('open');
    document.getElementById('modalScrim').setAttribute('aria-hidden', 'false');
    if (focusCancel) {
      const cancelBtn = document.querySelector('#modalFoot [data-cancel]');
      if (cancelBtn) cancelBtn.focus();
    }
  }
  function closeModal() {
    document.getElementById('modalScrim').classList.remove('open');
    document.getElementById('modalScrim').setAttribute('aria-hidden', 'true');
    if (state.lastModalFocus && state.lastModalFocus.focus) state.lastModalFocus.focus();
  }
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (document.getElementById('modalScrim').classList.contains('open')) closeModal();
      else if (document.getElementById('drawerScrim').classList.contains('open')) closeDrawer();
    }
  });

  const STAGE_LABEL = { lead: '线索', active: '跟进中', won: '已签约', paused: '暂停', archived: '归档' };
  const CTR_STATUS = { draft: '草稿', signed: '已签约', delivering: '履约中', completed: '已完成', terminated: '已终止' };
  const REVIEW_BADGE = {
    not_reviewed: ['未自查', 'badge'],
    needs_attention: ['发现风险', 'badge badge-bad'],
    manual_review_required: ['待人工看', 'badge badge-warn'],
  };

  function setBadge(id, count) {
    const el = document.getElementById(id);
    if (count > 0) { el.textContent = String(count); el.style.display = 'inline-flex'; }
    else { el.style.display = 'none'; }
  }

  function proEntryDetailsHtml(entry) {
    const lines = (entry.lines || []).map((l) =>
      '<tr><td class="mono">' + esc(l.accountCode) + '</td><td>' + esc(l.accountName) + '</td><td>' + esc(l.direction) + '</td><td class="num">' + fmtMoney(l.amountYuan) + '</td><td class="meta">' + esc(l.memo || '') + '</td></tr>'
    ).join('');
    return '<details class="pro-details">'
      + '<summary>查看专业会计分录（给代账/会计看）</summary>'
      + '<div class="pro-details-body">'
      + '<div class="meta mono">凭证 ' + esc(entry.entryId) + ' · 会计期 ' + esc(entry.period) + ' · 版本 v' + esc(entry.draftVersion) + (entry.sourceTriple ? ' · 来源 ' + esc(entry.sourceTriple) : '') + '</div>'
      + '<div class="table-wrap"><table><thead><tr><th>科目</th><th>名称</th><th>借/贷</th><th class="num">金额</th><th>备注</th></tr></thead><tbody>' + lines + '</tbody></table></div>'
      + '</div></details>';
  }

  function traceHintHtml(targetId) {
    const tr = state.bootstrap && state.bootstrap.traceByTargetId && state.bootstrap.traceByTargetId[targetId];
    if (!tr) return '';
    return '<details class="pro-details">'
      + '<summary>当初我怎么跟 AI 说的（理解轨迹 · ' + esc(tr.sourceAgent) + '）</summary>'
      + '<div class="pro-details-body">'
      + '<div><strong>我的原话：</strong>' + esc(tr.userPrompt) + '</div>'
      + '<div><strong>AI 的理解：</strong>' + esc(tr.aiUnderstanding) + '</div>'
      + '</div></details>';
  }

  function openTracesDrawer() {
    const traces = (state.bootstrap && state.bootstrap.traces) || [];
    const headerBar = '<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap">'
      + '<span class="meta">仅本机存储、零外发；共 ' + traces.length + ' 条理解轨迹</span>'
      + '<div style="display:flex;gap:8px">'
      + '<a class="btn btn-sm" href="/api/export/traces/csv" download="ai_understanding_traces.csv">导出 Excel CSV</a>'
      + '<a class="btn btn-primary btn-sm" href="/api/export/traces/markdown" download="ai_understanding_traces.md">导出 Markdown (.md)</a>'
      + '</div></div>';
    const cards = traces.map((t) => {
      const chRows = (t.moduleChanges || []).map((c) => {
        const stCls = c.status === '已写入' ? 'badge badge-ok' : 'badge badge-warn';
        return '<tr>'
          + '<td><span class="badge">' + esc(c.moduleName) + '</span></td>'
          + '<td>' + esc(c.actionLabel) + '<div class="meta mono">' + esc(c.targetId) + '</div></td>'
          + '<td class="meta">' + esc(c.beforeValue || '—') + ' → ' + esc(c.afterValue || '—') + '</td>'
          + '<td><span class="' + stCls + '">' + esc(c.status) + '</span></td>'
          + '</tr>';
      }).join('');
      return '<div class="bill-card" style="gap:10px">'
        + '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px">'
        + '<span class="badge">' + esc(t.sourceAgent) + '</span>'
        + '<span class="meta tnum">' + esc(t.createdAt.slice(0, 16).replace('T', ' ')) + '</span>'
        + '</div>'
        + '<div style="background:rgba(255,255,255,0.75);border-radius:8px;padding:10px 12px;font-size:13px">'
        + '<div class="meta" style="margin-bottom:2px;font-weight:600">我的原话</div>'
        + '<div>“' + esc(t.userPrompt) + '”</div>'
        + '</div>'
        + '<div style="font-size:13px;line-height:20px">'
        + '<span class="meta" style="font-weight:600">AI 的理解：</span>' + esc(t.aiUnderstanding)
        + '</div>'
        + (chRows ? '<div class="table-wrap"><table><thead><tr><th>模块</th><th>改动</th><th>改前 → 改后</th><th>状态</th></tr></thead><tbody>' + chRows + '</tbody></table></div>' : '<div class="meta">本轮未产生模块改动</div>')
        + '</div>';
    }).join('') || '<div class="empty">暂无 AI 理解轨迹，外部 AI 助手每次操作后会在这里自动留痕</div>';
    openDrawer('AI 理解轨迹对照', headerBar + cards);
  }
  document.getElementById('btnOpenTraces').addEventListener('click', openTracesDrawer);

  function buildDraftBillCardHtml(d) {
    const tag = d.billKind === 'receipt' ? '<span class="badge badge-ok">收款入账</span>'
      : d.billKind === 'expense' ? '<span class="badge badge-warn">公司支出</span>'
      : d.billKind === 'income' ? '<span class="badge">收入确认</span>'
      : '<span class="badge">记账待确认</span>';
    return '<div class="bill-card">'
      + '<div class="bill-main">'
      + '<div class="bill-info">'
      + '<div class="bill-tag-row">' + tag + '<span class="meta">' + esc(d.entryDate || d.period) + '</span></div>'
      + '<div class="bill-headline">' + esc(d.headline) + '</div>'
      + '<div class="bill-impact">' + esc(d.impactPreview) + '</div>'
      + '</div>'
      + '<div class="bill-actions">'
      + '<button class="btn btn-sm" data-void-entry="' + esc(d.entryId) + '" data-ver="' + esc(d.draftVersion) + '" data-headline="' + esc(d.headline) + '">放弃这笔</button>'
      + '<button class="btn btn-primary btn-sm" data-post-entry="' + esc(d.entryId) + '" data-ver="' + esc(d.draftVersion) + '">' + esc(d.actionLabel) + '</button>'
      + '</div></div>'
      + traceHintHtml(d.entryId)
      + proEntryDetailsHtml(d)
      + '</div>';
  }

  function renderBossTodoHub(data) {
    const draftCards = (data.enrichedDrafts || []).map(buildDraftBillCardHtml);
    const allocCards = (data.pendingAllocations || []).map((a) =>
      '<div class="bill-card">'
      + '<div class="bill-main">'
      + '<div class="bill-info">'
      + '<div class="bill-tag-row"><span class="badge badge-ok">回款抵扣</span><span class="meta">' + esc(a.receiptDate) + ' · ' + esc(a.partyName) + '</span></div>'
      + '<div class="bill-headline">' + esc(a.headline) + '</div>'
      + '<div class="bill-impact">' + esc(a.impactPreview) + '</div>'
      + '</div>'
      + '<div class="bill-actions">'
      + '<button class="btn btn-primary btn-sm" data-alloc-idx="' + esc(a.itemLineId + '|' + a.cashLineId) + '">确认抵扣</button>'
      + '</div></div>'
      + '<details class="pro-details"><summary>查看专业会计分录（给代账/会计看）</summary>'
      + '<div class="pro-details-body mono">应收明细行 ' + esc(a.itemLineId) + ' ↔ 回款行 ' + esc(a.cashLineId) + ' · 抵扣额 ' + fmtMoney(a.suggestedYuan) + '</div></details>'
      + '</div>'
    );
    const batchCards = (data.expenseBatches || []).filter((b) => b.status === 'draft').map((b) => {
      return '<div class="bill-card">'
      + '<div class="bill-main">'
      + '<div class="bill-info">'
      + '<div class="bill-tag-row"><span class="badge badge-warn">报销待确认</span><span class="meta">' + esc(b.title) + '</span></div>'
      + '<div class="bill-headline">这 ' + b.itemCount + ' 张发票共 ' + fmtMoney(b.totalIncTaxYuan) + '，算作「' + esc(b.partyName || '公司公共') + '」的项目成本并记公司支出</div>'
      + '<div class="bill-impact warn">点一次直接完成报销并正式记入账本，立刻更新已记支出' + (b.partyName ? '与「' + esc(b.partyName) + '」净利' : '') + '</div>'
      + '</div>'
      + '<div class="bill-actions">'
      + '<button class="btn btn-sm" data-void-batch="' + esc(b.id) + '">放弃这笔</button>'
      + '<button class="btn btn-primary btn-sm" data-reimburse="' + esc(b.id) + '">确认算公司支出并记账</button>'
      + '</div></div></div>';
    });
    const conflictCards = [];
    for (const c of data.customers || []) {
      if (c.openConflictCount > 0) {
        conflictCards.push(
          '<div class="bill-card">'
          + '<div class="bill-main">'
          + '<div class="bill-info">'
          + '<div class="bill-tag-row"><span class="badge badge-bad">信息冲突</span><span class="meta">' + esc(c.name) + '</span></div>'
          + '<div class="bill-headline">AI 读到「' + esc(c.name) + '」的新信息，跟你之前手动填的不一样（共 ' + c.openConflictCount + ' 处）</div>'
          + '<div class="bill-impact warn">已帮你保留原信息，点开决定用哪一个</div>'
          + '</div>'
          + '<div class="bill-actions">'
          + '<button class="btn btn-primary btn-sm" data-open-party="' + esc(c.id) + '">去拍板</button>'
          + '</div></div></div>'
        );
      }
    }

    const allCards = [...draftCards, ...allocCards, ...batchCards, ...conflictCards];
    const total = allCards.length;
    const hub = document.getElementById('bossTodoHub');
    const titleEl = document.getElementById('bossTodoTitle');
    const listEl = document.getElementById('bossTodoList');
    hub.classList.toggle('clean', total === 0);
    titleEl.textContent = '待老板确认（' + total + ' 条）';
    if (total === 0) {
      listEl.innerHTML = '<div class="meta">当前没有需要你拍板的事项，所有账目和客户信息都已对齐。</div>';
    } else {
      // Laptop first-screen friendly: show at most 2 cards by default + expand button!
      const visibleCards = (!state.todoShowAll && total > 2) ? allCards.slice(0, 2) : allCards;
      const moreBtn = total > 2
        ? '<button type="button" class="btn btn-sm btn-ghost" id="btnToggleShowAllTodo" style="align-self:flex-start">'
          + (state.todoShowAll ? '只显示前 2 条' : '展开其余 ' + (total - 2) + ' 条待确认')
          + '</button>'
        : '';
      listEl.innerHTML = visibleCards.join('') + moreBtn;
      const moreEl = document.getElementById('btnToggleShowAllTodo');
      if (moreEl) {
        moreEl.addEventListener('click', () => {
          state.todoShowAll = !state.todoShowAll;
          renderBossTodoHub(data);
        });
      }
    }
    listEl.style.display = state.todoCollapsed ? 'none' : 'flex';

    bindBossCardButtons(listEl, data);
    return total;
  }

  function bindBossCardButtons(root, data) {
    root.querySelectorAll('[data-open-party]').forEach((b) => b.addEventListener('click', () => {
      switchTab('crm');
      openCustomerDrawer(b.dataset.openParty);
    }));
    root.querySelectorAll('[data-post-entry]').forEach((btn) => btn.addEventListener('click', () => {
      const d = (data.enrichedDrafts || []).find((x) => x.entryId === btn.dataset.postEntry);
      if (!d) return;
      openPostModal(d);
    }));
    root.querySelectorAll('[data-void-entry]').forEach((btn) => btn.addEventListener('click', () => {
      openVoidModal(btn.dataset.voidEntry, btn.dataset.ver, btn.dataset.headline || '');
    }));
    root.querySelectorAll('[data-reimburse]').forEach((btn) => btn.addEventListener('click', () => {
      const b = (data.expenseBatches || []).find((x) => x.id === btn.dataset.reimburse);
      if (b) openReimburseModal(b, data);
    }));
    root.querySelectorAll('[data-void-batch]').forEach((btn) => btn.addEventListener('click', () => {
      const bid = btn.dataset.voidBatch;
      openModal(
        '放弃这个费用包？',
        '<div class="meta">放弃后这个费用包会被取消，里面的发票将重新释放回发票池，不会计入公司支出。</div>',
        '<button class="btn" data-cancel onclick="window.__closeModal()">再想想</button>'
          + '<button class="btn btn-danger" id="confirmVoidBatchBtn">确认放弃</button>'
      );
      document.getElementById('confirmVoidBatchBtn').addEventListener('click', async () => {
        try {
          await api('/api/human/expense-batches/' + encodeURIComponent(bid) + '/void', {
            method: 'POST', body: JSON.stringify({ actorId: 'local_owner' }),
          });
          closeModal();
          showToast('已放弃这个费用包，发票已释放');
          await refresh();
        } catch (e) { showToast(e.message); }
      });
    }));
    root.querySelectorAll('[data-alloc-idx]').forEach((btn) => btn.addEventListener('click', async () => {
      const key = btn.dataset.allocIdx;
      const a = (data.pendingAllocations || []).find((x) => (x.itemLineId + '|' + x.cashLineId) === key);
      if (!a) return;
      openModal(
        '确认抵扣这笔回款',
        '<div class="sunken">'
          + '<div class="bill-headline" style="margin-bottom:6px">' + esc(a.headline) + '</div>'
          + '<div class="bill-impact">' + esc(a.impactPreview) + '</div>'
          + '</div>'
          + '<label class="checkbox-inline"><input type="checkbox" id="allocAck">我已核对银行到账，确认抵扣到这期合同款</label>',
        '<button class="btn" data-cancel onclick="window.__closeModal()">再想想</button>'
          + '<button class="btn btn-primary" id="confirmAllocBtn">确认抵扣</button>'
      );
      document.getElementById('confirmAllocBtn').addEventListener('click', async () => {
        if (!document.getElementById('allocAck').checked) { showToast('请先勾选确认'); return; }
        try {
          await api('/api/human/allocations/allocate', {
            method: 'POST',
            body: JSON.stringify({
              partyId: a.partyId,
              itemLineId: a.itemLineId,
              cashLineId: a.cashLineId,
              amountYuan: a.suggestedYuan,
              allocatedDate: a.receiptDate,
              actorId: 'local_owner',
            }),
          });
          closeModal();
          showToast('已确认抵扣');
          await refresh();
        } catch (e) { showToast(e.message); }
      });
    }));
  }

  function openPostModal(d) {
    openModal(
      '确认记入账本',
      '<div class="sunken">'
        + '<div class="bill-headline" style="margin-bottom:6px">' + esc(d.headline) + '</div>'
        + '<div class="bill-impact">' + esc(d.impactPreview) + '</div>'
        + '</div>'
        + proEntryDetailsHtml(d)
        + '<div class="field-row"><label>确认人</label><input id="postActor" type="text" value="local_owner"></div>'
        + '<label class="checkbox-inline"><input type="checkbox" id="postAck">我已核对金额和内容，确认正式记入账本（记入后防误改锁定）</label>',
      '<button class="btn" data-cancel onclick="window.__closeModal()">再想想</button>'
        + '<button class="btn btn-primary" id="confirmPostBtn">' + esc(d.actionLabel || '确认记账') + '</button>'
    );
    document.getElementById('confirmPostBtn').addEventListener('click', async () => {
      if (!document.getElementById('postAck').checked) { showToast('请先勾选确认'); return; }
      try {
        await api('/api/human/entries/' + encodeURIComponent(d.entryId) + '/post', {
          method: 'POST',
          body: JSON.stringify({
            expectedVersion: d.draftVersion,
            actorId: document.getElementById('postActor').value.trim() || 'local_owner',
          }),
        });
        closeModal();
        showToast('已正式记入账本');
        await refresh();
      } catch (e) { setModalError(translateErr(e.message)); }
    });
  }

  function openVoidModal(entryId, ver, headline) {
    openModal(
      '放弃这笔待确认记录',
      '<div class="meta">对象：' + esc(headline) + '</div>'
        + '<div class="field-row"><label>简单写一句放弃原因（保留操作记录）</label><input id="voidReason" type="text" value="AI 算错了 / 不用记了"></div>',
      '<button class="btn" data-cancel onclick="window.__closeModal()">再想想</button>'
        + '<button class="btn btn-danger" id="confirmVoidBtn">放弃这笔</button>'
    );
    document.getElementById('confirmVoidBtn').addEventListener('click', async () => {
      const reason = document.getElementById('voidReason').value.trim();
      if (!reason) { showToast('请填写原因'); return; }
      try {
        await api('/api/human/entries/' + encodeURIComponent(entryId) + '/void', {
          method: 'POST',
          body: JSON.stringify({ expectedVersion: ver, reason, actorId: 'local_owner' }),
        });
        closeModal();
        showToast('已放弃这笔待确认记录');
        await refresh();
      } catch (e) { setModalError(translateErr(e.message)); }
    });
  }

  function openReimburseModal(b, data) {
    const today = new Date().toISOString().slice(0, 10);
    const defaultPeriod = data.openPeriods[0]?.period || '2026-Q1';
    const hasMismatch = b.titleMismatchCount > 0;
    openModal(
      '确认算公司支出并记账（1 键完成）',
      (hasMismatch ? '<div class="notice" style="background:var(--bad-bg);color:var(--bad)"><strong>红字预警：</strong>这个费用包内有 ' + b.titleMismatchCount + ' 张发票购买方抬头与本公司不一致！</div>' : '')
        + '<div class="sunken">'
        + '<div class="bill-headline" style="margin-bottom:6px">这 ' + b.itemCount + ' 张发票共 ' + fmtMoney(b.totalIncTaxYuan) + '，算作「' + esc(b.partyName || '公司公共') + '」的项目成本并记公司支出</div>'
        + '<div class="bill-impact">点一次即完成报销并正式记入账本，立刻更新已记支出' + (b.partyName ? '与「' + esc(b.partyName) + '」净利' : '') + '</div>'
        + '</div>'
        + '<div class="inline-form">'
        + '<div class="field-row"><label>记在哪个季度</label><input id="reimPeriod" type="text" value="' + esc(defaultPeriod) + '"></div>'
        + '<div class="field-row"><label>日期</label><input id="reimDate" type="date" value="' + esc(today) + '"></div>'
        + '</div>'
        + '<label class="checkbox-inline"><input type="checkbox" id="reimAck">我已核对发票金额和费用真实性</label>'
        + (hasMismatch ? '<label class="checkbox-inline" style="color:var(--bad);font-weight:500"><input type="checkbox" id="reimMismatchAck">我知悉购买方抬头与本公司不符，仍确认入账</label>' : ''),
      '<button class="btn" data-cancel onclick="window.__closeModal()">再想想</button>'
        + '<button class="btn btn-primary" id="confirmReimburseBtn">确认算公司支出并记账</button>'
    );
    document.getElementById('confirmReimburseBtn').addEventListener('click', async () => {
      if (!document.getElementById('reimAck').checked) { setModalError('请先勾选「我已核对发票金额和费用真实性」'); return; }
      const mismatchEl = document.getElementById('reimMismatchAck');
      if (hasMismatch && (!mismatchEl || !mismatchEl.checked)) {
        setModalError('存在购买方抬头不符发票，须勾选红字二次确认后才能提交');
        return;
      }
      try {
        await api('/api/human/expense-batches/' + encodeURIComponent(b.id) + '/reimburse', {
          method: 'POST',
          body: JSON.stringify({
            period: document.getElementById('reimPeriod').value.trim(),
            entryDate: document.getElementById('reimDate').value,
            acknowledgeTitleMismatch: Boolean(mismatchEl && mismatchEl.checked),
            actorId: 'local_owner',
          }),
        });
        closeModal();
        showToast('已完成报销并正式记入账本！');
        await refresh();
      } catch (e) { setModalError(translateErr(e.message)); }
    });
  }

  function renderAll(data) {
    state.bootstrap = data;
    const prof = data.profile;
    document.getElementById('companySub').textContent = prof
      ? prof.legal_name + ' · ' + (prof.taxpayer_type === 'small_scale' ? '小规模纳税人' : '一般纳税人')
      : '账套 ' + data.bookId;

    const totalConflicts = data.customers.reduce((s, c) => s + c.openConflictCount, 0);
    const contractRisks = data.contracts.reduce((s, c) => s + c.highRiskCount, 0);
    const expPending = data.invoices.filter((i) => i.status === 'exception' || i.titleMismatch).length + data.expenseBatches.filter((b) => b.status === 'draft').length;
    const erpDrafts = (data.enrichedDrafts || []).length + (data.pendingAllocations || []).length;

    setBadge('badgeCrm', totalConflicts);
    setBadge('badgeContracts', contractRisks);
    setBadge('badgeExpense', expPending);
    setBadge('badgeErp', erpDrafts);
    document.getElementById('traceCountBadge').textContent = String((data.traces || []).length);

    const pendingTotal = renderBossTodoHub(data);
    const pill = document.getElementById('liveStatus');
    const dot = document.getElementById('liveDot');
    const txt = document.getElementById('liveText');
    pill.classList.toggle('has-todo', pendingTotal > 0);
    dot.classList.toggle('pending', pendingTotal > 0);
    txt.textContent = pendingTotal > 0 ? '待老板确认 ' + pendingTotal + ' 条 · 实时同步' : '本地直连 127.0.0.1 · 全部已对齐';

    document.getElementById('profileMissingBanner').style.display = prof ? 'none' : 'block';
    renderCrm(data);
    renderContracts(data);
    renderExpense(data);
    renderErp(data);
  }

  function renderCrm(data) {
    const q = (document.getElementById('crmSearch').value || '').trim().toLowerCase();
    const list = data.customers.filter((c) => {
      if (!q) return true;
      return c.name.toLowerCase().includes(q)
        || (c.taxId || '').toLowerCase().includes(q)
        || c.aliases.some((a) => a.toLowerCase().includes(q));
    });
    const sumCtr = data.customers.reduce((s, c) => s + Number(c.profit.contractTotalYuan), 0);
    const sumNet = data.customers.reduce((s, c) => s + Number(c.profit.netProfitExTaxYuan), 0);
    const sumConflict = data.customers.reduce((s, c) => s + c.openConflictCount, 0);
    document.getElementById('crmKpis').innerHTML = [
      ['客户总数', data.customers.length + ' 户', '名称/别名/税号自动防重复', ''],
      ['签约合同总额', fmtMoney(sumCtr), '所有未取消合同加起来', ''],
      ['实际赚到（净利参考）', fmtMoney(sumNet), '已确认收入 − 已算公司支出', sumNet >= 0 ? 'positive' : 'negative'],
      ['信息冲突待拍板', sumConflict + ' 项', '你手动确认过的资料 AI 不会偷偷改', sumConflict > 0 ? 'negative' : ''],
    ].map(([l, v, n, cls]) => '<div class="kpi"><div class="kpi-label">' + esc(l) + '</div><div class="kpi-val ' + cls + '">' + esc(v) + '</div><div class="kpi-note">' + esc(n) + '</div></div>').join('');

    const tbody = document.getElementById('crmTableBody');
    if (!list.length) {
      tbody.innerHTML = '<tr><td colspan="9" class="empty">暂无匹配客户，点击右上角「新建客户」开始</td></tr>';
      return;
    }
    tbody.innerHTML = list.map((c) => {
      const net = Number(c.profit.netProfitExTaxYuan);
      const badge = c.openConflictCount > 0
        ? '<span class="badge badge-bad">待拍板 ' + c.openConflictCount + '</span>'
        : '<span class="badge badge-ok">已对齐</span>';
      return '<tr class="clickable" data-party-id="' + esc(c.id) + '">'
        + '<td><strong>' + esc(c.name) + '</strong>' + (c.aliases.length ? '<div class="meta">别名：' + esc(c.aliases.join(' / ')) + '</div>' : '') + '</td>'
        + '<td><span class="badge">' + esc(STAGE_LABEL[c.stage] || c.stage) + '</span></td>'
        + '<td>' + esc(c.contactName || '—') + (c.contactTitle ? '<div class="meta">' + esc(c.contactTitle) + '</div>' : '') + '</td>'
        + '<td class="num">' + fmtMoney(c.profit.contractTotalYuan) + '</td>'
        + '<td class="num">' + fmtMoney(c.profit.recognizedRevenueExTaxYuan) + '</td>'
        + '<td class="num">' + fmtMoney(c.profit.collectedCashYuan) + '</td>'
        + '<td class="num">' + fmtMoney(c.profit.reimbursedExpenseExTaxYuan) + '</td>'
        + '<td class="num" style="font-weight:600;color:' + (net >= 0 ? 'var(--ok)' : 'var(--bad)') + '">' + fmtMoney(net) + '</td>'
        + '<td>' + badge + '</td>'
        + '</tr>';
    }).join('');
    tbody.querySelectorAll('tr.clickable').forEach((tr) => tr.addEventListener('click', () => {
      if (String(window.getSelection())) return;
      openCustomerDrawer(tr.dataset.partyId);
    }));
  }

  async function openCustomerDrawer(partyId) {
    const d = await api('/api/customers/' + encodeURIComponent(partyId));
    const c = d.customer;
    const lockMap = new Map(d.fieldLocks.map((l) => [l.fieldName, l.source]));
    const lockTag = (f) => {
      const s = lockMap.get(f);
      if (!s) return '';
      if (s === 'human') return ' <span class="badge badge-ok">已手动确认</span>';
      if (s === 'doc') return ' <span class="badge">单据</span>';
      return ' <span class="badge badge-warn">AI</span>';
    };
    const tlHtml = d.timeline.map((t) => {
      const isConflict = t.relation === 'conflict' && !t.resolved;
      return '<div class="finding">'
        + '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px">'
        + '<span class="badge ' + (isConflict ? 'badge-bad' : '') + '">' + esc(isConflict ? '待你拍板' : t.source) + '</span>'
        + '<span class="meta">' + esc(t.createdAt.slice(0, 16).replace('T', ' ')) + '</span>'
        + '</div>'
        + '<div style="font-size:13px">' + esc(t.summary) + '</div>'
        + (isConflict ? '<div style="display:flex;gap:8px;margin-top:4px">'
          + '<button class="btn btn-sm" data-resolve="' + esc(t.id) + '" data-decision="keep_current">保留原信息</button>'
          + '<button class="btn btn-primary btn-sm" data-resolve="' + esc(t.id) + '" data-decision="accept_proposed">改用新信息</button>'
          + '</div>' : '')
        + '</div>';
    }).join('') || '<div class="meta">暂无记录</div>';

    const html = '<div class="sunken">'
      + '<div class="kv-grid">'
      + '<div class="kv-k">开票抬头</div><div class="kv-v">' + esc(c.invoiceTitle || c.name) + lockTag('invoice_title') + '</div>'
      + '<div class="kv-k">税号</div><div class="kv-v mono">' + esc(c.taxId || '未填写') + lockTag('tax_id') + '</div>'
      + '<div class="kv-k">联系人</div><div class="kv-v">' + esc(c.contactName || '未填写') + ' ' + esc(c.contactPhone || '') + lockTag('contact_name') + '</div>'
      + '<div class="kv-k">实际赚到</div><div class="kv-v tnum" style="font-weight:600">' + fmtMoney(c.profit.netProfitExTaxYuan) + '（收入 ' + fmtMoney(c.profit.recognizedRevenueExTaxYuan) + ' − 支出 ' + fmtMoney(c.profit.reimbursedExpenseExTaxYuan) + '）</div>'
      + '</div></div>'
      + '<div class="field-row"><label>手动修改客户资料（保存后自动防 AI 覆盖）</label>'
      + '<div style="display:flex;gap:8px;flex-wrap:wrap">'
      + '<select id="editFieldName"><option value="invoice_title">开票抬头</option><option value="tax_id">税号</option><option value="contact_name">联系人</option><option value="contact_phone">电话</option><option value="stage">合作阶段</option><option value="notes">备注</option></select>'
      + '<input type="text" id="editFieldVal" placeholder="新内容" style="flex:1">'
      + '<button class="btn btn-primary btn-sm" id="btnSaveField">保存锁定</button>'
      + '</div></div>'
      + '<div><h4 style="margin:0 0 8px;font-size:13px">跟进与修改记录</h4><div style="display:flex;flex-direction:column;gap:8px">' + tlHtml + '</div></div>';
    openDrawer(c.name, html);

    document.getElementById('btnSaveField').addEventListener('click', async () => {
      try {
        await api('/api/customers/' + encodeURIComponent(c.id) + '/field', {
          method: 'POST',
          body: JSON.stringify({
            fieldName: document.getElementById('editFieldName').value,
            value: document.getElementById('editFieldVal').value,
            source: 'human',
          }),
        });
        showToast('已保存并锁定');
        await refresh();
        await openCustomerDrawer(c.id);
      } catch (e) { showToast(e.message); }
    });
    document.querySelectorAll('[data-resolve]').forEach((btn) => btn.addEventListener('click', async () => {
      try {
        await api('/api/customers/conflicts/resolve', {
          method: 'POST',
          body: JSON.stringify({ timelineId: btn.dataset.resolve, decision: btn.dataset.decision }),
        });
        showToast('已处理');
        await refresh();
        await openCustomerDrawer(c.id);
      } catch (e) { showToast(e.message); }
    }));
  }

  function renderContracts(data) {
    const tbody = document.getElementById('contractsTableBody');
    if (!data.contracts.length) {
      tbody.innerHTML = '<tr><td colspan="10" class="empty">暂无合同记录</td></tr>';
      return;
    }
    tbody.innerHTML = data.contracts.map((c) => {
      const [lTxt, lCls] = REVIEW_BADGE[c.legalReviewStatus] || [c.legalReviewStatus, 'badge'];
      const [iTxt, iCls] = REVIEW_BADGE[c.ipReviewStatus] || [c.ipReviewStatus, 'badge'];
      return '<tr class="clickable" data-ctr-id="' + esc(c.id) + '">'
        + '<td><strong>' + esc(c.title) + '</strong>' + (c.contractNo ? '<div class="meta mono">' + esc(c.contractNo) + '</div>' : '') + '</td>'
        + '<td>' + esc(c.partyName) + '</td>'
        + '<td><span class="badge">' + esc(CTR_STATUS[c.status] || c.status) + '</span></td>'
        + '<td class="num">' + fmtMoney(c.contractAmountYuan) + '</td>'
        + '<td class="num">' + fmtMoney(c.invoicedTotalYuan) + '</td>'
        + '<td class="num">' + fmtMoney(c.collectedCashYuan) + '</td>'
        + '<td class="num">' + fmtMoney(c.outstandingReceivableYuan) + '</td>'
        + '<td class="tnum">' + c.fulfilledCount + '/' + c.milestoneCount + ' 期</td>'
        + '<td><span class="' + lCls + '">' + esc(lTxt) + (c.highRiskCount ? ' · 高' + c.highRiskCount : '') + '</span></td>'
        + '<td><span class="' + iCls + '">' + esc(iTxt) + '</span></td>'
        + '</tr>';
    }).join('');
    tbody.querySelectorAll('tr.clickable').forEach((tr) => tr.addEventListener('click', () => {
      if (String(window.getSelection())) return;
      openContractDrawer(tr.dataset.ctrId);
    }));
  }

  async function openContractDrawer(ctrId) {
    const d = await api('/api/contracts/' + encodeURIComponent(ctrId));
    const c = d.contract;
    const msHtml = d.milestones.map((m) =>
      '<div class="finding">'
      + '<div style="display:flex;justify-content:space-between;align-items:center">'
      + '<strong>第 ' + m.seqNo + ' 期 · ' + esc(m.title) + '</strong>'
      + '<span class="num">' + fmtMoney(m.amountYuan) + '</span>'
      + '</div>'
      + '<div class="meta">' + esc(m.recognitionRule) + '</div>'
      + '<div style="display:flex;justify-content:space-between;align-items:center">'
      + '<span class="badge ' + (m.status === 'fulfilled' ? 'badge-ok' : '') + '">' + (m.status === 'fulfilled' ? '已交付 ' + esc(m.fulfilledAt || '') : '待交付') + '</span>'
      + (m.status === 'pending' ? '<button class="btn btn-sm" data-fulfill="' + esc(m.id) + '">确认已交付</button>' : '')
      + '</div></div>'
    ).join('') || '<div class="meta">暂无分期节点</div>';

    const sevBadge = (s) => s === 'high' ? '<span class="badge badge-bad">高风险</span>'
      : s === 'medium' ? '<span class="badge badge-warn">中风险</span>'
      : '<span class="badge">待确认</span>';

    const fndHtml = d.findings.map((f) =>
      '<div class="finding">'
      + '<div style="display:flex;gap:6px;align-items:center">'
      + '<span class="badge">' + (f.agentDomain === 'legal' ? '法务提醒' : '知产提醒') + '</span>'
      + sevBadge(f.severity)
      + '</div>'
      + '<div style="font-size:12.5px">原文：<span style="background:rgba(180,48,78,0.10);padding:1px 4px;border-radius:3px">' + esc(f.excerpt) + '</span></div>'
      + '<div style="font-size:13px">' + esc(f.note) + '</div>'
      + (f.suggestionFirm ? '<div class="meta">建议改法（不自动改原文）：' + esc(f.suggestionFirm) + '</div>' : '')
      + '</div>'
    ).join('') || '<div class="meta">还没有检查记录，点上方按钮跑一次法务/知产提醒</div>';

    const html = '<div class="sunken"><div class="kv-grid">'
      + '<div class="kv-k">客户</div><div class="kv-v">' + esc(c.partyName) + '</div>'
      + '<div class="kv-k">合同金额</div><div class="kv-v tnum">' + fmtMoney(d.fourNumbers.contractAmountYuan) + '</div>'
      + '<div class="kv-k">已开发票</div><div class="kv-v tnum">' + fmtMoney(d.fourNumbers.invoicedTotalYuan) + '</div>'
      + '<div class="kv-k">已收到钱</div><div class="kv-v tnum">' + fmtMoney(d.fourNumbers.collectedCashYuan) + '</div>'
      + '<div class="kv-k">还差多少</div><div class="kv-v tnum">' + fmtMoney(d.fourNumbers.outstandingReceivableYuan) + '</div>'
      + '</div></div>'
      + '<div style="display:flex;gap:8px;flex-wrap:wrap">'
      + '<button class="btn btn-sm" id="btnRunLegal">查一下法务风险</button>'
      + '<button class="btn btn-sm" id="btnRunIp">查一下知产风险</button>'
      + '</div>'
      + '<div><h4 style="margin:0 0 8px;font-size:13px">分期收款与交付</h4><div style="display:flex;flex-direction:column;gap:8px">' + msHtml + '</div></div>'
      + '<div><h4 style="margin:0 0 8px;font-size:13px">风险提醒（绝不打绿灯）</h4><div style="display:flex;flex-direction:column;gap:8px">' + fndHtml + '</div></div>'
      + '<div class="notice">' + d.notCoveredItems.map(esc).join('<br>') + '</div>'
      + '<div class="sunken"><div class="meta" style="margin-bottom:6px;font-weight:600">软著与商标自查清单</div>'
      + '<ul style="margin:0;padding-left:18px;font-size:12.5px;color:var(--text-2)">'
      + d.ipChecklists.softCopyright.concat(d.ipChecklists.trademark).slice(0, 5).map((s) => '<li>' + esc(s) + '</li>').join('')
      + '</ul></div>'
      + (d.rawText ? '<div class="sunken"><div class="meta" style="margin-bottom:6px;font-weight:600">合同原文（只读）</div><div class="raw-text">' + esc(d.rawText) + '</div></div>' : '');

    openDrawer(c.title, html);

    document.getElementById('btnRunLegal').addEventListener('click', async () => {
      try {
        await api('/api/contracts/' + encodeURIComponent(c.id) + '/legal-review', { method: 'POST', body: '{}' });
        showToast('已完成法务检查');
        await refresh();
        await openContractDrawer(c.id);
      } catch (e) { showToast(e.message); }
    });
    document.getElementById('btnRunIp').addEventListener('click', async () => {
      try {
        await api('/api/contracts/' + encodeURIComponent(c.id) + '/ip-review', { method: 'POST', body: '{}' });
        showToast('已完成知产检查');
        await refresh();
        await openContractDrawer(c.id);
      } catch (e) { showToast(e.message); }
    });
    document.querySelectorAll('[data-fulfill]').forEach((b) => b.addEventListener('click', () => {
      const msId = b.dataset.fulfill;
      const today = new Date().toISOString().slice(0, 10);
      openModal(
        '确认这一期已交付',
        '<div class="sunken"><div class="meta">确认交付后将记录交付日期与纳税义务参考日（不可直接撤销）。</div></div>'
          + '<div class="field-row"><label>交付日期</label><input id="ffDate" type="date" value="' + today + '"></div>'
          + '<div class="field-row"><label>验收凭证备注</label><input id="ffRef" type="text" value="WEB-CONFIRM-' + today + '"></div>',
        '<button class="btn" data-cancel onclick="window.__closeModal()">再想想</button>'
          + '<button class="btn btn-primary" id="confirmFulfillBtn">确认已交付</button>'
      );
      document.getElementById('confirmFulfillBtn').addEventListener('click', async () => {
        try {
          const dVal = document.getElementById('ffDate').value || today;
          await api('/api/milestones/' + encodeURIComponent(msId) + '/fulfill', {
            method: 'POST',
            body: JSON.stringify({ fulfilledAt: dVal, taxObligationDate: dVal, evidenceRef: document.getElementById('ffRef').value.trim() || 'WEB-CONFIRM' }),
          });
          closeModal();
          showToast('已确认交付');
          await refresh();
          await openContractDrawer(c.id);
        } catch (e) { showToast(e.message); }
      });
    }));
  }

  function renderExpense(data) {
    const sel = document.getElementById('batchPartySelect');
    const prev = sel.value;
    sel.innerHTML = '<option value="">算到哪个客户项目（可选）</option>' + data.customers.map((c) => '<option value="' + esc(c.id) + '">' + esc(c.name) + '</option>').join('');
    sel.value = prev;

    const dirLabel = { einvoice_in: '支出票', einvoice_out: '开出去的票', einvoice_red: '红字票', expense_receipt: '费用票' };
    const invBody = document.getElementById('invoiceTableBody');
    if (!data.invoices.length) {
      invBody.innerHTML = '<tr><td colspan="11" class="empty">发票池为空，拖入数电票 XML 或点「扫描本地邮件夹」即可</td></tr>';
    } else {
      invBody.innerHTML = data.invoices.map((i) => {
        const isBadRow = i.status === 'exception' || i.dedupNamespace === 'parse_exception' || i.dedupNamespace === 'conflict_exception';
        const selectable = !isBadRow && (i.docType === 'einvoice_in' || i.docType === 'expense_receipt') && !i.batchId;
        const checked = state.selectedInvoices.has(i.id);
        const typeLabel = i.dedupNamespace === 'parse_exception'
          ? '坏票/无法解析（非有效发票）'
          : i.dedupNamespace === 'conflict_exception'
            ? '冲突票据（已隔离）'
            : (dirLabel[i.docType] || i.docType);
        const badges = [];
        if (isBadRow) badges.push('<span class="badge badge-bad">异常已隔离</span>');
        else if (i.status === 'matched') badges.push('<span class="badge badge-ok">已报销</span>');
        else badges.push('<span class="badge">待核对</span>');
        if (i.titleMismatch) badges.push('<span class="badge badge-bad">抬头不对</span>');
        if (i.isPaperInvoice) badges.push('<span class="badge badge-warn">纸质票·请留原件</span>');
        const opCell = isBadRow && !i.batchId
          ? '<button class="btn btn-sm" data-remove-exc="' + esc(i.id) + '">移出异常记录</button>'
          : '<span class="mono" style="white-space:nowrap">' + esc(i.batchId || '—') + '</span>';
        return '<tr>'
          + '<td>' + (selectable ? '<input type="checkbox" class="inv-cb" data-id="' + esc(i.id) + '"' + (checked ? ' checked' : '') + '>' : '') + '</td>'
          + '<td class="mono">' + esc(i.invoiceNo || i.id) + '</td>'
          + '<td><span class="badge ' + (isBadRow ? 'badge-bad' : '') + '">' + esc(typeLabel) + '</span>' + (isBadRow && i.exceptionReason ? '<div class="meta" style="color:var(--bad);margin-top:3px">' + esc(i.exceptionReason) + '</div>' : '') + '</td>'
          + '<td class="tnum">' + esc(i.issueDate || '—') + '</td>'
          + '<td>' + esc(i.sellerName || '—') + '</td>'
          + '<td>' + esc(i.buyerName || '—') + (i.titleMismatch ? '<div class="meta" style="color:var(--bad)">' + esc(i.titleMismatchReason || '与本公司抬头不一致') + '</div>' : '') + '</td>'
          + '<td class="num">' + fmtMoney(i.totalExTaxYuan) + '</td>'
          + '<td class="num">' + fmtMoney(i.totalTaxYuan) + '</td>'
          + '<td class="num"><strong>' + fmtMoney(i.totalIncTaxYuan) + '</strong></td>'
          + '<td><div style="display:flex;gap:4px;flex-wrap:wrap">' + badges.join('') + '</div></td>'
          + '<td>' + opCell + '</td>'
          + '</tr>';
      }).join('');
      invBody.querySelectorAll('[data-remove-exc]').forEach((btn) => btn.addEventListener('click', () => {
        const docId = btn.dataset.removeExc;
        openModal(
          '移出异常记录',
          '<div class="meta">仅移出处于隔离队列的坏票或冲突票据，不影响任何正常或已报销发票。</div>',
          '<button class="btn" data-cancel onclick="window.__closeModal()">再想想</button>'
            + '<button class="btn btn-danger" id="confirmRmExcBtn">确认移出</button>'
        );
        document.getElementById('confirmRmExcBtn').addEventListener('click', async () => {
          try {
            await api('/api/human/invoices/' + encodeURIComponent(docId) + '/remove-exception', {
              method: 'POST', body: JSON.stringify({ actorId: 'local_owner' }),
            });
            closeModal();
            showToast('已移出异常记录');
            await refresh();
          } catch (e) { setModalError(translateErr(e.message)); }
        });
      }));
      invBody.querySelectorAll('.inv-cb').forEach((cb) => cb.addEventListener('change', () => {
        if (cb.checked) state.selectedInvoices.add(cb.dataset.id);
        else state.selectedInvoices.delete(cb.dataset.id);
        updateBatchBar();
      }));
    }
    updateBatchBar();

    const batchBody = document.getElementById('batchTableBody');
    if (!data.expenseBatches.length) {
      batchBody.innerHTML = '<tr><td colspan="7" class="empty">暂无费用包</td></tr>';
    } else {
      batchBody.innerHTML = data.expenseBatches.map((b) => {
        const stBadge = b.status === 'reimbursed' ? '<span class="badge badge-ok">已算公司支出</span>'
          : b.status === 'voided' ? '<span class="badge">已放弃</span>'
          : '<span class="badge badge-warn">待你确认</span>';
        const ops = b.status === 'draft'
          ? '<button class="btn btn-primary btn-sm" data-reimburse="' + esc(b.id) + '">确认算公司支出并记账</button> <button class="btn btn-sm" data-void-batch="' + esc(b.id) + '">放弃这笔</button>'
          : '<span class="meta">' + esc(b.reimbursedBy || '') + '</span>';
        return '<tr>'
          + '<td><strong>' + esc(b.title) + '</strong></td>'
          + '<td>' + esc(b.partyName || '公司公共') + '</td>'
          + '<td class="tnum">' + b.itemCount + ' 张</td>'
          + '<td class="num">' + fmtMoney(b.totalExTaxYuan) + '</td>'
          + '<td class="num"><strong>' + fmtMoney(b.totalIncTaxYuan) + '</strong></td>'
          + '<td>' + stBadge + '</td>'
          + '<td>' + ops + '</td>'
          + '</tr>';
      }).join('');
      bindBossCardButtons(batchBody, data);
    }
  }

  function updateBatchBar() {
    document.getElementById('selectedInvCount').textContent = String(state.selectedInvoices.size);
    document.getElementById('btnCreateBatch').disabled = state.selectedInvoices.size === 0;
  }

  function renderErp(data) {
    const s = data.summary;
    document.getElementById('erpKpis').innerHTML = [
      ['签了多少合同', fmtMoney(s.contractAmountYuan), '所有未取消合同总额'],
      ['还差多少没收', fmtMoney(s.outstandingReceivableYuan), '已交付待客户打款余额'],
      ['已经开了多少票', fmtMoney(s.invoicedTotalYuan), '已开出去的数电票合计'],
      ['实际收到多少钱', fmtMoney(s.collectedCashYuan), '已经进账确认的钱（待抵扣 ' + fmtMoney(s.unallocatedReceiptYuan) + '）'],
    ].map(([l, v, n]) => '<div class="kpi"><div class="kpi-label">' + esc(l) + '</div><div class="kpi-val">' + esc(v) + '</div><div class="kpi-note">' + esc(n) + '</div></div>').join('');

    const allPosted = data.postedEntries || [];
    const withdrawnCount = allPosted.filter((e) => e.withdrawn).length;
    const toggleLbl = document.getElementById('withdrawnToggleLabel');
    if (toggleLbl) {
      toggleLbl.textContent = '显示已撤回/冲正记录（' + withdrawnCount + ' 条 · 给代账看）';
    }
    const visiblePosted = state.showWithdrawn ? allPosted : allPosted.filter((e) => !e.withdrawn);
    const pBody = document.getElementById('postedTableBody');
    if (!visiblePosted.length) {
      pBody.innerHTML = '<tr><td colspan="6" class="empty">当前没有生效中的已记账记录' + (withdrawnCount > 0 ? '（已隐藏 ' + withdrawnCount + ' 条撤回/冲正记录）' : '') + '</td></tr>';
    } else {
      const openPeriodSet = new Set((data.openPeriods || []).map((p) => p.period));
      pBody.innerHTML = visiblePosted.map((e) => {
        const statusBadge = e.withdrawn
          ? '<span class="badge badge-warn">当月已撤回</span>'
          : (openPeriodSet.has(e.period) ? '<span class="badge badge-ok">已记账锁定</span>' : '<span class="badge">已封存</span>');
        const opHtml = (!e.withdrawn && openPeriodSet.has(e.period))
          ? '<button class="btn btn-sm" data-reverse-entry="' + esc(e.entryId) + '" data-period="' + esc(e.period) + '" data-desc="' + esc(e.description) + '">撤回重记</button>'
          : '<span class="meta">' + (e.withdrawn ? '仅代账可见' : '已封存') + '</span>';
        return '<tr' + (e.withdrawn ? ' style="opacity:0.65"' : '') + '>'
          + '<td class="tnum" style="white-space:nowrap">' + esc(e.entryDate) + '</td>'
          + '<td><strong>' + esc(e.description) + '</strong></td>'
          + '<td>' + esc(e.postedBy || '') + '</td>'
          + '<td>' + statusBadge + '</td>'
          + '<td>' + proEntryDetailsHtml(e) + '</td>'
          + '<td>' + opHtml + '</td>'
          + '</tr>';
      }).join('');
      pBody.querySelectorAll('[data-reverse-entry]').forEach((btn) => btn.addEventListener('click', () => {
        const eid = btn.dataset.reverseEntry;
        const per = btn.dataset.period;
        const desc = btn.dataset.desc;
        const today = new Date().toISOString().slice(0, 10);
        openModal(
          '撤回重记（仅限未封存期间）',
          '<div class="notice"><strong>说明：</strong>撤回后后台会完整保留平衡冲正与审计记录，前台默认自动隐藏让账本清爽；如已开数电票，请另行在电子税务局处理红票。</div>'
            + '<div class="sunken"><div class="meta">原记录：' + esc(desc) + '（' + esc(eid) + '）</div></div>'
            + '<div class="field-row"><label>撤回原因 *</label><input id="revReason" type="text" value="金额或分类填错了，撤回重记"></div>'
            + '<div class="inline-form">'
            + '<div class="field-row"><label>所属季度</label><input id="revPeriod" type="text" value="' + esc(per) + '"></div>'
            + '<div class="field-row"><label>撤回日期</label><input id="revDate" type="date" value="' + today + '"></div>'
            + '</div>',
          '<button class="btn" data-cancel onclick="window.__closeModal()">再想想</button>'
            + '<button class="btn btn-danger" id="confirmReverseBtn">确认撤回重记</button>'
        );
        document.getElementById('confirmReverseBtn').addEventListener('click', async () => {
          const reason = document.getElementById('revReason').value.trim();
          if (!reason) { setModalError('请填写撤回原因'); return; }
          try {
            await api('/api/human/entries/reverse', {
              method: 'POST',
              body: JSON.stringify({
                originalEntryId: eid,
                reversalPeriod: document.getElementById('revPeriod').value.trim(),
                reversalDate: document.getElementById('revDate').value,
                reason,
                actorId: 'local_owner',
              }),
            });
            closeModal();
            showToast('已撤回并在前台隐藏（后台已留存完整冲正记录）');
            await refresh();
          } catch (e) { setModalError(translateErr(e.message)); }
        });
      }));
    }

    const latest = data.archives[0];
    const latestBox = document.getElementById('latestArchiveBox');
    if (latest) {
      const r = latest.report;
      const cell = (label, ok, detail) => '<div class="prop-card">'
        + '<div style="display:flex;justify-content:space-between;align-items:center"><strong>' + label + '</strong><span class="badge ' + (ok ? 'badge-ok' : 'badge-warn') + '">' + (ok ? '通过' : '待补齐') + '</span></div>'
        + '<div class="meta">' + esc(detail) + '</div></div>';
      latestBox.innerHTML = '<div style="display:flex;flex-direction:column;gap:8px">'
        + '<div class="meta">最新档案袋：<span class="mono">' + esc(latest.id) + '</span>（' + esc(latest.archiveMonth) + ' · 校验码 <span class="mono">' + esc(latest.manifestSha256.slice(0, 16)) + '…</span>）</div>'
        + '<div class="four-grid">'
        + cell('真实性', r.authenticity.ok, r.authenticity.detail)
        + cell('完整性', r.integrity.ok, r.integrity.detail)
        + cell('可用性', r.usability.ok, r.usability.detail)
        + cell('安全性', r.security.ok, r.security.detail)
        + '</div></div>';
    } else {
      latestBox.innerHTML = '';
    }

    const arcBody = document.getElementById('archivesTableBody');
    if (!data.archives.length) {
      arcBody.innerHTML = '<tr><td colspan="9" class="empty">尚未生成月度电子会计档案袋</td></tr>';
    } else {
      arcBody.innerHTML = data.archives.map((a) =>
        '<tr>'
        + '<td class="mono">' + esc(a.id) + '</td>'
        + '<td class="tnum">' + esc(a.archiveMonth) + '</td>'
        + '<td><span class="badge ' + (a.authenticityOk ? 'badge-ok' : 'badge-bad') + '">' + (a.authenticityOk ? '通过' : '异常') + '</span></td>'
        + '<td><span class="badge ' + (a.integrityOk ? 'badge-ok' : 'badge-warn') + '">' + (a.integrityOk ? '通过' : '待补齐') + '</span></td>'
        + '<td><span class="badge ' + (a.usabilityOk ? 'badge-ok' : 'badge-bad') + '">' + (a.usabilityOk ? '通过' : '异常') + '</span></td>'
        + '<td><span class="badge ' + (a.securityOk ? 'badge-ok' : 'badge-warn') + '">' + (a.securityOk ? '通过' : '待处理') + '</span></td>'
        + '<td class="num">' + a.paperInvoiceCount + '</td>'
        + '<td class="meta">' + esc(fmtLocalTime(a.createdAt)) + '</td>'
        + '<td><div style="display:flex;gap:6px;flex-wrap:wrap">'
        + '<a class="btn btn-sm" href="/api/archives/' + encodeURIComponent(a.id) + '/report" download>报告.md</a>'
        + '<a class="btn btn-sm" href="/api/archives/' + encodeURIComponent(a.id) + '/manifest" download>清单.json</a>'
        + '</div><div class="meta mono" title="' + esc(a.bundleDir || '') + '" style="max-width:200px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + esc(a.bundleDir || '') + '</div></td>'
        + '</tr>'
      ).join('');
    }
  }

  window.__closeModal = closeModal;

  document.getElementById('toggleShowWithdrawn').addEventListener('change', (e) => {
    state.showWithdrawn = Boolean(e.target.checked);
    if (state.bootstrap) renderErp(state.bootstrap);
  });

  document.getElementById('crmSearch').addEventListener('input', () => {
    if (state.bootstrap) renderCrm(state.bootstrap);
  });

  document.getElementById('btnNewCustomer').addEventListener('click', () => {
    openModal(
      '新建客户（自动查重）',
      '<div class="field-row"><label>客户名称 *</label><input id="ncName" type="text" placeholder="如：示例客户科技有限公司"></div>'
        + '<div class="inline-form">'
        + '<div class="field-row"><label>税号</label><input id="ncTax" type="text"></div>'
        + '<div class="field-row"><label>联系人</label><input id="ncContact" type="text"></div>'
        + '</div>'
        + '<div class="field-row"><label>别名（逗号分隔，防重复建卡）</label><input id="ncAlias" type="text" placeholder="简称A, 英文名"></div>'
        + '<div class="field-row"><label>阶段</label><select id="ncStage"><option value="lead">线索</option><option value="active">跟进中</option><option value="won">已签约</option></select></div>',
      '<button class="btn" data-cancel onclick="window.__closeModal()">取消</button>'
        + '<button class="btn btn-primary" id="saveNewCustomerBtn">创建客户</button>',
      false
    );
    document.getElementById('saveNewCustomerBtn').addEventListener('click', async () => {
      try {
        const aliases = document.getElementById('ncAlias').value.split(/[,，]/).map((s) => s.trim()).filter(Boolean);
        await api('/api/customers', {
          method: 'POST',
          body: JSON.stringify({
            name: document.getElementById('ncName').value,
            taxId: document.getElementById('ncTax').value,
            contactName: document.getElementById('ncContact').value,
            aliases,
            stage: document.getElementById('ncStage').value,
          }),
        });
        closeModal();
        showToast('已创建客户');
        await refresh();
      } catch (e) { showToast(e.message); }
    });
  });

  document.getElementById('btnNewContract').addEventListener('click', () => {
    const customers = state.bootstrap?.customers || [];
    if (!customers.length) { showToast('请先新建客户'); return; }
    openModal(
      '新建合同',
      '<div class="field-row"><label>关联客户 *</label><select id="nctrParty">' + customers.map((c) => '<option value="' + esc(c.id) + '">' + esc(c.name) + '</option>').join('') + '</select></div>'
        + '<div class="field-row"><label>合同标题 *</label><input id="nctrTitle" type="text" placeholder="如：软件咨询服务合同"></div>'
        + '<div class="inline-form">'
        + '<div class="field-row"><label>合同金额（元）*</label><input id="nctrAmt" type="text" placeholder="50000.00"></div>'
        + '<div class="field-row"><label>状态</label><select id="nctrStatus"><option value="draft">草稿</option><option value="signed">已签约</option></select></div>'
        + '</div>'
        + '<div class="field-row"><label>首期交付里程碑名称（可选，留空自动按合同总额建 1 期）</label><input id="nctrMsTitle" type="text" placeholder="如：一期验收交付"></div>'
        + '<div class="field-row"><label>合同原文（供法务/知产提醒）</label><textarea id="nctrRaw" placeholder="粘贴合同文本，绝不外发"></textarea></div>',
      '<button class="btn" data-cancel onclick="window.__closeModal()">取消</button>'
        + '<button class="btn btn-primary" id="saveNewCtrBtn">保存合同</button>',
      false
    );
    document.getElementById('saveNewCtrBtn').addEventListener('click', async () => {
      try {
        const amt = document.getElementById('nctrAmt').value;
        const msTitle = document.getElementById('nctrMsTitle').value.trim();
        await api('/api/contracts', {
          method: 'POST',
          body: JSON.stringify({
            partyId: document.getElementById('nctrParty').value,
            title: document.getElementById('nctrTitle').value,
            contractAmountYuan: amt,
            status: document.getElementById('nctrStatus').value,
            rawText: document.getElementById('nctrRaw').value,
            milestones: [{ title: msTitle || '交付验收付款', amountYuan: amt }],
          }),
        });
        closeModal();
        showToast('已新建合同');
        await refresh();
      } catch (e) { showToast(e.message); }
    });
  });

  const dz = document.getElementById('xmlDropzone');
  const fi = document.getElementById('xmlFileInput');
  document.getElementById('btnPickXml').addEventListener('click', () => fi.click());
  fi.addEventListener('change', () => uploadFiles(fi.files));
  dz.addEventListener('dragover', (e) => { e.preventDefault(); dz.classList.add('dragover'); });
  dz.addEventListener('dragleave', () => dz.classList.remove('dragover'));
  dz.addEventListener('drop', (e) => { e.preventDefault(); dz.classList.remove('dragover'); uploadFiles(e.dataTransfer.files); });

  async function uploadFiles(files) {
    if (!files || !files.length) return;
    let ok = 0, dedup = 0, warn = 0;
    for (const file of files) {
      const buf = new Uint8Array(await file.arrayBuffer());
      let bin = '';
      for (let i = 0; i < buf.length; i++) bin += String.fromCharCode(buf[i]);
      const xmlBase64 = btoa(bin);
      try {
        const res = await api('/api/invoices/upload-xml', {
          method: 'POST',
          body: JSON.stringify({ filename: file.name, xmlBase64 }),
        });
        if (res.status === 'exception' || res.titleMismatch) warn++;
        else if (res.mergedArtifact) dedup++;
        else ok++;
      } catch (e) {
        warn++;
        showToast(file.name + ': ' + translateErr(e.message));
      }
    }
    const parts = ['新入池 ' + ok + ' 张'];
    if (dedup > 0) parts.push('已去重跳过 ' + dedup + ' 张');
    if (warn > 0) parts.push('异常/抬头预警 ' + warn + ' 张');
    showToast('已处理 ' + (ok + dedup + warn) + ' 份发票：' + parts.join('，'));
    fi.value = '';
    await refresh();
  }

  document.getElementById('btnScanMail').addEventListener('click', async () => {
    try {
      const res = await api('/api/invoices/scan-mail', { method: 'POST', body: '{}' });
      showToast('本地邮件夹已扫描：收到 ' + res.extractedXmls + ' 份，入池 ' + res.ingested + '，合并重复 ' + res.mergedDuplicates);
      await refresh();
    } catch (e) { showToast(e.message); }
  });

  document.getElementById('btnAddPaper').addEventListener('click', () => {
    openModal(
      '登记纸质发票',
      '<div class="notice">纸质发票请另外留好原件，打包档案时会自动提醒你。</div>'
        + '<div class="inline-form">'
        + '<div class="field-row"><label>发票号码 *</label><input id="ppNo" type="text"></div>'
        + '<div class="field-row"><label>日期 *</label><input id="ppDate" type="date" value="' + new Date().toISOString().slice(0, 10) + '"></div>'
        + '</div>'
        + '<div class="inline-form">'
        + '<div class="field-row"><label>对方单位 *</label><input id="ppSeller" type="text"></div>'
        + '<div class="field-row"><label>购买方抬头 *</label><input id="ppBuyer" type="text"></div>'
        + '</div>'
        + '<div class="inline-form">'
        + '<div class="field-row"><label>不含税金额 *</label><input id="ppEx" type="text" placeholder="100.00"></div>'
        + '<div class="field-row"><label>税额</label><input id="ppTax" type="text" value="0.00"></div>'
        + '</div>',
      '<button class="btn" data-cancel onclick="window.__closeModal()">取消</button>'
        + '<button class="btn btn-primary" id="savePaperBtn">登记纸质票</button>',
      false
    );
    document.getElementById('savePaperBtn').addEventListener('click', async () => {
      try {
        const res = await api('/api/invoices/paper', {
          method: 'POST',
          body: JSON.stringify({
            invoiceNo: document.getElementById('ppNo').value,
            issueDate: document.getElementById('ppDate').value,
            sellerName: document.getElementById('ppSeller').value,
            buyerName: document.getElementById('ppBuyer').value,
            amountExTaxYuan: document.getElementById('ppEx').value,
            taxYuan: document.getElementById('ppTax').value,
          }),
        });
        closeModal();
        showToast(res.titleMismatch ? '已登记（提醒：抬头不对）' : '已登记纸质发票');
        await refresh();
      } catch (e) { showToast(e.message); }
    });
  });

  document.getElementById('btnCreateBatch').addEventListener('click', async () => {
    const title = document.getElementById('batchTitle').value.trim();
    if (!title) { showToast('请填写费用包名称'); return; }
    try {
      await api('/api/expense-batches', {
        method: 'POST',
        body: JSON.stringify({
          title,
          documentIds: Array.from(state.selectedInvoices),
          partyId: document.getElementById('batchPartySelect').value || null,
        }),
      });
      state.selectedInvoices.clear();
      document.getElementById('batchTitle').value = '';
      showToast('已打包，请去顶部「待老板确认」点一下确认算公司支出');
      await refresh();
    } catch (e) { showToast(e.message); }
  });

  document.getElementById('btnGenerateArchive').addEventListener('click', async () => {
    const month = document.getElementById('archiveMonth').value;
    if (!month) { showToast('请选择月份'); return; }
    try {
      const res = await api('/api/human/archives/generate', {
        method: 'POST',
        body: JSON.stringify({ archiveMonth: month, actorId: 'local_owner' }),
      });
      showToast('已打包 ' + month + ' 月度电子会计档案袋（' + res.archiveId + '）');
      await refresh();
    } catch (e) { showToast(e.message); }
  });

  document.getElementById('btnClosePeriod').addEventListener('click', () => {
    const periods = state.bootstrap?.openPeriods || [];
    if (!periods.length) { showToast('目前没有可封存的账本期间'); return; }
    const first = periods[0]?.period || '';
    openModal(
      '封存本季账本',
      '<div class="sunken"><div class="bill-headline" style="margin-bottom:6px">' + esc(first) + ' 账目已核对无误，封存防误改（之后可一键导出给代账）</div>'
        + '<div class="bill-impact warn">封存后不能再往这个季度里补改历史账目；如有待确认记录请先处理完。</div></div>'
        + '<div class="field-row"><label>选择要封存的期间</label><select id="cpPeriod">' + periods.map((p) => '<option value="' + esc(p.period) + '">' + esc(p.period) + '</option>').join('') + '</select></div>'
        + '<label class="checkbox-inline"><input type="checkbox" id="cpAck">确认这个季度的账目都已经核对完毕</label>',
      '<button class="btn" data-cancel onclick="window.__closeModal()">再想想</button>'
        + '<button class="btn btn-primary" id="confirmClosePeriodBtn">封存本季账本</button>'
    );
    document.getElementById('confirmClosePeriodBtn').addEventListener('click', async () => {
      if (!document.getElementById('cpAck').checked) { showToast('请先勾选确认'); return; }
      try {
        await api('/api/human/periods/close', {
          method: 'POST',
          body: JSON.stringify({ period: document.getElementById('cpPeriod').value, actorId: 'local_owner' }),
        });
        closeModal();
        showToast('本季账本已封存锁定');
        await refresh();
      } catch (e) { setModalError(translateErr(e.message)); }
    });
  });

  async function refresh() {
    try {
      const data = await api('/api/bootstrap');
      renderAll(data);
    } catch (e) {
      showToast('数据加载失败：' + e.message);
    }
  }

  function connectSse() {
    const es = new EventSource('/api/events');
    es.addEventListener('update', () => { refresh(); });
    es.onerror = () => {
      document.getElementById('liveText').textContent = '实时同步重连中…';
    };
  }

  refresh();
  connectSse();
})();
</script>
</body>
</html>`;
}
