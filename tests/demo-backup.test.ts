import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runOfflineDemo } from '../src/demo.js';

describe('Offline 3-minute demo closed loop & SQLite backup/restore drill', () => {
  it('runs complete synthetic loop offline and restores consistent backup with verified originals', async () => {
    const workDir = mkdtempSync(path.join(os.tmpdir(), 'opcbot-demo-test-'));
    try {
      const res = await runOfflineDemo({
        workDir,
        fixturesDir: path.resolve(import.meta.dirname, '..', '..', 'fixtures'),
        keepFiles: true,
      });

      assert.equal(res.legalStatus, 'needs_attention');
      assert.ok(res.legalFindingCategories.includes('vague_acceptance'));
      assert.equal(res.ipStatus, 'needs_attention');
      assert.ok(res.ipFindingCategories.includes('background_ip_buyout'));

      assert.equal(res.taxCalculationStatus, 'supported_estimate');
      assert.equal(res.taxTotalYuan, '500.00'); // 200k uninvoiced + 50k waived-exemption 1% special

      assert.equal(res.invoiceNo, '26312000000000001001');
      assert.equal(res.invoiceVerificationStatus, 'unverified');

      // Four separated numbers!
      assert.equal(res.summary.contractAmountYuan, '100000.00');
      assert.equal(res.summary.invoicedTotalYuan, '50500.00');
      assert.equal(res.summary.collectedCashYuan, '20000.00');
      assert.equal(res.summary.outstandingReceivableYuan, '30500.00');
      assert.equal(res.summary.revenueExTaxYuan, '50000.00');
      assert.equal(res.summary.outputTaxYuan, '500.00');

      // Coverage check: 0 missing entries, 1 informational hint for unfulfilled milestone 2
      assert.equal(res.coverageAfterPosting.missingEntries.length, 0);
      assert.equal(res.coverageAfterPosting.informationalHints.length, 1);

      // Handover CSV pack (6 Excel-compatible CSVs + Markdown summary) written locally with zero outbound
      assert.equal(res.handoverCsvCount, 6);
      assert.equal(existsSync(res.markdownPath), true);
      const manifest = JSON.parse(readFileSync(path.join(res.handoverDir, 'handover_manifest.json'), 'utf8')) as {
        outboundSent: boolean;
        originals: unknown[];
      };
      assert.equal(manifest.outboundSent, false);
      assert.equal(manifest.originals.length, 2); // output invoice + cloud expense invoice

      // Single-customer net profit: ¥50,000.00 revenue - ¥3,000.00 cloud expense = ¥47,000.00
      assert.equal(res.customerProfit.recognizedRevenueExTaxYuan, '50000.00');
      assert.equal(res.customerProfit.reimbursedExpenseExTaxYuan, '3000.00');
      assert.equal(res.customerProfit.netProfitExTaxYuan, '47000.00');

      // Single-set-ready monthly archive bundle passes all four properties
      assert.equal(res.archiveFourPropertiesOk, true);
      // Human-AI understanding traces seeded
      assert.equal(res.traceCount, 2);

      // SQLite online backup + originals restore verified
      assert.equal(res.backupIntegrityCheck, 'ok');
      assert.ok(res.restoredVerifiedOriginals >= 2); // staged import + document artifact
      assert.equal(existsSync(path.join(res.restoredDir, 'ledger.sqlite')), true);
    } finally {
      rmSync(workDir, { recursive: true, force: true });
    }
  });
});
