# Bureau macOS — Bissabi CRM Pro

Enveloppe Electron autour de l’export web Expo (`dist/`). Une seule application **universelle** contient les tranches Mach-O `x86_64` (Intel) et `arm64` (Apple Silicon). Electron a été retenu plutôt que Tauri : `electron-builder --universal` sur le runner `macos-latest` assemble les binaires précompilés des deux architectures, sans chaîne Rust, et un protocole `bissabi://` sert le `baseUrl` `/bissabi-crm-pro` tel quel.

L’app iOS, le bundle `com.vibecode.bissabicrmpro-h7qq2g`, `experiments.baseUrl` et les clés `@bissabi-crm-pro/` ne changent pas. Le bureau a sa propre origine (`bissabi://crm`, partition `persist:bissabi-crm`). Le bac à sable du renderer est désactivé : avec lui, Chromium refuse `localStorage` sur ce protocole et l’app s’ouvrirait vide. `nodeIntegration` reste faux et l’isolation de contexte reste vraie. Cette origine ne lit pas et n’efface pas le `localStorage` du navigateur ni le stockage de l’app iOS. Les sauvegardes JSON existantes restent le moyen de copier des données d’un côté à l’autre.

Electron 45 demande **macOS 13 (Ventura) ou plus récent**, sur Intel comme sur Apple Silicon. Le PWA (Safari → Ajouter au Dock, ou « Installer » dans Chrome) couvre les Mac qui n’installent pas ce binaire.

## Lancer en local (Mac)

```bash
npm run build:web
npm --prefix desktop ci
npm run desktop
```

`npm run build:desktop` enchaîne l’export et le `.dmg`. Cette commande ne réussit que sur macOS.

## Signature et notarisation — état réel

Le dépôt **ne contient aucun** certificat, profil, mot de passe Apple, ni fichier `.p12` / `.p8`. Le workflow et `desktop/scripts/build-mac.js` ne les fabriquent pas.

Sans secrets, le build est **non signé** et **non notarisé** :

- `CSC_IDENTITY_AUTO_DISCOVERY=false`
- `mac.identity: null`
- `hardenedRuntime: false` (le durcissement sans signature empêche souvent le lancement)
- `notarize: false`
- Gatekeeper affiche « développeur non identifié ». Contournement : clic droit sur l’app → Ouvrir.

Pour signer, définir ces secrets dans le dépôt (GitHub → Settings → Secrets), puis relancer le workflow à la main :

| Variable | Rôle |
| --- | --- |
| `CSC_LINK` | Certificat **Developer ID Application** (`.p12`), chemin ou base64. Pas dans le git. |
| `CSC_KEY_PASSWORD` | Mot de passe du `.p12`. Vide seulement si le fichier n’en a pas. |
| `CSC_NAME` | Nom de l’identité dans le trousseau, si le certificat y est déjà. Alternative à `CSC_LINK`. |

Pour notariser, il faut **en plus** une signature réussie et l’un de ces jeux complets :

| Jeu | Variables |
| --- | --- |
| Mot de passe d’app | `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID` |
| Clé API App Store Connect | `APPLE_API_KEY`, `APPLE_API_KEY_ID`, `APPLE_API_ISSUER` |

Si les identifiants de notarisation sont présents mais qu’aucun certificat ne l’est, la notarisation reste désactivée : Apple refuserait un binaire non signé. `forceCodeSigning` n’est pas activé, pour qu’un run sans secrets produise quand même le `.dmg`.

Les entitlements (`desktop/build/entitlements.mac.plist`) ne servent que lorsque la signature est réellement demandée. Ce sont les droits JIT habituels d’Electron, pas une identité Apple.

## Workflow

`.github/workflows/build-macos-universal.yml` est en `workflow_dispatch` uniquement. Il ne s’exécute pas sur un push, ne déploie pas GitHub Pages, n’appelle pas EAS et n’applique aucune migration Supabase. Il produit un `.dmg` et un `.zip` (le `.zip` contient `Bissabi CRM Pro.app`). L’étape `lipo -archs` échoue si les tranches `x86_64` et `arm64` ne sont pas toutes les deux dans le binaire.

## Menu et fenêtre

La barre de menus est celle de macOS (application, fichier, édition, présentation, fenêtre). Aucune entrée n’efface les données. La géométrie de la fenêtre est dans `~/Library/Application Support/Bissabi CRM Pro/window-state.json`, à part du CRM. L’impression des factures ouvre une fenêtre `about:blank` ; `mailto:` et `https:` partent vers le système.
