import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useState } from 'react';
import { Pressable, Text, useColorScheme, View } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { AppSidebar } from '@/components/AppSidebar';
import { MacKeyboard } from '@/components/MacKeyboard';
import { DataProvider, useData } from '@/lib/data';
import { useShell } from '@/lib/useShell';
import { AppErrorBoundary, BootFallback } from '@/ui/AppGuard';
import { FeedbackProvider, useReducedMotion } from '@/ui/motion';
import { alpha, applyScheme, theme as t, type Scheme } from '@/ui/theme';

function Root() {
  // Apparence système (clair / sombre). Les jetons sont réécrits avant le rendu des enfants ;
  // seule la navigation est remontée (clé) — les données restent dans DataProvider, rien n'est relu ni perdu.
  const scheme: Scheme = useColorScheme() === 'dark' ? 'dark' : 'light';
  const reduceMotion = useReducedMotion();
  const shell = useShell();
  applyScheme(scheme);
  const { ready, loadError, writeError, dismissWriteError, retry } = useData();
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (ready || loadError) {
      setSlow(false);
      return;
    }
    const id = setTimeout(() => setSlow(true), 3000);
    return () => clearTimeout(id);
  }, [ready, loadError]);
  // Stockage local uniquement : aucun appel réseau au démarrage. Le repli évite un indicateur infini.
  if (loadError) return <BootFallback title="Ouverture impossible" text={loadError} onRetry={retry} />;
  if (!ready) {
    return (
      <BootFallback
        title="Ouverture des données locales…"
        text={slow ? 'Le chargement dépasse 3 secondes. Réessayer relit l’appareil : rien n’est enregistré, les données déjà présentes ne sont pas remplacées.' : 'Lecture de la mémoire de l’appareil.'}
        onRetry={slow ? retry : undefined}
      />
    );
  }
  return (
    <View key={scheme} style={{ flex: 1, backgroundColor: t.bg }}>
      <StatusBar style={scheme === 'dark' ? 'light' : 'dark'} />
      {writeError ? (
        <View style={{ backgroundColor: t.dangerBg, paddingHorizontal: 16, paddingVertical: 12 }}>
          <Text style={{ color: t.danger, fontWeight: '700' }}>Enregistrement impossible</Text>
          <Text style={{ color: t.text, marginTop: 4, lineHeight: 20 }}>{writeError}</Text>
          <Pressable accessibilityRole="button" accessibilityLabel="Masquer l’alerte d’enregistrement" onPress={dismissWriteError} style={{ marginTop: 8, minHeight: 44, justifyContent: 'center' }}>
            <Text style={{ color: t.primary, fontWeight: '700' }}>Masquer</Text>
          </Pressable>
        </View>
      ) : null}
      <MacKeyboard>
        <View style={{ flex: 1, flexDirection: 'row' }}>
          {shell.sidebar ? <AppSidebar /> : null}
          <View style={{ flex: 1 }}>
            <Stack screenOptions={{ headerTintColor: t.primary, headerStyle: { backgroundColor: alpha(t.surface, 0.94) }, headerShadowVisible: true, contentStyle: { backgroundColor: t.bg }, headerBackTitle: 'Retour', headerTitleStyle: { color: t.text, fontWeight: '700' }, animation: reduceMotion ? 'none' : 'default' }}>
              <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
              <Stack.Screen name="account/[id]" options={{ title: 'Compte' }} />
              <Stack.Screen name="offer/[id]" options={{ title: 'Offre' }} />
              <Stack.Screen name="invoice/[id]" options={{ title: 'Facture' }} />
              <Stack.Screen name="credit/[id]" options={{ title: 'Avoir' }} />
              <Stack.Screen name="expense/[id]" options={{ title: 'Dépense' }} />
              <Stack.Screen name="import" options={{ title: 'Import CSV — comptes' }} />
              <Stack.Screen name="import-vibecode" options={{ title: 'Import Vibecode (JSON)' }} />
              <Stack.Screen name="settings" options={{ title: 'Réglages société' }} />
              <Stack.Screen name="partners/index" options={{ title: 'Partenaires' }} />
              <Stack.Screen name="partners/merge" options={{ title: 'Revue des doublons' }} />
              <Stack.Screen name="config" options={{ title: 'Configuration' }} />
            </Stack>
          </View>
        </View>
      </MacKeyboard>
    </View>
  );
}

export default function Layout() {
  return (
    <SafeAreaProvider>
      <AppErrorBoundary>
        <DataProvider>
          <FeedbackProvider>
            <Root />
          </FeedbackProvider>
        </DataProvider>
      </AppErrorBoundary>
    </SafeAreaProvider>
  );
}
