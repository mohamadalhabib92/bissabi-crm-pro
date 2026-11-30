import NetInfo from '@react-native-community/netinfo';
import { useEffect, useState } from 'react';
import { flushJournal } from '@/lib/erp/journal';
import { createSupabaseRemote } from '@/lib/erp/supabaseSync';
import { useErpJournal } from '@/lib/erp/useErp';
import { supabaseConfigured } from '@/lib/telephonie/supabase';
import { Badge, Button, Card, Muted, Row } from '@/ui/kit';

/**
 * Indicateur de synchro. Sans réseau ou sans Supabase, le CRM reste utilisable :
 * la file locale n’est pas vidée.
 */
export function SyncStatus() {
  const journal = useErpJournal();
  const [online, setOnline] = useState(true);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const pending = journal.outbox.filter((op) => op.status !== 'synced').length;
  const failed = journal.outbox.filter((op) => op.status === 'error').length;

  useEffect(() => {
    let stop = () => {};
    try {
      stop = NetInfo.addEventListener((state) => {
        setOnline(state.isConnected !== false);
      });
    } catch {
      setOnline(true);
    }
    return () => stop();
  }, []);

  useEffect(() => {
    if (!journal.ready || !supabaseConfigured || !online) return;
    const remote = createSupabaseRemote();
    if (!remote) return;
    let alive = true;
    flushJournal(remote, { online: true, configured: true }).then((result) => {
      if (!alive) return;
      const errors = result.ops.filter((op) => op.status === 'error').length;
      if (errors) setNote('Envoi reporté. La copie sur cet appareil est inchangée.');
    }).catch(() => {
      if (alive) setNote('Synchro impossible pour le moment. Les comptes restent sur l’appareil.');
    });
    return () => {
      alive = false;
    };
  }, [journal.ready, online]);

  const label = !supabaseConfigured
    ? 'Supabase non configuré — tout reste sur cet appareil'
    : !online
      ? `Hors ligne — ${pending} changement(s) en attente`
      : pending
        ? `${pending} changement(s) à envoyer`
        : 'Copie locale à jour';

  const send = async () => {
    const remote = createSupabaseRemote();
    if (!remote || !online) {
      setNote(!supabaseConfigured ? 'Ajoutez l’URL et la clé anon pour activer l’envoi. Rien n’a été envoyé.' : 'Hors ligne. La file reste sur l’appareil.');
      return;
    }
    setBusy(true);
    try {
      const result = await flushJournal(remote, { online: true, configured: true });
      const errors = result.ops.filter((op) => op.status === 'error').length;
      setNote(errors ? `${errors} envoi(s) reporté(s). Les données locales sont intactes.` : 'File traitée.');
    } catch {
      setNote('Synchro impossible. Les données locales sont intactes.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card>
      <Row style={{ justifyContent: 'space-between', gap: 8 }}>
        <Muted style={{ flex: 1 }}>{label}</Muted>
        <Badge label={failed ? 'À réessayer' : !supabaseConfigured ? 'Local' : !online ? 'Hors ligne' : pending ? 'File' : 'OK'} tone={failed ? 'warning' : !online || !supabaseConfigured ? 'neutral' : pending ? 'info' : 'success'} />
      </Row>
      {note ? <Muted style={{ marginTop: 6 }}>{note}</Muted> : null}
      <Button small variant="secondary" title={busy ? 'Envoi…' : 'Synchroniser'} onPress={() => void send()} disabled={busy} style={{ marginTop: 8, alignSelf: 'flex-start' }} accessibilityLabel="Synchroniser la file locale" />
    </Card>
  );
}
