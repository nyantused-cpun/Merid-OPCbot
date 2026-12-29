# Merid-OPCbot

面向 **OPC（一人公司 / 一人有限公司）** 的完整版单机一体化工作台：**CRM 客户与净利活表 + 合同与法务/知产联动 + 费控发票池与邮箱收票 + 无头 ERP 账本与个人单套制就绪电子会计档案 + 模块化 `stdio` MCP 与 3 份 `SKILL.md`**（v0.2.0）。

> **许可证口径声明**：本仓库采用 [`MITNC-1.1`](./LICENSE)（`SPDX-License-Identifier: LicenseRef-MITNC-1.1`），对外准确表述为 **「公开源码 / Source-Available」**（**不是** OSI 认证开源许可证，也不是禁止商用）。如政企客户需要书面替代开源授权（如 `MIT` / `Apache-2.0`），仅覆盖版权持有人拥有完整版权且有权再许可的自有组件，并须先行核清贡献者再许可权及 `NOTICE` 中的第三方依赖条款；另行授权不改变公开仓本身的许可证性质。
>
> **合规与隔离声明**：本仓库物理独立，**零运行时第三方 npm 依赖**、**默认零网络外发**、**零外部大模型强依赖**、**零遥测与自动发信**。所有内置示例合同、数电票 XML 与税号均为**合成测试数据**。软件仅提供确定性估算、结构自检与自查辅助，**不替代**持牌代理记账、律师意见、专利/商标代理或电子税务局官方查验/申报。

---

## 一、环境前置条件

- **Node.js `>= 24.0.0`**（使用 Node 24 内置 `node:sqlite`、`node:test`、`node:crypto`、`node:http`，**无需 Docker、PostgreSQL、Python 或 C++ 编译**）
- **零运行时依赖**：`package.json` 的 `dependencies` 为空；仅开发期编译与类型检查使用 `typescript` 和 `@types/node`

---

## 二、快速启动（本地 4 活表 + 3 分钟离线演示）

```bash
npm install          # 仅安装开发依赖 typescript / @types/node
npm run build        # 编译 TypeScript 至 dist/
npm run demo         # 无网络/无模型跑通完整闭环（CRM → 合同/法务/知产 → 发票池费用包 → ERP过账核销 → 档案袋 → 备份还原）
npm test             # 运行全部回归与完整版新增自动化测试
npm run ui           # 启动本地 4 活表网页（仅监听 127.0.0.1:3721，自动打开默认浏览器）
```

统一 `bin` 命令（本仓尚未发布 npm，克隆编译后请用 `node dist/src/cli.js ...` 或 `npm link` 后直接用 `opcbot`）：

```bash
node dist/src/cli.js ui [--data-dir ./data] [--port 3721] [--open]
node dist/src/cli.js mcp [--data-dir ./data] [--modules=crm,contract,expense,erp,trace]
node dist/src/cli.js install-skills [--target ~/.agents/skills]
node dist/src/cli.js demo [--keep]
node dist/src/cli.js set-profile --legal-name <公司名> [--tax-id <税号>] [--taxpayer-type small_scale|general]
node dist/src/cli.js ensure-period [--date YYYY-MM-DD]
node dist/src/cli.js set-inbox-dir <本地白名单收票文件夹>
node dist/src/cli.js scan-mail [--folder <maildir>] [--data-dir ./data]
node dist/src/cli.js archive --month YYYY-MM [--data-dir ./data]
```

> **安全边界如实说明**：`stdio` MCP 进程在物理上**不注册、不暴露**任何过账、核销、报销、作废、关账、冲正或档案归档工具。本地网页服务（`127.0.0.1`）通过 `Host` 白名单、`Origin` 校验、`Sec-Fetch-Site` 拦截跨站请求与会话随机 `X-OPC-CSRF` 令牌防御浏览器跨站伪造；但在同一台电脑、同一系统用户下具有本机网络权限的任意进程仍可访问 `127.0.0.1`（如遇更高隔离要求，请使用独立系统账户运行或仅通过 CLI `--confirm-human` 执行）。

