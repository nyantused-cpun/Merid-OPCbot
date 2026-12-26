import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openBook } from '../src/db.js';
import { createContract, createParty, seedDefaultAccounts } from '../src/ledger.js';
import { ipCheckContractBackgroundIp, legalReviewContract } from '../src/agents.js';
import { handleMcpToolCall, MCP_TOOLS } from '../src/mcp-stdio.js';

describe('Digital employees compliance boundaries & MCP isolation', () => {
  it('legal & IP review locate exact source spans, never emit green ok_to_sign, and never auto-edit contracts', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'opcbot-agent-test-'));
    const book = openBook(dir);
    try {
      seedDefaultAccounts(book);
      const pty = createParty(book, { kind: 'customer', name: '法务测试客户' });
      const ctr = createContract(book, { partyId: pty, title: '测试合同', contractAmountCents: 10000000n });
      const text = readFileSync(
        path.resolve(import.meta.dirname, '..', '..', 'fixtures', 'synthetic-contract-small-scale.txt'),
        'utf8',
      );
      const originalSnapshot = text;

      const legal = legalReviewContract(book, { contractId: ctr, contractText: text });
      assert.equal(legal.canAutoSign, false);
      assert.equal(legal.status, 'needs_attention');
      assert.ok(legal.findings.some((f) => f.category === 'vague_acceptance'));
      assert.ok(legal.findings.some((f) => f.category === 'excessive_penalty'));
      assert.ok(legal.findings.some((f) => f.category === 'exclusivity_non_compete'));
      assert.ok(legal.notCoveredItems.length > 0);
      for (const f of legal.findings) {
        assert.notEqual(f.severity as string, 'green');
        assert.equal(text.slice(f.startOffset, f.endOffset), f.excerpt);
      }

      // Clean text with no matches still returns manual_review_required (NO green!)
      const clean = legalReviewContract(book, { contractId: ctr, contractText: '甲乙双方协商一致签署本测试文本。' });
      assert.equal(clean.status, 'manual_review_required');
      assert.equal(clean.canAutoSign, false);

      const ip = ipCheckContractBackgroundIp(book, { contractId: ctr, contractText: text });
      assert.equal(ip.status, 'needs_attention');
      assert.ok(ip.findings.some((f) => f.category === 'background_ip_buyout'));
      assert.ok(ip.softCopyrightChecklist.some((s) => s.includes('30 页')));
      assert.ok(ip.softCopyrightChecklist.some((s) => s.includes('绝不自动删注释')));
      assert.ok(ip.trademarkChecklist.some((s) => s.includes('并非固定套餐')));
      assert.equal(text, originalSnapshot);
    } finally {
      book.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('MCP stdio surface strictly excludes posting/closing/reversing/allocating/confirmed_by/arbitrary paths', () => {
    const toolNames = MCP_TOOLS.map((t) => t.name);
    for (const forbidden of [
      'ledger_post_draft',
      'ledger_close_period',
      'ledger_reverse_entry',
      'settlement_allocate',
      'service_create_pro_ticket',
      'ip_generate_softcopyright_pack',
    ]) {
      assert.equal(toolNames.includes(forbidden), false, `MCP must NOT expose ${forbidden}`);
    }

    for (const tool of MCP_TOOLS) {
      const schemaStr = JSON.stringify(tool.inputSchema);
      assert.equal(schemaStr.includes('confirmed_by'), false, `${tool.name} must NOT accept confirmed_by`);
      assert.equal(schemaStr.includes('file_path'), false, `${tool.name} must NOT accept file_path`);
      assert.equal(schemaStr.includes('repo_path'), false, `${tool.name} must NOT accept repo_path`);
    }

    const dir = mkdtempSync(path.join(os.tmpdir(), 'opcbot-mcp-test-'));
    const book = openBook(dir);
    try {
      seedDefaultAccounts(book);
      assert.throws(() => handleMcpToolCall(book, 'ledger_post_draft', {}), /unknown or forbidden/);
      assert.throws(() => handleMcpToolCall(book, 'void_draft_human', {}), /unknown or forbidden/);
      assert.throws(() => handleMcpToolCall(book, 'einvoice_ingest_controlled', { import_id: 'x', file_path: '/etc/passwd' }), /forbidden parameter/);
      assert.throws(() => handleMcpToolCall(book, 'ledger_create_draft', { confirmed_by: 'self' }), /forbidden parameter/);

      // Strict schema type checks: NO string->boolean coercion, NO missing amount default to 0, NO extra keys!
      assert.throws(() => handleMcpToolCall(book, 'tax_advise_invoice', {
        buyer_name: '测试',
        item_name_suggestion: '服务',
        taxpayer_type: 'small_scale',
        filing_cycle: 'quarterly',
        currency: 'CNY',
        tax_period: '2026-Q1',
        transactions: [{
          id: 't1', label: 's', amount_ex_tax_yuan: '50000.00', tax_obligation_date: '2026-02-01',
          is_special_invoice: 'false', transaction_scope: 'domestic_ordinary_service',
        }],
      }), /must be a boolean/);

      assert.throws(() => handleMcpToolCall(book, 'tax_advise_invoice', {
        buyer_name: '测试',
        item_name_suggestion: '服务',
        taxpayer_type: 'small_scale',
        filing_cycle: 'quarterly',
        currency: 'CNY',
        tax_period: '2026-Q1',
        transactions: [{
          id: 't1', label: 's', amount_ex_tax_yuan: '50000.00', tax_obligation_date: '2026-02-01',
          is_special_invoice: true, waive_reduction: 'false', transaction_scope: 'domestic_ordinary_service',
        }],
      }), /must be a boolean/);

      assert.throws(() => handleMcpToolCall(book, 'tax_advise_invoice', {
        buyer_name: '测试',
        item_name_suggestion: '服务',
        taxpayer_type: 'small_scale',
        filing_cycle: 'quarterly',
        currency: 'CNY',
        tax_period: '2026-Q1',
        transactions: [{
          id: 't1', label: 's', tax_obligation_date: '2026-02-01',
          is_special_invoice: false, transaction_scope: 'domestic_ordinary_service',
        }],
      }), /amount_ex_tax_yuan/);

      assert.throws(() => handleMcpToolCall(book, 'ledger_get_summary', { unexpected_key: '1' }), /additionalProperties=false/);
    } finally {
      book.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
