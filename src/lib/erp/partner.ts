import type { Account } from '../model';
import { normalizeEmail, normalizePhone } from './normalize';
import { DEFAULT_ENTITY, type PartnerRole, type PartnerView } from './types';

const ROLE_SET = new Set<PartnerRole>(['client_b2b', 'client_hmf', 'cook', 'caterer', 'courier', 'supplier']);

export function isPartnerRole(value: string): value is PartnerRole {
  return ROLE_SET.has(value as PartnerRole);
}

/** Archivé = présent, jamais retiré de la liste stockée. */
export function isArchivedAccount(account: { archivedAt?: string | null }): boolean {
  return typeof account.archivedAt === 'string' && account.archivedAt.length > 0;
}

export function rolesForAccount(account: Account): PartnerRole[] {
  const roles: PartnerRole[] = ['client_b2b'];
  if (/fourniss/i.test(account.type) && !roles.includes('supplier')) roles.push('supplier');
  return roles;
}

/**
 * Projection. La fiche d’origine est recopiée dans `localAccount` :
 * un champ inconnu (note interne, extension future) n’est pas écarté.
 */
export function accountToPartner(account: Account): PartnerView {
  const externalRefs: Record<string, string> = {};
  if (account.ext) externalRefs.crm_ext = account.ext;
  if (account.source) externalRefs.crm_source = account.source;
  return {
    id: account.id,
    entityCode: DEFAULT_ENTITY,
    roles: rolesForAccount(account),
    sourceChannel: 'crm_pro',
    displayName: account.nom,
    email: account.contact_email ?? '',
    phone: account.contact_tel ?? '',
    emailNormalized: normalizeEmail(account.contact_email),
    phoneNormalized: normalizePhone(account.contact_tel),
    externalRefs,
    archivedAt: account.archivedAt ?? null,
    localAccount: account,
  };
}

/** Charge envoyée au hub. `local_account` contient la fiche entière. */
export function partnerPayload(account: Account, archivedAt?: string | null): Record<string, unknown> {
  const view = accountToPartner(account);
  return {
    local_id: account.id,
    source_channel: 'crm_pro',
    entity_code: view.entityCode,
    roles: view.roles,
    display_name: view.displayName,
    email: view.email,
    phone: view.phone,
    external_refs: view.externalRefs,
    local_account: account,
    notes: account.notes ?? '',
    archived_at: archivedAt === undefined ? (account.archivedAt ?? null) : archivedAt,
  };
}
