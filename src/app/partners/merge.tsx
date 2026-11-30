import { Stack } from 'expo-router';
import { useState } from 'react';
import { Text, View } from 'react-native';
import { useData } from '@/lib/data';
import { openDuplicatePairs, type DuplicatePair } from '@/lib/erp/duplicates';
import { linkedCounts } from '@/lib/erp/merge';
import { useErpJournal } from '@/lib/erp/useErp';
import { isArchivedAccount } from '@/lib/erp/partner';
import { stageLabel, type Account } from '@/lib/model';
import { useShell } from '@/lib/useShell';
import { Badge, Button, Card, Empty, H1, H2, Muted, Notice, Row, Screen, Spacer } from '@/ui/kit';
import { theme as t } from '@/ui/theme';

function Side({ account, store, onKeep }: { account: Account; store: { invoices: { accountId: string }[]; offers: { accountId: string }[]; creditNotes: { accountId: string }[]; expenses: { supplier: string; accountId?: string }[] }; onKeep: () => void }) {
  const counts = linkedCounts(store, account);
  return (
    <Card style={{ flex: 1 }}>
      <H2>{account.nom}</H2>
      <Muted>{account.type} · {stageLabel(account.etape)}</Muted>
      <Muted>{account.ville || '—'} ({account.canton})</Muted>
      <Text style={{ color: t.text, marginTop: 8 }}>{account.contact_email || 'sans e-mail'}</Text>
      <Text style={{ color: t.text }}>{account.contact_tel || 'sans téléphone'}</Text>
      <Spacer h={8} />
      <Muted>{counts.invoices} facture(s) · {counts.offers} offre(s) · {counts.creditNotes} avoir(s) · {counts.expenses} dépense(s)</Muted>
      {account.notes ? <Muted style={{ marginTop: 8 }}>{account.notes}</Muted> : <Muted style={{ marginTop: 8 }}>Aucune note</Muted>}
      <Button title="Conserver cette fiche" onPress={onKeep} style={{ marginTop: 12 }} accessibilityLabel={`Conserver ${account.nom} et archiver l’autre fiche`} />
    </Card>
  );
}

/** Revue manuelle. Rien n’est fusionné tant qu’une fiche n’est pas explicitement conservée. */
export default function MergeReview() {
  const data = useData();
  const journal = useErpJournal();
  const shell = useShell();
  const pairs = openDuplicatePairs(data.accounts, journal.proposals);
  const [cursor, setCursor] = useState(0);
  const [message, setMessage] = useState<string | null>(null);
  const pair: DuplicatePair | undefined = pairs[cursor] ?? pairs[0];
  const left = data.accounts.find((account) => account.id === pair?.leftId);
  const right = data.accounts.find((account) => account.id === pair?.rightId);
  const store = { invoices: data.invoices, offers: data.offers, creditNotes: data.creditNotes, expenses: data.expenses };
  const approved = journal.proposals.filter((proposal) => proposal.status === 'approved');

  const keep = (winnerId: string, loserId: string) => {
    if (!pair) return;
    const res = data.approvePartnerMerge(winnerId, loserId, { matchOn: pair.matchOn, matchValue: pair.matchValue });
    setMessage(res.ok ? 'Fusion enregistrée. La fiche archivée et toutes les pièces restent dans les données. Vous pouvez annuler.' : res.error);
  };

  return (
    <Screen spread>
      <Stack.Screen options={{ title: 'Revue des doublons' }} />
      <H1>Revue des doublons</H1>
      <Muted>Même e-mail ou même téléphone. Aucune fusion automatique. Le retour arrière replace les deux fiches et les pièces liées telles qu’elles étaient.</Muted>
      <Spacer />
      {message ? <Notice tone="info" title="Décision" text={message} /> : null}
      {!pairs.length || !left || !right ? (
        <Empty icon="git-compare-outline" title="Aucun doublon à relire" text="Deux comptes avec le même e-mail ou le même téléphone apparaîtront ici." />
      ) : (
        <>
          <Row style={{ justifyContent: 'space-between' }}>
            <Badge label={pair.alsoPhone ? `${pair.matchOn} + téléphone` : pair.matchOn} tone="warning" />
            <Muted>{pair.matchValue}</Muted>
          </Row>
          <Spacer />
          <View style={{ flexDirection: shell.wide ? 'row' : 'column', gap: 12, alignItems: 'stretch' }}>
            <Side account={left} store={store} onKeep={() => keep(left.id, right.id)} />
            <Side account={right} store={store} onKeep={() => keep(right.id, left.id)} />
          </View>
          <Spacer />
          <Row wrap>
            <Button
              variant="secondary"
              title="Rejeter cette paire"
              onPress={() => {
                const res = data.rejectPartnerMerge(left.id, right.id, { matchOn: pair.matchOn, matchValue: pair.matchValue });
                setMessage(res.ok ? 'Paire laissée telle quelle. Elle ne sera plus proposée.' : res.error);
                setCursor((n) => n + 1);
              }}
            />
            {pairs.length > 1 ? <Button variant="ghost" title="Paire suivante" onPress={() => setCursor((n) => (n + 1) % pairs.length)} /> : null}
          </Row>
        </>
      )}
      <Spacer h={24} />
      <H2>Fusions approuvées</H2>
      {approved.length ? (
        approved.map((proposal) => {
          const winner = data.accounts.find((account) => account.id === proposal.winnerId);
          const loser = data.accounts.find((account) => account.id === proposal.loserId);
          return (
            <Card key={proposal.id} style={{ marginBottom: 10 }}>
              <Text style={{ color: t.text, fontWeight: '700' }}>{loser?.nom ?? proposal.loserId} → {winner?.nom ?? proposal.winnerId}</Text>
              <Muted>{loser && isArchivedAccount(loser) ? 'Fiche archivée, pièces rattachées à la fiche conservée.' : 'Fiche source encore active.'}</Muted>
              <Button
                small
                variant="ghost"
                title="Annuler cette fusion"
                onPress={() => {
                  const res = data.rollbackPartnerMerge(proposal.id);
                  setMessage(res.ok ? 'Snapshot restauré. Les numéros de pièces n’ont pas été réattribués.' : res.error);
                }}
                style={{ marginTop: 8, alignSelf: 'flex-start' }}
              />
            </Card>
          );
        })
      ) : (
        <Muted>Aucune fusion approuvée sur cet appareil.</Muted>
      )}
    </Screen>
  );
}
