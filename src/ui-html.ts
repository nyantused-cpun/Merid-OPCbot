/**
 * Warm-paper "安静的数据纸" minimal single-page UI for Merid-OPCbot local live tables.
 *
 * Design discipline (quiet data paper):
 *   - Single-layer compact topbar (54px): brand + 4 frameless pure-text tabs + 3 quiet right actions
 *     (`待确认 (N)` warm-red pill opening focused Todo drawer, `AI 轨迹`, `设置`).
 *   - Horizontal hairline metric strips instead of heavy nested KPI boxes or explanatory banners.
 *   - 4 main tables constrained to 4-5 single-line breathing rows (54px height, ellipsis, zero wrapping,
 *     zero internal engineering codes on main surfaces). Full details open in crisp right-side drawers.
 *   - High/low frequency separated: closing, monthly archive, four-property checks, and accountant
 *     exports live exclusively inside the `归档与导出` drawer.
 *   - At most ONE solid-ink primary button visible per view; state tones limited to gray / soft green / soft red.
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
<title>Merid-OPCbot</title>
<style>
:root{
  color-scheme:light;
  --paper:#FAF9F6;
  --surface:#FFFFFF;
  --tint:#F3F1EC;
  --ink:#1F1E1C;
  --text-2:#57534E;
  --text-3:#8A857E;
  --inv:#FAF9F6;
  --line:rgba(31,30,28,0.085);
  --line-strong:rgba(31,30,28,0.16);
  --hover:rgba(31,30,28,0.032);
  --ok:#2B6A45;
  --ok-bg:rgba(43,106,69,0.085);
  --bad:#A8384B;
  --bad-bg:rgba(168,56,75,0.085);
  --amber:#C97A2B;
  --focus:rgba(31,30,28,0.14);
  --scrim:rgba(20,19,17,0.24);
  --shadow-drawer:-8px 0 32px rgba(20,19,17,0.09);
  --shadow-modal:0 16px 48px rgba(20,19,17,0.14),0 0 0 1px var(--line);
  --font-sans:"Segoe UI Variable Text",-apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei UI","Microsoft YaHei",sans-serif;
  --font-mono:"JetBrains Mono","SF Mono","Cascadia Mono",Consolas,"PingFang SC",monospace;
  --r-sm:6px;--r-md:10px;--r-pill:999px;
}
*{box-sizing:border-box}
html,body{margin:0;padding:0;min-height:100%}
body{
  background:var(--paper);
  color:var(--ink);
  font-family:var(--font-sans);
  font-size:14px;
  line-height:22px;
  font-weight:400;
  font-synthesis:none;
  -webkit-font-smoothing:antialiased;
  overflow-y:scroll;
}
::selection{background:rgba(31,30,28,0.10)}
:focus-visible{outline:none;box-shadow:0 0 0 2px var(--focus)}
.tnum{font-variant-numeric:tabular-nums}
.mono{font-family:var(--font-mono);font-size:12px}
.num{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
.muted{color:var(--text-3);font-size:12.5px;line-height:19px}

/* Single-layer topbar (54px) */
.topbar{
  position:sticky;top:0;z-index:20;
  height:54px;
  background:rgba(250,249,246,0.96);
  backdrop-filter:blur(8px);
  border-bottom:1px solid var(--line);
}
.topbar-inner{
  max-width:1120px;height:100%;margin:0 auto;padding:0 28px;
  display:flex;align-items:center;justify-content:space-between;gap:20px;
}
.brand{
  display:flex;align-items:baseline;gap:10px;min-width:0;flex:0 1 auto;overflow:hidden;
}
.brand-name{font-size:15px;font-weight:600;letter-spacing:-0.01em;color:var(--ink);white-space:nowrap}
.brand-sub{
  font-size:12px;color:var(--text-3);
  white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:210px;
}
.tabs{
  display:flex;align-items:center;gap:4px;height:100%;flex-shrink:0;
}
.tab{
  position:relative;appearance:none;background:transparent;border:0;
  height:100%;padding:0 14px;cursor:pointer;
  font-family:var(--font-sans);font-size:13.5px;font-weight:400;
  color:var(--text-3);transition:color 120ms;white-space:nowrap;
}
.tab:hover{color:var(--ink)}
.tab.active{color:var(--ink);font-weight:600}
.tab.active::after{
  content:"";position:absolute;left:14px;right:14px;bottom:-1px;height:2px;
  background:var(--ink);border-radius:1px;
}
.top-actions{
  display:flex;align-items:center;gap:6px;flex-shrink:0;
}
.todo-pill{
  appearance:none;border:0;cursor:pointer;
  height:28px;padding:0 11px;border-radius:var(--r-pill);
  font-family:var(--font-sans);font-size:12.5px;font-weight:500;
  display:inline-flex;align-items:center;gap:6px;white-space:nowrap;
  background:transparent;color:var(--text-2);
  transition:background 120ms,color 120ms;
}
.todo-pill:hover{background:var(--hover);color:var(--ink)}
.todo-pill.has-todo{
  background:var(--bad-bg);color:var(--bad);font-weight:600;
}
.todo-pill.has-todo:hover{background:rgba(168,56,75,0.13)}
.dot-sm{width:6px;height:6px;border-radius:99px;display:inline-block;flex-shrink:0}
.dot-red{background:var(--bad)}
.dot-amber{background:var(--amber);margin-left:6px;vertical-align:middle}

/* Main workspace */
.container{
  max-width:1120px;margin:0 auto;padding:8px 28px 72px;
}
.view{display:none}
.view.active{display:block}

/* Minimal horizontal metric strip (no heavy boxes, no subtitles) */
.metric-strip{
  display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:24px;
  padding:26px 0 24px;
  border-bottom:1px solid var(--line);
}
.metric-label{font-size:12px;color:var(--text-3);margin-bottom:6px;letter-spacing:0.01em}
.metric-val{
  font-size:26px;line-height:32px;font-weight:600;letter-spacing:-0.015em;
  color:var(--ink);font-variant-numeric:tabular-nums;
}
.metric-val.pos{color:var(--ok)}
.metric-val.neg{color:var(--bad)}

/* Section toolbar */
.section-bar{
  display:flex;align-items:center;justify-content:space-between;gap:14px;
  padding:24px 0 12px;
}
.section-title{font-size:14px;font-weight:600;color:var(--ink);margin:0;white-space:nowrap}
.bar-left,.bar-right{display:flex;align-items:center;gap:10px}

/* Minimal search input */
.search-quiet{
  appearance:none;border:0;background:transparent;
  font-family:var(--font-sans);font-size:13px;color:var(--ink);
  padding:4px 2px;width:190px;
  border-bottom:1px solid var(--line-strong);
  border-radius:0;
}
.search-quiet::placeholder{color:var(--text-3)}
.search-quiet:focus{outline:none;border-bottom-color:var(--ink);box-shadow:none}

/* Inputs inside modals / drawers / inline batch bar */
input[type="text"],input[type="password"],input[type="date"],input[type="month"],input[type="number"],select,textarea{
  appearance:none;background:var(--surface);color:var(--ink);
  font-family:var(--font-sans);font-size:13px;line-height:20px;
  padding:7px 10px;border-radius:var(--r-sm);
  border:1px solid var(--line-strong);min-height:34px;
}
textarea{min-height:84px;resize:vertical}
input:focus,select:focus,textarea:focus{outline:none;border-color:var(--ink);box-shadow:0 0 0 2px var(--focus)}
input[type="checkbox"]{accent-color:var(--ink);width:15px;height:15px;cursor:pointer;vertical-align:middle}

