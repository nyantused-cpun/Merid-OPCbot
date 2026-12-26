#!/usr/bin/env node
/**
 * Local CLI for Merid-OPCbot.
 *
 * Includes the INDEPENDENT human confirmation entry (`post-human`, `close-period`, `reverse-human`)
 * which is strictly separated from the AI / MCP stdio surface.
 */

import { backupBook, openBook, restoreBook } from './db.js';
import {
  allocateSettlementHuman,
  closePeriodHuman,
  ensureAccountingPeriod,
  getFourNumbersSummary,
  getJournalEntryDetail,
  issueHumanConfirmation,
  ledgerCoverageCheck,
  postDraftEntryHuman,
  reversePostedEntryHuman,
  seedDefaultAccounts,
  voidDraftEntryHuman,
} from './ledger.js';
import { parseYuanToCents } from './money.js';
import { ingestEInvoiceByImportId, registerControlledImport } from './einvoice-xml.js';
import { exportLocalHandoverPack } from './export.js';
import { runOfflineDemo } from './demo.js';
import { startMcpStdioServer } from './mcp-stdio.js';

function getArg(args: string[], flag: string): string | undefined {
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
    case 'demo': {
      const keep = argv.includes('--keep');
      const result = await runOfflineDemo({ keepFiles: keep });
      printJson({
        message: '3 分钟离线合成演示闭环完成（零网络、零外部模型）',
        ...result,
      });
      return;
    }

    case 'init': {
      const book = openBook(dataDir);
      try {
        seedDefaultAccounts(book);
        ensureAccountingPeriod(book, '2026-Q1', '2026-01-01', '2026-03-31');
        printJson({ ok: true, bookId: book.bookId, dataDir: book.dataDir });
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
      // Independent human confirmation entry (NOT exposed via MCP)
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
      startMcpStdioServer(dataDir);
      return;
    }

    default:
      process.stdout.write(`Merid-OPCbot CLI (Node >= 24, 零运行时依赖, 默认离线/零外发)
用法:
  opcbot demo [--keep]
  opcbot init [--data-dir ./data]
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
  opcbot mcp [--data-dir ./data]
`);
  }
}

main().catch((err) => {
  process.stderr.write(`Error: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