---

## 三、五大核心模块（「单包统一底盘 × 4 张 0ms 本地活表」）

1. **CRM 客户活表**：名称/别名/税号自动查重防重复建卡；法定开票抬头、联系人、合作阶段、沟通时间线；保留 `source: 'human' | 'doc' | 'ai'` 人工确权字段锁（AI 写异值只记冲突待确认，绝不静默覆盖人工确认字段）；自动聚合单客户「合同总额 / 已确认收入 / 已收款 / 已报销费用 → **真实净利**」。
2. **合同管理活表 + 法务/知产联动**：关联 CRM 客户、多期里程碑计划、履约确认、回款进度；详情抽屉直挂 **法务（CLO）** 原文红/黄风险（不打绿灯、不自动改原文、列出未覆盖项）与 **知产（IP）** 背景 IP 防买断提示 + 软著/商标自查清单。
3. **费控发票池与只读邮箱收票**：本地网页拖拽上传数电票 XML（保留官方 XML 原件与 SHA-256，兼容 `CN-EINV-XML-V1` 及常见真实数电票标签映射；坏票/XXE/未知格式入异常队列）；内置零依赖**只读本地邮件夹 `.eml`/`.xml` 扫描器**与可选**只读 IMAP（`EXAMINE`）适配器**（绝不硬编码凭据）；票号硬防重、购买方开票抬头与本主体不符高亮预警、纸质票单独标注；勾选关联客户成费用包草稿 → 人工确认「标记已报销」推送 ERP 分录草稿。当前支持 0 元税局官网核对辅助与可选腾讯云自配 Key 自动验真（默认关闭零外发）；阿里云通道将另案排期。
4. **无头 ERP 四数确认台 + 单套制就绪电子会计档案袋 + 兼容导出**：
   - 完整保留 6 条 P0 硬约束（四数分离、SQLite 触发器不可改账、`bigint` 整数分、2026 小规模增值税 30 万/500 万规则、MCP 物理隔离过账/核销/关账/冲正/报销/作废、一主体一库 WAL + 短 `BEGIN IMMEDIATE` 锁）。
   - **封存期与跨期更正规则**：已封存历史季度账目物理硬锁、原记录纹丝不动；如后续发现历史封存期需要会计更正，允许在**后续未封存季度**做一笔全额跨期红冲更正分录（保留完整审计链，不改写历史封存账与原纳税所属期）。
   - **月度电子会计档案袋**：一键归集业务单据、数电票原始 XML、已过账凭证、人工确认审计日志与 SHA-256 防篡改索引清单，输出《四性自检报告》（真实性 / 完整性 / 可用性 / 安全性，建议冷备 30 年），并明确标注：
     > 「已完成结构完整性与防篡改自检；正式执行单套制不留纸质件前，需确保原件来自电子税务局数字账户或经官方查验通道验真；纸质发票单独标注需另存纸质原件。」
   - **兼容导出**：防 CSV 公式注入的 **Excel 兼容账表（UTF-8 BOM CSV）** + **结构化 Markdown 汇总**。
5. **极简暖纸面本地网页**：纯本地单页应用（零外部 CDN/字体外链、`127.0.0.1` 专属监听、`Host`/`Origin` + 会话 `X-OPC-CSRF` 防跨站伪造、SSE 实时感知外部 MCP 写入亮红点）。

---

## 四、CLI、本地网页与 `stdio` MCP 隔离边界

