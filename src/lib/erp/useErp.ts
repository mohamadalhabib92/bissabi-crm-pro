import { useEffect, useState } from 'react';
import { loadJSON, saveJSON } from '../storage';
import { ERP_STORAGE_KEYS, getJournal, hydrateJournal, subscribeJournal, type JournalState } from './journal';
import { EMPTY_HMF } from './types';

let hydratePromise: Promise<void> | null = null;
let journalReady = false;

/** Une seule lecture disque. La file déjà en mémoire est fusionnée, pas écrasée. */
export function ensureJournalHydrated(): Promise<void> {
  if (!hydratePromise) {
    hydratePromise = (async () => {
      const [outbox, proposals, activity, hmf] = await Promise.all([
        loadJSON(ERP_STORAGE_KEYS.outbox, [] as JournalState['outbox']),
        loadJSON(ERP_STORAGE_KEYS.proposals, [] as JournalState['proposals']),
        loadJSON(ERP_STORAGE_KEYS.activity, [] as JournalState['activity']),
        loadJSON(ERP_STORAGE_KEYS.hmf, { ...EMPTY_HMF }),
      ]);
      hydrateJournal({ outbox, proposals, activity, hmf });
      journalReady = true;
    })();
  }
  return hydratePromise;
}

export function useErpJournal(): JournalState & { ready: boolean } {
  const [snapshot, setSnapshot] = useState(getJournal());
  const [ready, setReady] = useState(journalReady);
  useEffect(() => subscribeJournal(() => setSnapshot({ ...getJournal(), hmf: { ...getJournal().hmf } })), []);
  useEffect(() => {
    let alive = true;
    ensureJournalHydrated().then(() => {
      if (!alive) return;
      setReady(true);
      setSnapshot(getJournal());
    }).catch(() => {
      if (alive) setReady(true);
    });
    return () => {
      alive = false;
    };
  }, []);
  useEffect(() => {
    if (!ready) return;
    const current = getJournal();
    void saveJSON(ERP_STORAGE_KEYS.outbox, current.outbox);
    void saveJSON(ERP_STORAGE_KEYS.proposals, current.proposals);
    void saveJSON(ERP_STORAGE_KEYS.activity, current.activity);
    void saveJSON(ERP_STORAGE_KEYS.hmf, current.hmf);
  }, [snapshot, ready]);
  return { ...snapshot, ready };
}
