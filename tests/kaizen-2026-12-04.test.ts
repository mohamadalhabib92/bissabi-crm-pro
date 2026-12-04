import assert from 'node:assert/strict';
import { test } from 'node:test';
import { autoMatches, invoiceMarkedPaid, matchCamt, parseCamt054 } from '../src/lib/camt054';
import { invoiceHtml } from '../src/lib/documents';
import { qrReference, scorReference } from '../src/lib/iban';
import { DEFAULT_COMPANY, type Invoice } from '../src/lib/model';
import { QR_PRINT_MM, SWISS_CROSS_MM, qrBoxStyle, qrSvg, swissCrossRect } from '../src/lib/qrbill';

function invoice(partial: Partial<Invoice> & Pick<Invoice, 'id' | 'number' | 'status'>): Invoice {
  return {
    accountId: 'a1', date: '2026-03-01', dueDate: '2026-03-31',
    lines: [{ id: 'l1', description: 'Bissabi Red', qty: 10, unitPrice: 3.6 }],
    vat: { apply: false, rate: 0 }, notes: '',
    ...partial,
  };
}

function camt(ref: string, amount: string, ind = 'CRDT', date = '2026-11-20') {
  return `<?xml version="1.0" encoding="UTF-8"?>
<Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.054.001.08">
  <BkToCstmrDbtCdtNtfctn><Ntfctn>
    <Ntry>
      <Amt Ccy="CHF">${amount}</Amt>
      <CdtDbtInd>${ind}</CdtDbtInd>
      <BookgDt><Dt>${date}</Dt></BookgDt>
      <NtryDtls><TxDtls>
        <Amt Ccy="CHF">${amount}</Amt>
        <RltdPties><Dbtr><Nm>Café du Lac</Nm></Dbtr></RltdPties>
        <RmtInf><Strd><CdtrRefInf><Ref>${ref}</Ref></CdtrRefInf></Strd></RmtInf>
      </TxDtls></NtryDtls>
    </Ntry>
  </Ntfctn></BkToCstmrDbtCdtNtfctn>
</Document>`;
}

test('géométrie QR verrouillée : 46 × 46 mm, croix 7 mm', () => {
  assert.equal(QR_PRINT_MM, 46);
  assert.equal(SWISS_CROSS_MM, 7);
  assert.equal(swissCrossRect(46).c, 7);
  const svg = qrSvg('SPC\r\n0200', QR_PRINT_MM, false);
  assert.match(svg, /width="46mm"/);
  assert.match(svg, /height="46mm"/);
  const view = /viewBox="0 0 ([0-9.]+) \1"/.exec(svg);
  const cross = /<rect x="[^"]+" y="[^"]+" width="([^"]+)" height="\1"/.exec(svg);
  assert.ok(view && cross);
  const printed = (Number(cross[1]) / Number(view[1])) * QR_PRINT_MM;
  assert.ok(Math.abs(printed - 7) < 1e-9, `croix imprimée ${printed} mm`);
  const html = invoiceHtml(DEFAULT_COMPANY, undefined, invoice({ id: 'i', number: 'FA-2026-3', status: 'issued' }));
  assert.ok(html.includes(qrBoxStyle(46)));
  assert.match(html, /width:46mm;height:46mm/);
  assert.doesNotMatch(html, /35mm/);
  const before = html;
  assert.equal(invoiceHtml(DEFAULT_COMPANY, undefined, invoice({ id: 'i', number: 'FA-2026-3', status: 'issued' })), before);
});

test('camt.054 : rapprochement par référence QR, le reste en revue, facture intacte', () => {
  const open = invoice({ id: 'open', number: 'FA-2026-0012', status: 'issued' });
  const paid = invoice({ id: 'paid', number: 'FA-2026-0004', status: 'paid', paidAt: '2026-10-01' });
  const before = JSON.stringify([open, paid]);
  const qrr = qrReference(open.number);
  const scor = scorReference(paid.number);
  const xml = camt(qrr, '36.00').replace('</Ntry>', `</Ntry>
    <Ntry><Amt Ccy="CHF">10.00</Amt><CdtDbtInd>CRDT</CdtDbtInd><BookgDt><Dt>2026-11-21</Dt></BookgDt>
      <NtryDtls><TxDtls><RmtInf><Strd><CdtrRefInf><Ref>RF00000000000000000000000</Ref></CdtrRefInf></Strd></RmtInf></TxDtls></NtryDtls>
    </Ntry>
    <Ntry><Amt Ccy="CHF">36.00</Amt><CdtDbtInd>DBIT</CdtDbtInd><BookgDt><Dt>2026-11-22</Dt></BookgDt>
      <NtryDtls><TxDtls><RmtInf><Strd><CdtrRefInf><Ref>${qrr}</Ref></CdtrRefInf></Strd></RmtInf></TxDtls></NtryDtls>
    </Ntry>
    <Ntry><Amt Ccy="CHF">1.00</Amt><CdtDbtInd>CRDT</CdtDbtInd><BookgDt><Dt>2026-11-23</Dt></BookgDt>
      <NtryDtls><TxDtls><Amt Ccy="CHF">1.00</Amt><RmtInf><Strd><CdtrRefInf><Ref>${scor}</Ref></CdtrRefInf></Strd></RmtInf></TxDtls></NtryDtls>
    </Ntry>`);
  const parsed = parseCamt054(xml);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  const matches = matchCamt(parsed.lines, [open, paid]);
  assert.equal(JSON.stringify([open, paid]), before);
  assert.equal(matches[0].kind, 'auto');
  assert.equal(matches[0].invoiceId, 'open');
  assert.equal(matches[1].kind, 'unknown');
  assert.equal(matches[2].kind, 'debit');
  assert.equal(matches[3].kind, 'amount');
  assert.deepEqual(autoMatches(matches).map((m) => m.invoiceId), ['open']);
  const marked = invoiceMarkedPaid(open, '2026-11-20');
  assert.equal(marked.status, 'paid');
  assert.equal(marked.paidAt, '2026-11-20');
  assert.equal(marked.number, open.number);
  assert.equal(marked.lines[0].unitPrice, open.lines[0].unitPrice);
  assert.equal(open.status, 'issued');
  assert.equal(parseCamt054('<x/>').ok, false);
});
