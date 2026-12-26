#!/usr/bin/env node
/**
 * Unified local CLI for Merid-OPCbot.
 *
 * Commands:
 *   opcbot ui [--data-dir ./data] [--port 3721] [--open]
 *   opcbot mcp [--data-dir ./data] [--modules=crm,contract,expense,erp]
 *   opcbot demo [--keep]
 *   opcbot install-skills [--target <dir>]
 *   ...plus independent human confirmation & backup commands.
 */

import { cpSync, existsSync, mkdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { backupBook, openBook, restoreBook } from './db.js';
import {
  allocateSettlementHuman,
  closePeriodHuman,
  ensureAccountingPeriod,
  ensureQuarterPeriodForDate,
  getFourNumbersSummary,
  getJournalEntryDetail,
  issueHumanConfirmation,
  ledgerCoverageCheck,
  postDraftEntryHuman,
  reversePostedEntryHuman,
  seedDefaultAccounts,
  upsertCompanyProfile,
  voidDraftEntryHuman,
} from './ledger.js';
import { parseYuanToCents } from './money.js';
import { ingestEInvoiceByImportId, registerControlledImport } from './einvoice-xml.js';
import { generateMonthlyArchive } from './archive.js';
import { scanLocalMailFolder, setWhitelistedInboxDir } from './mail-intake.js';
import { exportLocalHandoverPack } from './export.js';
import { runOfflineDemo } from './demo.js';
import { parseModulesFlag, startMcpStdioServer } from './mcp-stdio.js';
import { startUiServer } from './ui-server.js';

function getArg(args: string[], flag: string): string | undefined {
  const eq = args.find((a) => a.startsWith(`${flag}=`));
  if (eq) return eq.slice(flag.length + 1);
  const idx = args.indexOf(flag);
  if (idx === -1) return undefined;
  return args[idx + 1];
}

function printJson(obj: unknown): void {
  process.stdout.write(`${JSON.stringify(obj, null, 2)}\n`);
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const cmd = argv[0] ?? 'help';
  const dataDir = getArg(argv, '--data-dir') ?? './data';

  switch (cmd) {
    case 'ui': {
      const port = Number(getArg(argv, '--port') ?? 3721);
      const openBrowser = argv.includes('--open');
      const handle = await startUiServer({ dataDir, port, openBrowser });
      process.stdout.write(`Merid-OPCbot 本地活表已启动：${handle.url}（仅监听 127.0.0.1，按 Ctrl+C 停止）\n`);
      const shutdown = async () => {
        await handle.close();
        process.exit(0);
      };
      process.on('SIGINT', shutdown);
      process.on('SIGTERM', shutdown);
      return;
    }

    case 'install-skills': {
      const skillsSrc = path.resolve(import.meta.dirname, '..', '..', 'skills');
      const targetRoot =
        getArg(argv, '--target') ?? path.join(os.homedir(), '.agents', 'skills');
      if (!existsSync(skillsSrc)) {
        throw new Error(`skills directory not found: ${skillsSrc}`);
      }
      mkdirSync(targetRoot, { recursive: true });
      const installed: string[] = [];
      for (const name of ['opc-cfo', 'opc-clo', 'opc-ip']) {
        const src = path.join(skillsSrc, name);
        const dst = path.join(targetRoot, name);
        if (existsSync(src)) {
          cpSync(src, dst, { recursive: true });
          installed.push(dst);
        }
      }
      printJson({ ok: true, targetRoot, installed });
      return;
    }

    case 'demo': {
      const keep = argv.includes('--keep');
      const result = await runOfflineDemo({ keepFiles: keep });
      printJson({
        message: '3 分钟离线完整版合成演示闭环完成（CRM/合同/发票池费用包/ERP四数/单套制电子档案/Excel与MD导出/备份还原）',
        ...result,
      });
      return;
    }

    case 'init': {
      const book = openBook(dataDir);
      try {
        seedDefaultAccounts(book);
        const today = new Date().toISOString().slice(0, 10);
        const p = ensureQuarterPeriodForDate(book, today);
        printJson({ ok: true, bookId: book.bookId, dataDir: book.dataDir, ensuredPeriod: p });
      } finally {
        book.close();
      }
      return;
    }

    case 'set-profile': {
      const legalName = getArg(argv, '--legal-name');
      const taxId = getArg(argv, '--tax-id');
      const taxpayerType = getArg(argv, '--taxpayer-type') === 'general' ? 'general' : 'small_scale';
      const filingCycle = getArg(argv, '--filing-cycle') === 'monthly' ? 'monthly' : 'quarterly';
      if (!legalName) throw new Error('missing --legal-name <company-name>');
      const book = openBook(dataDir);
      try {
        upsertCompanyProfile(book, {
          legalName,
          ...(taxId ? { taxId } : {}),
          taxpayerType,
          filingCycle,
        });
        printJson({ ok: true, legalName, taxpayerType, filingCycle });
      } finally {
        book.close();
      }
      return;
    }

    case 'ensure-period': {
      const dateStr = getArg(argv, '--date') ?? new Date().toISOString().slice(0, 10);
      const book = openBook(dataDir);
      try {
        printJson({ ok: true, ...ensureQuarterPeriodForDate(book, dateStr) });
      } finally {
        book.close();
      }
      return;
    }

    case 'set-inbox-dir': {
      const target = argv[1];
      if (!target || target.startsWith('--')) throw new Error('用法：node dist/src/cli.js set-inbox-dir <本地收票文件夹路径>');
      const book = openBook(dataDir);
      try {
        const real = setWhitelistedInboxDir(book, target);
        printJson({ ok: true, inboxDir: real });
      } finally {
        book.close();
      }
      return;
    }

    case 'scan-mail': {
      const folder = getArg(argv, '--folder');
      const book = openBook(dataDir);
      try {
        printJson(scanLocalMailFolder(book, folder));
      } finally {
        book.close();
      }
      return;
    }

    case 'archive': {
      const month = getArg(argv, '--month');
      if (!month) throw new Error('missing --month <YYYY-MM>');
      const book = openBook(dataDir);
      try {
        printJson(generateMonthlyArchive(book, month, { createdBy: getArg(argv, '--actor') ?? 'local_operator' }));
      } finally {
        book.close();
      }
      return;
    }

    case 'stage-einvoice': {
      const file = getArg(argv, '--file');
      if (!file) throw new Error('missing --file <local-xml-path>');
      const book = openBook(dataDir);
      try {
        const res = registerControlledImport(book, {
          sourceKind: 'einvoice_xml',
          localFilePath: file,
        });
        printJson({ ok: true, ...res });
      } finally {
        book.close();
      }
      return;
    }

    case 'ingest-einvoice': {
      const importId = getArg(argv, '--import-id');
      if (!importId) throw new Error('missing --import-id <controlled-import-id>');
      const book = openBook(dataDir);
      try {
        const res = ingestEInvoiceByImportId(book, {
          importId,
          actorKind: 'human',
          actorId: getArg(argv, '--actor') ?? 'local_operator',
        });
        printJson(res);
      } finally {
        book.close();
      }
      return;
    }

    case 'inspect-draft': {
      const entryId = getArg(argv, '--entry-id');
      if (!entryId) throw new Error('inspect-draft requires --entry-id <id>');
      const book = openBook(dataDir);
      try {
        printJson(getJournalEntryDetail(book, entryId));
      } finally {
        book.close();
      }
      return;
    }

    case 'void-draft-human': {
      const entryId = getArg(argv, '--entry-id');
      const expectedVer = getArg(argv, '--expected-version');
      const reason = getArg(argv, '--reason');
      const actor = getArg(argv, '--actor');
      const ack = argv.includes('--confirm-human');
      if (!entryId || !expectedVer || !reason || !actor || !ack) {
        throw new Error(
          'void-draft-human requires --entry-id <id> --expected-version <bigint> --reason <text> --actor <name> --confirm-human',
        );
      }
      const book = openBook(dataDir);
      try {
        const token = issueHumanConfirmation({
          actorId: actor,
          authContext: process.stdin.isTTY ? 'local_cli_tty' : 'local_cli_explicit_confirm',
          expectedDraftVersion: BigInt(expectedVer),
        });
        printJson(voidDraftEntryHuman(book, { entryId, reason }, token));
      } finally {
        book.close();
      }
      return;
    }

    case 'allocate-human': {
      const direction = getArg(argv, '--direction');
      const partyId = getArg(argv, '--party-id');
      const itemLineId = getArg(argv, '--item-line-id');
      const cashLineId = getArg(argv, '--cash-line-id');
      const amount = getArg(argv, '--amount');
      const date = getArg(argv, '--date');
      const reason = getArg(argv, '--reason');
      const actor = getArg(argv, '--actor');
      const ack = argv.includes('--confirm-human');
      if (
        (direction !== 'ar_receipt' && direction !== 'ap_payment') ||
        !partyId ||
        !itemLineId ||
        !cashLineId ||
        !amount ||
        !date ||
        !actor ||
        !ack
      ) {
        throw new Error(
          'allocate-human requires --direction <ar_receipt|ap_payment> --party-id <id> --item-line-id <id> --cash-line-id <id> --amount <yuan> --date <YYYY-MM-DD> --actor <name> --confirm-human [--reason <text>]',
        );
      }
      const book = openBook(dataDir);
      try {
        const token = issueHumanConfirmation({
          actorId: actor,
          authContext: process.stdin.isTTY ? 'local_cli_tty' : 'local_cli_explicit_confirm',
          expectedDraftVersion: 1n,
        });
        const allocId = allocateSettlementHuman(
          book,
          {
            direction,
            partyId,
            itemLineId,
            cashLineId,
            allocatedCents: parseYuanToCents(amount),
            allocatedDate: date,
            ...(reason ? { reason } : {}),
          },
          token,
        );
        printJson({ ok: true, allocationId: allocId });
      } finally {
        book.close();
      }
      return;
    }

    case 'post-human': {
      const entryId = getArg(argv, '--entry-id');
      const expectedVer = getArg(argv, '--expected-version');
      const actor = getArg(argv, '--actor');
      const ack = argv.includes('--confirm-human');
      if (!entryId || !expectedVer || !actor || !ack) {
        throw new Error(
          'post-human requires --entry-id <id> --expected-version <bigint> --actor <name> --confirm-human',
        );
      }
      const book = openBook(dataDir);
      try {
        const token = issueHumanConfirmation({
          actorId: actor,
          authContext: process.stdin.isTTY ? 'local_cli_tty' : 'local_cli_explicit_confirm',
          expectedDraftVersion: BigInt(expectedVer),
        });
        printJson(postDraftEntryHuman(book, entryId, token));
      } finally {
        book.close();
      }
      return;
    }

    case 'close-period': {
      const period = getArg(argv, '--period');
      const actor = getArg(argv, '--actor');
      const ack = argv.includes('--confirm-human');
      if (!period || !actor || !ack) {
        throw new Error('close-period requires --period <YYYY-Qn|YYYY-MM> --actor <name> --confirm-human');
      }
      const book = openBook(dataDir);
      try {
        const token = issueHumanConfirmation({
          actorId: actor,
          authContext: process.stdin.isTTY ? 'local_cli_tty' : 'local_cli_explicit_confirm',
          expectedDraftVersion: 1n,
        });
        closePeriodHuman(book, period, token);
        printJson({ ok: true, closedPeriod: period });
      } finally {
        book.close();
      }
      return;
    }

    case 'reverse-human': {
      const entryId = getArg(argv, '--entry-id');
      const period = getArg(argv, '--period');
      const date = getArg(argv, '--date');
      const reason = getArg(argv, '--reason');
      const actor = getArg(argv, '--actor');
      const ack = argv.includes('--confirm-human');
      if (!entryId || !period || !date || !reason || !actor || !ack) {
        throw new Error(
          'reverse-human requires --entry-id <id> --period <open> --date <YYYY-MM-DD> --reason <text> --actor <name> --confirm-human',
        );
      }
      const book = openBook(dataDir);
      try {
        const token = issueHumanConfirmation({
          actorId: actor,
          authContext: process.stdin.isTTY ? 'local_cli_tty' : 'local_cli_explicit_confirm',
          expectedDraftVersion: 1n,
        });
        printJson(
          reversePostedEntryHuman(
            book,
            { originalEntryId: entryId, reversalPeriod: period, reversalDate: date, reason },
            token,
          ),
        );
      } finally {
        book.close();
      }
      return;
    }

    case 'summary': {
      const book = openBook(dataDir);
      try {
        printJson(getFourNumbersSummary(book));
      } finally {
        book.close();
      }
      return;
    }

    case 'check': {
      const book = openBook(dataDir);
      try {
        printJson(ledgerCoverageCheck(book));
      } finally {
        book.close();
      }
      return;
    }

    case 'export': {
      const book = openBook(dataDir);
      try {
        printJson(exportLocalHandoverPack(book));
      } finally {
        book.close();
      }
      return;
    }

    case 'backup': {
      const outDir = getArg(argv, '--out');
      if (!outDir) throw new Error('missing --out <backup-dir>');
      const book = openBook(dataDir);
      try {
        printJson(await backupBook(book, outDir));
      } finally {
        book.close();
      }
      return;
    }

    case 'restore': {
      const fromDir = getArg(argv, '--from');
      const toDir = getArg(argv, '--to');
      if (!fromDir || !toDir) throw new Error('missing --from <backup-dir> --to <target-data-dir>');
      printJson(restoreBook(fromDir, toDir));
      return;
    }

    case 'mcp': {
      const modules = parseModulesFlag(getArg(argv, '--modules'));
      startMcpStdioServer(dataDir, modules);
      return;
    }

    default:
      process.stdout.write(`Merid-OPCbot CLI (Node >= 24, 零运行时依赖, 默认离线/零外发)
用法:
  opcbot ui [--data-dir ./data] [--port 3721] [--open]
  opcbot mcp [--data-dir ./data] [--modules=crm,contract,expense,erp,trace]
  opcbot install-skills [--target ~/.agents/skills]
  opcbot demo [--keep]
  opcbot init [--data-dir ./data]
  opcbot set-profile --legal-name <name> [--tax-id <id>] [--taxpayer-type small_scale|general]
  opcbot ensure-period [--date YYYY-MM-DD] [--data-dir ./data]
  opcbot set-inbox-dir <dir> [--data-dir ./data]
  opcbot scan-mail [--folder <path>] [--data-dir ./data]
  opcbot archive --month <YYYY-MM> [--data-dir ./data]
  opcbot stage-einvoice --file <xml> [--data-dir ./data]
  opcbot ingest-einvoice --import-id <id> [--data-dir ./data]
  opcbot inspect-draft --entry-id <id> [--data-dir ./data]
  opcbot void-draft-human --entry-id <id> --expected-version <v> --reason <text> --actor <name> --confirm-human
  opcbot allocate-human --direction <ar_receipt|ap_payment> --party-id <id> --item-line-id <id> --cash-line-id <id> --amount <yuan> --date <YYYY-MM-DD> --actor <name> --confirm-human [--reason <text>]
  opcbot post-human --entry-id <id> --expected-version <v> --actor <name> --confirm-human
  opcbot close-period --period <period> --actor <name> --confirm-human
  opcbot reverse-human --entry-id <id> --period <open> --date <YYYY-MM-DD> --reason <text> --actor <name> --confirm-human
  opcbot summary | check | export [--data-dir ./data]
  opcbot backup --out <dir> | restore --from <dir> --to <dir>
`);
  }
}

main().catch((err) => {
  process.stderr.write(`Error: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
