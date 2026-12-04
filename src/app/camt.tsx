import * as DocumentPicker from 'expo-document-picker';
import { useState } from 'react';
import { autoMatches, invoiceMarkedPaid, matchCamt, parseCamt054, type CamtMatch } from '@/lib/camt054';
import { useData } from '@/lib/data';
import { chf, dateCH, todayISO } from '@/lib/format';
import { isOpenStatus } from '@/lib/model';
import { Badge, Button, Card, Field, H2, Muted, Notice, Row, Screen, Spacer } from '@/ui/kit';

export default function CamtScreen() {
  const { invoices, saveInvoice } = useData();
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const [rows, setRows] = useState<CamtMatch[] | null>(null);
  const [saved, setSaved] = useState(0);
  const [link, setLink] = useState<Record<string, string>>({});
  const [doneLines, setDoneLines] = useState<string[]>([]);

  const analyse = (xml: string) => {
    setSaved(0);
    setLink({});
    setDoneLines([]);
    const parsed = parseCamt054(xml);
    if (!parsed.ok) {
      setRows(null);
      setError(parsed.error);
      return;
    }
    setError('');
    setRows(matchCamt(parsed.lines, invoices));
  };

  const pick = async () => {
    try {
      const r = await DocumentPicker.getDocumentAsync({ type: ['text/xml', 'application/xml', 'text/plain', '*/*'], copyToCacheDirectory: true });
      if (r.canceled || !r.assets?.[0]) return;
      const a = r.assets[0];
      const content = a.file ? await a.file.text() : await (await fetch(a.uri)).text();
      setText(content);
      analyse(content);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Lecture du fichier impossible.');
    }
  };

  const applyOne = (invoiceId: string, paidAt: string) => {
    const inv = invoices.find((i) => i.id === invoiceId);
    if (!inv || !isOpenStatus(inv.status)) return false;
    const next = invoiceMarkedPaid(inv, paidAt || todayISO());
    if (next.number !== inv.number || next.lines !== inv.lines) return false;
    return !!saveInvoice(next);
  };

  const refresh = (applied: { lineId: string; invoiceId: string; date: string }[]) => {
    const next = invoices.map((inv) => {
      const hit = applied.find((a) => a.invoiceId === inv.id);
      return hit ? invoiceMarkedPaid(inv, hit.date || todayISO()) : inv;
    });
    setDoneLines((ids) => [...ids, ...applied.map((a) => a.lineId)]);
    setRows(matchCamt((rows ?? []).map((r) => r.line), next));
  };

  const applyAuto = () => {
    if (!rows) return;
    const applied: { lineId: string; invoiceId: string; date: string }[] = [];
    for (const row of autoMatches(rows)) {
      if (row.invoiceId && applyOne(row.invoiceId, row.line.date)) applied.push({ lineId: row.line.id, invoiceId: row.invoiceId, date: row.line.date });
    }
    setSaved(applied.length);
    refresh(applied);
  };

  const applyManual = (row: CamtMatch) => {
    const id = link[row.line.id];
    if (!id) return;
    if (!applyOne(id, row.line.date)) {
      setError('Rien n’a été écrit. La facture choisie n’est pas ouverte, ou l’enregistrement a été refusé.');
      return;
    }
    setError('');
    setSaved((k) => k + 1);
    refresh([{ lineId: row.line.id, invoiceId: id, date: row.line.date }]);
  };

  const open = invoices.filter((i) => isOpenStatus(i.status));
  const visible = (rows ?? []).filter((r) => !doneLines.includes(r.line.id));
  const review = visible.filter((r) => r.kind !== 'auto' && r.kind !== 'debit' && r.kind !== 'already');
  const autos = autoMatches(visible);

  return (
    <Screen>
      <H2>Rapprochement camt.054</H2>
      <Muted>Les paiements sont reconnus par la référence QR (QRR ou SCOR). Une facture déjà émise garde son numéro, ses lignes et son montant : seule une facture ouverte peut passer à « Payée ».</Muted>
      <Spacer />
      <Button icon="document-attach-outline" title="Choisir un fichier camt.054" onPress={() => void pick()} accessibilityLabel="Choisir un fichier camt.054" />
      <Spacer h={8} />
      <Field label="Ou coller le XML" value={text} onChangeText={setText} multiline placeholder="<Document>…" autoCorrect={false} autoCapitalize="none" />
      <Button variant="secondary" title="Analyser" onPress={() => analyse(text)} accessibilityLabel="Analyser le camt.054 collé" />
      {error ? <><Spacer h={8} /><Notice tone="danger" title="Import impossible" text={error} /></> : null}
      {saved ? <><Spacer h={8} /><Notice tone="success" title={`${saved} paiement(s) enregistré(s)`} text="Les factures ouvertes reconnues sont marquées payées. Leurs numéros n’ont pas changé." /></> : null}
      {rows ? (
        <>
          <Spacer />
          <Muted>{autos.length} reconnu(s) automatiquement · {review.length} à revoir · {rows.filter((r) => r.kind === 'already').length} déjà payée(s) · {rows.filter((r) => r.kind === 'debit').length} débit(s) ignoré(s).</Muted>
          <Spacer h={8} />
          <Button title={autos.length ? `Enregistrer les ${autos.length} paiement(s) reconnu(s)` : 'Aucun paiement reconnu'} disabled={!autos.length} onPress={applyAuto} accessibilityLabel="Enregistrer les paiements reconnus automatiquement" />
          {autos.map((row) => (
            <Card key={row.line.id}>
              <Row style={{ justifyContent: 'space-between' }}>
                <H2>{row.invoiceNumber}</H2>
                <Badge label="Reconnu" tone="success" />
              </Row>
              <Muted>{chf(row.line.amount)} · {row.line.date ? dateCH(row.line.date) : 'date absente'} · {row.line.reference}</Muted>
            </Card>
          ))}
          {review.length ? <H2>Revue manuelle</H2> : null}
          {review.map((row) => (
            <Card key={row.line.id}>
              <Row style={{ justifyContent: 'space-between' }}>
                <Muted>{row.line.debtor || 'Débiteur inconnu'}</Muted>
                <Badge label={row.kind === 'amount' ? 'Montant différent' : row.kind === 'ambiguous' ? 'Plusieurs factures' : 'Sans correspondance'} tone="warning" />
              </Row>
              <Muted>{chf(row.line.amount)} {row.line.currency || 'CHF'} · {row.line.date ? dateCH(row.line.date) : '—'} · réf. {row.line.reference || 'absente'}</Muted>
              {row.invoiceNumber ? <Muted>Facture vue : {row.invoiceNumber} ({row.invoiceAmount != null ? chf(row.invoiceAmount) : '—'})</Muted> : null}
              <Spacer h={8} />
              <Muted>Rattacher à une facture ouverte</Muted>
              <Row wrap>
                {open.map((inv) => (
                  <Button
                    key={inv.id}
                    small
                    variant={link[row.line.id] === inv.id ? 'primary' : 'ghost'}
                    title={inv.number || 'Brouillon'}
                    accessibilityLabel={`Rattacher à la facture ${inv.number}`}
                    onPress={() => setLink((m) => ({ ...m, [row.line.id]: inv.id }))}
                  />
                ))}
              </Row>
              <Button small variant="secondary" title="Enregistrer ce rapprochement" disabled={!link[row.line.id]} onPress={() => applyManual(row)} accessibilityLabel="Enregistrer le rapprochement manuel" />
            </Card>
          ))}
        </>
      ) : null}
    </Screen>
  );
}
