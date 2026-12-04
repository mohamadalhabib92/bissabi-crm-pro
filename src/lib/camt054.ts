import { qrReference, scorReference } from './iban';
import { totals, isOpenStatus, type Invoice } from './model';

/** Ligne de crédit (ou débit) extraite d’un camt.054. Aucune écriture. */
export type CamtLine = {
  id: string;
  credit: boolean;
  amount: number;
  currency: string;
  date: string;
  reference: string;
  debtor: string;
};

export type CamtKind = 'auto' | 'already' | 'amount' | 'ambiguous' | 'unknown' | 'debit';

export type CamtMatch = {
  line: CamtLine;
  kind: CamtKind;
  invoiceId?: string;
  invoiceNumber?: string;
  invoiceAmount?: number;
};

const compactRef = (s: string) => s.replace(/\s+/g, '').toUpperCase();

function tagBlocks(xml: string, tag: string): string[] {
  const re = new RegExp(`<(?:[\\w.-]+:)?${tag}\\b[^>]*>([\\s\\S]*?)</(?:[\\w.-]+:)?${tag}>`, 'g');
  return [...xml.matchAll(re)].map((m) => m[1]);
}

function tagText(xml: string, tag: string): string {
  const m = new RegExp(`<(?:[\\w.-]+:)?${tag}\\b[^>]*>([^<]*)</(?:[\\w.-]+:)?${tag}>`).exec(xml);
  return (m?.[1] ?? '').trim();
}

function amountOf(xml: string): { amount: number; currency: string } {
  const m = /<(?:[\w.-]+:)?Amt\b([^>]*)>([^<]+)<\/(?:[\w.-]+:)?Amt>/.exec(xml);
  if (!m) return { amount: NaN, currency: '' };
  const ccy = /Ccy="([A-Z]{3})"/.exec(m[1])?.[1] ?? '';
  const raw = m[2].trim().replace(/'/g, '').replace(',', '.');
  return { amount: Number(raw), currency: ccy };
}

function referenceOf(xml: string): string {
  const structured = /<(?:[\w.-]+:)?CdtrRefInf\b[^>]*>([\s\S]*?)<\/(?:[\w.-]+:)?CdtrRefInf>/.exec(xml);
  const ref = tagText(structured?.[1] ?? xml, 'Ref');
  if (ref) return compactRef(ref);
  return compactRef(tagText(xml, 'Ustrd'));
}

function debtorOf(xml: string): string {
  const dbtr = /<(?:[\w.-]+:)?Dbtr\b[^>]*>([\s\S]*?)<\/(?:[\w.-]+:)?Dbtr>/.exec(xml);
  return tagText(dbtr?.[1] ?? '', 'Nm');
}

function dateOf(xml: string): string {
  const m = /<(?:[\w.-]+:)?Dt>(\d{4}-\d{2}-\d{2})<\/(?:[\w.-]+:)?Dt>/.exec(xml);
  return m?.[1] ?? '';
}

/** Lit un camt.054 (ISO 20022). Ne modifie rien. */
export function parseCamt054(xml: string): { ok: true; lines: CamtLine[] } | { ok: false; error: string } {
  const text = xml.replace(/^\uFEFF/, '').trim();
  if (!text) return { ok: false, error: 'Fichier vide.' };
  if (!/BkToCstmrDbtCdtNtfctn/.test(text)) return { ok: false, error: 'Ce fichier n’est pas un camt.054.' };
  const entries = tagBlocks(text, 'Ntry');
  if (!entries.length) return { ok: false, error: 'Aucune écriture dans ce camt.054.' };
  const lines: CamtLine[] = [];
  let n = 0;
  for (const entry of entries) {
    const entryInd = tagText(entry, 'CdtDbtInd');
    const entryDate = dateOf(entry);
    const txs = tagBlocks(entry, 'TxDtls');
    const chunks = txs.length ? txs : [entry];
    for (const chunk of chunks) {
      const ind = tagText(chunk, 'CdtDbtInd') || entryInd;
      const { amount, currency } = amountOf(chunk);
      const fallback = amountOf(entry);
      lines.push({
        id: `camt-${n++}`,
        credit: ind !== 'DBIT',
        amount: Number.isFinite(amount) ? amount : fallback.amount,
        currency: currency || fallback.currency,
        date: dateOf(chunk) || entryDate,
        reference: referenceOf(chunk) || referenceOf(entry),
        debtor: debtorOf(chunk) || debtorOf(entry),
      });
    }
  }
  return { ok: true, lines };
}

function invoiceRefs(inv: Invoice): string[] {
  if (!inv.number) return [];
  return [compactRef(qrReference(inv.number)), compactRef(scorReference(inv.number))];
}

/**
 * Rapproche chaque ligne à une facture par la référence QR (QRR ou SCOR).
 * `auto` seulement si une facture ouverte a cette référence et le même montant au centime.
 * Le reste reste en revue manuelle. Les factures ne sont pas modifiées.
 */
export function matchCamt(lines: CamtLine[], invoices: Invoice[]): CamtMatch[] {
  const byRef = new Map<string, Invoice[]>();
  for (const inv of invoices) {
    for (const ref of invoiceRefs(inv)) {
      const list = byRef.get(ref) ?? [];
      list.push(inv);
      byRef.set(ref, list);
    }
  }
  const used = new Set<string>();
  return lines.map((line) => {
    if (!line.credit) return { line, kind: 'debit' };
    if (!line.reference) return { line, kind: 'unknown' };
    const found = byRef.get(line.reference) ?? [];
    if (!found.length) return { line, kind: 'unknown' };
    if (found.length > 1) return { line, kind: 'ambiguous' };
    const inv = found[0];
    const due = totals(inv.lines, inv.vat).ttc;
    const same = Math.round(due * 100) === Math.round(line.amount * 100);
    const base = { line, invoiceId: inv.id, invoiceNumber: inv.number, invoiceAmount: due };
    if (inv.status === 'paid') return { ...base, kind: same ? 'already' : 'amount' };
    if (!isOpenStatus(inv.status)) return { ...base, kind: 'unknown' };
    if ((line.currency && line.currency !== 'CHF') || !same) return { ...base, kind: 'amount' };
    if (used.has(inv.id)) return { ...base, kind: 'ambiguous' };
    used.add(inv.id);
    return { ...base, kind: 'auto' };
  });
}

/** Seuls les rapprochements automatiques sont proposés à l’enregistrement groupé. */
export function autoMatches(matches: CamtMatch[]): CamtMatch[] {
  return matches.filter((m) => m.kind === 'auto' && m.invoiceId);
}

/** Facture payée : statut et date seulement. Numéro, lignes et montant restent ceux de l’originale. */
export function invoiceMarkedPaid(inv: Invoice, paidAt: string): Invoice {
  const date = /^\d{4}-\d{2}-\d{2}$/.test(paidAt) ? paidAt : inv.paidAt ?? '';
  return { ...inv, status: 'paid', paidAt: date || inv.paidAt };
}
