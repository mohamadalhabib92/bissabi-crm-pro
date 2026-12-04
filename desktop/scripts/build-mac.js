const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const desktopRoot = path.join(__dirname, '..');
const repoRoot = path.join(desktopRoot, '..');

/**
 * Décide signature et notarisation à partir de l'environnement réel.
 * Aucune valeur n'est inventée : secret absent = build non signé.
 */
function signingPlan(env) {
  const link = String(env.CSC_LINK || '').trim();
  const name = String(env.CSC_NAME || '').trim();
  const password = String(env.CSC_KEY_PASSWORD || '').trim();
  const hasCert = Boolean(link || name);
  const hasNotaryPassword = Boolean(
    String(env.APPLE_ID || '').trim()
    && String(env.APPLE_APP_SPECIFIC_PASSWORD || '').trim()
    && String(env.APPLE_TEAM_ID || '').trim(),
  );
  const hasNotaryApi = Boolean(
    String(env.APPLE_API_KEY || '').trim()
    && String(env.APPLE_API_KEY_ID || '').trim()
    && String(env.APPLE_API_ISSUER || '').trim(),
  );
  const hasNotary = hasNotaryPassword || hasNotaryApi;
  return {
    sign: hasCert,
    notarize: hasCert && hasNotary,
    discovery: Boolean(name) && !link,
    notes: {
      certificateMissing: !hasCert,
      passwordMissing: Boolean(link) && !password,
      notaryMissing: !hasNotary,
      notarizeBlockedWithoutCert: hasNotary && !hasCert,
    },
  };
}

function overlayFor(plan) {
  if (!plan.sign) {
    return {
      mac: {
        identity: null,
        hardenedRuntime: false,
        gatekeeperAssess: false,
        notarize: false,
      },
    };
  }
  return {
    mac: {
      hardenedRuntime: true,
      gatekeeperAssess: false,
      notarize: plan.notarize,
      entitlements: 'build/entitlements.mac.plist',
      entitlementsInherit: 'build/entitlements.mac.inherit.plist',
    },
  };
}

function explain(plan) {
  if (!plan.sign) {
    console.log('Signature : ignorée. CSC_LINK et CSC_NAME sont absents.');
    console.log('Le .dmg et le .app universels ne seront pas signés. Gatekeeper affichera « développeur non identifié ».');
    console.log('Contournement utilisateur : clic droit → Ouvrir. Ce script n’invente aucun certificat.');
  } else {
    console.log('Signature : CSC_LINK ou CSC_NAME est défini. electron-builder tentera de signer. Le certificat n’est pas dans le dépôt.');
    if (plan.notes.passwordMissing) {
      console.log('Attention : CSC_LINK est défini sans CSC_KEY_PASSWORD. Si le .p12 a un mot de passe, la signature échouera. Aucun mot de passe n’est substitué.');
    }
  }
  if (plan.notarize) {
    console.log('Notarisation : identifiants Apple complets détectés. electron-builder soumettra l’app après signature.');
  } else if (plan.notes.notarizeBlockedWithoutCert) {
    console.log('Notarisation : identifiants Apple présents, mais sans certificat de signature elle ne peut pas aboutir. Elle reste désactivée.');
  } else {
    console.log('Notarisation : ignorée. Il faut APPLE_ID + APPLE_APP_SPECIFIC_PASSWORD + APPLE_TEAM_ID, ou APPLE_API_KEY + APPLE_API_KEY_ID + APPLE_API_ISSUER.');
    console.log('Ces secrets ne sont pas dans le dépôt et ne sont pas fabriqués ici.');
  }
}

function main() {
  const index = path.join(repoRoot, 'dist', 'index.html');
  if (!fs.existsSync(index)) {
    console.error('dist/index.html est absent. Depuis la racine : npm run build:web');
    process.exit(1);
  }
  const plan = signingPlan(process.env);
  explain(plan);
  if (!plan.sign) process.env.CSC_IDENTITY_AUTO_DISCOVERY = 'false';
  else if (plan.discovery) process.env.CSC_IDENTITY_AUTO_DISCOVERY = 'true';
  const builder = path.join(desktopRoot, 'node_modules', '.bin', 'electron-builder');
  // -c.mac.* est fusionné avec electron-builder.yml. Un --config fichier
  // remplacerait le yml au lieu de le compléter.
  const args = ['--mac', '--universal', '--publish', 'never'];
  if (!plan.sign) {
    args.push('-c.mac.identity=null', '-c.mac.hardenedRuntime=false', '-c.mac.gatekeeperAssess=false', '-c.mac.notarize=false');
  } else {
    args.push(
      '-c.mac.hardenedRuntime=true',
      '-c.mac.gatekeeperAssess=false',
      `-c.mac.notarize=${plan.notarize ? 'true' : 'false'}`,
      '-c.mac.entitlements=build/entitlements.mac.plist',
      '-c.mac.entitlementsInherit=build/entitlements.mac.inherit.plist',
    );
  }
  const result = spawnSync(builder, args, {
    cwd: desktopRoot,
    env: process.env,
    stdio: 'inherit',
  });
  process.exit(result.status === null ? 1 : result.status);
}

module.exports = { signingPlan, overlayFor };

if (require.main === module) main();