| 能力 | 本地网页（`127.0.0.1`） / CLI | `stdio` MCP（供 AI 客户端调用） |
| --- | :---: | :---: |
| CRM 客户列表 / 单客户净利 / 建客查重 / 提议改字段（尊重人工锁）/ 时间线 | ✅ | ✅（`--modules=crm`） |
| 合同台账 / 建合同草稿 / 法务自查 / 知产自查 / 软著与商标清单 | ✅ | ✅（`--modules=contract`） |
| 发票池查询 / 扫描白名单收票文件夹（`expense_scan_inbox_dir`）/ 受控 `import_id` 解析 XML / 生成费用包草稿 | ✅（网页支持拖拽上传） | ✅（`--modules=expense`，严禁任意路径） |
| 2026 小规模开票要素建议（`tax_period`: `YYYY-Qn` / `YYYY-MM`）/ 500 万滚动提醒 | 仅库/演示 | ✅（`--modules=erp`） |
| 创建复式记账草稿（`draft`） | 仅库/演示 | ✅（`--modules=erp`，严禁 `confirmed_by`） |
| 四数分离摘要 / 缺账覆盖检查（含待人工确认草稿的完整科目与金额明细，未履约合同仅提示不报缺账） | ✅ | ✅（`--modules=erp`） |
| 本地 Excel 兼容 CSV / Markdown 汇总交接包 | ✅ | ✅（`--modules=erp`） |
| **正式过账 / 作废草稿 / 核销 / 关账 / 全额会计冲正** | ✅（仅网页弹窗或 CLI `--confirm-human`） | **❌ 物理不暴露** |
| **标记费用包已报销 / 作废费用包** | ✅（仅网页弹窗或 CLI） | **❌ 物理不暴露** |
| **生成月度电子会计档案袋 / 登记本地路径 / 备份还原** | ✅ | **❌ 物理不暴露** |

---

## 五、跨 Agent 一键粘贴配置（MCP + `SKILL.md`）

先编译并安装 3 份角色技能（`skills/opc-cfo`、`skills/opc-clo`、`skills/opc-ip`）：

```bash
npm run build
node dist/src/cli.js install-skills
```

> 下面示例中的 `/ABS/PATH/TO/Merid-OPCbot` 请替换为你本机克隆路径，`/ABS/PATH/TO/data` 替换为你的主体账套目录。需要按模块裁剪时可追加 `--modules=crm,contract` 等参数。

### 1. Claude Desktop（`claude_desktop_config.json`）

```json
{
  "mcpServers": {
    "merid-opcbot": {
      "command": "node",
      "args": [
        "/ABS/PATH/TO/Merid-OPCbot/dist/src/cli.js",
        "mcp",
        "--data-dir",
        "/ABS/PATH/TO/data",
        "--modules=crm,contract,expense,erp"
      ]
    }
  }
}
```

### 2. Claude Code（命令行一键添加）

```bash
claude mcp add merid-opcbot -- node /ABS/PATH/TO/Merid-OPCbot/dist/src/cli.js mcp --data-dir /ABS/PATH/TO/data --modules=crm,contract,expense,erp
```

### 3. Cursor（`.cursor/mcp.json`）

```json
{
  "mcpServers": {
    "merid-opcbot": {
      "command": "node",
      "args": [
        "/ABS/PATH/TO/Merid-OPCbot/dist/src/cli.js",
        "mcp",
        "--data-dir",
        "/ABS/PATH/TO/data",
        "--modules=crm,contract,expense,erp"
      ]
    }
  }
}
```

### 4. OpenClaw / 兼容 MCP 的桌面客户端（如 Cherry Studio）

- **类型**：`stdio`
- **命令（Command）**：`node`
- **参数（Args）**：`/ABS/PATH/TO/Merid-OPCbot/dist/src/cli.js mcp --data-dir /ABS/PATH/TO/data --modules=crm,contract,expense,erp`
- **搭配启动本地活表**：另开终端执行 `npm run ui -- --data-dir /ABS/PATH/TO/data`，浏览器访问 `http://127.0.0.1:3721` 亲手核对并确认 AI 写入的草稿（**严禁让 AI 使用浏览器自动化工具代点「人工确认」按钮**）。

---

## 六、测试说明与已知提示

- `node:sqlite` 在 Node 24.14.0 运行时会打印一条 `ExperimentalWarning: SQLite is an experimental feature` 提示，属 Node 原生行为，不影响事务与触发器完整性。
- 本仓全部规则、文案、合同与数电票 XML 样本仅供软件辅助与合成演示，真实商业上线前须由适岗财税与法务人员审签。
