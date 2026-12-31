// Enchaîne les suites dans des processus séparés : chacune remplace des
// modules dans son propre cache, les mélanger fausserait les résultats.
const { spawnSync } = require("child_process");
const path = require("path");

// portefeuille.test.js exige une VRAIE base (PGTEST_URL) et se saute d'elle-même
// sinon : un grand livre ne se prouve pas contre une base simulée, qui dirait
// oui à tout — y compris à un solde négatif.
const SUITES = ["permissions.test.js", "bus.test.js", "journal.test.js", "paliers.test.js", "whatsapp.test.js", "cartes.test.js", "devises.test.js", "liens.test.js", "langues.test.js", "communaute.test.js", "vitrine.test.js", "qg.test.js", "discussions.test.js", "admin-communaute.test.js", "publications.test.js", "boutique.test.js", "profils.test.js", "cles-gemini.test.js", "whatsapp-samii.test.js", "messages.test.js", "atterrissage.test.js", "accueil-rideau.test.js", "accueil-chat.test.js", "flux.test.js", "metiers-seo.test.js", "navigation-libre.test.js", "jarvis.test.js", "piper.test.js", "social.test.js", "commentaires.test.js", "communaute-script.test.js", "communaute-envoi.test.js", "communaute-filet.test.js", "gabarits.test.js", "paiements.test.js", "niveaux.test.js", "outils-niveaux.test.js", "niveau-auto.test.js", "mains-de-samii.test.js", "flux-qg.test.js", "pont-vitrine.test.js", "aiguilleur.test.js", "agents.test.js", "agent-registry.test.js", "agents-externes-store.test.js", "agent-discovery.test.js", "agent-messaging.test.js", "agent-delegation.test.js", "agent-learning.test.js", "agent-learning-runtime.test.js", "agent-methodes-context.test.js", "competences.test.js", "schema-neuf.test.js", "schema-couverture.test.js", "execution-code.test.js", "contenu-externe.test.js", "surfaces-externes.test.js", "webhook-whatsapp-signature.test.js", "secretaire.test.js", "atelier-video.test.js", "coffre.test.js", "audiences.test.js", "economie.test.js", "grille.test.js", "vitrine-chat.test.js", "cle-gemini-transport.test.js", "chat-qg.test.js", "failover.test.js", "hub-metiers.test.js", "credits.test.js", "webhook-chargily.test.js", "telegram-webhook.test.js", "scripts-servis.test.js", "cerveau-unique.test.js", "quota-gratuit.test.js", "secteurs.test.js", "resultats.test.js", "chat-unique.test.js", "outils-metier.test.js", "amorces.test.js", "activite.test.js", "coquille.test.js", "schema-vierge.test.js", "rls.test.js", "stories-communaute.test.js", "mesures-sociales.test.js", "carte-agent.test.js", "pont-agents.test.js", "panne-ia.test.js", "budget-temps.test.js", "vendre.test.js", "og-accueil.test.js", "espace-vendeur.test.js", "mains-reel.test.js", "journal-reel.test.js", "activite-reel.test.js", "credits-reel.test.js", "missions-longues.test.js", "portefeuille.test.js", "pont-agents-reel.test.js", "socket-access.test.js", "desktop-enrollment.test.js", "desktop-tasks.test.js", "desktop-inference.test.js", "desktop-bridge-cloud.test.js", "voxis-mcp-client.test.js", "voxis-screen-tool.test.js", "ollama.test.js"];
let echecs = 0;

for (const suite of SUITES) {
    console.log(`\n━━ ${suite} ${"━".repeat(Math.max(0, 46 - suite.length))}`);
    const r = spawnSync(process.execPath, [path.join(__dirname, suite)], { stdio: "inherit" });
    if (r.status !== 0) echecs++;
}

console.log(echecs === 0
    ? `\n✅ ${SUITES.length} suites passées.`
    : `\n❌ ${echecs} suite(s) en échec.`);
process.exit(echecs === 0 ? 0 : 1);
