# Kaizen

Petites améliorations sûres. `main` n’est pas fusionné depuis ces entrées.

## 2026-11-23

Écart visé : QR-facture suisse (repère bexio). Les factures déjà émises ne sont pas réécrites : numéro, lignes, montant et référence QR restent ceux du stockage.

### 1. Géométrie du QR (SIX)

**Avant.** Le SVG annonçait 46 mm, mais il était dans une colonne flexible de la section paiement, sans `min-width` ni `flex: 0 0 46mm`. À l’impression la colonne d’informations le comprimait (souvent vers ~35 mm). La croix était déjà au ratio 7/46.

**Après.** Boîte verrouillée 46 × 46 mm (`qrBoxStyle`), croix 7 × 7 mm, récépissé 62 × 105 mm et section paiement 148 × 105 mm en `flex: 0 0` (ils ne rétrécissent plus). Aucun `35mm` dans le HTML.

**Fichiers.** `src/lib/qrbill.ts`, `src/lib/documents.ts`

**Tests.** `tests/kaizen-2026-11-23.test.ts` (symbole, boîte, bandes). `tests/passe1.test.ts` (QR décodé, 46 mm) reste vert.

### 2. Convertir une offre en facture en un geste

**Avant.** Le bouton « Convertir en facture » était petit, dans la rangée du bas, et absent tant que l’offre n’avait pas de numéro.

**Après.** Bouton principal « Convertir en facture » sur la fiche (il enregistre puis ouvre le brouillon). Dans Ventes, les offres envoyées ou acceptées ont « Facturer ». Une offre déjà liée ne crée pas une seconde facture. Le brouillon naît sans numéro : le numéro n’est posé qu’à l’émission.

**Fichiers.** `src/lib/offers.ts`, `src/lib/data.tsx`, `src/app/offer/[id].tsx`, `src/app/(tabs)/sales.tsx`

**Tests.** `tests/kaizen-2026-11-23.test.ts` (brouillon neuf, offre et facture émise inchangées).

### 3. Section paiement lisible

**Avant.** Toute la bande QR était en 8 pt, y compris les valeurs de la section paiement et le montant.

**Après.** Récépissé toujours en 8 pt. Valeurs de la section paiement en 10 pt, montant en 11 pt gras (guide de style SIX). Le libellé « Scannez pour payer » reste au-dessus de la bande.

**Fichiers.** `src/lib/documents.ts`

**Tests.** `tests/kaizen-2026-11-23.test.ts` (`payinfo` 10 pt, montant 11 pt).

## 2026-12-04

Écart visé : encaissement QR (camt.054), repère bexio. Aucune migration de schéma. Les factures déjà émises gardent numéro, lignes et montant.

### 1. Test qui verrouille la géométrie du QR

**Avant.** Les constantes 46 mm et 7 mm étaient testées, pas la croix dessinée dans le SVG une fois rapportée à la taille d’impression.

**Après.** `tests/kaizen-2026-12-04.test.ts` mesure le carré de la croix dans le SVG et exige 7 mm quand le symbole est imprimé à 46 × 46 mm. Le HTML de facture doit contenir la boîte `width:46mm;height:46mm`. Un `35mm` ferait échouer le test.

**Fichiers.** `tests/kaizen-2026-12-04.test.ts` (le dessin reste dans `src/lib/qrbill.ts` et `src/lib/documents.ts`).

**Tests.** `tests/kaizen-2026-12-04.test.ts`.

### 2. Rapprochement camt.054

**Avant.** Un paiement bancaire se pointait à la main, facture par facture. Aucun import camt.054.

**Après.** Ventes → « camt.054 » : lecture du fichier (ou collage XML). Chaque crédit est rapproché par la référence QRR ou SCOR. Même référence et même montant au centime, sur une facture ouverte : reconnu automatiquement, puis « Enregistrer les paiements reconnus » la marque payée (date de comptabilisation). Montant différent, référence inconnue, plusieurs factures ou débit : revue manuelle, avec rattachement explicite. Une facture déjà payée n’est pas réécrite. Le numéro et les lignes ne changent pas. Rien n’est stocké tant que l’utilisateur n’enregistre pas.

**Fichiers.** `src/lib/camt054.ts`, `src/app/camt.tsx`, `src/app/(tabs)/sales.tsx`, `src/app/_layout.tsx`

**Tests.** `tests/kaizen-2026-12-04.test.ts` (auto, inconnu, débit, écart de montant, facture d’origine inchangée).
