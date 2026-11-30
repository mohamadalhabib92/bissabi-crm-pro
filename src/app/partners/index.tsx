import { Stack, useRouter } from 'expo-router';
import { Text, View } from 'react-native';
import { SyncStatus } from '@/components/SyncStatus';
import { useData } from '@/lib/data';
import { hmfOverlaps, openDuplicatePairs } from '@/lib/erp/duplicates';
import { useErpJournal } from '@/lib/erp/useErp';
import { accountToPartner, isArchivedAccount } from '@/lib/erp/partner';
import { chf } from '@/lib/format';
import { stageLabel } from '@/lib/model';
import { useShell } from '@/lib/useShell';
import { Badge, Button, Card, Empty, H1, H2, ListItem, Muted, Row, Screen, Spacer } from '@/ui/kit';
import { theme as t } from '@/ui/theme';

/** Partenaires CRM (projection des comptes) et lecture seule Home Made Food. */
export default function PartnersScreen() {
  const { accounts } = useData();
  const journal = useErpJournal();
  const router = useRouter();
  const shell = useShell();
  const partners = accounts.map(accountToPartner);
  const active = partners.filter((partner) => !isArchivedAccount(partner.localAccount));
  const archived = partners.filter((partner) => isArchivedAccount(partner.localAccount));
  const duplicates = openDuplicatePairs(accounts, journal.proposals);
  const overlaps = hmfOverlaps(accounts, journal.hmf);
  const overlapIds = new Set(overlaps.map((row) => row.accountId));

  return (
    <Screen spread>
      <Stack.Screen options={{ title: 'Partenaires' }} />
      <H1>Partenaires</H1>
      <Muted>Les comptes Bissabi restent la copie de travail. Home Made Food est en lecture seule.</Muted>
      <Spacer />
      <SyncStatus />
      <Spacer />
      <Row wrap>
        <Button title={duplicates.length ? `Relire ${duplicates.length} doublon(s)` : 'Relire les doublons'} onPress={() => router.push('/partners/merge')} />
      </Row>
      <Spacer h={20} />
      <H2>Comptes CRM</H2>
      <Muted>{active.length} fiche(s) active(s) · entité bissabi_drinks_ba · canal crm_pro</Muted>
      <Spacer h={8} />
      {active.length ? (
        <View style={{ flexDirection: shell.wide ? 'row' : 'column', flexWrap: 'wrap', gap: 12 }}>
          {active.map((partner) => (
            <Card key={partner.id} style={{ flexGrow: 1, flexBasis: shell.wide ? 280 : '100%' }} onPress={() => router.push({ pathname: '/account/[id]', params: { id: partner.id } })} accessibilityLabel={`Ouvrir ${partner.displayName}`}>
              <Row style={{ justifyContent: 'space-between', gap: 8 }}>
                <Text style={{ color: t.text, fontWeight: '800', flex: 1 }}>{partner.displayName}</Text>
                {overlapIds.has(partner.id) ? <Badge label="E-mail HMF" tone="info" /> : null}
              </Row>
              <Muted>{partner.localAccount.ville || '—'} ({partner.localAccount.canton}) · {stageLabel(partner.localAccount.etape)}</Muted>
              <Muted>{partner.email || 'sans e-mail'} · {partner.phone || 'sans téléphone'}</Muted>
              <Muted>{partner.roles.join(', ')}</Muted>
            </Card>
          ))}
        </View>
      ) : (
        <Empty icon="people-outline" title="Aucun partenaire actif" text="Les comptes créés dans l’onglet Comptes apparaissent ici." />
      )}
      {archived.length ? (
        <>
          <Spacer h={20} />
          <H2>Archivés après fusion</H2>
          <Muted>Ces fiches restent dans les données. Elles ne sont plus proposées pour une nouvelle pièce.</Muted>
          <Spacer h={8} />
          <Card>
            {archived.map((partner) => (
              <ListItem key={partner.id} icon="archive-outline" title={partner.displayName} subtitle={`Fusionnée vers ${accounts.find((account) => account.id === partner.localAccount.mergedInto)?.nom ?? partner.localAccount.mergedInto ?? '—'}`} onPress={() => router.push({ pathname: '/account/[id]', params: { id: partner.id } })} />
            ))}
          </Card>
        </>
      ) : null}
      <Spacer h={20} />
      <H2>Home Made Food</H2>
      <Muted>
        {journal.hmf.pulledAt
          ? `Lecture du ${journal.hmf.pulledAt.slice(0, 16).replace('T', ' ')}. Aucune écriture vers HMF.`
          : 'Pas encore de copie locale. La synchro la remplit si le pont est lisible. Sinon la liste reste vide et le CRM continue.'}
      </Muted>
      {journal.hmf.lastError ? <Muted style={{ marginTop: 6 }}>Dernière lecture : {journal.hmf.lastError}</Muted> : null}
      <Spacer h={8} />
      <View style={{ flexDirection: shell.wide ? 'row' : 'column', gap: 12, alignItems: 'stretch' }}>
        <Card style={{ flex: 1 }}>
          <H2>Contacts et vendeurs</H2>
          {journal.hmf.contacts.length || journal.hmf.sellers.length ? (
            <>
              {journal.hmf.contacts.map((contact) => (
                <ListItem key={contact.external_id} icon="restaurant-outline" title={contact.display_name || contact.external_id} subtitle={`${contact.kind} · ${contact.email || 'sans e-mail'} · ${(contact.roles || []).join(', ') || 'rôle non précisé'}`} />
              ))}
              {journal.hmf.sellers.map((seller) => (
                <ListItem key={seller.external_id} icon="storefront-outline" title={seller.display_name || seller.external_id} subtitle={`Vendeur · ${seller.kind}`} />
              ))}
            </>
          ) : (
            <Muted>Aucun contact HMF sur cet appareil.</Muted>
          )}
        </Card>
        <Card style={{ flex: 1 }}>
          <H2>Commandes</H2>
          {journal.hmf.orders.length ? (
            journal.hmf.orders.map((order) => (
              <ListItem key={order.external_id} icon="receipt-outline" title={order.external_id} subtitle={`${order.status} · ${chf(order.total_cents / 100)} ${order.currency}`} />
            ))
          ) : (
            <Muted>Aucune commande HMF sur cet appareil.</Muted>
          )}
        </Card>
      </View>
    </Screen>
  );
}
