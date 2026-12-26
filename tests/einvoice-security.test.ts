import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openBook } from '../src/db.js';
import { seedDefaultAccounts } from '../src/ledger.js';
import {
  ControlledImportError,
  ingestEInvoiceByImportId,
  parseWhitelistedEInvoiceXml,
  registerControlledImport,
  XmlSecurityError,
} from '../src/einvoice-xml.js';
import { escapeCsvAmountCell, escapeCsvTextCell } from '../src/export.js';

describe('e-Invoice XML security, dedup, exception queue, and CSV formula protection', () => {
  it('blocks XXE, DOCTYPE, ENTITY, SYSTEM/PUBLIC, unknown version, and mismatched line totals', () => {
    const xxe = `<?xml version="1.0"?><!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><EInvoice><SpecVersion>CN-EINV-XML-V1</SpecVersion></EInvoice>`;
    assert.throws(() => parseWhitelistedEInvoiceXml(xxe), XmlSecurityError);

    const unknownSpec = readFileSync(
      path.resolve(import.meta.dirname, '..', '..', 'fixtures', 'synthetic-einvoice-small-scale.xml'),
      'utf8',
    ).replace('CN-EINV-XML-V1', 'UNKNOWN-V99');
    assert.throws(() => parseWhitelistedEInvoiceXml(unknownSpec), /unsupported e-invoice XML SpecVersion/);

    const badSum = readFileSync(
      path.resolve(import.meta.dirname, '..', '..', 'fixtures', 'synthetic-einvoice-small-scale.xml'),
      'utf8',
    ).replace('<AmountIncTax>50500.00</AmountIncTax>', '<AmountIncTax>50500.01</AmountIncTax>');
    assert.throws(() => parseWhitelistedEInvoiceXml(badSum), /mismatch/);
  });

  it('merges duplicate same-content invoice artifacts and routes same-invoice different-content to exception queue', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'opcbot-einv-test-'));
    const book = openBook(dir);
    try {
      seedDefaultAccounts(book);
      const validPath = path.resolve(import.meta.dirname, '..', '..', 'fixtures', 'synthetic-einvoice-small-scale.xml');
      const xmlText = readFileSync(validPath, 'utf8');

      const imp1 = registerControlledImport(book, { sourceKind: 'einvoice_xml', localFilePath: validPath });
      const res1 = ingestEInvoiceByImportId(book, { importId: imp1.importId });
      assert.equal(res1.status, 'ingested');
      assert.equal(res1.invoiceNo, '26312000000000001001');
      assert.equal(res1.verificationStatus, 'unverified');
      assert.equal(res1.usageConfirmStatus, 'not_confirmed');

      // Re-import identical logical invoice with a comment variation -> merges artifact
      const copyPath = path.join(dir, 'copy-same.xml');
      writeFileSync(copyPath, `${xmlText}\n<!-- duplicate copy -->`, 'utf8');
      const imp2 = registerControlledImport(book, { sourceKind: 'einvoice_xml', localFilePath: copyPath });
      const res2 = ingestEInvoiceByImportId(book, { importId: imp2.importId });
      assert.equal(res2.mergedArtifact, true);
      assert.equal(res2.documentId, res1.documentId);

      // Re-import same invoiceNo with conflicting amount -> exception queue!
      const tamperPath = path.join(dir, 'conflict.xml');
      writeFileSync(
        tamperPath,
        xmlText
          .replaceAll('>50500.00<', '>60600.00<')
          .replaceAll('>50000.00<', '>60000.00<')
          .replaceAll('>500.00<', '>600.00<'),
        'utf8',
      );
      const imp3 = registerControlledImport(book, { sourceKind: 'einvoice_xml', localFilePath: tamperPath });
      const res3 = ingestEInvoiceByImportId(book, { importId: imp3.importId });
      assert.equal(res3.status, 'exception');
      assert.match(res3.exceptionReason ?? '', /同票号.*冲突/);

      // Rejects arbitrary file_path / repo_path parameter
      assert.throws(() => {
        ingestEInvoiceByImportId(book, { importId: imp1.importId, file_path: '/etc/passwd' } as never);
      }, ControlledImportError);
    } finally {
      book.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('neutralizes CSV formula injection payloads cleanly', () => {
    assert.equal(escapeCsvTextCell('=CMD|\' /C calc\'!A0'), `"'=CMD|' /C calc'!A0"`);
    assert.equal(escapeCsvTextCell('+1+1'), `"'+1+1"`);
    assert.equal(escapeCsvTextCell('-1+1'), `"'-1+1"`);
    assert.equal(escapeCsvTextCell('@SUM(A1:A2)'), `"'@SUM(A1:A2)"`);
    assert.equal(escapeCsvTextCell('\t=1'), `"'\t=1"`);
    assert.equal(escapeCsvTextCell('正常"文本"'), `"正常""文本"""`);
    assert.equal(escapeCsvAmountCell('106000.00'), `"106000.00"`);
    assert.equal(escapeCsvAmountCell('=1+1'), `"'=1+1"`);
  });
});
