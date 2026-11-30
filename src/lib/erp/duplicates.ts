import type { Account } from '../model';
import { normalizeEmail, normalizePhone } from './normalize';
import { isArchivedAccount } from './partner';
import type { HmfCache, MergeProposal } from './types';

export type DuplicatePair = {
  leftId: string;
  rightId: string;
  matchOn: 'email' | 'phone';
  matchValue: string;
  alsoPhone: boolean;
};

function pairKey(a: string, b: string): string {
  return a < b ? `${a}|${b}` : `${b}|${a}`;
}

/**
 * Doublons locaux : même e-mail normalisé ou même téléphone.
 * Les fiches archivées et les valeurs vides ne comptent pas.
 * Aucune fusion n’est appliquée ici.
 */
export function findDuplicatePairs(accounts: Account[]): DuplicatePair[] {
  const active = accounts.filter((account) => !isArchivedAccount(account));
  const found = new Map<string, DuplicatePair>();
  const consider = (matchOn: 'email' | 'phone', valueOf: (account: Account) => string | null) => {
    const groups = new Map<string, Account[]>();
    for (const account of active) {
      const value = valueOf(account);
      if (!value) continue;
      const list = groups.get(value) ?? [];
      list.push(account);
      groups.set(value, list);
    }
    for (const [value, list] of groups) {
      for (let i = 0; i < list.length; i++) {
        for (let j = i + 1; j < list.length; j++) {
          const key = pairKey(list[i].id, list[j].id);
          const prev = found.get(key);
          if (prev && matchOn === 'phone') {
            prev.alsoPhone = true;
            continue;
          }
          if (prev) continue;
          found.set(key, { leftId: list[i].id, rightId: list[j].id, matchOn, matchValue: value, alsoPhone: false });
        }
      }
    }
  };
  consider('email', (account) => normalizeEmail(account.contact_email));
  consider('phone', (account) => normalizePhone(account.contact_tel));
  return [...found.values()];
}

/** Une paire déjà rejetée ne revient pas. Une fusion annulée redevient visible. */
export function openDuplicatePairs(accounts: Account[], proposals: MergeProposal[]): DuplicatePair[] {
  const closed = new Set(
    proposals
      .filter((proposal) => proposal.status === 'rejected' || proposal.status === 'approved')
      .map((proposal) => pairKey(proposal.winnerId, proposal.loserId)),
  );
  return findDuplicatePairs(accounts).filter((pair) => !closed.has(pairKey(pair.leftId, pair.rightId)));
}

export type HmfMatch = { accountId: string; contactExternalId: string; matchOn: 'email' | 'phone'; matchValue: string };

/** Signal en lecture seule. Ne propose pas de fusion vers Home Made Food. */
export function hmfOverlaps(accounts: Account[], cache: HmfCache): HmfMatch[] {
  const byEmail = new Map<string, string>();
  for (const contact of cache.contacts) {
    const email = normalizeEmail(contact.email);
    if (email && !byEmail.has(email)) byEmail.set(email, contact.external_id);
  }
  const matches: HmfMatch[] = [];
  for (const account of accounts) {
    if (isArchivedAccount(account)) continue;
    const email = normalizeEmail(account.contact_email);
    if (email && byEmail.has(email)) {
      matches.push({ accountId: account.id, contactExternalId: byEmail.get(email)!, matchOn: 'email', matchValue: email });
    }
  }
  return matches;
}
