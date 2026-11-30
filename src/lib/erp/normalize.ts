import { fnv1a } from '../preserve';

/** Même règle que `bissabi_erp.normalize_email`. */
export function normalizeEmail(raw: string | null | undefined): string | null {
  const v = (raw ?? '').trim().toLowerCase();
  return v.length ? v : null;
}

/**
 * Même règle que `bissabi_erp.normalize_phone`.
 * 00… → +, 0… → +41, sinon préfixe +. Invalide → null (pas de faux doublon).
 */
export function normalizePhone(raw: string | null | undefined): string | null {
  if (raw == null) return null;
  let n = raw.replace(/[^0-9+]/g, '');
  if (!n) return null;
  if (n.startsWith('00')) n = `+${n.slice(2)}`;
  else if (n.startsWith('0')) n = `+41${n.slice(1)}`;
  else if (!n.startsWith('+')) n = `+${n}`;
  return /^\+[1-9][0-9]{6,14}$/.test(n) ? n : null;
}

export function isSourceChannel(value: string): boolean {
  return value === 'crm_pro' || value === 'hmf' || value === 'wix_bissabi' || value.startsWith('shopify_');
}

/** JSON stable : même charge utile → même empreinte, quel que soit l’ordre des clés. */
export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map((item) => stableStringify(item)).join(',')}]`;
  const obj = value as Record<string, unknown>;
  return `{${Object.keys(obj)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stableStringify(obj[key])}`)
    .join(',')}}`;
}

export function payloadHash(kind: string, payload: unknown): string {
  return fnv1a(stableStringify({ kind, payload }));
}
