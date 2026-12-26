/**
 * Warm-paper "安静的数据纸" single-page UI for Merid-OPCbot local live tables.
 *
 * Strictly adheres to design principles:
 *   - Zero external CDN, zero external fonts, zero blue-purple gradients.
 *   - Warm paper canvas (#FAF9F6), white cards (#FFFFFF), sunken inner boxes (#F1EFE9).
 *   - Ink primary buttons (#1F1E1C); amber accent (#C9662A) ONLY for focus rings/links/active indicators.
 *   - Right-aligned `tabular-nums` for every numeric/money column.
 *   - Chinese sans-serif stack throughout (never raw `<pre>` monospace Songti fallback).
 *   - All human confirmations open an explicit modal with initial focus on Cancel.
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
  --fill-active:rgba(31,30,28,0.09);
  --line-soft:rgba(31,30,28,0.075);
  --line-strong:rgba(31,30,28,0.13);
  --shadow-card:0 0 0 1px rgba(31,30,28,0.075),0 1px 2px rgba(31,30,28,0.03);
  --shadow-hover:0 0 0 1px rgba(31,30,28,0.12),0 3px 10px rgba(31,30,28,0.05);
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
.muted{color:var(--text-2)}
.meta{color:var(--text-3);font-size:12px;line-height:18px}

/* Topbar */
.topbar{
  position:sticky;top:0;z-index:20;
  background:rgba(250,249,246,0.94);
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
  display:inline-flex;align-items:center;gap:6px;
  padding:4px 10px;border-radius:var(--r-pill);
  background:var(--fill-subtle);font-size:12px;color:var(--text-2);
  margin-bottom:10px;
}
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
.container{max-width:1280px;margin:0 auto;padding:24px 24px 64px;display:flex;flex-direction:column;gap:20px}
.view{display:none;flex-direction:column;gap:20px}
.view.active{display:flex}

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
.toolbar{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap}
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
  white-space:nowrap;
}
.btn:hover{background:var(--fill-hover);box-shadow:0 0 0 1px var(--line-strong)}
.btn:disabled{opacity:0.45;cursor:not-allowed}
.btn-primary{background:var(--ink);color:var(--text-inv);box-shadow:none}
.btn-primary:hover{background:#32302C;box-shadow:none}
.btn-danger{background:var(--bad-bg);color:var(--bad);box-shadow:0 0 0 1px rgba(180,48,78,0.18)}
.btn-danger:hover{background:rgba(180,48,78,0.14)}
.btn-sm{padding:4px 10px;min-height:28px;font-size:12px}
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
.empty{padding:28px 16px;text-align:center;color:var(--text-3);font-size:13px}

/* Dropzone */
.dropzone{
  border-radius:var(--r-md);padding:20px;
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
.notice-bad{background:var(--bad-bg);color:var(--bad)}

/* Drawer & Modal */
.scrim{
  position:fixed;inset:0;z-index:40;background:var(--scrim);
  display:none;align-items:stretch;justify-content:flex-end;
}
.scrim.open{display:flex}
.drawer{
  width:min(540px,95vw);margin:10px;border-radius:var(--r-lg);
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
.link{color:var(--accent-text);text-decoration:none;font-size:12.5px}
.link:hover{text-decoration:underline}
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
    <div class="status-pill" id="liveStatus">
      <span class="dot" id="liveDot"></span>
      <span id="liveText">本地直连 127.0.0.1</span>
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
              <th class="num">已报销费用</th>
              <th class="num">真实净利（不含税）</th>
              <th>确权与冲突</th>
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
          <h2 class="card-title">合同管理与法务 / 知产联动</h2>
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
              <th class="num">剩余应收</th>
              <th>里程碑</th>
              <th>法务（CLO）</th>
              <th>知产（IP）</th>
            </tr>
          </thead>
          <tbody id="contractsTableBody"></tbody>
        </table>
      </div>
      <p class="meta" style="margin:12px 0 0">提示：法务自查绝不打绿灯、不自动改写合同原文；点击任一合同行可在右侧详情抽屉查看定位风险与软著/商标自查清单。</p>
    </div>
  </section>

  <!-- TAB 3: EXPENSE POOL -->
  <section class="view" id="view-expense" role="tabpanel">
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
        <div style="font-weight:500;margin-bottom:4px">拖拽数电票 XML 文件到此处上传（保留官方 XML 原件与 SHA-256）</div>
        <div class="meta" style="margin-bottom:10px">支持 CN-EINV-XML-V1 及常见电子税务局 XML 标签映射；坏票、XXE 或未知格式自动拦截入异常队列</div>
        <input type="file" id="xmlFileInput" accept=".xml" multiple style="display:none">
        <button class="btn btn-sm" id="btnPickXml">选择本地 XML 文件</button>
      </div>
      <div class="batch-bar" id="batchBar">
        <span class="meta">已勾选 <strong id="selectedInvCount" class="tnum">0</strong> 张进项费用票</span>
        <input type="text" id="batchTitle" placeholder="费用包名称，如：2月差旅与云服务" style="min-width:248px">
        <select id="batchPartySelect"><option value="">关联客户（可选）</option></select>
        <button class="btn btn-primary btn-sm" id="btnCreateBatch" disabled>生成费用包草稿</button>
      </div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th style="width:36px">选</th>
              <th>发票号码（文本）</th>
              <th>方向</th>
              <th>日期</th>
              <th>销方</th>
              <th>购买方抬头</th>
              <th class="num">不含税</th>
              <th class="num">税额</th>
              <th class="num">价税合计</th>
              <th>状态与预警</th>
              <th>所属费用包</th>
            </tr>
          </thead>
          <tbody id="invoiceTableBody"></tbody>
        </table>
      </div>
    </div>

    <div class="card">
      <div class="card-header">
        <h2 class="card-title">费用包草稿与报销出账</h2>
        <span class="meta">点击「确认已报销」后将自动推送 ERP 当月费用分录草稿，仍须人工在账本 Tab 确认过账</span>
      </div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>费用包</th>
              <th>归集客户</th>
              <th>票数</th>
              <th class="num">不含税</th>
              <th class="num">价税合计</th>
              <th>状态</th>
              <th>关联 ERP 凭证</th>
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
    <div class="notice notice-neutral" id="fourNumNotice">合同金额 ≠ 剩余应收 ≠ 已开票票面 ≠ 资金到账，四个数字独立派生、互不强制相等。</div>

    <div class="card">
      <div class="card-header">
        <h2 class="card-title">待人工确认凭证草稿</h2>
        <span class="meta">MCP / AI 仅能写入草稿，绝无权过账、作废、核销或关账</span>
      </div>
      <div id="draftsContainer" style="display:flex;flex-direction:column;gap:12px"></div>
    </div>

    <div class="card">
      <div class="card-header">
        <h2 class="card-title">已过账凭证（触发器硬锁 · 不可改删）</h2>
        <div class="toolbar-right">
          <button class="btn btn-sm" id="btnClosePeriod">关账会计期</button>
          <a class="btn btn-sm" href="/api/export/csv?kind=summary" download="four_numbers_summary.csv">导出四数 CSV</a>
          <a class="btn btn-sm" href="/api/export/markdown" download="opc_full_summary.md">导出 Markdown 汇总</a>
        </div>
      </div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>凭证 ID</th>
              <th>会计期</th>
              <th>日期</th>
              <th>摘要</th>
              <th>科目与金额</th>
              <th>过账人</th>
              <th>状态</th>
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
          <div class="meta">按月归集业务单据 + 数电票原始 XML + 已过账凭证 + 人工确认审计日志 + SHA-256 防篡改清单（建议冷备 30 年）</div>
        </div>
        <div class="toolbar-right">
          <input type="month" id="archiveMonth" value="2026-02">
          <button class="btn btn-primary btn-sm" id="btnGenerateArchive">一键生成月度档案袋</button>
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
  };

  function esc(v) {
    return String(v ?? '').replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  }
  function fmtMoney(v) {
    const n = Number(v ?? 0);
    if (!Number.isFinite(n)) return esc(v);
    return '¥' + n.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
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
    manual_review_required: ['待人工复核', 'badge badge-warn'],
  };

  function setBadge(id, count) {
    const el = document.getElementById(id);
    if (count > 0) { el.textContent = String(count); el.style.display = 'inline-flex'; }
    else { el.style.display = 'none'; }
  }

  function renderAll(data) {
    state.bootstrap = data;
    const prof = data.profile;
    document.getElementById('companySub').textContent = prof
      ? prof.legal_name + ' · ' + (prof.taxpayer_type === 'small_scale' ? '小规模纳税人' : '一般纳税人') + ' · 账套 ' + data.bookId
      : '账套 ' + data.bookId;

    const totalConflicts = data.customers.reduce((s, c) => s + c.openConflictCount, 0);
    const contractRisks = data.contracts.reduce((s, c) => s + c.highRiskCount, 0);
    const expPending = data.invoices.filter((i) => i.status === 'exception' || i.titleMismatch).length + data.expenseBatches.filter((b) => b.status === 'draft').length;
    const erpDrafts = data.coverage.draftEntriesPendingApproval.length;

    setBadge('badgeCrm', totalConflicts);
    setBadge('badgeContracts', contractRisks);
    setBadge('badgeExpense', expPending);
    setBadge('badgeErp', erpDrafts);

    const pendingTotal = totalConflicts + erpDrafts;
    const dot = document.getElementById('liveDot');
    const txt = document.getElementById('liveText');
    dot.classList.toggle('pending', pendingTotal > 0);
    txt.textContent = pendingTotal > 0 ? '待人工确认 ' + pendingTotal + ' 项 · SSE 实时在线' : '本地直连 127.0.0.1 · SSE 实时在线';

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
      ['客户与往来主体', data.customers.length + ' 户', '名称/别名/税号自动查重', ''],
      ['累计合同总额', fmtMoney(sumCtr), '非终止合同签约总额', ''],
      ['累计客户净利（不含税）', fmtMoney(sumNet), '已确认收入 - 已报销费用', sumNet >= 0 ? 'positive' : 'negative'],
      ['AI 冲突待人工确权', sumConflict + ' 项', '人工锁定字段不会被 AI 静默覆盖', sumConflict > 0 ? 'negative' : ''],
    ].map(([l, v, n, cls]) => '<div class="kpi"><div class="kpi-label">' + esc(l) + '</div><div class="kpi-val ' + cls + '">' + esc(v) + '</div><div class="kpi-note">' + esc(n) + '</div></div>').join('');

    const tbody = document.getElementById('crmTableBody');
    if (!list.length) {
      tbody.innerHTML = '<tr><td colspan="9" class="empty">暂无匹配客户，点击右上角「新建客户」开始</td></tr>';
      return;
    }
    tbody.innerHTML = list.map((c) => {
      const net = Number(c.profit.netProfitExTaxYuan);
      const badge = c.openConflictCount > 0
        ? '<span class="badge badge-bad">冲突 ' + c.openConflictCount + '</span>'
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
      if (s === 'human') return ' <span class="badge badge-ok">人工确权</span>';
      if (s === 'doc') return ' <span class="badge">单据</span>';
      return ' <span class="badge badge-warn">AI</span>';
    };
    const tlHtml = d.timeline.map((t) => {
      const isConflict = t.relation === 'conflict' && !t.resolved;
      return '<div class="finding">'
        + '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px">'
        + '<span class="badge ' + (isConflict ? 'badge-bad' : '') + '">' + esc(t.source) + ' · ' + esc(t.relation) + '</span>'
        + '<span class="meta">' + esc(t.createdAt.slice(0, 16).replace('T', ' ')) + '</span>'
        + '</div>'
        + '<div style="font-size:13px">' + esc(t.summary) + '</div>'
        + (isConflict ? '<div style="display:flex;gap:8px;margin-top:4px">'
          + '<button class="btn btn-sm" data-resolve="' + esc(t.id) + '" data-decision="keep_current">保留人工原值</button>'
          + '<button class="btn btn-primary btn-sm" data-resolve="' + esc(t.id) + '" data-decision="accept_proposed">采纳新提议并锁定</button>'
          + '</div>' : '')
        + '</div>';
    }).join('') || '<div class="meta">暂无时间线记录</div>';

    const html = '<div class="sunken">'
      + '<div class="kv-grid">'
      + '<div class="kv-k">法定开票抬头</div><div class="kv-v">' + esc(c.invoiceTitle || c.name) + lockTag('invoice_title') + '</div>'
      + '<div class="kv-k">税号</div><div class="kv-v mono">' + esc(c.taxId || '未填写') + lockTag('tax_id') + '</div>'
      + '<div class="kv-k">联系人</div><div class="kv-v">' + esc(c.contactName || '未填写') + ' ' + esc(c.contactPhone || '') + lockTag('contact_name') + '</div>'
      + '<div class="kv-k">真实净利</div><div class="kv-v tnum" style="font-weight:600">' + fmtMoney(c.profit.netProfitExTaxYuan) + '（收入 ' + fmtMoney(c.profit.recognizedRevenueExTaxYuan) + ' − 费用 ' + fmtMoney(c.profit.reimbursedExpenseExTaxYuan) + '）</div>'
      + '</div></div>'
      + '<div class="field-row"><label>人工确权修改字段（写入即锁定 source=human）</label>'
      + '<div style="display:flex;gap:8px;flex-wrap:wrap">'
      + '<select id="editFieldName"><option value="invoice_title">开票抬头</option><option value="tax_id">税号</option><option value="contact_name">联系人</option><option value="contact_phone">电话</option><option value="stage">合作阶段</option><option value="notes">备注</option></select>'
      + '<input type="text" id="editFieldVal" placeholder="新值" style="flex:1">'
      + '<button class="btn btn-primary btn-sm" id="btnSaveField">确权保存</button>'
      + '</div></div>'
      + '<div><h4 style="margin:0 0 8px;font-size:13px">沟通与字段变更时间线</h4><div style="display:flex;flex-direction:column;gap:8px">' + tlHtml + '</div></div>';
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
        showToast('已以人工确权保存');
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
        showToast('已处理字段冲突');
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
        + '<td class="tnum">' + c.fulfilledCount + '/' + c.milestoneCount + '</td>'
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
      + '<span class="badge ' + (m.status === 'fulfilled' ? 'badge-ok' : '') + '">' + (m.status === 'fulfilled' ? '已履约 ' + esc(m.fulfilledAt || '') : '待履约') + '</span>'
      + (m.status === 'pending' ? '<button class="btn btn-sm" data-fulfill="' + esc(m.id) + '">确认履约</button>' : '')
      + '</div></div>'
    ).join('') || '<div class="meta">暂无里程碑</div>';

    const sevBadge = (s) => s === 'high' ? '<span class="badge badge-bad">高风险</span>'
      : s === 'medium' ? '<span class="badge badge-warn">中风险</span>'
      : '<span class="badge">待确认</span>';

    const fndHtml = d.findings.map((f) =>
      '<div class="finding">'
      + '<div style="display:flex;gap:6px;align-items:center">'
      + '<span class="badge">' + (f.agentDomain === 'legal' ? '法务 CLO' : '知产 IP') + '</span>'
      + sevBadge(f.severity)
      + '<span class="meta">' + esc(f.category) + '</span>'
      + '</div>'
      + '<div style="font-size:12.5px">原文摘录：<span style="background:rgba(180,48,78,0.10);padding:1px 4px;border-radius:3px">' + esc(f.excerpt) + '</span></div>'
      + '<div style="font-size:13px">' + esc(f.note) + '</div>'
      + (f.suggestionFirm ? '<div class="meta">建议改法（仅供参考，不自动改原文）：' + esc(f.suggestionFirm) + '</div>' : '')
      + '</div>'
    ).join('') || '<div class="meta">尚未产生审查发现，可点击下方按钮运行法务/知产自查</div>';

    const html = '<div class="sunken"><div class="kv-grid">'
      + '<div class="kv-k">客户</div><div class="kv-v">' + esc(c.partyName) + '</div>'
      + '<div class="kv-k">合同额</div><div class="kv-v tnum">' + fmtMoney(d.fourNumbers.contractAmountYuan) + '</div>'
      + '<div class="kv-k">已开票</div><div class="kv-v tnum">' + fmtMoney(d.fourNumbers.invoicedTotalYuan) + '</div>'
      + '<div class="kv-k">已收款</div><div class="kv-v tnum">' + fmtMoney(d.fourNumbers.collectedCashYuan) + '</div>'
      + '<div class="kv-k">剩余应收</div><div class="kv-v tnum">' + fmtMoney(d.fourNumbers.outstandingReceivableYuan) + '</div>'
      + '</div></div>'
      + '<div style="display:flex;gap:8px;flex-wrap:wrap">'
      + '<button class="btn btn-sm" id="btnRunLegal">运行法务自查（CLO）</button>'
      + '<button class="btn btn-sm" id="btnRunIp">运行知产自查（IP）</button>'
      + '</div>'
      + '<div><h4 style="margin:0 0 8px;font-size:13px">多期里程碑计划</h4><div style="display:flex;flex-direction:column;gap:8px">' + msHtml + '</div></div>'
      + '<div><h4 style="margin:0 0 8px;font-size:13px">法务与知产审查发现（无绿灯）</h4><div style="display:flex;flex-direction:column;gap:8px">' + fndHtml + '</div></div>'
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
        showToast('已完成法务自查');
        await refresh();
        await openContractDrawer(c.id);
      } catch (e) { showToast(e.message); }
    });
    document.getElementById('btnRunIp').addEventListener('click', async () => {
      try {
        await api('/api/contracts/' + encodeURIComponent(c.id) + '/ip-review', { method: 'POST', body: '{}' });
        showToast('已完成知产自查');
        await refresh();
        await openContractDrawer(c.id);
      } catch (e) { showToast(e.message); }
    });
    document.querySelectorAll('[data-fulfill]').forEach((b) => b.addEventListener('click', async () => {
      const today = new Date().toISOString().slice(0, 10);
      try {
        await api('/api/milestones/' + encodeURIComponent(b.dataset.fulfill) + '/fulfill', {
          method: 'POST',
          body: JSON.stringify({ fulfilledAt: today, taxObligationDate: today, evidenceRef: 'WEB-CONFIRM-' + today }),
        });
        showToast('已确认里程碑履约');
        await refresh();
        await openContractDrawer(c.id);
      } catch (e) { showToast(e.message); }
    }));
  }

  function renderExpense(data) {
    const sel = document.getElementById('batchPartySelect');
    const prev = sel.value;
    sel.innerHTML = '<option value="">关联客户（可选）</option>' + data.customers.map((c) => '<option value="' + esc(c.id) + '">' + esc(c.name) + '</option>').join('');
    sel.value = prev;

    const dirLabel = { einvoice_in: '进项费用', einvoice_out: '销项开票', einvoice_red: '红字票', expense_receipt: '费用票' };
    const invBody = document.getElementById('invoiceTableBody');
    if (!data.invoices.length) {
      invBody.innerHTML = '<tr><td colspan="11" class="empty">发票池为空，请拖拽上传数电票 XML 或扫描本地邮件夹</td></tr>';
    } else {
      invBody.innerHTML = data.invoices.map((i) => {
        const selectable = (i.docType === 'einvoice_in' || i.docType === 'expense_receipt') && i.status !== 'exception' && !i.batchId;
        const checked = state.selectedInvoices.has(i.id);
        const badges = [];
        if (i.status === 'exception') badges.push('<span class="badge badge-bad">异常队列</span>');
        else if (i.status === 'matched') badges.push('<span class="badge badge-ok">已匹配报销</span>');
        else badges.push('<span class="badge">未核销 · ' + esc(i.verificationStatus) + '</span>');
        if (i.titleMismatch) badges.push('<span class="badge badge-bad" title="' + esc(i.titleMismatchReason || '') + '">抬头不符预警</span>');
        if (i.isPaperInvoice) badges.push('<span class="badge badge-warn">纸质票·须留原件</span>');
        return '<tr>'
          + '<td>' + (selectable ? '<input type="checkbox" class="inv-cb" data-id="' + esc(i.id) + '"' + (checked ? ' checked' : '') + '>' : '') + '</td>'
          + '<td class="mono">' + esc(i.invoiceNo || i.id) + '</td>'
          + '<td><span class="badge">' + esc(dirLabel[i.docType] || i.docType) + '</span></td>'
          + '<td class="tnum">' + esc(i.issueDate || '—') + '</td>'
          + '<td>' + esc(i.sellerName || '—') + '</td>'
          + '<td>' + esc(i.buyerName || '—') + (i.titleMismatch ? '<div class="meta" style="color:var(--bad)">' + esc(i.titleMismatchReason || '与本主体抬头不符') + '</div>' : '') + '</td>'
          + '<td class="num">' + fmtMoney(i.totalExTaxYuan) + '</td>'
          + '<td class="num">' + fmtMoney(i.totalTaxYuan) + '</td>'
          + '<td class="num"><strong>' + fmtMoney(i.totalIncTaxYuan) + '</strong></td>'
          + '<td><div style="display:flex;gap:4px;flex-wrap:wrap">' + badges.join('') + '</div></td>'
          + '<td class="mono" style="white-space:nowrap">' + esc(i.batchId || '—') + '</td>'
          + '</tr>';
      }).join('');
      invBody.querySelectorAll('.inv-cb').forEach((cb) => cb.addEventListener('change', () => {
        if (cb.checked) state.selectedInvoices.add(cb.dataset.id);
        else state.selectedInvoices.delete(cb.dataset.id);
        updateBatchBar();
      }));
    }
    updateBatchBar();

    const batchBody = document.getElementById('batchTableBody');
    if (!data.expenseBatches.length) {
      batchBody.innerHTML = '<tr><td colspan="8" class="empty">暂无费用包</td></tr>';
    } else {
      batchBody.innerHTML = data.expenseBatches.map((b) => {
        const stBadge = b.status === 'reimbursed' ? '<span class="badge badge-ok">已报销</span>'
          : b.status === 'voided' ? '<span class="badge">已作废</span>'
          : '<span class="badge badge-warn">草稿待确认</span>';
        const ops = b.status === 'draft'
          ? '<button class="btn btn-primary btn-sm" data-reimburse="' + esc(b.id) + '">确认已报销</button> <button class="btn btn-danger btn-sm" data-void-batch="' + esc(b.id) + '">作废</button>'
          : '<span class="meta">' + esc(b.reimbursedBy || '') + '</span>';
        return '<tr>'
          + '<td><strong>' + esc(b.title) + '</strong><div class="meta mono">' + esc(b.id) + '</div></td>'
          + '<td>' + esc(b.partyName || '未关联') + '</td>'
          + '<td class="tnum">' + b.itemCount + ' 张</td>'
          + '<td class="num">' + fmtMoney(b.totalExTaxYuan) + '</td>'
          + '<td class="num"><strong>' + fmtMoney(b.totalIncTaxYuan) + '</strong></td>'
          + '<td>' + stBadge + '</td>'
          + '<td class="mono">' + esc(b.erpEntryId || '—') + (b.erpEntryStatus ? ' (' + esc(b.erpEntryStatus) + ')' : '') + '</td>'
          + '<td>' + ops + '</td>'
          + '</tr>';
      }).join('');
      batchBody.querySelectorAll('[data-reimburse]').forEach((btn) => btn.addEventListener('click', () => {
        const b = data.expenseBatches.find((x) => x.id === btn.dataset.reimburse);
        if (!b) return;
        const today = new Date().toISOString().slice(0, 10);
        const defaultPeriod = data.openPeriods[0]?.period || '2026-Q1';
        openModal(
          '人工确认：标记费用包已报销',
          '<div class="sunken"><div class="kv-grid">'
            + '<div class="kv-k">费用包</div><div class="kv-v">' + esc(b.title) + ' (' + esc(b.id) + ')</div>'
            + '<div class="kv-k">关联客户</div><div class="kv-v">' + esc(b.partyName || '未关联') + '</div>'
            + '<div class="kv-k">报销总额</div><div class="kv-v tnum"><strong>' + fmtMoney(b.totalIncTaxYuan) + '</strong></div>'
            + '<div class="kv-k">将生成草稿</div><div class="kv-v">借 6602 管理费用 / 贷 1002 银行存款（仍需到 ERP 页确认过账）</div>'
            + '</div></div>'
            + '<div class="inline-form">'
            + '<div class="field-row"><label>入账会计期</label><input id="reimPeriod" type="text" value="' + esc(defaultPeriod) + '"></div>'
            + '<div class="field-row"><label>凭证日期</label><input id="reimDate" type="date" value="' + esc(today) + '"></div>'
            + '</div>'
            + '<div class="field-row"><label>确认人</label><input id="reimActor" type="text" value="local_owner"></div>'
            + '<label class="checkbox-inline"><input type="checkbox" id="reimAck">我已核对发票抬头、真伪与费用真实性</label>',
          '<button class="btn" data-cancel onclick="window.__closeModal()">取消</button>'
            + '<button class="btn btn-primary" id="confirmReimburseBtn">确认已报销并推入 ERP 草稿</button>'
        );
        document.getElementById('confirmReimburseBtn').addEventListener('click', async () => {
          if (!document.getElementById('reimAck').checked) { showToast('请先勾选确认核对'); return; }
          try {
            await api('/api/human/expense-batches/' + encodeURIComponent(b.id) + '/reimburse', {
              method: 'POST',
              body: JSON.stringify({
                period: document.getElementById('reimPeriod').value.trim(),
                entryDate: document.getElementById('reimDate').value,
                actorId: document.getElementById('reimActor').value.trim() || 'local_owner',
              }),
            });
            closeModal();
            showToast('已标记已报销，并生成 ERP 分录草稿');
            await refresh();
          } catch (e) { showToast(e.message); }
        });
      }));
      batchBody.querySelectorAll('[data-void-batch]').forEach((btn) => btn.addEventListener('click', async () => {
        try {
          await api('/api/human/expense-batches/' + encodeURIComponent(btn.dataset.voidBatch) + '/void', {
            method: 'POST', body: JSON.stringify({ actorId: 'local_owner' }),
          });
          showToast('已作废费用包草稿并释放发票');
          await refresh();
        } catch (e) { showToast(e.message); }
      }));
    }
  }

  function updateBatchBar() {
    document.getElementById('selectedInvCount').textContent = String(state.selectedInvoices.size);
    document.getElementById('btnCreateBatch').disabled = state.selectedInvoices.size === 0;
  }

  function renderErp(data) {
    const s = data.summary;
    document.getElementById('erpKpis').innerHTML = [
      ['CRM 合同金额', fmtMoney(s.contractAmountYuan), '非终止合同签约总额'],
      ['剩余应收账款', fmtMoney(s.outstandingReceivableYuan), '已过账应收借方扣净核销'],
      ['已开票票面合计', fmtMoney(s.invoicedTotalYuan), '非异常销项数电票扣红票'],
      ['已收款资金到账', fmtMoney(s.collectedCashYuan), '已过账回款凭证（未分配 ' + fmtMoney(s.unallocatedReceiptYuan) + '）'],
    ].map(([l, v, n]) => '<div class="kpi"><div class="kpi-label">' + esc(l) + '</div><div class="kpi-val">' + esc(v) + '</div><div class="kpi-note">' + esc(n) + '</div></div>').join('');

    const draftsBox = document.getElementById('draftsContainer');
    const drafts = data.coverage.draftEntriesPendingApproval;
    if (!drafts.length) {
      draftsBox.innerHTML = '<div class="empty">当前没有待人工确认的凭证草稿</div>';
    } else {
      draftsBox.innerHTML = drafts.map((d) => {
        const lineRows = d.lines.map((l) =>
          '<tr><td class="mono">' + esc(l.accountCode) + '</td><td>' + esc(l.accountName) + '</td><td>' + esc(l.direction) + '</td><td class="num">' + fmtMoney(l.amountYuan) + '</td><td class="meta">' + esc(l.memo || '') + '</td></tr>'
        ).join('');
        return '<div class="sunken" style="display:flex;flex-direction:column;gap:10px">'
          + '<div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap">'
          + '<div><strong>' + esc(d.description) + '</strong><div class="meta mono">' + esc(d.entryId) + ' · 会计期 ' + esc(d.period) + ' · 版本 v' + esc(d.draftVersion) + ' · 来源 ' + esc(d.sourceTriple) + '</div></div>'
          + '<div style="display:flex;gap:8px">'
          + '<button class="btn btn-danger btn-sm" data-void-entry="' + esc(d.entryId) + '" data-ver="' + esc(d.draftVersion) + '">作废草稿</button>'
          + '<button class="btn btn-primary btn-sm" data-post-entry="' + esc(d.entryId) + '" data-ver="' + esc(d.draftVersion) + '">人工确认过账</button>'
          + '</div></div>'
          + '<div class="table-wrap"><table><thead><tr><th>科目</th><th>名称</th><th>方向</th><th class="num">金额</th><th>备注</th></tr></thead><tbody>' + lineRows + '</tbody></table></div>'
          + '</div>';
      }).join('');

      draftsBox.querySelectorAll('[data-post-entry]').forEach((btn) => btn.addEventListener('click', () => {
        const d = drafts.find((x) => x.entryId === btn.dataset.postEntry);
        if (!d) return;
        openModal(
          '人工确认：正式过账凭证',
          '<div class="notice">过账后受 SQLite 触发器硬锁保护，不可修改或删除；如需更正仅能在开放期全额会计冲正。</div>'
            + '<div class="sunken"><div class="kv-grid">'
            + '<div class="kv-k">凭证 ID</div><div class="kv-v mono">' + esc(d.entryId) + ' (v' + esc(d.draftVersion) + ')</div>'
            + '<div class="kv-k">摘要</div><div class="kv-v">' + esc(d.description) + '</div>'
            + '<div class="kv-k">会计期</div><div class="kv-v">' + esc(d.period) + '</div>'
            + '</div>'
            + '<div style="margin-top:8px;font-size:12.5px">'
            + d.lines.map((l) => esc(l.direction) + ' ' + esc(l.accountCode) + ' ' + esc(l.accountName) + ' ' + fmtMoney(l.amountYuan)).join('<br>')
            + '</div></div>'
            + '<div class="field-row"><label>确认人</label><input id="postActor" type="text" value="local_owner"></div>'
            + '<label class="checkbox-inline"><input type="checkbox" id="postAck">我已核对借贷科目、金额、税期与原始单据，确认正式过账</label>',
          '<button class="btn" data-cancel onclick="window.__closeModal()">取消</button>'
            + '<button class="btn btn-primary" id="confirmPostBtn">正式过账</button>'
        );
        document.getElementById('confirmPostBtn').addEventListener('click', async () => {
          if (!document.getElementById('postAck').checked) { showToast('请先勾选确认核对'); return; }
          try {
            await api('/api/human/entries/' + encodeURIComponent(d.entryId) + '/post', {
              method: 'POST',
              body: JSON.stringify({
                expectedVersion: d.draftVersion,
                actorId: document.getElementById('postActor').value.trim() || 'local_owner',
              }),
            });
            closeModal();
            showToast('凭证已正式过账');
            await refresh();
          } catch (e) { showToast(e.message); }
        });
      }));

      draftsBox.querySelectorAll('[data-void-entry]').forEach((btn) => btn.addEventListener('click', () => {
        const eid = btn.dataset.voidEntry;
        const ver = btn.dataset.ver;
        openModal(
          '人工确认：作废未过账草稿',
          '<div class="field-row"><label>作废原因（将记入不可改审计日志）</label><input id="voidReason" type="text" placeholder="例如：金额录错，需重提草稿"></div>',
          '<button class="btn" data-cancel onclick="window.__closeModal()">取消</button>'
            + '<button class="btn btn-danger" id="confirmVoidBtn">确认作废</button>'
        );
        document.getElementById('confirmVoidBtn').addEventListener('click', async () => {
          const reason = document.getElementById('voidReason').value.trim();
          if (!reason) { showToast('请填写作废原因'); return; }
          try {
            await api('/api/human/entries/' + encodeURIComponent(eid) + '/void', {
              method: 'POST',
              body: JSON.stringify({ expectedVersion: ver, reason, actorId: 'local_owner' }),
            });
            closeModal();
            showToast('已作废草稿并释放来源键');
            await refresh();
          } catch (e) { showToast(e.message); }
        });
      }));
    }

    const pBody = document.getElementById('postedTableBody');
    if (!data.postedEntries.length) {
      pBody.innerHTML = '<tr><td colspan="7" class="empty">暂无已过账凭证</td></tr>';
    } else {
      pBody.innerHTML = data.postedEntries.map((e) =>
        '<tr>'
        + '<td class="mono">' + esc(e.entryId) + '</td>'
        + '<td class="tnum">' + esc(e.period) + '</td>'
        + '<td class="tnum">' + esc(e.entryDate) + '</td>'
        + '<td>' + esc(e.description) + '</td>'
        + '<td style="font-size:12px">' + e.lines.map((l) => esc(l.direction) + ' ' + esc(l.accountCode) + ' ' + fmtMoney(l.amountYuan)).join(' / ') + '</td>'
        + '<td>' + esc(e.postedBy || '') + '</td>'
        + '<td><span class="badge badge-ok">已锁账</span></td>'
        + '</tr>'
      ).join('');
    }

    const latest = data.archives[0];
    const latestBox = document.getElementById('latestArchiveBox');
    if (latest) {
      const r = latest.report;
      const cell = (label, ok, detail) => '<div class="prop-card">'
        + '<div style="display:flex;justify-content:space-between;align-items:center"><strong>' + label + '</strong><span class="badge ' + (ok ? 'badge-ok' : 'badge-warn') + '">' + (ok ? '通过' : '待补齐') + '</span></div>'
        + '<div class="meta">' + esc(detail) + '</div></div>';
      latestBox.innerHTML = '<div style="display:flex;flex-direction:column;gap:8px">'
        + '<div class="meta">最新档案袋：<span class="mono">' + esc(latest.id) + '</span>（' + esc(latest.archiveMonth) + ' · 清单哈希 <span class="mono">' + esc(latest.manifestSha256.slice(0, 16)) + '…</span>）</div>'
        + '<div class="four-grid">'
        + cell('真实性 Authenticity', r.authenticity.ok, r.authenticity.detail)
        + cell('完整性 Integrity', r.integrity.ok, r.integrity.detail)
        + cell('可用性 Usability', r.usability.ok, r.usability.detail)
        + cell('安全性 Security', r.security.ok, r.security.detail)
        + '</div></div>';
    } else {
      latestBox.innerHTML = '';
    }

    const arcBody = document.getElementById('archivesTableBody');
    if (!data.archives.length) {
      arcBody.innerHTML = '<tr><td colspan="8" class="empty">尚未生成月度电子会计档案袋</td></tr>';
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
        + '<td class="meta">' + esc(a.createdAt.slice(0, 16).replace('T', ' ')) + '</td>'
        + '</tr>'
      ).join('');
    }
  }

  // Global modal close hook for inline buttons
  window.__closeModal = closeModal;

  // Bind UI controls
  document.getElementById('crmSearch').addEventListener('input', () => {
    if (state.bootstrap) renderCrm(state.bootstrap);
  });

  document.getElementById('btnNewCustomer').addEventListener('click', () => {
    openModal(
      '新建 CRM 客户（自动查重）',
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
        showToast('已创建客户档案');
        await refresh();
      } catch (e) { showToast(e.message); }
    });
  });

  document.getElementById('btnNewContract').addEventListener('click', () => {
    const customers = state.bootstrap?.customers || [];
    if (!customers.length) { showToast('请先在 CRM 新建客户'); return; }
    openModal(
      '新建合同台账',
      '<div class="field-row"><label>关联客户 *</label><select id="nctrParty">' + customers.map((c) => '<option value="' + esc(c.id) + '">' + esc(c.name) + '</option>').join('') + '</select></div>'
        + '<div class="field-row"><label>合同标题 *</label><input id="nctrTitle" type="text" placeholder="如：软件咨询服务合同"></div>'
        + '<div class="inline-form">'
        + '<div class="field-row"><label>合同金额（元）*</label><input id="nctrAmt" type="text" placeholder="50000.00"></div>'
        + '<div class="field-row"><label>状态</label><select id="nctrStatus"><option value="draft">草稿</option><option value="signed">已签约</option></select></div>'
        + '</div>'
        + '<div class="field-row"><label>合同原文（供法务/知产自查）</label><textarea id="nctrRaw" placeholder="粘贴合同文本，绝不外发"></textarea></div>',
      '<button class="btn" data-cancel onclick="window.__closeModal()">取消</button>'
        + '<button class="btn btn-primary" id="saveNewCtrBtn">保存合同</button>',
      false
    );
    document.getElementById('saveNewCtrBtn').addEventListener('click', async () => {
      try {
        await api('/api/contracts', {
          method: 'POST',
          body: JSON.stringify({
            partyId: document.getElementById('nctrParty').value,
            title: document.getElementById('nctrTitle').value,
            contractAmountYuan: document.getElementById('nctrAmt').value,
            status: document.getElementById('nctrStatus').value,
            rawText: document.getElementById('nctrRaw').value,
          }),
        });
        closeModal();
        showToast('已新建合同');
        await refresh();
      } catch (e) { showToast(e.message); }
    });
  });

  // XML Drag & Drop Upload
  const dz = document.getElementById('xmlDropzone');
  const fi = document.getElementById('xmlFileInput');
  document.getElementById('btnPickXml').addEventListener('click', () => fi.click());
  fi.addEventListener('change', () => uploadFiles(fi.files));
  dz.addEventListener('dragover', (e) => { e.preventDefault(); dz.classList.add('dragover'); });
  dz.addEventListener('dragleave', () => dz.classList.remove('dragover'));
  dz.addEventListener('drop', (e) => { e.preventDefault(); dz.classList.remove('dragover'); uploadFiles(e.dataTransfer.files); });

  async function uploadFiles(files) {
    if (!files || !files.length) return;
    let ok = 0, warn = 0;
    for (const file of files) {
      const text = await file.text();
      try {
        const res = await api('/api/invoices/upload-xml', {
          method: 'POST',
          body: JSON.stringify({ filename: file.name, xmlText: text }),
        });
        if (res.status === 'exception' || res.titleMismatch) warn++;
        else ok++;
      } catch (e) {
        warn++;
        showToast(file.name + ': ' + e.message);
      }
    }
    showToast('已处理 ' + (ok + warn) + ' 份 XML（正常 ' + ok + '，异常/抬头预警 ' + warn + '）');
    fi.value = '';
    await refresh();
  }

  document.getElementById('btnScanMail').addEventListener('click', async () => {
    try {
      const res = await api('/api/invoices/scan-mail', { method: 'POST', body: '{}' });
      showToast('本地邮件夹扫描完成：提取 ' + res.extractedXmls + ' 份，入池 ' + res.ingested + '，合并 ' + res.mergedDuplicates + '，异常 ' + res.exceptions);
      await refresh();
    } catch (e) { showToast(e.message); }
  });

  document.getElementById('btnAddPaper').addEventListener('click', () => {
    openModal(
      '登记纸质发票（单套制特别标注）',
      '<div class="notice">纸质发票将单独标记，归档报告会提醒必须物理保存纸质原件。</div>'
        + '<div class="inline-form">'
        + '<div class="field-row"><label>发票号码 *</label><input id="ppNo" type="text"></div>'
        + '<div class="field-row"><label>开票日期 *</label><input id="ppDate" type="date" value="' + new Date().toISOString().slice(0, 10) + '"></div>'
        + '</div>'
        + '<div class="inline-form">'
        + '<div class="field-row"><label>销方名称 *</label><input id="ppSeller" type="text"></div>'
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
        showToast(res.titleMismatch ? '已登记（预警：抬头不符！）' : '已登记纸质发票');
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
      showToast('已生成费用包草稿');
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
      showToast('已生成 ' + month + ' 电子会计档案袋与四性自检报告（' + res.archiveId + '）');
      await refresh();
    } catch (e) { showToast(e.message); }
  });

  document.getElementById('btnClosePeriod').addEventListener('click', () => {
    const periods = state.bootstrap?.openPeriods || [];
    if (!periods.length) { showToast('当前无开放会计期'); return; }
    openModal(
      '人工确认：关账会计期',
      '<div class="notice">关账后受数据库触发器硬锁，无法重开或修改历史凭证；须先清空本期全部草稿。</div>'
        + '<div class="field-row"><label>选择会计期</label><select id="cpPeriod">' + periods.map((p) => '<option value="' + esc(p.period) + '">' + esc(p.period) + '</option>').join('') + '</select></div>'
        + '<label class="checkbox-inline"><input type="checkbox" id="cpAck">确认本期所有草稿已处理完毕，执行不可逆关账</label>',
      '<button class="btn" data-cancel onclick="window.__closeModal()">取消</button>'
        + '<button class="btn btn-danger" id="confirmClosePeriodBtn">执行关账</button>'
    );
    document.getElementById('confirmClosePeriodBtn').addEventListener('click', async () => {
      if (!document.getElementById('cpAck').checked) { showToast('请先勾选确认'); return; }
      try {
        await api('/api/human/periods/close', {
          method: 'POST',
          body: JSON.stringify({ period: document.getElementById('cpPeriod').value, actorId: 'local_owner' }),
        });
        closeModal();
        showToast('会计期已关账锁定');
        await refresh();
      } catch (e) { showToast(e.message); }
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

  // SSE real-time sync (detects external MCP writes within ~400ms)
  function connectSse() {
    const es = new EventSource('/api/events');
    es.addEventListener('update', () => { refresh(); });
    es.onerror = () => {
      document.getElementById('liveText').textContent = 'SSE 重连中…';
    };
  }

  refresh();
  connectSse();
})();
</script>
</body>
</html>`;
}