/* Buttons (strictly 1 solid black primary per screen) */
.btn{
  appearance:none;cursor:pointer;
  font-family:var(--font-sans);font-size:13px;font-weight:500;line-height:18px;
  padding:6px 12px;border-radius:var(--r-sm);min-height:32px;
  display:inline-flex;align-items:center;justify-content:center;gap:5px;
  background:transparent;color:var(--ink);
  border:1px solid var(--line-strong);
  white-space:nowrap;text-decoration:none;
  transition:background 120ms,border-color 120ms,color 120ms;
}
.btn:hover{background:var(--hover);border-color:rgba(31,30,28,0.24)}
.btn:disabled{opacity:0.4;cursor:not-allowed}
.btn-primary{
  background:var(--ink);color:var(--inv);border-color:var(--ink);
}
.btn-primary:hover{background:#34322E;border-color:#34322E}
.btn-text{
  appearance:none;border:0;background:transparent;cursor:pointer;
  font-family:var(--font-sans);font-size:13px;font-weight:400;
  color:var(--text-2);padding:5px 8px;border-radius:var(--r-sm);
  white-space:nowrap;text-decoration:none;display:inline-flex;align-items:center;
  transition:background 120ms,color 120ms;
}
.btn-text:hover{background:var(--hover);color:var(--ink)}
.btn-danger{background:var(--bad-bg);color:var(--bad);border-color:transparent}
.btn-danger:hover{background:rgba(168,56,75,0.14)}
.btn-sm{min-height:28px;padding:4px 10px;font-size:12.5px}

/* Pills (3 state colors only: gray / soft green / soft red) */
.pill{
  display:inline-flex;align-items:center;
  padding:2px 8px;border-radius:var(--r-pill);
  font-size:11.5px;line-height:17px;font-weight:500;
  background:var(--tint);color:var(--text-2);white-space:nowrap;
}
.pill-ok{background:var(--ok-bg);color:var(--ok)}
.pill-bad{background:var(--bad-bg);color:var(--bad)}

/* Breathing single-line tables (zero side borders, zero wrapping) */
.data-table{
  width:100%;border-collapse:collapse;table-layout:fixed;background:transparent;
}
.data-table thead th{
  font-size:12px;font-weight:500;color:var(--text-3);letter-spacing:0.01em;
  text-align:left;padding:10px 14px;border-bottom:1px solid var(--line);
  white-space:nowrap;overflow:hidden;text-overflow:ellipsis;
}
.data-table thead th.num{text-align:right}
.data-table tbody td{
  height:54px;padding:0 14px;font-size:13.5px;color:var(--ink);
  border-bottom:1px solid var(--line);
  white-space:nowrap;overflow:hidden;text-overflow:ellipsis;
  vertical-align:middle;
}
.data-table tbody tr:last-child td{border-bottom:1px solid var(--line)}
.data-table tbody tr.clickable{cursor:pointer;transition:background 100ms}
.data-table tbody tr.clickable:hover{background:var(--hover)}
.data-table tbody tr.row-blocked{background:rgba(168,56,75,0.045)}
.data-table tbody tr.row-blocked:hover{background:rgba(168,56,75,0.08)}
.data-table tbody tr.withdrawn{opacity:0.5}
.copy-row{
  display:flex;align-items:center;justify-content:space-between;gap:10px;
  padding:8px 12px;border-radius:var(--r-sm);background:var(--paper);
  border:1px solid var(--line);
}
.copy-row-meta{display:flex;flex-direction:column;gap:2px;min-width:0}
.copy-row-val{font-family:var(--font-mono);font-size:13px;font-weight:600;color:var(--ink);overflow-wrap:anywhere}
.btn-ok-solid{background:var(--ok);color:#FFF;border-color:var(--ok)}
.btn-ok-solid:hover{background:#225537;border-color:#225537}
.btn-bad-solid{background:var(--bad);color:#FFF;border-color:var(--bad)}
.btn-bad-solid:hover{background:#8E2E3E;border-color:#8E2E3E}
.data-table tbody td:first-child,.data-table thead th:first-child{padding-left:6px}
.data-table tbody td:last-child,.data-table thead th:last-child{padding-right:6px}
.empty{padding:40px 16px;text-align:center;color:var(--text-3);font-size:13px;border-bottom:1px solid var(--line)}

/* Slim single-line upload strip for invoices */
.upload-strip{
  margin-top:22px;height:48px;padding:0 14px;
  background:var(--tint);border-radius:var(--r-md);
  border:1px dashed var(--line-strong);
  display:flex;align-items:center;justify-content:space-between;gap:12px;
  transition:background 120ms,border-color 120ms;
}
.upload-strip.dragover{background:rgba(31,30,28,0.06);border-color:var(--ink)}
.upload-left{display:flex;align-items:center;gap:8px;min-width:0;overflow:hidden;font-size:13px;color:var(--text-2);white-space:nowrap}
.upload-right{display:flex;align-items:center;gap:4px;flex-shrink:0}

/* Contextual batch bar (appears only when >=1 invoice checked) */
.batch-bar{
  display:none;margin-top:12px;padding:10px 14px;
  background:var(--tint);border-radius:var(--r-md);
  align-items:center;gap:10px;flex-wrap:wrap;
}
.batch-bar.open{display:flex}

/* Compact hairline notice */
.note-line{
  padding:10px 12px;border-radius:var(--r-sm);font-size:12.5px;line-height:19px;
  background:var(--tint);color:var(--text-2);
}
.note-bad{background:var(--bad-bg);color:var(--bad)}

/* Right-side focused Drawer */
.scrim{
  position:fixed;inset:0;z-index:40;background:var(--scrim);
  display:none;justify-content:flex-end;
}
.scrim.open{display:flex}
.drawer{
  width:min(520px,96vw);height:100%;
  background:var(--surface);box-shadow:var(--shadow-drawer);
  display:flex;flex-direction:column;
}
.drawer.wide{width:min(620px,96vw)}
.drawer-head{
  height:56px;padding:0 22px;flex-shrink:0;
  display:flex;align-items:center;justify-content:space-between;gap:12px;
  border-bottom:1px solid var(--line);
}
.drawer-title{font-size:15px;font-weight:600;margin:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.drawer-body{
  padding:20px 22px 32px;overflow-y:auto;flex:1;
  display:flex;flex-direction:column;gap:16px;
}

/* Modal */
.modal-scrim{
  position:fixed;inset:0;z-index:60;background:var(--scrim);
  display:none;align-items:center;justify-content:center;padding:16px;
}
.modal-scrim.open{display:flex}
.modal{
  width:min(500px,100%);border-radius:var(--r-md);
  background:var(--surface);box-shadow:var(--shadow-modal);
  overflow:hidden;display:flex;flex-direction:column;max-height:90vh;
}
.modal-head{padding:16px 20px;border-bottom:1px solid var(--line)}
.modal-head h3{margin:0;font-size:15px;font-weight:600}
.modal-body{padding:18px 20px;overflow-y:auto;display:flex;flex-direction:column;gap:12px}
.modal-foot{
  padding:12px 20px;display:flex;justify-content:flex-end;gap:8px;
  border-top:1px solid var(--line);background:var(--paper);
}

/* Drawer interior helpers */
.kv-grid{display:grid;grid-template-columns:96px 1fr;gap:8px 12px;font-size:13px;line-height:20px}
.kv-k{color:var(--text-3)}
.kv-v{color:var(--ink);overflow-wrap:anywhere}
.field-row{display:flex;flex-direction:column;gap:5px}
.field-row label{font-size:12px;color:var(--text-2);font-weight:500}
.inline-form{display:grid;grid-template-columns:1fr 1fr;gap:10px}
.checkbox-inline{display:inline-flex;align-items:center;gap:7px;font-size:13px;cursor:pointer;line-height:19px}
.soft-panel{background:var(--tint);border-radius:var(--r-md);padding:14px 16px;display:flex;flex-direction:column;gap:8px}
.raw-text{font-size:13px;line-height:22px;white-space:pre-wrap;overflow-wrap:anywhere;margin:0;color:var(--text-2)}
.section-divider{border-top:1px solid var(--line);padding-top:16px;display:flex;flex-direction:column;gap:10px}

/* Todo drawer cards */
.bill-card{
  border-bottom:1px solid var(--line);padding-bottom:16px;
  display:flex;flex-direction:column;gap:10px;
}
.bill-card:last-child{border-bottom:0;padding-bottom:0}
.bill-headline{font-size:14.5px;line-height:21px;font-weight:600;color:var(--ink)}
.bill-impact{font-size:12.5px;line-height:19px;color:var(--ok)}
.bill-impact.warn{color:var(--bad)}
.bill-actions{display:flex;align-items:center;gap:8px;justify-content:flex-end}
.pro-details{background:var(--tint);border-radius:var(--r-sm);padding:7px 11px}
.pro-details summary{cursor:pointer;font-size:12px;color:var(--text-3);user-select:none}
.pro-details summary:hover{color:var(--text-2)}
.pro-details-body{margin-top:8px;display:flex;flex-direction:column;gap:6px;font-size:12px;color:var(--text-2)}
.mini-table{width:100%;border-collapse:collapse;font-size:12px}
.mini-table th,.mini-table td{padding:5px 6px;border-bottom:1px solid var(--line);text-align:left}
.mini-table th.num,.mini-table td.num{text-align:right}
.prop-row{display:flex;justify-content:space-between;align-items:center;gap:12px;padding:7px 0;border-bottom:1px solid var(--line);font-size:13px}
.prop-row:last-child{border-bottom:0}

/* Subtle toast */
.toast{
  position:fixed;bottom:22px;left:50%;transform:translateX(-50%);
  z-index:80;background:var(--ink);color:var(--inv);
  padding:8px 16px;border-radius:var(--r-pill);font-size:13px;
  box-shadow:0 8px 24px rgba(20,19,17,0.2);display:none;max-width:90vw;
}
.toast.show{display:block}
</style>
</head>
<body>
<header class="topbar">
  <div class="topbar-inner">
    <div class="brand">
      <span class="brand-name">Merid-OPCbot</span>
      <span class="brand-sub" id="companySub">本地账套</span>
    </div>
    <nav class="tabs" role="tablist" aria-label="核心活表">
      <button class="tab active" data-tab="crm" role="tab" aria-selected="true">客户</button>
      <button class="tab" data-tab="contracts" role="tab" aria-selected="false">合同</button>
      <button class="tab" data-tab="expense" role="tab" aria-selected="false">发票与费控</button>
      <button class="tab" data-tab="erp" role="tab" aria-selected="false">账本</button>
    </nav>
    <div class="top-actions">
      <button type="button" class="todo-pill" id="btnOpenTodo" aria-label="待老板确认">
        <span class="dot-sm dot-red" id="todoDot" style="display:none"></span>
        <span id="todoPillText">待确认 (0)</span>
      </button>
      <button type="button" class="btn-text" id="btnOpenTraces">AI 轨迹</button>
      <button type="button" class="btn-text" id="btnCompanyProfile">设置</button>
    </div>
  </div>
</header>

<main class="container">
  <!-- TAB 1: CRM (5 columns, single-line breathing rows) -->
  <section class="view active" id="view-crm" role="tabpanel">
    <div class="metric-strip" id="crmKpis"></div>
    <div class="section-bar">
      <div class="bar-left">
        <h2 class="section-title">客户</h2>
        <input type="text" class="search-quiet" id="crmSearch" placeholder="搜索客户、别名或税号">
      </div>
      <div class="bar-right">
        <a class="btn-text" href="/api/export/csv?kind=customers" download="crm_customers_profit.csv">导出</a>
        <button type="button" class="btn btn-primary btn-sm" id="btnNewCustomer">新建客户</button>
      </div>
    </div>
    <table class="data-table">
      <colgroup>
        <col style="width:34%">
        <col style="width:14%">
        <col style="width:17%">
        <col style="width:17%">
        <col style="width:18%">
      </colgroup>
      <thead>
        <tr>
          <th>客户</th>
          <th>阶段</th>
          <th class="num">合同总额</th>
          <th class="num">已收款</th>
          <th class="num">真实净利</th>
        </tr>
      </thead>
      <tbody id="crmTableBody"></tbody>
    </table>
  </section>

  <!-- TAB 2: CONTRACTS (5 columns, single-line breathing rows) -->
  <section class="view" id="view-contracts" role="tabpanel">
    <div class="section-bar" style="padding-top:26px">
      <div class="bar-left">
        <h2 class="section-title">合同</h2>
      </div>
      <div class="bar-right">
        <a class="btn-text" href="/api/export/csv?kind=contracts" download="contracts_summary.csv">导出</a>
        <button type="button" class="btn btn-primary btn-sm" id="btnNewContract">新建合同</button>
      </div>
    </div>
    <table class="data-table">
      <colgroup>
        <col style="width:34%">
        <col style="width:22%">
        <col style="width:16%">
        <col style="width:13%">
        <col style="width:15%">
      </colgroup>
      <thead>
        <tr>
          <th>合同名称</th>
          <th>客户</th>
          <th class="num">金额</th>
          <th>状态</th>
          <th>风险提示</th>
        </tr>
      </thead>
      <tbody id="contractsTableBody"></tbody>
    </table>
  </section>

  <!-- TAB 3: EXPENSE POOL (single-line upload strip + 5 data cols + 4-col batch table) -->
  <section class="view" id="view-expense" role="tabpanel">
    <div class="note-line" id="profileMissingBanner" style="display:none;margin-top:20px">
      尚未填写本公司开票抬头与税号，暂时无法自动核对抬头 — <button type="button" class="btn-text" id="btnBannerSetup" style="padding:0 4px;font-weight:600">点此设置</button>
    </div>

    <div class="upload-strip" id="xmlDropzone">
      <div class="upload-left">
        <span>拖入数电票 XML 到此，或</span>
        <input type="file" id="xmlFileInput" accept=".xml" multiple style="display:none">
        <button type="button" class="btn btn-sm" id="btnPickXml">选文件</button>
      </div>
      <div class="upload-right">
        <button type="button" class="btn-text" id="btnScanMail">扫收票夹</button>
        <button type="button" class="btn-text" id="btnAddPaper">登纸票</button>
        <a class="btn-text" href="/api/export/csv?kind=invoices" download="invoice_pool.csv">导出</a>
      </div>
    </div>

    <div class="batch-bar" id="batchBar">
      <span class="muted">已选 <strong id="selectedInvCount" class="tnum" style="color:var(--ink)">0</strong> 张</span>
      <input type="text" id="batchTitle" placeholder="费用包名称，如：2月云服务与差旅" style="flex:1;min-width:180px">
      <select id="batchPartySelect" style="min-width:160px"><option value="">归属客户（可选）</option></select>
      <button type="button" class="btn btn-primary btn-sm" id="btnCreateBatch">打包待报销</button>
    </div>

    <div class="section-bar" style="padding-top:22px">
      <div class="bar-left">
        <h2 class="section-title">发票池</h2>
      </div>
      <div class="bar-right">
        <button type="button" class="btn btn-sm" id="btnVerifierSettings">查验通道 <span id="verifierModeTag" class="muted" style="font-size:12px"></span></button>
      </div>
    </div>
    <table class="data-table">
      <colgroup>
        <col style="width:40px">
        <col style="width:33%">
        <col style="width:14%">
        <col style="width:13%">
        <col style="width:18%">
        <col style="width:16%">
      </colgroup>
      <thead>
        <tr>
          <th></th>
          <th>开票方</th>
          <th>日期</th>
          <th>类型</th>
          <th class="num">金额</th>
          <th>状态</th>
        </tr>
      </thead>
      <tbody id="invoiceTableBody"></tbody>
    </table>

    <div class="section-bar" style="padding-top:34px">
      <h2 class="section-title">费用包</h2>
    </div>
    <table class="data-table">
      <colgroup>
        <col style="width:38%">
        <col style="width:26%">
        <col style="width:18%">
        <col style="width:18%">
      </colgroup>
      <thead>
        <tr>
          <th>费用包</th>
          <th>归属客户</th>
          <th class="num">金额</th>
          <th>操作</th>
        </tr>
      </thead>
      <tbody id="batchTableBody"></tbody>
    </table>
  </section>

  <!-- TAB 4: LEDGER (4-number hairline strip + clean 4-column table + Archive & Export drawer) -->
  <section class="view" id="view-erp" role="tabpanel">
    <div class="metric-strip" id="erpKpis"></div>
    <div class="section-bar">
      <div class="bar-left">
        <h2 class="section-title">收支流水</h2>
      </div>
      <div class="bar-right">
        <label class="checkbox-inline muted" style="cursor:pointer;gap:6px">
          <input type="checkbox" id="toggleShowWithdrawn">
          <span id="withdrawnToggleLabel">显示已撤回</span>
        </label>
        <button type="button" class="btn btn-primary btn-sm" id="btnOpenArchive">归档与导出</button>
      </div>
    </div>
    <table class="data-table">
      <colgroup>
        <col style="width:16%">
        <col style="width:50%">
        <col style="width:18%">
        <col style="width:16%">
      </colgroup>
      <thead>
        <tr>
          <th>日期</th>
          <th>事项说明</th>
          <th class="num">金额</th>
          <th style="text-align:right">操作</th>
        </tr>
      </thead>
      <tbody id="postedTableBody"></tbody>
    </table>
  </section>
</main>

<!-- Focused Right-side Drawer -->
<div class="scrim" id="drawerScrim" aria-hidden="true">
  <aside class="drawer" id="drawerPanel" role="dialog" aria-modal="true" aria-labelledby="drawerTitle">
    <div class="drawer-head">
      <h3 class="drawer-title" id="drawerTitle">详情</h3>
      <button type="button" class="btn-text" id="drawerClose" aria-label="关闭抽屉" style="font-size:18px;padding:2px 8px">×</button>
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
    showWithdrawn: false,
    openDrawerKind: null,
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
    const p = (n) => String(n).padStart(2, '0');
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }
  function setModalError(msg) {
    let box = document.getElementById('modalInlineErr');
    if (!box) {
      box = document.createElement('div');
      box.id = 'modalInlineErr';
      box.className = 'note-line note-bad';
      box.style.fontWeight = '500';
      document.getElementById('modalBody').prepend(box);
    }
    box.textContent = msg;
    box.style.display = msg ? 'block' : 'none';
  }
  function translateErr(msg) {
    const s = String(msg || '');
    if (s.includes('FOREIGN KEY constraint failed')) return '关联的季度或记录不存在，请先在「设置」中补建对应季度';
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

  function openDrawer(title, html, opts = {}) {
    state.openDrawerKind = opts.kind || null;
    document.getElementById('drawerPanel').classList.toggle('wide', Boolean(opts.wide));
    document.getElementById('drawerTitle').textContent = title;
    document.getElementById('drawerBody').innerHTML = html;
    document.getElementById('drawerScrim').classList.add('open');
    document.getElementById('drawerScrim').setAttribute('aria-hidden', 'false');
  }
  function closeDrawer() {
    state.openDrawerKind = null;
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
  window.__closeModal = closeModal;
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (document.getElementById('modalScrim').classList.contains('open')) closeModal();
      else if (document.getElementById('drawerScrim').classList.contains('open')) closeDrawer();
    }
  });

  const STAGE_LABEL = { lead: '线索', active: '跟进中', won: '已签约', paused: '暂停', archived: '归档' };
  const CTR_STATUS = { draft: '草稿', signed: '已签约', delivering: '履约中', completed: '已完成', terminated: '已终止' };
  const DIR_SHORT = { einvoice_in: '支出票', einvoice_out: '开出', einvoice_red: '红字', expense_receipt: '费用票' };

  function proEntryDetailsHtml(entry) {
    const lines = (entry.lines || []).map((l) =>
      '<tr><td class="mono">' + esc(l.accountCode) + '</td><td>' + esc(l.accountName) + '</td><td>' + esc(l.direction) + '</td><td class="num">' + fmtMoney(l.amountYuan) + '</td></tr>'
    ).join('');
    return '<details class="pro-details">'
      + '<summary>查看专业会计分录（给代账/会计看）</summary>'
      + '<div class="pro-details-body">'
      + '<div class="muted mono" style="font-size:11.5px">' + esc(entry.entryId) + ' · ' + esc(entry.period) + ' · v' + esc(entry.draftVersion) + (entry.sourceTriple ? ' · ' + esc(entry.sourceTriple) : '') + '</div>'
      + '<table class="mini-table"><thead><tr><th>科目</th><th>名称</th><th>借/贷</th><th class="num">金额</th></tr></thead><tbody>' + lines + '</tbody></table>'
      + '</div></details>';
  }

  function traceHintHtml(targetId) {
    const tr = state.bootstrap && state.bootstrap.traceByTargetId && state.bootstrap.traceByTargetId[targetId];
    if (!tr) return '';
    return '<details class="pro-details">'
      + '<summary>当初我怎么跟 AI 说的（' + esc(tr.sourceAgent) + '）</summary>'
      + '<div class="pro-details-body">'
      + '<div><strong>我的原话：</strong>' + esc(tr.userPrompt) + '</div>'
      + '<div><strong>AI 理解：</strong>' + esc(tr.aiUnderstanding) + '</div>'
      + '</div></details>';
  }

  function countPendingItems(data) {
    if (!data) return 0;
    return (data.enrichedDrafts || []).length
      + (data.pendingAllocations || []).length
      + (data.expenseBatches || []).filter((b) => b.status === 'draft').length
      + (data.customers || []).filter((c) => c.openConflictCount > 0).length;
  }

  /* ===== Focused Todo Drawer (replaces persistent top card wall) ===== */
  function openTodoDrawer(autoCloseIfEmpty = false) {
    const data = state.bootstrap;
    if (!data) return;
    const draftCards = (data.enrichedDrafts || []).map((d) => {
      const lbl = d.billKind === 'receipt' ? '收款入账'
        : d.billKind === 'expense' ? '公司支出'
        : d.billKind === 'income' ? '收入确认' : '记账待确认';
      return '<div class="bill-card">'
        + '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px">'
        + '<span class="pill">' + esc(lbl) + '</span>'
        + '<span class="muted tnum">' + esc(d.entryDate || d.period) + '</span>'
        + '</div>'
        + '<div class="bill-headline">' + esc(d.headline) + '</div>'
        + '<div class="bill-impact">' + esc(d.impactPreview) + '</div>'
        + traceHintHtml(d.entryId)
        + proEntryDetailsHtml(d)
        + '<div class="bill-actions">'
        + '<button type="button" class="btn-text" data-void-entry="' + esc(d.entryId) + '" data-ver="' + esc(d.draftVersion) + '" data-headline="' + esc(d.headline) + '">放弃这笔</button>'
        + '<button type="button" class="btn btn-primary btn-sm" data-post-entry="' + esc(d.entryId) + '" data-ver="' + esc(d.draftVersion) + '">' + esc(d.actionLabel || '确认记账') + '</button>'
        + '</div></div>';
    });

    const allocCards = (data.pendingAllocations || []).map((a) =>
      '<div class="bill-card">'
      + '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px">'
      + '<span class="pill pill-ok">回款抵扣</span>'
      + '<span class="muted tnum">' + esc(a.receiptDate) + '</span>'
      + '</div>'
      + '<div class="bill-headline">' + esc(a.headline) + '</div>'
      + '<div class="bill-impact">' + esc(a.impactPreview) + '</div>'
      + '<details class="pro-details"><summary>查看专业会计分录（给代账/会计看）</summary>'
      + '<div class="pro-details-body mono">抵扣额 ' + fmtMoney(a.suggestedYuan) + ' · ' + esc(a.partyName) + '</div></details>'
      + '<div class="bill-actions">'
      + '<button type="button" class="btn btn-primary btn-sm" data-alloc-idx="' + esc(a.itemLineId + '|' + a.cashLineId) + '">确认抵扣</button>'
      + '</div></div>'
    );

    const batchCards = (data.expenseBatches || []).filter((b) => b.status === 'draft').map((b) =>
      '<div class="bill-card">'
      + '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px">'
      + '<span class="pill">费用报销</span>'
      + '<span class="muted">' + esc(b.title) + '</span>'
      + '</div>'
      + '<div class="bill-headline">这 ' + b.itemCount + ' 张发票共 ' + fmtMoney(b.totalIncTaxYuan) + '，算作「' + esc(b.partyName || '公司公共') + '」成本并记支出</div>'
      + '<div class="bill-impact">点一次直接完成报销并正式记入账本</div>'
      + '<div class="bill-actions">'
      + '<button type="button" class="btn-text" data-void-batch="' + esc(b.id) + '">放弃这笔</button>'
      + '<button type="button" class="btn btn-primary btn-sm" data-reimburse="' + esc(b.id) + '">一键记支出</button>'
      + '</div></div>'
    );

    const conflictCards = (data.customers || []).filter((c) => c.openConflictCount > 0).map((c) =>
      '<div class="bill-card">'
      + '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px">'
      + '<span class="pill pill-bad">资料冲突</span>'
      + '<span class="muted">' + esc(c.name) + '</span>'
      + '</div>'
      + '<div class="bill-headline">AI 读到「' + esc(c.name) + '」新信息，与你手动填的不一致（' + c.openConflictCount + ' 处）</div>'
      + '<div class="bill-impact warn">已保留原信息，点开决定用哪一个</div>'
      + '<div class="bill-actions">'
      + '<button type="button" class="btn btn-primary btn-sm" data-open-party="' + esc(c.id) + '">去拍板</button>'
      + '</div></div>'
    );

    const allCards = [...draftCards, ...allocCards, ...batchCards, ...conflictCards];
    if (allCards.length === 0 && autoCloseIfEmpty) {
      closeDrawer();
      showToast('全部待确认事项已处理完毕');
      return;
    }

    const body = allCards.length
      ? '<div class="muted" style="margin-top:-6px">AI 已填好全部内容，只需看大白话结果，逐条点确认即可。</div>' + allCards.join('')
      : '<div class="empty" style="border-bottom:0">当前没有待你拍板的事项，所有账目和客户信息都已对齐。</div>';
    openDrawer('待老板确认（' + allCards.length + ' 条）', body, { kind: 'todo' });
    bindActionButtons(document.getElementById('drawerBody'), data);
  }
  document.getElementById('btnOpenTodo').addEventListener('click', () => openTodoDrawer(false));

  /* ===== Settings modal (Company Profile + Whitelisted Inbox Dir + Ensure Period) ===== */
  function openSettingsModal() {
    const p = (state.bootstrap && state.bootstrap.profile) || {};
    const curInbox = (state.bootstrap && state.bootstrap.inboxDir) || '';
    const today = new Date().toISOString().slice(0, 10);
    openModal(
      '设置 · 公司档案与收票目录',
      '<div class="field-row"><label>本公司全称（用于核对发票抬头）*</label><input id="pfName" type="text" value="' + esc(p.legal_name || '') + '" placeholder="如：示例一人科技有限公司"></div>'
        + '<div class="inline-form">'
        + '<div class="field-row"><label>纳税人识别号</label><input id="pfTax" type="text" value="' + esc(p.tax_id || '') + '"></div>'
        + '<div class="field-row"><label>纳税人类型</label><select id="pfType"><option value="small_scale"' + (p.taxpayer_type !== 'general' ? ' selected' : '') + '>小规模纳税人</option><option value="general"' + (p.taxpayer_type === 'general' ? ' selected' : '') + '>一般纳税人</option></select></div>'
        + '</div>'
        + '<div class="soft-panel">'
        + '<label style="font-size:12px;color:var(--text-2);font-weight:500">白名单收票文件夹（AI 仅可扫描此目录及子目录）</label>'
        + '<div style="display:flex;gap:8px"><input id="pfInboxDir" type="text" value="' + esc(curInbox) + '" placeholder="粘贴本机收票目录绝对路径" style="flex:1"><button type="button" class="btn btn-sm" id="btnSaveInboxDir">保存</button></div>'
        + '</div>'
        + '<div class="soft-panel" style="flex-direction:row;align-items:center;justify-content:space-between;flex-wrap:wrap">'
        + '<span class="muted">补建日期所在季度账期</span>'
        + '<div style="display:flex;gap:8px"><input id="pfPeriodDate" type="date" value="' + today + '"><button type="button" class="btn btn-sm" id="btnEnsurePeriod">补建</button></div>'
        + '</div>',
      '<button type="button" class="btn" data-cancel onclick="window.__closeModal()">取消</button>'
        + '<button type="button" class="btn btn-primary" id="saveProfileBtn">保存</button>',
      false
    );
    document.getElementById('btnSaveInboxDir').addEventListener('click', async () => {
      try {
        const res = await api('/api/inbox-dir', {
          method: 'POST',
          body: JSON.stringify({ inboxDir: document.getElementById('pfInboxDir').value }),
        });
        setModalError('');
        showToast('收票目录已保存：' + res.inboxDir);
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
        showToast('公司档案已保存');
        await refresh();
      } catch (e) { setModalError(translateErr(e.message)); }
    });
  }
  document.getElementById('btnCompanyProfile').addEventListener('click', openSettingsModal);
  document.getElementById('btnBannerSetup').addEventListener('click', openSettingsModal);

  /* ===== AI Understanding Traces Drawer ===== */
  function openTracesDrawer() {
    const traces = (state.bootstrap && state.bootstrap.traces) || [];
    const bar = '<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap">'
      + '<span class="muted">仅本机保存，共 ' + traces.length + ' 条记录</span>'
      + '<div style="display:flex;gap:8px">'
      + '<a class="btn-text" href="/api/export/traces/csv" download="ai_understanding_traces.csv">导出 CSV</a>'
      + '<a class="btn btn-sm" href="/api/export/traces/markdown" download="ai_understanding_traces.md">导出 Markdown</a>'
      + '</div></div>';
    const items = traces.map((t) => {
      const chRows = (t.moduleChanges || []).map((c) => {
        const cls = c.status === '已写入' ? 'pill pill-ok' : 'pill';
        return '<tr><td>' + esc(c.moduleName) + '</td><td>' + esc(c.actionLabel) + '</td><td class="muted">' + esc(c.beforeValue || '—') + ' → ' + esc(c.afterValue || '—') + '</td><td><span class="' + cls + '">' + esc(c.status) + '</span></td></tr>';
      }).join('');
      return '<div class="bill-card">'
        + '<div style="display:flex;justify-content:space-between;align-items:center">'
        + '<span class="pill">' + esc(t.sourceAgent) + '</span>'
        + '<span class="muted tnum">' + esc(fmtLocalTime(t.createdAt)) + '</span>'
        + '</div>'
        + '<div class="soft-panel" style="padding:10px 12px"><div class="muted" style="font-size:11.5px">我的原话</div><div style="font-size:13.5px">“' + esc(t.userPrompt) + '”</div></div>'
        + '<div style="font-size:13px"><span class="muted">AI 理解：</span>' + esc(t.aiUnderstanding) + '</div>'
        + (chRows ? '<table class="mini-table"><thead><tr><th>模块</th><th>改动</th><th>变化</th><th>状态</th></tr></thead><tbody>' + chRows + '</tbody></table>' : '')
        + '</div>';
    }).join('') || '<div class="empty" style="border-bottom:0">暂无 AI 理解轨迹</div>';
    openDrawer('AI 理解轨迹', bar + items, { wide: true, kind: 'traces' });
  }
  document.getElementById('btnOpenTraces').addEventListener('click', openTracesDrawer);

  /* ===== Archive & Export Drawer (physically separated from Ledger first screen) ===== */
  function openArchiveDrawer() {
    const data = state.bootstrap;
    if (!data) return;
    const latest = data.archives && data.archives[0];
    const nowMonth = new Date().toISOString().slice(0, 7);
    const defaultMonth = (latest && latest.archiveMonth) || nowMonth;
    const latestAuthLevel = latest && latest.report && latest.report.authenticity && latest.report.authenticity.verificationLevel;
    const latestAuthPill = latestAuthLevel === 'verified_full'
      ? '<span class="pill pill-ok">通过（已验真）</span>'
      : latestAuthLevel === 'hash_only'
        ? '<span class="pill">仅SHA-256</span>'
        : '<span class="pill ' + (latest && latest.authenticityOk ? 'pill-ok' : 'pill-bad') + '">' + (latest && latest.authenticityOk ? '通过' : '异常') + '</span>';
    const latestAuthDetail = (latest && latest.report && latest.report.authenticity && latest.report.authenticity.detail) || '';
    const latestReceiptsCount = (latest && latest.report && latest.report.counts && latest.report.counts.verificationReceipts) || 0;
    const latestHtml = latest
      ? '<div class="soft-panel">'
        + '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px"><strong style="font-size:13px">最近归档：' + esc(latest.archiveMonth) + '</strong><span class="muted tnum">' + esc(fmtLocalTime(latest.createdAt)) + '</span></div>'
        + '<div class="muted mono" style="font-size:11.5px">目录：' + esc(latest.relativeDir || latest.bundleDir || 'archives') + (latestReceiptsCount > 0 ? ' · 已纳脱敏回执 ' + latestReceiptsCount + ' 条' : '') + '</div>'
        + '<div class="prop-row"><span>真实性（来源查验 + 哈希）</span>' + latestAuthPill + '</div>'
        + (latestAuthDetail ? '<div class="muted" style="font-size:12px;margin-top:-4px">' + esc(latestAuthDetail) + '</div>' : '')
        + '<div class="prop-row"><span>完整性（票据与审签）</span><span class="pill ' + (latest.integrityOk ? 'pill-ok' : 'pill-bad') + '">' + (latest.integrityOk ? '通过' : '待补齐') + '</span></div>'
        + '<div class="prop-row"><span>可用性（文件可读）</span><span class="pill ' + (latest.usabilityOk ? 'pill-ok' : 'pill-bad') + '">' + (latest.usabilityOk ? '通过' : '异常') + '</span></div>'
        + '<div class="prop-row"><span>安全性（防重与锁账）</span><span class="pill ' + (latest.securityOk ? 'pill-ok' : 'pill-bad') + '">' + (latest.securityOk ? '通过' : '待处理') + '</span></div>'
        + '<div style="display:flex;gap:8px;padding-top:6px">'
        + '<a class="btn btn-sm" href="/api/archives/' + encodeURIComponent(latest.id) + '/report" download>下载四性报告 (.md)</a>'
        + '<a class="btn btn-sm" href="/api/archives/' + encodeURIComponent(latest.id) + '/manifest" download>下载索引清单 (.json)</a>'
        + '</div>'
        + '</div>'
      : '<div class="muted">尚未生成月度档案袋</div>';

    const histRows = (data.archives || []).slice(0, 8).map((a) => {
      const vl = a.report && a.report.authenticity && a.report.authenticity.verificationLevel;
      const authCell = vl === 'verified_full'
        ? '<span class="pill pill-ok">通过（已验真）</span>'
        : vl === 'hash_only'
          ? '<span class="pill">仅SHA-256</span>'
          : '<span class="pill ' + (a.authenticityOk ? 'pill-ok' : 'pill-bad') + '">' + (a.authenticityOk ? '通过' : '异常') + '</span>';
      return '<tr>'
      + '<td class="tnum">' + esc(a.archiveMonth) + '</td>'
      + '<td>' + authCell + '</td>'
      + '<td class="muted mono" style="font-size:11.5px;max-width:140px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + esc(a.relativeDir || a.bundleDir || 'archives') + '</td>'
      + '<td style="text-align:right"><a class="btn-text" style="padding:2px 6px;font-size:12px" href="/api/archives/' + encodeURIComponent(a.id) + '/report" download>报告</a><a class="btn-text" style="padding:2px 6px;font-size:12px" href="/api/archives/' + encodeURIComponent(a.id) + '/manifest" download>清单</a></td>'
      + '</tr>';
    }).join('');

    const html = '<div style="display:flex;flex-direction:column;gap:8px">'
      + '<strong style="font-size:13px">封存季度账本</strong>'
      + '<div class="muted">封存后本季历史记录硬锁防误改；如后续需会计更正，可在未封存的新季度做跨期红冲。</div>'
      + '<div><button type="button" class="btn btn-sm" id="btnClosePeriod">封存本季账本</button></div>'
      + '</div>'
      + '<div class="section-divider">'
      + '<strong style="font-size:13px">导出给代账</strong>'
      + '<div style="display:flex;gap:8px;flex-wrap:wrap">'
      + '<a class="btn btn-sm" href="/api/export/csv?kind=summary" download="four_numbers_summary.csv">导出账表 CSV</a>'
      + '<a class="btn btn-sm" href="/api/export/markdown" download="opc_full_summary.md">导出 Markdown 汇总</a>'
      + '</div></div>'
      + '<div class="section-divider">'
      + '<strong style="font-size:13px">月度电子会计档案袋</strong>'
      + '<div style="display:flex;gap:8px;align-items:center">'
      + '<input type="month" id="archiveMonth" value="' + esc(defaultMonth) + '" style="flex:1">'
      + '<button type="button" class="btn btn-primary btn-sm" id="btnGenerateArchive">打包月度档案</button>'
      + '</div>'
      + latestHtml
      + (histRows ? '<table class="mini-table"><thead><tr><th>月份</th><th>真实性</th><th>位置</th><th style="text-align:right">下载</th></tr></thead><tbody>' + histRows + '</tbody></table>' : '')
      + '</div>'
      + '<div class="note-line muted" style="font-size:12px">'
      + '凭证与账簿建议冷备留存 30 年，年度财务报告永久保存。已完成结构完整性与防篡改自检；正式单套制不留纸质件前，请确保原件来自电子税务局或经官方查验；纸质发票请另存原件。本软件自检不构成官方认定。'
      + '</div>';

    openDrawer('归档与导出', html, { kind: 'archive' });

    document.getElementById('btnClosePeriod').addEventListener('click', openClosePeriodModal);
    document.getElementById('btnGenerateArchive').addEventListener('click', async () => {
      const month = document.getElementById('archiveMonth').value;
      if (!month) { showToast('请选择月份'); return; }
      try {
        await api('/api/human/archives/generate', {
          method: 'POST',
          body: JSON.stringify({ archiveMonth: month, actorId: 'local_owner' }),
        });
        showToast('已生成 ' + month + ' 月度电子会计档案袋');
        await refresh();
      } catch (e) { showToast(translateErr(e.message)); }
    });
  }
  document.getElementById('btnOpenArchive').addEventListener('click', openArchiveDrawer);

  function openClosePeriodModal() {
    const periods = (state.bootstrap && state.bootstrap.openPeriods) || [];
    if (!periods.length) { showToast('当前没有可封存的季度账本'); return; }
    const first = periods[0]?.period || '';
    openModal(
      '封存本季账本',
      '<div class="soft-panel">'
        + '<div class="bill-headline">' + esc(first) + ' 账目已核对无误，封存防误改</div>'
        + '<div class="muted">封存后历史记录硬锁不可改；如需更正可在后续未封存季度做跨期红冲。</div>'
        + '</div>'
        + '<div class="field-row"><label>选择要封存的期间</label><select id="cpPeriod">' + periods.map((p) => '<option value="' + esc(p.period) + '">' + esc(p.period) + '</option>').join('') + '</select></div>'
        + '<label class="checkbox-inline"><input type="checkbox" id="cpAck">我确认这个季度的账目已核对完毕</label>',
      '<button type="button" class="btn" data-cancel onclick="window.__closeModal()">取消</button>'
        + '<button type="button" class="btn btn-primary" id="confirmClosePeriodBtn">封存本季账本</button>'
    );
    document.getElementById('confirmClosePeriodBtn').addEventListener('click', async () => {
      if (!document.getElementById('cpAck').checked) { setModalError('请先勾选确认'); return; }
      try {
        await api('/api/human/periods/close', {
          method: 'POST',
          body: JSON.stringify({ period: document.getElementById('cpPeriod').value, actorId: 'local_owner' }),
        });
        closeModal();
        showToast('本季账本已封存');
        await refresh();
      } catch (e) { setModalError(translateErr(e.message)); }
    });
  }

  /* ===== Shared action bindings & human confirmation modals ===== */
  function bindActionButtons(root, data) {
    root.querySelectorAll('[data-open-party]').forEach((b) => b.addEventListener('click', () => {
      switchTab('crm');
      openCustomerDrawer(b.dataset.openParty);
    }));
    root.querySelectorAll('[data-post-entry]').forEach((btn) => btn.addEventListener('click', () => {
      const d = (data.enrichedDrafts || []).find((x) => x.entryId === btn.dataset.postEntry);
      if (d) openPostModal(d);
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
        '放弃这个费用包',
        '<div class="muted">放弃后里面的发票将释放回发票池，不会计入公司支出。</div>',
        '<button type="button" class="btn" data-cancel onclick="window.__closeModal()">取消</button>'
          + '<button type="button" class="btn btn-danger" id="confirmVoidBatchBtn">确认放弃</button>'
      );
      document.getElementById('confirmVoidBatchBtn').addEventListener('click', async () => {
        try {
          await api('/api/human/expense-batches/' + encodeURIComponent(bid) + '/void', {
            method: 'POST', body: JSON.stringify({ actorId: 'local_owner' }),
          });
          closeModal();
          showToast('已放弃费用包，发票已释放');
          await refresh(true);
        } catch (e) { setModalError(translateErr(e.message)); }
      });
    }));
    root.querySelectorAll('[data-alloc-idx]').forEach((btn) => btn.addEventListener('click', () => {
      const key = btn.dataset.allocIdx;
      const a = (data.pendingAllocations || []).find((x) => (x.itemLineId + '|' + x.cashLineId) === key);
      if (!a) return;
      openModal(
        '确认抵扣这笔回款',
        '<div class="soft-panel">'
          + '<div class="bill-headline">' + esc(a.headline) + '</div>'
          + '<div class="bill-impact">' + esc(a.impactPreview) + '</div>'
          + '</div>'
          + '<label class="checkbox-inline"><input type="checkbox" id="allocAck">我已核对到账，确认抵扣到这期合同款</label>',
        '<button type="button" class="btn" data-cancel onclick="window.__closeModal()">取消</button>'
          + '<button type="button" class="btn btn-primary" id="confirmAllocBtn">确认抵扣</button>'
      );
      document.getElementById('confirmAllocBtn').addEventListener('click', async () => {
        if (!document.getElementById('allocAck').checked) { setModalError('请先勾选确认'); return; }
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
          await refresh(true);
        } catch (e) { setModalError(translateErr(e.message)); }
      });
    }));
  }

  function openPostModal(d) {
    openModal(
      '确认记入账本',
      '<div class="soft-panel">'
        + '<div class="bill-headline">' + esc(d.headline) + '</div>'
        + '<div class="bill-impact">' + esc(d.impactPreview) + '</div>'
        + '</div>'
        + proEntryDetailsHtml(d)
        + '<label class="checkbox-inline"><input type="checkbox" id="postAck">我已核对金额和内容，确认正式记入账本（记入后防误改锁定）</label>',
      '<button type="button" class="btn" data-cancel onclick="window.__closeModal()">取消</button>'
        + '<button type="button" class="btn btn-primary" id="confirmPostBtn">' + esc(d.actionLabel || '确认记账') + '</button>'
    );
    document.getElementById('confirmPostBtn').addEventListener('click', async () => {
      if (!document.getElementById('postAck').checked) { setModalError('请先勾选确认'); return; }
      try {
        await api('/api/human/entries/' + encodeURIComponent(d.entryId) + '/post', {
          method: 'POST',
          body: JSON.stringify({ expectedVersion: d.draftVersion, actorId: 'local_owner' }),
        });
        closeModal();
        showToast('已正式记入账本');
        await refresh(true);
      } catch (e) { setModalError(translateErr(e.message)); }
    });
  }

  function openVoidModal(entryId, ver, headline) {
    openModal(
      '放弃这笔待确认记录',
      '<div class="muted">' + esc(headline) + '</div>'
        + '<div class="field-row"><label>简单说明原因（留作审计记录）</label><input id="voidReason" type="text" value="金额或信息有误，放弃这笔"></div>',
      '<button type="button" class="btn" data-cancel onclick="window.__closeModal()">取消</button>'
        + '<button type="button" class="btn btn-danger" id="confirmVoidBtn">放弃这笔</button>'
    );
    document.getElementById('confirmVoidBtn').addEventListener('click', async () => {
      const reason = document.getElementById('voidReason').value.trim();
      if (!reason) { setModalError('请填写原因'); return; }
      try {
        await api('/api/human/entries/' + encodeURIComponent(entryId) + '/void', {
          method: 'POST',
          body: JSON.stringify({ expectedVersion: ver, reason, actorId: 'local_owner' }),
        });
        closeModal();
        showToast('已放弃这笔待确认记录');
        await refresh(true);
      } catch (e) { setModalError(translateErr(e.message)); }
    });
  }

  function openReimburseModal(b, data) {
    const today = new Date().toISOString().slice(0, 10);
    const defaultPeriod = (data.openPeriods && data.openPeriods[0] && data.openPeriods[0].period) || '2026-Q1';
    const hasMismatch = b.titleMismatchCount > 0;
    openModal(
      '一键记公司支出',
      (hasMismatch ? '<div class="note-line note-bad"><strong>提醒：</strong>该费用包内有 ' + b.titleMismatchCount + ' 张发票购买方抬头与本公司不一致。</div>' : '')
        + '<div class="soft-panel">'
        + '<div class="bill-headline">这 ' + b.itemCount + ' 张发票共 ' + fmtMoney(b.totalIncTaxYuan) + '，记为「' + esc(b.partyName || '公司公共') + '」支出</div>'
        + '<div class="bill-impact">点一次直接完成报销并记入账本，无需二次确认</div>'
        + '</div>'
        + '<div class="inline-form">'
        + '<div class="field-row"><label>所属季度</label><input id="reimPeriod" type="text" value="' + esc(defaultPeriod) + '"></div>'
        + '<div class="field-row"><label>日期</label><input id="reimDate" type="date" value="' + esc(today) + '"></div>'
        + '</div>'
        + '<label class="checkbox-inline"><input type="checkbox" id="reimAck">我已核对发票金额和费用真实性</label>'
        + (hasMismatch ? '<label class="checkbox-inline" style="color:var(--bad);font-weight:500"><input type="checkbox" id="reimMismatchAck">我知悉购买方抬头与本公司不符，仍确认入账</label>' : ''),
      '<button type="button" class="btn" data-cancel onclick="window.__closeModal()">取消</button>'
        + '<button type="button" class="btn btn-primary" id="confirmReimburseBtn">确认记支出</button>'
    );
    document.getElementById('confirmReimburseBtn').addEventListener('click', async () => {
      if (!document.getElementById('reimAck').checked) { setModalError('请先勾选「我已核对发票金额和费用真实性」'); return; }
      const mismatchEl = document.getElementById('reimMismatchAck');
      if (hasMismatch && (!mismatchEl || !mismatchEl.checked)) {
        setModalError('存在抬头不符发票，须勾选红字确认后才能提交');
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
        showToast('已完成报销并记入账本');
        await refresh(true);
      } catch (e) { setModalError(translateErr(e.message)); }
    });
  }

  /* ===== Render Views ===== */
  function renderAll(data) {
    state.bootstrap = data;
    const prof = data.profile;
    document.getElementById('companySub').textContent = prof ? prof.legal_name : '本地账套';

    const pendingTotal = countPendingItems(data);
    const pill = document.getElementById('btnOpenTodo');
    const dot = document.getElementById('todoDot');
    const txt = document.getElementById('todoPillText');
    pill.classList.toggle('has-todo', pendingTotal > 0);
    dot.style.display = pendingTotal > 0 ? 'inline-block' : 'none';
    txt.textContent = '待确认 (' + pendingTotal + ')';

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
    const sumCash = data.customers.reduce((s, c) => s + Number(c.profit.collectedCashYuan), 0);
    const sumNet = data.customers.reduce((s, c) => s + Number(c.profit.netProfitExTaxYuan), 0);
    document.getElementById('crmKpis').innerHTML = [
      ['客户', data.customers.length + ' 户', ''],
      ['合同总额', fmtMoney(sumCtr), ''],
      ['已收款', fmtMoney(sumCash), ''],
      ['真实净利', fmtMoney(sumNet), sumNet > 0 ? 'pos' : (sumNet < 0 ? 'neg' : '')],
    ].map(([l, v, cls]) => '<div><div class="metric-label">' + esc(l) + '</div><div class="metric-val ' + cls + '">' + esc(v) + '</div></div>').join('');

    const tbody = document.getElementById('crmTableBody');
    if (!list.length) {
      tbody.innerHTML = '<tr><td colspan="5" class="empty">暂无客户</td></tr>';
      return;
    }
    tbody.innerHTML = list.map((c) => {
      const net = Number(c.profit.netProfitExTaxYuan);
      const conflictDot = c.openConflictCount > 0
        ? '<span class="dot-sm dot-amber" title="有 ' + c.openConflictCount + ' 处资料冲突待确认"></span>'
        : '';
      return '<tr class="clickable" data-party-id="' + esc(c.id) + '">'
        + '<td title="' + esc(c.name) + '"><strong>' + esc(c.name) + '</strong>' + conflictDot + '</td>'
        + '<td><span class="pill">' + esc(STAGE_LABEL[c.stage] || c.stage) + '</span></td>'
        + '<td class="num">' + fmtMoney(c.profit.contractTotalYuan) + '</td>'
        + '<td class="num">' + fmtMoney(c.profit.collectedCashYuan) + '</td>'
        + '<td class="num" style="font-weight:600;color:' + (net > 0 ? 'var(--ok)' : (net < 0 ? 'var(--bad)' : 'var(--ink)')) + '">' + fmtMoney(net) + '</td>'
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
      if (s === 'human') return ' <span class="pill pill-ok">已锁</span>';
      if (s === 'ai') return ' <span class="pill">AI</span>';
      return '';
    };
    const tlHtml = d.timeline.map((t) => {
      const isConflict = t.relation === 'conflict' && !t.resolved;
      return '<div class="soft-panel" style="padding:12px 14px">'
        + '<div style="display:flex;justify-content:space-between;align-items:center">'
        + '<span class="pill ' + (isConflict ? 'pill-bad' : '') + '">' + esc(isConflict ? '冲突待拍板' : (t.source === 'human' ? '人工' : t.source === 'ai' ? 'AI' : '单据')) + '</span>'
        + '<span class="muted tnum">' + esc(fmtLocalTime(t.createdAt)) + '</span>'
        + '</div>'
        + '<div style="font-size:13px">' + esc(t.summary) + '</div>'
        + (isConflict ? '<div style="display:flex;gap:8px;justify-content:flex-end">'
          + '<button type="button" class="btn btn-sm" data-resolve="' + esc(t.id) + '" data-decision="keep_current">保留原信息</button>'
          + '<button type="button" class="btn btn-primary btn-sm" data-resolve="' + esc(t.id) + '" data-decision="accept_proposed">改用新信息</button>'
          + '</div>' : '')
        + '</div>';
    }).join('') || '<div class="muted">暂无记录</div>';

    const html = '<div class="soft-panel"><div class="kv-grid">'
      + '<div class="kv-k">开票抬头</div><div class="kv-v">' + esc(c.invoiceTitle || c.name) + lockTag('invoice_title') + '</div>'
      + '<div class="kv-k">税号</div><div class="kv-v mono">' + esc(c.taxId || '未填写') + lockTag('tax_id') + '</div>'
      + '<div class="kv-k">联系人</div><div class="kv-v">' + esc(c.contactName || '未填写') + ' ' + esc(c.contactPhone || '') + lockTag('contact_name') + '</div>'
      + '<div class="kv-k">别名</div><div class="kv-v">' + esc(c.aliases.length ? c.aliases.join(' / ') : '—') + '</div>'
      + '<div class="kv-k">已确认收入</div><div class="kv-v tnum">' + fmtMoney(c.profit.recognizedRevenueExTaxYuan) + '</div>'
      + '<div class="kv-k">已算支出</div><div class="kv-v tnum">' + fmtMoney(c.profit.reimbursedExpenseExTaxYuan) + '</div>'
      + '<div class="kv-k">真实净利</div><div class="kv-v tnum" style="font-weight:600">' + fmtMoney(c.profit.netProfitExTaxYuan) + '</div>'
      + '</div></div>'
      + '<div class="field-row"><label>手动修改并锁定（防 AI 覆盖）</label>'
      + '<div style="display:flex;gap:8px;flex-wrap:wrap">'
      + '<select id="editFieldName"><option value="invoice_title">开票抬头</option><option value="tax_id">税号</option><option value="contact_name">联系人</option><option value="contact_phone">电话</option><option value="stage">合作阶段</option><option value="notes">备注</option></select>'
      + '<input type="text" id="editFieldVal" placeholder="新内容" style="flex:1;min-width:120px">'
      + '<button type="button" class="btn btn-sm" id="btnSaveField">保存</button>'
      + '</div></div>'
      + '<div class="section-divider"><strong style="font-size:13px">跟进与冲突记录</strong>' + tlHtml + '</div>';
    openDrawer(c.name, html, { kind: 'customer' });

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
      } catch (e) { showToast(translateErr(e.message)); }
    });
    document.querySelectorAll('[data-resolve]').forEach((btn) => btn.addEventListener('click', async () => {
      try {
        await api('/api/customers/conflicts/resolve', {
          method: 'POST',
          body: JSON.stringify({ timelineId: btn.dataset.resolve, decision: btn.dataset.decision }),
        });
        showToast('已处理冲突');
        await refresh();
        await openCustomerDrawer(c.id);
      } catch (e) { showToast(translateErr(e.message)); }
    }));
  }

  function renderContracts(data) {
    const tbody = document.getElementById('contractsTableBody');
    if (!data.contracts.length) {
      tbody.innerHTML = '<tr><td colspan="5" class="empty">暂无合同</td></tr>';
      return;
    }
    tbody.innerHTML = data.contracts.map((c) => {
      const riskPill = c.highRiskCount > 0
        ? '<span class="pill pill-bad">高风险 ' + c.highRiskCount + '</span>'
        : (c.legalReviewStatus === 'needs_attention' || c.ipReviewStatus === 'needs_attention')
          ? '<span class="pill pill-bad">有提醒</span>'
          : '<span class="pill">未自查</span>';
      return '<tr class="clickable" data-ctr-id="' + esc(c.id) + '">'
        + '<td title="' + esc(c.title) + '"><strong>' + esc(c.title) + '</strong></td>'
        + '<td title="' + esc(c.partyName) + '" style="color:var(--text-2)">' + esc(c.partyName) + '</td>'
        + '<td class="num">' + fmtMoney(c.contractAmountYuan) + '</td>'
        + '<td><span class="pill">' + esc(CTR_STATUS[c.status] || c.status) + '</span></td>'
        + '<td>' + riskPill + '</td>'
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
      '<div class="soft-panel" style="padding:12px 14px">'
      + '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px">'
      + '<strong style="font-size:13px">第 ' + m.seqNo + ' 期 · ' + esc(m.title) + '</strong>'
      + '<span class="tnum">' + fmtMoney(m.amountYuan) + '</span>'
      + '</div>'
      + '<div class="muted">' + esc(m.recognitionRule) + '</div>'
      + '<div style="display:flex;justify-content:space-between;align-items:center">'
      + '<span class="pill ' + (m.status === 'fulfilled' ? 'pill-ok' : '') + '">' + (m.status === 'fulfilled' ? '已交付 ' + esc(m.fulfilledAt || '') : '待交付') + '</span>'
      + (m.status === 'pending' ? '<button type="button" class="btn btn-sm" data-fulfill="' + esc(m.id) + '">确认已交付</button>' : '')
      + '</div></div>'
    ).join('') || '<div class="muted">暂无分期</div>';

    const fndHtml = d.findings.map((f) =>
      '<div class="soft-panel" style="padding:12px 14px">'
      + '<div style="display:flex;gap:6px;align-items:center">'
      + '<span class="pill">' + (f.agentDomain === 'legal' ? '法务' : '知产') + '</span>'
      + '<span class="pill ' + (f.severity === 'high' ? 'pill-bad' : '') + '">' + (f.severity === 'high' ? '高风险' : f.severity === 'medium' ? '中风险' : '待确认') + '</span>'
      + '</div>'
      + '<div style="font-size:12.5px">原文：<span style="background:var(--bad-bg);color:var(--bad);padding:1px 4px;border-radius:3px">' + esc(f.excerpt) + '</span></div>'
      + '<div style="font-size:13px">' + esc(f.note) + '</div>'
      + (f.suggestionFirm ? '<div class="muted">修改建议：' + esc(f.suggestionFirm) + '</div>' : '')
      + '</div>'
    ).join('') || '<div class="muted">尚未自查，点击下方按钮运行法务/知产提醒</div>';

    const html = '<div class="soft-panel"><div class="kv-grid">'
      + '<div class="kv-k">客户</div><div class="kv-v">' + esc(c.partyName) + '</div>'
      + '<div class="kv-k">合同金额</div><div class="kv-v tnum">' + fmtMoney(d.fourNumbers.contractAmountYuan) + '</div>'
      + '<div class="kv-k">已开票</div><div class="kv-v tnum">' + fmtMoney(d.fourNumbers.invoicedTotalYuan) + '</div>'
      + '<div class="kv-k">已收款</div><div class="kv-v tnum">' + fmtMoney(d.fourNumbers.collectedCashYuan) + '</div>'
      + '<div class="kv-k">还差没收</div><div class="kv-v tnum">' + fmtMoney(d.fourNumbers.outstandingReceivableYuan) + '</div>'
      + (c.contractNo ? '<div class="kv-k">合同编号</div><div class="kv-v mono">' + esc(c.contractNo) + '</div>' : '')
      + '</div></div>'
      + '<div style="display:flex;gap:8px">'
      + '<button type="button" class="btn btn-sm" id="btnRunLegal">查法务风险</button>'
      + '<button type="button" class="btn btn-sm" id="btnRunIp">查知产风险</button>'
      + '</div>'
      + '<div class="section-divider"><strong style="font-size:13px">分期交付与收款</strong>' + msHtml + '</div>'
      + '<div class="section-divider"><strong style="font-size:13px">风险提醒（绝不打绿灯）</strong>' + fndHtml + '</div>'
      + '<div class="note-line muted">' + d.notCoveredItems.map(esc).join('<br>') + '</div>'
      + (d.rawText ? '<details class="pro-details"><summary>查看合同原文（只读）</summary><div class="pro-details-body"><div class="raw-text">' + esc(d.rawText) + '</div></div></details>' : '');

    openDrawer(c.title, html, { wide: true, kind: 'contract' });

    document.getElementById('btnRunLegal').addEventListener('click', async () => {
      try {
        await api('/api/contracts/' + encodeURIComponent(c.id) + '/legal-review', { method: 'POST', body: '{}' });
        showToast('已完成法务检查');
        await refresh();
        await openContractDrawer(c.id);
      } catch (e) { showToast(translateErr(e.message)); }
    });
    document.getElementById('btnRunIp').addEventListener('click', async () => {
      try {
        await api('/api/contracts/' + encodeURIComponent(c.id) + '/ip-review', { method: 'POST', body: '{}' });
        showToast('已完成知产检查');
        await refresh();
        await openContractDrawer(c.id);
      } catch (e) { showToast(translateErr(e.message)); }
    });
    document.querySelectorAll('[data-fulfill]').forEach((b) => b.addEventListener('click', () => {
      const msId = b.dataset.fulfill;
      const today = new Date().toISOString().slice(0, 10);
      openModal(
        '确认这一期已交付',
        '<div class="muted">确认后将记录交付日期与纳税义务参考日。</div>'
          + '<div class="field-row"><label>交付日期</label><input id="ffDate" type="date" value="' + today + '"></div>'
          + '<div class="field-row"><label>验收备注</label><input id="ffRef" type="text" value="WEB-CONFIRM-' + today + '"></div>',
        '<button type="button" class="btn" data-cancel onclick="window.__closeModal()">取消</button>'
          + '<button type="button" class="btn btn-primary" id="confirmFulfillBtn">确认已交付</button>'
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
        } catch (e) { setModalError(translateErr(e.message)); }
      });
    }));
  }

  const VERIFY_CHANNEL_CN = {
    manual_official: '税局官网人工核对',
    tencent_cloud: '腾讯云',
  };

  function verifyPillHtml(inv, shortMode = true) {
    const ch = VERIFY_CHANNEL_CN[inv.verifyChannel] || '';
    const suffix = (!shortMode && ch) ? ' · ' + esc(ch) : '';
    if (inv.verifyState === 'valid') return '<span class="pill pill-ok">' + (shortMode ? '已验真' : '已验真有效') + suffix + '</span>';
    if (inv.verifyState === 'cancelled') return '<span class="pill pill-bad">' + (shortMode ? '已作废·禁' : '已作废（禁报销）') + suffix + '</span>';
    if (inv.verifyState === 'red_flushed') return '<span class="pill pill-bad">' + (shortMode ? '已红冲·禁' : '已红冲（禁报销）') + suffix + '</span>';
    if (inv.verifyState === 'mismatch') return '<span class="pill pill-bad">票面不符' + suffix + '</span>';
    if (inv.verifyState === 'error') return '<span class="pill pill-bad">验真异常</span>';
    return '<span class="pill">未验真</span>';
  }

  function copyTextSafe(text, label) {
    const done = () => showToast('已复制' + label + '：' + text);
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done).catch(() => {
        fallbackCopy(text);
        done();
      });
    } else {
      fallbackCopy(text);
      done();
    }
  }
  function fallbackCopy(text) {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.left = '-9999px';
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); } catch (_) {}
    document.body.removeChild(ta);
  }

  function openOfficialVerifyModal(inv) {
    const officialUrl = (state.bootstrap && state.bootstrap.verifierSettings && state.bootstrap.verifierSettings.officialVerifyUrl) || 'https://inv-veri.chinatax.gov.cn/';
    const copyRow = (label, val, key) => '<div class="copy-row">'
      + '<div class="copy-row-meta"><span class="muted" style="font-size:11.5px">' + esc(label) + '</span><span class="copy-row-val">' + esc(val || '—') + '</span></div>'
      + (val ? '<button type="button" class="btn btn-sm" data-copy-key="' + esc(key) + '">复制</button>' : '')
      + '</div>';
    const isTerminal = inv.verifyState === 'cancelled' || inv.verifyState === 'red_flushed';
    const curHistory = inv.verifyAt
      ? '<div class="note-line">上次核验：' + verifyPillHtml(inv, false) + ' · ' + esc(fmtLocalTime(inv.verifyAt)) + (inv.verifyNote ? '<div class="muted" style="margin-top:4px">' + esc(inv.verifyNote) + '</div>' : '') + '</div>'
      : '';
    openModal(
      '官网查验辅助（0 元免费 · 零外网请求）',
      '<div class="note-line">本工具绝不爬税局、不自动识别验证码。请您本人打开官方网址核对以下信息后，手动回填结果。' + (isTerminal ? '<br><strong>提示：</strong>当前为终态拦截，若确系误标，可通过下方按钮人工显式变更并留痕。' : '') + '</div>'
        + '<div class="soft-panel" style="flex-direction:row;align-items:center;justify-content:space-between;flex-wrap:wrap">'
        + '<div><div class="muted" style="font-size:11.5px">国家税务总局全国增值税发票查验平台</div><div class="mono" style="font-weight:600">' + esc(officialUrl) + '</div></div>'
        + '<a class="btn btn-primary btn-sm" href="' + esc(officialUrl) + '" target="_blank" rel="noopener noreferrer">打开税局官网</a>'
        + '</div>'
        + '<div style="display:flex;flex-direction:column;gap:8px">'
        + copyRow('发票号码', inv.invoiceNo || '', 'invoiceNo')
        + copyRow('开票日期', inv.issueDate || '', 'issueDate')
        + copyRow('不含税金额（元）', inv.totalExTaxYuan || '', 'exTax')
        + copyRow('价税合计（元，数电票必填）', inv.totalIncTaxYuan || '', 'incTax')
        + '</div>'
        + curHistory
        + '<div class="inline-form">'
        + '<div class="field-row"><label>核验人</label><input id="mvActor" type="text" value="local_owner"></div>'
        + '<div class="field-row"><label>备注（选填）</label><input id="mvNote" type="text" placeholder="如：官网已核对截图留存"></div>'
        + '</div>'
        + '<div style="display:flex;gap:8px;flex-wrap:wrap;padding-top:4px">'
        + '<button type="button" class="btn btn-sm btn-ok-solid" data-mv-state="valid">我已在税局官网核验有效</button>'
        + '<button type="button" class="btn btn-sm btn-bad-solid" data-mv-state="cancelled">标记已作废</button>'
        + '<button type="button" class="btn btn-sm btn-bad-solid" data-mv-state="red_flushed">标记已红冲</button>'
        + '<button type="button" class="btn btn-sm btn-danger" data-mv-state="mismatch">标记异常/不符</button>'
        + '</div>',
      '<button type="button" class="btn" data-cancel onclick="window.__closeModal()">关闭</button>',
      false
    );
    const valMap = {
      invoiceNo: inv.invoiceNo || '',
      issueDate: inv.issueDate || '',
      exTax: inv.totalExTaxYuan || '',
      incTax: inv.totalIncTaxYuan || '',
    };
    const labelMap = { invoiceNo: '发票号码', issueDate: '开票日期', exTax: '不含税金额', incTax: '价税合计' };
    document.querySelectorAll('#modalBody [data-copy-key]').forEach((b) => b.addEventListener('click', () => {
      const k = b.dataset.copyKey;
      copyTextSafe(valMap[k] || '', labelMap[k] || '');
    }));
    document.querySelectorAll('#modalBody [data-mv-state]').forEach((b) => b.addEventListener('click', async () => {
      const st = b.dataset.mvState;
      try {
        await api('/api/human/invoices/' + encodeURIComponent(inv.id) + '/verify-manual', {
          method: 'POST',
          body: JSON.stringify({
            state: st,
            actorId: document.getElementById('mvActor').value.trim() || 'local_owner',
            note: document.getElementById('mvNote').value.trim(),
          }),
        });
        if (st === 'cancelled' || st === 'red_flushed') state.selectedInvoices.delete(inv.id);
        closeModal();
        showToast(st === 'valid' ? '已记录官网核验有效' : '已更新状态并同步风控拦截');
        await refresh();
        const updated = (state.bootstrap && state.bootstrap.invoices || []).find((x) => x.id === inv.id);
        if (updated) openInvoiceDrawer(updated);
      } catch (e) { setModalError(translateErr(e.message)); }
    }));
  }

  function openVerifierSettingsDrawer() {
    const vs = (state.bootstrap && state.bootstrap.verifierSettings) || {
      mode: 'disabled', configured: false, hasTencentSecretId: false, hasTencentSecretKey: false,
      tencentSecretIdMasked: '', tencentSecretKeyMasked: '', tencentRegion: 'ap-guangzhou',
    };
    const hasSaved = Boolean(vs.hasTencentSecretId || vs.hasTencentSecretKey);
    const modeLabel = vs.mode === 'tencent_cloud'
      ? (vs.configured ? '腾讯云已启用' : '腾讯云未填密钥')
      : (hasSaved ? '已暂停（保留密钥）' : '默认关闭（零外发）');
    const html = '<div class="soft-panel" style="flex-direction:row;align-items:center;justify-content:space-between;flex-wrap:wrap">'
      + '<div><div class="muted" style="font-size:11.5px">当前查验通道</div><div style="font-weight:600;margin-top:2px">' + esc(modeLabel) + '</div></div>'
      + '<span class="pill ' + (vs.mode === 'tencent_cloud' && vs.configured ? 'pill-ok' : '') + '">' + (vs.mode === 'disabled' ? '零外发' : '官方白名单 HTTPS') + '</span>'
      + '</div>'
      + '<div class="note-line">密钥仅存于本机独立凭据文件（0600 权限），<strong>绝不写入</strong>数据库、导出表、档案袋或日志；严禁自定义地址防内网探测；AI 无权读写密钥。<br>当前支持 0 元官网核对与腾讯云自配 Key；阿里云通道将另案排期。</div>'
      + '<div id="verifierErrBox" class="note-line note-bad" style="display:none;font-weight:500"></div>'
      + '<div class="field-row"><label>查验模式</label>'
      + '<select id="vfMode">'
      + '<option value="disabled"' + (vs.mode === 'disabled' ? ' selected' : '') + '>默认关闭（0 元离线，使用官网核对辅助）</option>'
      + '<option value="tencent_cloud"' + (vs.mode === 'tencent_cloud' ? ' selected' : '') + '>腾讯云自配密钥（标准 TC3 签名）</option>'
      + '</select></div>'
      + '<div id="vfTencentBox" class="soft-panel" style="display:none">'
      + '<div style="font-weight:600;font-size:13px">腾讯云配置</div>'
      + '<div class="field-row"><label>SecretId ' + (vs.tencentSecretIdMasked ? '<span class="pill pill-ok" style="margin-left:6px">已保存：' + esc(vs.tencentSecretIdMasked) + '</span>' : '') + '</label><input id="vfTcId" type="text" placeholder="留空保留已保存密钥" autocomplete="off"></div>'
      + '<div class="field-row"><label>SecretKey ' + (vs.tencentSecretKeyMasked ? '<span class="pill pill-ok" style="margin-left:6px">已保存：' + esc(vs.tencentSecretKeyMasked) + '</span>' : '') + '</label><input id="vfTcKey" type="password" placeholder="留空保留已保存密钥" autocomplete="off"></div>'
      + '<div class="field-row"><label>地域</label><input id="vfTcRegion" type="text" value="' + esc(vs.tencentRegion || 'ap-guangzhou') + '"></div>'
      + '</div>'
      + '<div style="display:flex;gap:8px;flex-wrap:wrap;padding-top:4px">'
      + '<button type="button" class="btn btn-primary btn-sm" id="btnSaveVerifier">保存设置</button>'
      + '<button type="button" class="btn btn-sm" id="btnResetVerifier">恢复离线默认</button>'
      + '<button type="button" class="btn btn-danger btn-sm" id="btnClearVerifier">清空凭据</button>'
      + '</div>'
      + '<div class="muted" style="font-size:12px">「恢复离线默认」仅暂停外发并保留已存密钥；「清空凭据」将二次确认后彻底删除密钥文件。</div>';
    openDrawer('查验通道设置', html, { kind: 'verifier' });

    const syncBoxes = () => {
      document.getElementById('vfTencentBox').style.display = document.getElementById('vfMode').value === 'tencent_cloud' ? 'flex' : 'none';
    };
    const showErr = (msg) => {
      const el = document.getElementById('verifierErrBox');
      el.textContent = msg;
      el.style.display = msg ? 'block' : 'none';
    };
    document.getElementById('vfMode').addEventListener('change', syncBoxes);
    syncBoxes();

    document.getElementById('btnSaveVerifier').addEventListener('click', async () => {
      try {
        showErr('');
        const payload = {
          mode: document.getElementById('vfMode').value,
          tencentRegion: document.getElementById('vfTcRegion').value.trim(),
        };
        const tcId = document.getElementById('vfTcId').value.trim();
        const tcKey = document.getElementById('vfTcKey').value.trim();
        if (tcId) payload.tencentSecretId = tcId;
        if (tcKey) payload.tencentSecretKey = tcKey;
        await api('/api/human/verifier/settings', { method: 'POST', body: JSON.stringify(payload) });
        showToast('查验通道设置已保存');
        await refresh();
        openVerifierSettingsDrawer();
      } catch (e) { showErr(translateErr(e.message)); }
    });
    document.getElementById('btnResetVerifier').addEventListener('click', async () => {
      try {
        await api('/api/human/verifier/reset', { method: 'POST', body: '{}' });
        showToast('已切回离线默认（密钥已保留）');
        await refresh();
        openVerifierSettingsDrawer();
      } catch (e) { showErr(translateErr(e.message)); }
    });
    document.getElementById('btnClearVerifier').addEventListener('click', () => {
      openModal(
        '确认清空本机云查验凭据？',
        '<div class="note-line note-bad">清空后将删除本机凭据文件并切回离线默认模式；如需再次启用需重新填写密钥。</div>',
        '<button type="button" class="btn" data-cancel onclick="window.__closeModal()">取消</button>'
          + '<button type="button" class="btn btn-danger" id="confirmClearVerifierBtn">确认清空</button>'
      );
      document.getElementById('confirmClearVerifierBtn').addEventListener('click', async () => {
        try {
          await api('/api/human/verifier/clear', { method: 'POST', body: '{}' });
          closeModal();
          showToast('已清空本机凭据并恢复离线默认');
          await refresh();
          openVerifierSettingsDrawer();
        } catch (e) { setModalError(translateErr(e.message)); }
      });
    });
  }
  document.getElementById('btnVerifierSettings').addEventListener('click', openVerifierSettingsDrawer);

  function renderExpense(data) {
    const sel = document.getElementById('batchPartySelect');
    const prev = sel.value;
    sel.innerHTML = '<option value="">归属客户（可选）</option>' + data.customers.map((c) => '<option value="' + esc(c.id) + '">' + esc(c.name) + '</option>').join('');
    sel.value = prev;

    const vs = data.verifierSettings || { mode: 'disabled', configured: false };
    const modeTag = document.getElementById('verifierModeTag');
    if (modeTag) {
      modeTag.textContent = vs.mode === 'tencent_cloud' && vs.configured ? '· 腾讯云' : '· 离线';
    }

    const invBody = document.getElementById('invoiceTableBody');
    if (!data.invoices.length) {
      invBody.innerHTML = '<tr><td colspan="6" class="empty">暂无发票，拖入 XML 或点击「扫收票夹」</td></tr>';
    } else {
      invBody.innerHTML = data.invoices.map((i) => {
        const isParseExc = i.dedupNamespace === 'parse_exception';
        const isConflict = i.dedupNamespace === 'conflict_exception';
        const isBadRow = i.status === 'exception' || isParseExc || isConflict;
        const isBlockedVerify = i.verifyState === 'cancelled' || i.verifyState === 'red_flushed';
        if (isBlockedVerify) state.selectedInvoices.delete(i.id);
        const selectable = !isBadRow && !isBlockedVerify && (i.docType === 'einvoice_in' || i.docType === 'expense_receipt') && !i.batchId;
        const checked = state.selectedInvoices.has(i.id);

        const vendorText = isParseExc
          ? '损坏的 XML 文件'
          : isConflict
            ? (i.sellerName ? i.sellerName + '（冲突）' : '冲突票据')
            : (i.sellerName || '未标注开票方');
        const typeShort = isParseExc ? '坏票' : isConflict ? '冲突' : (DIR_SHORT[i.docType] || '发票');
        const statusPill = isParseExc
          ? '<span class="pill pill-bad">坏票</span>'
          : isConflict
            ? '<span class="pill pill-bad">冲突</span>'
            : i.verifyState === 'cancelled'
              ? '<span class="pill pill-bad">已作废·禁</span>'
              : i.verifyState === 'red_flushed'
                ? '<span class="pill pill-bad">已红冲·禁</span>'
                : i.verifyState === 'mismatch'
                  ? '<span class="pill pill-bad">票面不符</span>'
                  : i.verifyState === 'error'
                    ? '<span class="pill pill-bad">验真异常</span>'
                    : i.titleMismatch
                      ? '<span class="pill pill-bad">抬头不对</span>'
                      : i.verifyState === 'valid'
                        ? '<span class="pill pill-ok">已验真</span>'
                        : i.status === 'matched'
                          ? '<span class="pill pill-ok">已报销</span>'
                          : i.isPaperInvoice
                            ? '<span class="pill">纸质</span>'
                            : '<span class="pill">待核对</span>';

        const checkCell = selectable
          ? '<input type="checkbox" class="inv-cb" data-id="' + esc(i.id) + '"' + (checked ? ' checked' : '') + '>'
          : (isBlockedVerify ? '<span class="pill pill-bad" style="padding:1px 6px;font-size:11px" title="已作废/已红冲，禁止勾选报销">禁</span>' : '');

        return '<tr class="clickable' + (isBlockedVerify ? ' row-blocked' : '') + '" data-inv-id="' + esc(i.id) + '">'
          + '<td onclick="event.stopPropagation()">' + checkCell + '</td>'
          + '<td title="' + esc(vendorText) + '"><strong>' + esc(vendorText) + '</strong></td>'
          + '<td class="tnum" style="color:var(--text-2)">' + esc(i.issueDate || '—') + '</td>'
          + '<td style="color:var(--text-2)">' + esc(typeShort) + '</td>'
          + '<td class="num">' + (isParseExc ? '—' : fmtMoney(i.totalIncTaxYuan)) + '</td>'
          + '<td>' + statusPill + '</td>'
          + '</tr>';
      }).join('');

      invBody.querySelectorAll('.inv-cb').forEach((cb) => cb.addEventListener('change', () => {
        if (cb.checked) state.selectedInvoices.add(cb.dataset.id);
        else state.selectedInvoices.delete(cb.dataset.id);
        updateBatchBar();
      }));
      invBody.querySelectorAll('tr.clickable').forEach((tr) => tr.addEventListener('click', () => {
        if (String(window.getSelection())) return;
        const inv = data.invoices.find((x) => x.id === tr.dataset.invId);
        if (inv) openInvoiceDrawer(inv);
      }));
    }
    updateBatchBar();

    const batchBody = document.getElementById('batchTableBody');
    if (!data.expenseBatches.length) {
      batchBody.innerHTML = '<tr><td colspan="4" class="empty">暂无费用包</td></tr>';
    } else {
      batchBody.innerHTML = data.expenseBatches.map((b) => {
        const opHtml = b.status === 'draft'
          ? '<button type="button" class="btn btn-sm" data-reimburse="' + esc(b.id) + '">一键记支出</button>'
          : b.status === 'reimbursed'
            ? '<span class="pill pill-ok">已记支出</span>'
            : '<span class="muted">已放弃</span>';
        return '<tr class="clickable" data-batch-row="' + esc(b.id) + '">'
          + '<td title="' + esc(b.title) + '"><strong>' + esc(b.title) + '</strong></td>'
          + '<td style="color:var(--text-2)" title="' + esc(b.partyName || '公司公共') + '">' + esc(b.partyName || '公司公共') + '</td>'
          + '<td class="num">' + fmtMoney(b.totalIncTaxYuan) + '</td>'
          + '<td onclick="event.stopPropagation()">' + opHtml + '</td>'
          + '</tr>';
      }).join('');
      bindActionButtons(batchBody, data);
      batchBody.querySelectorAll('tr.clickable').forEach((tr) => tr.addEventListener('click', () => {
        if (String(window.getSelection())) return;
        const b = data.expenseBatches.find((x) => x.id === tr.dataset.batchRow);
        if (b) openBatchDrawer(b, data);
      }));
    }
  }

  function openInvoiceDrawer(inv) {
    const isParseExc = inv.dedupNamespace === 'parse_exception';
    const isConflict = inv.dedupNamespace === 'conflict_exception';
    const isBadRow = inv.status === 'exception' || isParseExc || isConflict;
    const isBlockedVerify = inv.verifyState === 'cancelled' || inv.verifyState === 'red_flushed';
    const vs = (state.bootstrap && state.bootstrap.verifierSettings) || { mode: 'disabled', configured: false };
    const onlineEnabled = vs.mode === 'tencent_cloud' && Boolean(vs.configured);

    const verifySection = isBadRow ? '' : (
      '<div class="section-divider">'
      + '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px">'
      + '<strong style="font-size:13px">发票真伪查验</strong>'
      + verifyPillHtml(inv, false)
      + '</div>'
      + (inv.verifyAt
          ? '<div class="muted" style="font-size:12px">最近查验：' + esc(fmtLocalTime(inv.verifyAt)) + (inv.verifyNote ? '<br>' + esc(inv.verifyNote) : '') + (inv.verifyReceiptHash ? '<br>回执哈希：<span class="mono">' + esc(inv.verifyReceiptHash.slice(0, 16)) + '…</span>' : '') + '</div>'
          : '<div class="muted" style="font-size:12px">尚未做来源验真。建议用 0 元官网核对或自配腾讯云验真后再归档。</div>')
      + '<div style="display:flex;gap:8px;flex-wrap:wrap">'
      + '<button type="button" class="btn btn-sm" id="btnDrawerOfficialVerify">官网查验辅助</button>'
      + '<button type="button" class="btn btn-sm" id="btnDrawerOnlineVerify"'
        + (isBlockedVerify
            ? ' disabled title="已作废/已红冲为终态，如需解除请通过「官网查验辅助」人工复核"'
            : (onlineEnabled ? '' : ' disabled title="请先在「查验通道」配置腾讯云密钥"'))
        + '>在线验真</button>'
      + '</div></div>'
    );

    const html = (isBlockedVerify ? '<div class="note-line note-bad"><strong>终态拦截：</strong>此发票' + (inv.verifyState === 'cancelled' ? '已作废' : '已红冲') + '，已硬禁止打包报销与新建记账草稿；如需解除请走「官网查验辅助」人工显式复核。</div>' : '')
      + (isBadRow && inv.exceptionReason ? '<div class="note-line note-bad"><strong>隔离原因：</strong>' + esc(inv.exceptionReason) + '</div>' : '')
      + (inv.titleMismatch ? '<div class="note-line note-bad"><strong>抬头不符：</strong>' + esc(inv.titleMismatchReason || '购买方抬头与本公司不一致') + '</div>' : '')
      + (inv.isPaperInvoice ? '<div class="note-line">纸质发票请另行妥善保存纸质原件。</div>' : '')
      + '<div class="soft-panel"><div class="kv-grid">'
      + '<div class="kv-k">发票号码</div><div class="kv-v mono">' + esc(inv.invoiceNo || '无有效票号') + '</div>'
      + '<div class="kv-k">开票日期</div><div class="kv-v tnum">' + esc(inv.issueDate || '—') + '</div>'
      + '<div class="kv-k">开票方</div><div class="kv-v">' + esc(inv.sellerName || '—') + '</div>'
      + '<div class="kv-k">购买方抬头</div><div class="kv-v">' + esc(inv.buyerName || '—') + '</div>'
      + '<div class="kv-k">不含税</div><div class="kv-v tnum">' + fmtMoney(inv.totalExTaxYuan) + '</div>'
      + '<div class="kv-k">税额</div><div class="kv-v tnum">' + fmtMoney(inv.totalTaxYuan) + '</div>'
      + '<div class="kv-k">价税合计</div><div class="kv-v tnum" style="font-weight:600">' + fmtMoney(inv.totalIncTaxYuan) + '</div>'
      + '<div class="kv-k">归属客户</div><div class="kv-v">' + esc(inv.partyName || '未关联') + '</div>'
      + (inv.sha256 ? '<div class="kv-k">原件哈希</div><div class="kv-v mono">' + esc(inv.sha256.slice(0, 24)) + '…</div>' : '')
      + '</div></div>'
      + verifySection
      + (isBadRow && !inv.batchId ? '<div><button type="button" class="btn btn-danger btn-sm" id="btnDrawerRemoveExc">移出异常记录</button></div>' : '');
    openDrawer(isParseExc ? '坏票详情（已隔离）' : (inv.sellerName || '发票详情'), html, { kind: 'invoice' });

    const ovOfficialBtn = document.getElementById('btnDrawerOfficialVerify');
    if (ovOfficialBtn) {
      ovOfficialBtn.addEventListener('click', () => openOfficialVerifyModal(inv));
    }
    const ovOnlineBtn = document.getElementById('btnDrawerOnlineVerify');
    if (ovOnlineBtn) {
      ovOnlineBtn.addEventListener('click', async () => {
        const invNo = inv.invoiceNo || '';
        const isAllDigital = /^[0-9]{20}$/.test(invNo);
        const isSpecial = inv.invoiceKind === 'special' || inv.invoiceKind === 'red_special';
        const runOnline = async (extra = {}) => {
          ovOnlineBtn.disabled = true;
          const oldTxt = ovOnlineBtn.textContent;
          ovOnlineBtn.textContent = '验真中…';
          try {
            const res = await api('/api/human/invoices/' + encodeURIComponent(inv.id) + '/verify-online', {
              method: 'POST',
              body: JSON.stringify(Object.assign({ actorId: 'local_owner' }, extra)),
            });
            const st = res.receipt && res.receipt.state;
            showToast(st === 'valid' ? '在线验真通过' : ((res.receipt && res.receipt.summary) || '已完成在线验真'));
            await refresh();
            const updated = ((state.bootstrap && state.bootstrap.invoices) || []).find((x) => x.id === inv.id);
            if (updated) openInvoiceDrawer(updated);
          } catch (e) {
            showToast(translateErr(e.message));
            ovOnlineBtn.disabled = false;
            ovOnlineBtn.textContent = oldTxt;
          }
        };
        if (!isAllDigital && !isSpecial) {
          openModal(
            '在线验真 · 补全传统发票要素',
            '<div class="note-line">当前为 8 位传统普通发票（<code>' + esc(invNo) + '</code>）。腾讯云核验要求填写<strong>校验码后 6 位</strong>。</div>'
              + '<div class="inline-form">'
              + '<div class="field-row"><label>发票代码（选填）</label><input id="ovInvCode" type="text" placeholder="10 或 12 位数字"></div>'
              + '<div class="field-row"><label>校验码后 6 位（必填）*</label><input id="ovCheckCode" type="text" maxlength="6" placeholder="如：123456"></div>'
              + '</div>',
            '<button type="button" class="btn" data-cancel onclick="window.__closeModal()">取消</button>'
              + '<button type="button" class="btn btn-primary" id="confirmOnlineVerifyBtn">发起在线验真</button>',
            false
          );
          document.getElementById('confirmOnlineVerifyBtn').addEventListener('click', async () => {
            const cc = document.getElementById('ovCheckCode').value.trim();
            if (!/^[0-9A-Za-z]{6}$/.test(cc)) {
              setModalError('请输入 6 位校验码后 6 位（字母或数字）');
              return;
            }
            const ic = document.getElementById('ovInvCode').value.trim();
            closeModal();
            await runOnline({ invoiceCode: ic, checkCode: cc });
          });
          return;
        }
        await runOnline({});
      });
    }
    const rmBtn = document.getElementById('btnDrawerRemoveExc');
    if (rmBtn) {
      rmBtn.addEventListener('click', () => {
        openModal(
          '移出异常记录',
          '<div class="muted">将移除这条隔离记录及其对应的损坏 XML 文件，不影响任何正常发票。</div>',
          '<button type="button" class="btn" data-cancel onclick="window.__closeModal()">取消</button>'
            + '<button type="button" class="btn btn-danger" id="confirmRmExcBtn">确认移出</button>'
        );
        document.getElementById('confirmRmExcBtn').addEventListener('click', async () => {
          try {
            await api('/api/human/invoices/' + encodeURIComponent(inv.id) + '/remove-exception', {
              method: 'POST', body: JSON.stringify({ actorId: 'local_owner' }),
            });
            closeModal();
            closeDrawer();
            showToast('已移出异常记录并清理文件');
            await refresh();
          } catch (e) { setModalError(translateErr(e.message)); }
        });
      });
    }
  }

  function openBatchDrawer(b, data) {
    const html = '<div class="soft-panel"><div class="kv-grid">'
      + '<div class="kv-k">归属客户</div><div class="kv-v">' + esc(b.partyName || '公司公共') + '</div>'
      + '<div class="kv-k">发票张数</div><div class="kv-v tnum">' + b.itemCount + ' 张</div>'
      + '<div class="kv-k">不含税</div><div class="kv-v tnum">' + fmtMoney(b.totalExTaxYuan) + '</div>'
      + '<div class="kv-k">合计金额</div><div class="kv-v tnum" style="font-weight:600">' + fmtMoney(b.totalIncTaxYuan) + '</div>'
      + '<div class="kv-k">状态</div><div class="kv-v">' + (b.status === 'reimbursed' ? '已记支出' : b.status === 'voided' ? '已放弃' : '待确认') + '</div>'
      + (b.reimbursedAt ? '<div class="kv-k">入账时间</div><div class="kv-v tnum">' + esc(fmtLocalTime(b.reimbursedAt)) + '</div>' : '')
      + '</div></div>'
      + (b.titleMismatchCount > 0 ? '<div class="note-line note-bad">包含 ' + b.titleMismatchCount + ' 张抬头不符发票，入账前需勾选红字确认。</div>' : '')
      + '<div class="muted">包含票号：' + esc((b.invoiceNos || []).join('、') || '—') + '</div>'
      + (b.status === 'draft' ? '<div style="display:flex;gap:8px"><button type="button" class="btn btn-primary btn-sm" data-reimburse="' + esc(b.id) + '">一键记支出</button><button type="button" class="btn btn-sm" data-void-batch="' + esc(b.id) + '">放弃这笔</button></div>' : '');
    openDrawer(b.title, html, { kind: 'batch' });
    bindActionButtons(document.getElementById('drawerBody'), data);
  }

  function updateBatchBar() {
    const cnt = state.selectedInvoices.size;
    document.getElementById('selectedInvCount').textContent = String(cnt);
    document.getElementById('batchBar').classList.toggle('open', cnt > 0);
  }

  function renderErp(data) {
    const s = data.summary;
    document.getElementById('erpKpis').innerHTML = [
      ['签了合同', fmtMoney(s.contractAmountYuan)],
      ['还差没收', fmtMoney(s.outstandingReceivableYuan)],
      ['已开票', fmtMoney(s.invoicedTotalYuan)],
      ['已收款', fmtMoney(s.collectedCashYuan)],
    ].map(([l, v]) => '<div><div class="metric-label">' + esc(l) + '</div><div class="metric-val">' + esc(v) + '</div></div>').join('');

    const allPosted = data.postedEntries || [];
    const withdrawnCount = allPosted.filter((e) => e.withdrawn).length;
    const toggleLbl = document.getElementById('withdrawnToggleLabel');
    if (toggleLbl) {
      toggleLbl.textContent = withdrawnCount > 0 ? '显示已撤回 (' + withdrawnCount + ')' : '显示已撤回';
    }
    const visiblePosted = state.showWithdrawn ? allPosted : allPosted.filter((e) => !e.withdrawn);
    const pBody = document.getElementById('postedTableBody');
    if (!visiblePosted.length) {
      pBody.innerHTML = '<tr><td colspan="4" class="empty">暂无生效中的收支流水</td></tr>';
      return;
    }
    const openPeriodSet = new Set((data.openPeriods || []).map((p) => p.period));
    pBody.innerHTML = visiblePosted.map((e) => {
      const canUndo = !e.withdrawn && openPeriodSet.has(e.period);
      const opHtml = canUndo
        ? '<button type="button" class="btn-text" style="padding:3px 6px;font-size:12.5px" data-reverse-entry="' + esc(e.entryId) + '" data-period="' + esc(e.period) + '" data-desc="' + esc(e.displayTitle || e.description) + '">撤回重记</button>'
        : '<span class="muted">' + (e.withdrawn ? '已撤回' : '已封存') + '</span>';
      const amtColor = e.amountTone === 'in' ? 'var(--ok)' : (e.amountTone === 'out' ? 'var(--ink)' : 'var(--ink)');
      const amtPrefix = e.amountTone === 'in' ? '+' : (e.amountTone === 'out' ? '−' : '');
      const titleText = e.displayTitle || e.description;
      return '<tr class="clickable' + (e.withdrawn ? ' withdrawn' : '') + '" data-entry-id="' + esc(e.entryId) + '">'
        + '<td class="tnum" style="color:var(--text-2)">' + esc(e.entryDate) + '</td>'
        + '<td title="' + esc(titleText) + '"><strong>' + esc(titleText) + '</strong></td>'
        + '<td class="num" style="color:' + amtColor + '">' + amtPrefix + fmtMoney(e.totalYuan || '0') + '</td>'
        + '<td style="text-align:right" onclick="event.stopPropagation()">' + opHtml + '</td>'
        + '</tr>';
    }).join('');

    pBody.querySelectorAll('tr.clickable').forEach((tr) => tr.addEventListener('click', () => {
      if (String(window.getSelection())) return;
      const e = allPosted.find((x) => x.entryId === tr.dataset.entryId);
      if (e) openEntryDrawer(e);
    }));
    pBody.querySelectorAll('[data-reverse-entry]').forEach((btn) => btn.addEventListener('click', () => {
      openReverseModal(btn.dataset.reverseEntry, btn.dataset.period, btn.dataset.desc);
    }));
  }

  function openEntryDrawer(e) {
    const html = '<div class="soft-panel"><div class="kv-grid">'
      + '<div class="kv-k">日期</div><div class="kv-v tnum">' + esc(e.entryDate) + '</div>'
      + '<div class="kv-k">所属季度</div><div class="kv-v tnum">' + esc(e.period) + '</div>'
      + '<div class="kv-k">金额</div><div class="kv-v tnum" style="font-weight:600">' + fmtMoney(e.totalYuan || '0') + '</div>'
      + '<div class="kv-k">状态</div><div class="kv-v">' + (e.withdrawn ? '已撤回/冲正记录' : '已记账防误改锁定') + '</div>'
      + '<div class="kv-k">确认时间</div><div class="kv-v tnum">' + esc(fmtLocalTime(e.postedAt) || '—') + '</div>'
      + '<div class="kv-k">确认方式</div><div class="kv-v">本地人工确认</div>'
      + '</div></div>'
      + traceHintHtml(e.entryId)
      + proEntryDetailsHtml(e);
    openDrawer(e.displayTitle || e.description, html, { kind: 'entry' });
  }

  function openReverseModal(eid, per, desc) {
    const today = new Date().toISOString().slice(0, 10);
    openModal(
      '撤回重记',
      '<div class="note-line">撤回后后台自动留存平衡冲正与审计记录，前台默认隐藏让账本清爽；如已开数电票，请另行在电子税务局处理红票。</div>'
        + '<div class="soft-panel"><div class="muted">原事项：' + esc(desc) + '</div></div>'
        + '<div class="field-row"><label>撤回原因 *</label><input id="revReason" type="text" value="金额或分类有误，撤回重记"></div>'
        + '<div class="inline-form">'
        + '<div class="field-row"><label>所属季度</label><input id="revPeriod" type="text" value="' + esc(per) + '"></div>'
        + '<div class="field-row"><label>撤回日期</label><input id="revDate" type="date" value="' + today + '"></div>'
        + '</div>',
      '<button type="button" class="btn" data-cancel onclick="window.__closeModal()">取消</button>'
        + '<button type="button" class="btn btn-danger" id="confirmReverseBtn">确认撤回</button>'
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
        showToast('已撤回并在前台隐藏');
        await refresh();
      } catch (e) { setModalError(translateErr(e.message)); }
    });
  }

  /* ===== Top-level Controls ===== */
  document.getElementById('toggleShowWithdrawn').addEventListener('change', (e) => {
    state.showWithdrawn = Boolean(e.target.checked);
    if (state.bootstrap) renderErp(state.bootstrap);
  });
  document.getElementById('crmSearch').addEventListener('input', () => {
    if (state.bootstrap) renderCrm(state.bootstrap);
  });

  document.getElementById('btnNewCustomer').addEventListener('click', () => {
    openModal(
      '新建客户',
      '<div class="field-row"><label>客户名称 *</label><input id="ncName" type="text" placeholder="如：示例客户科技有限公司"></div>'
        + '<div class="inline-form">'
        + '<div class="field-row"><label>税号</label><input id="ncTax" type="text"></div>'
        + '<div class="field-row"><label>联系人</label><input id="ncContact" type="text"></div>'
        + '</div>'
        + '<div class="field-row"><label>别名（逗号分隔，自动查重）</label><input id="ncAlias" type="text" placeholder="简称, 英文名"></div>'
        + '<div class="field-row"><label>阶段</label><select id="ncStage"><option value="lead">线索</option><option value="active">跟进中</option><option value="won">已签约</option></select></div>',
      '<button type="button" class="btn" data-cancel onclick="window.__closeModal()">取消</button>'
        + '<button type="button" class="btn btn-primary" id="saveNewCustomerBtn">创建</button>',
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
      } catch (e) { setModalError(translateErr(e.message)); }
    });
  });

  document.getElementById('btnNewContract').addEventListener('click', () => {
    const customers = (state.bootstrap && state.bootstrap.customers) || [];
    if (!customers.length) { showToast('请先新建客户'); return; }
    openModal(
      '新建合同',
      '<div class="field-row"><label>客户 *</label><select id="nctrParty">' + customers.map((c) => '<option value="' + esc(c.id) + '">' + esc(c.name) + '</option>').join('') + '</select></div>'
        + '<div class="field-row"><label>合同名称 *</label><input id="nctrTitle" type="text" placeholder="如：软件咨询服务合同"></div>'
        + '<div class="inline-form">'
        + '<div class="field-row"><label>金额（元）*</label><input id="nctrAmt" type="text" placeholder="50000.00"></div>'
        + '<div class="field-row"><label>状态</label><select id="nctrStatus"><option value="draft">草稿</option><option value="signed">已签约</option></select></div>'
        + '</div>'
        + '<div class="field-row"><label>首期交付节点（可选）</label><input id="nctrMsTitle" type="text" placeholder="如：一期验收交付"></div>'
        + '<div class="field-row"><label>合同原文（供法务/知产提醒，仅本机保存）</label><textarea id="nctrRaw" placeholder="粘贴合同文本"></textarea></div>',
      '<button type="button" class="btn" data-cancel onclick="window.__closeModal()">取消</button>'
        + '<button type="button" class="btn btn-primary" id="saveNewCtrBtn">保存</button>',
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
      } catch (e) { setModalError(translateErr(e.message)); }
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
        showToast(file.name + '：' + translateErr(e.message));
      }
    }
    const parts = ['新入池 ' + ok + ' 张'];
    if (dedup > 0) parts.push('已去重跳过 ' + dedup + ' 张');
    if (warn > 0) parts.push('需排查 ' + warn + ' 张');
    showToast('已处理：' + parts.join('，'));
    fi.value = '';
    await refresh();
  }

  document.getElementById('btnScanMail').addEventListener('click', async () => {
    try {
      const res = await api('/api/invoices/scan-mail', { method: 'POST', body: '{}' });
      showToast('扫描完成：入池 ' + res.ingested + ' 张，去重 ' + res.mergedDuplicates + ' 张');
      await refresh();
    } catch (e) { showToast(translateErr(e.message)); }
  });

  document.getElementById('btnAddPaper').addEventListener('click', () => {
    openModal(
      '登记纸质发票',
      '<div class="note-line">纸质发票请另行保留原件，打包档案时会自动提醒。</div>'
        + '<div class="inline-form">'
        + '<div class="field-row"><label>发票号码 *</label><input id="ppNo" type="text"></div>'
        + '<div class="field-row"><label>日期 *</label><input id="ppDate" type="date" value="' + new Date().toISOString().slice(0, 10) + '"></div>'
        + '</div>'
        + '<div class="inline-form">'
        + '<div class="field-row"><label>开票方 *</label><input id="ppSeller" type="text"></div>'
        + '<div class="field-row"><label>购买方抬头 *</label><input id="ppBuyer" type="text"></div>'
        + '</div>'
        + '<div class="inline-form">'
        + '<div class="field-row"><label>不含税金额 *</label><input id="ppEx" type="text" placeholder="100.00"></div>'
        + '<div class="field-row"><label>税额</label><input id="ppTax" type="text" value="0.00"></div>'
        + '</div>',
      '<button type="button" class="btn" data-cancel onclick="window.__closeModal()">取消</button>'
        + '<button type="button" class="btn btn-primary" id="savePaperBtn">登记</button>',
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
      } catch (e) { setModalError(translateErr(e.message)); }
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
      showToast('已打包，点击费用包「一键记支出」或右上角待确认');
      await refresh();
    } catch (e) { showToast(translateErr(e.message)); }
  });

  async function refresh(autoCloseTodoIfEmpty = false) {
    try {
      const data = await api('/api/bootstrap');
      renderAll(data);
      if (state.openDrawerKind === 'todo') {
        openTodoDrawer(autoCloseTodoIfEmpty);
      } else if (state.openDrawerKind === 'archive') {
        openArchiveDrawer();
      }
    } catch (e) {
      showToast('加载失败：' + translateErr(e.message));
    }
  }

  function connectSse() {
    const es = new EventSource('/api/events');
    es.addEventListener('update', () => { refresh(); });
    es.onerror = () => {
      document.getElementById('todoPillText').textContent = '重连中…';
    };
  }

  refresh();
  connectSse();
})();
</script>
</body>
</html>`;
}
