// ==========================================================================
// SAMII OS — LE PLAFOND DES AGENTS, SUR UNE VRAIE BASE
// ==========================================================================
//
// POURQUOI CETTE SUITE EXISTE EN PLUS DE tests/pont-agents.test.js.
//
// Là-bas, services/db est doublé : la doublure rend ce qu'on lui dit de
// rendre. Ça éprouve la DÉCISION prise à partir d'un compte — refuser à
// partir du plafond, fermer quand le compteur est aveugle — et c'est utile.
//
// Ça ne prouve RIEN sur le SQL. Une doublure n'exécute aucune requête : une
// colonne mal nommée, un INTERVAL mal écrit, une comparaison de types
// impossible y passeraient sans bruit. La règle de la maison est explicite :
//
//   « Les doublures de base de données n'exécutent pas le SQL. Elles prouvent
//     qu'on demande la bonne chose, jamais que la base saurait répondre. »
//
// Cette suite-ci lance donc les VRAIES requêtes contre un VRAI Postgres.
// C'est le seul endroit qui peut dire que consommationDuJour() s'exécute.
//
// Elle se saute d'elle-même sans PGTEST_URL — la CI n'a pas de Postgres pour
// « npm test » (voir .github/workflows/base-neuve.yml).
//
// Lancer :
//   PGTEST_URL=postgres://postgres@localhost:5433/samii_test npm test
// ==========================================================================

const path = require("path");

const URL = process.env.PGTEST_URL || "";
if (!URL) {
    console.log("⏭️  Aucune PGTEST_URL — suite pont-agents-reel ignorée (normal hors développement).");
    process.exit(0);
}
// Garde-fou : cette suite ÉCRIT et EFFACE dans api_journal. Elle ne doit
// pouvoir viser qu'une base d'essai, jamais autre chose, même si quelqu'un
// colle la mauvaise URL. api_journal est une table de PRODUCTION ailleurs.
if (!/localhost|127\.0\.0\.1|host=\//.test(URL) || !/test/i.test(URL)) {
    console.error("❌ PGTEST_URL doit être une base LOCALE dont le nom contient « test ». Suite refusée.");
    process.exit(1);
}
process.env.DATABASE_URL = URL;

const RACINE = path.join(__dirname, "..");
const db = require(path.join(RACINE, "services", "db"));
const competences = require(path.join(RACINE, "services", "competencesAgents"));

let verifs = 0;
const echecs = [];
const verifier = (condition, message) => {
    verifs++;
    if (!condition) echecs.push(message);
};

// Une IP qui n'est celle de personne : on n'efface que nos propres lignes.
const IP = "203.0.113.242";           // TEST-NET-3, réservée à la documentation
const CHEMIN = "/essai/pont-agents-reel";

async function nettoyer() {
    await db.query(`DELETE FROM api_journal WHERE ip = $1 OR chemin = $2`, [IP, CHEMIN]);
}

(async () => {

// La table doit exister : sans elle, cette suite ne mesurerait rien et
// passerait en silence, ce qui est exactement le piège qu'on veut éviter.
const existe = await db.query(
    `SELECT COUNT(*)::int AS n FROM information_schema.tables
      WHERE table_schema = 'public' AND table_name = 'api_journal'`);
if (existe[0].n !== 1) {
    console.error("❌ pont-agents-reel : la table api_journal est absente de la base d'essai.");
    console.error("   Applique le schéma d'abord (services/schema.js, preparer()).");
    process.exit(1);
}

await nettoyer();

// ══════════════════════════════════════════════════════════════════════════
// A. LA REQUÊTE S'EXÉCUTE VRAIMENT
// ══════════════════════════════════════════════════════════════════════════
//
// Le premier intérêt de cette suite : si consommationDuJour() contient une
// faute de SQL, elle lève ici. Chez la doublure, elle ne lèverait jamais.

{
    const n = await competences.consommationDuJour({ cleId: null, ip: IP, chemin: CHEMIN });
    verifier(n === 0, `base nettoyée : 0 attendu, la requête a rendu ${n}`);
}

// ══════════════════════════════════════════════════════════════════════════
// B. LE COMPTE SUIT CE QUI EST ÉCRIT
// ══════════════════════════════════════════════════════════════════════════

{
    await db.query(
        `INSERT INTO api_journal (cle_id, workspace_id, methode, chemin, statut, refusee, ip)
         SELECT NULL, NULL, 'POST', $1, 200, false, $2 FROM generate_series(1, 7)`,
        [CHEMIN, IP]);

    const n = await competences.consommationDuJour({ cleId: null, ip: IP, chemin: CHEMIN });
    verifier(n === 7, `7 lignes insérées : 7 attendu, la requête a rendu ${n}`);
}

// ══════════════════════════════════════════════════════════════════════════
// C. LE CLOISONNEMENT : ON NE COMPTE PAS LES APPELS DES AUTRES
// ══════════════════════════════════════════════════════════════════════════
//
// Sans ces filtres, le plafond d'un appelant serait consommé par le trafic
// de tout le monde — et le premier agent un peu actif fermerait la porte à
// tous les suivants.

{
    // Une autre IP, même chemin.
    await db.query(
        `INSERT INTO api_journal (cle_id, workspace_id, methode, chemin, statut, refusee, ip)
         VALUES (NULL, NULL, 'POST', $1, 200, false, $2)`,
        [CHEMIN, "198.51.100.7"]);
    // La même IP, un autre chemin.
    await db.query(
        `INSERT INTO api_journal (cle_id, workspace_id, methode, chemin, statut, refusee, ip)
         VALUES (NULL, NULL, 'POST', $1, 200, false, $2)`,
        ["/essai/un-autre-chemin", IP]);

    const n = await competences.consommationDuJour({ cleId: null, ip: IP, chemin: CHEMIN });
    verifier(n === 7,
        `l'appel d'une autre IP ou d'un autre chemin ne doit pas compter : 7 attendu, rendu ${n}`);

    await db.query(`DELETE FROM api_journal WHERE ip = $1 OR chemin = $2`,
        ["198.51.100.7", "/essai/un-autre-chemin"]);
}

// ══════════════════════════════════════════════════════════════════════════
// D. LA FENÊTRE DE 24 HEURES EST RÉELLE
// ══════════════════════════════════════════════════════════════════════════
//
// Un plafond « par jour » qui compterait depuis toujours finirait par tout
// refuser définitivement. Le INTERVAL doit vraiment écarter l'ancien — et
// c'est typiquement ce qu'une doublure ne peut pas montrer.

{
    await db.query(
        `INSERT INTO api_journal (cle_id, workspace_id, methode, chemin, statut, refusee, ip, created_at)
         SELECT NULL, NULL, 'POST', $1, 200, false, $2, NOW() - INTERVAL '25 hours'
           FROM generate_series(1, 50)`,
        [CHEMIN, IP]);

    const n = await competences.consommationDuJour({ cleId: null, ip: IP, chemin: CHEMIN });
    verifier(n === 7,
        `50 appels d'il y a 25 h ne doivent pas compter : 7 attendu, rendu ${n}`);

    // Et juste à l'intérieur de la fenêtre, ils comptent.
    await db.query(
        `INSERT INTO api_journal (cle_id, workspace_id, methode, chemin, statut, refusee, ip, created_at)
         SELECT NULL, NULL, 'POST', $1, 200, false, $2, NOW() - INTERVAL '23 hours'
           FROM generate_series(1, 3)`,
        [CHEMIN, IP]);

    const apres = await competences.consommationDuJour({ cleId: null, ip: IP, chemin: CHEMIN });
    verifier(apres === 10,
        `3 appels d'il y a 23 h doivent compter : 10 attendu, rendu ${apres}`);
}

// ══════════════════════════════════════════════════════════════════════════
// E. LE COMPTE PAR CLÉ EST UN AUTRE COMPTE QUE CELUI PAR IP
// ══════════════════════════════════════════════════════════════════════════
//
// Le jour où une compétence exigera une clé, le plafond se comptera par clé.
// La branche existe déjà : on l'exécute, pour qu'elle ne soit pas écrite
// d'après une supposition le jour où on en aura besoin.

{
    await db.query(
        `INSERT INTO api_journal (cle_id, workspace_id, methode, chemin, statut, refusee, ip)
         SELECT 987654321, NULL, 'POST', $1, 200, false, $2 FROM generate_series(1, 4)`,
        [CHEMIN, IP]);

    const parCle = await competences.consommationDuJour({ cleId: 987654321, ip: null, chemin: CHEMIN });
    verifier(parCle === 4, `compte par clé : 4 attendu, rendu ${parCle}`);

    // Les lignes portant une clé ne doivent PAS tomber dans le compte
    // anonyme : la branche IP exige `cle_id IS NULL`. Sans ça, un appelant
    // identifié consommerait aussi le quota anonyme de son adresse.
    const parIp = await competences.consommationDuJour({ cleId: null, ip: IP, chemin: CHEMIN });
    verifier(parIp === 10,
        `les lignes avec cle_id ne doivent pas compter dans le quota anonyme : 10 attendu, rendu ${parIp}`);

    const autreCle = await competences.consommationDuJour({ cleId: 111111, ip: null, chemin: CHEMIN });
    verifier(autreCle === 0, `une autre clé part de zéro : 0 attendu, rendu ${autreCle}`);
}

// ══════════════════════════════════════════════════════════════════════════
// F. autoriser() REFUSE VRAIMENT QUAND LE COMPTE RÉEL ATTEINT LE PLAFOND
// ══════════════════════════════════════════════════════════════════════════

{
    const competence = competences.get("commerce-afrique-francophone");
    const plafond = competence.plafondParJour;

    const avant = await competences.consommationDuJour({ cleId: null, ip: IP, chemin: CHEMIN });
    const sousLePlafond = await competences.autoriser(competence, { ip: IP, chemin: CHEMIN });
    verifier(sousLePlafond.ok === true,
        `à ${avant}/${plafond}, l'appel doit passer — refusé avec ${JSON.stringify(sousLePlafond)}`);

    await db.query(
        `INSERT INTO api_journal (cle_id, workspace_id, methode, chemin, statut, refusee, ip)
         SELECT NULL, NULL, 'POST', $1, 200, false, $2 FROM generate_series(1, $3)`,
        [CHEMIN, IP, plafond - avant]);

    const atteint = await competences.consommationDuJour({ cleId: null, ip: IP, chemin: CHEMIN });
    verifier(atteint === plafond, `le compte doit valoir exactement ${plafond}, vaut ${atteint}`);

    const bloque = await competences.autoriser(competence, { ip: IP, chemin: CHEMIN });
    verifier(bloque.ok === false, "au plafond, autoriser() doit refuser");
    verifier(bloque.code === "plafond_atteint",
        `le code doit être plafond_atteint, vaut « ${bloque.code} »`);
    verifier(new RegExp(String(plafond)).test(bloque.message || ""),
        `le message doit dire le chiffre, vaut « ${bloque.message} »`);
}

// ══════════════════════════════════════════════════════════════════════════
// G. TABLE ABSENTE → FERMÉ, ET LA REQUÊTE LÈVE POUR DE VRAI
// ══════════════════════════════════════════════════════════════════════════
//
// Chez la doublure, on simule la panne. Ici on la PROVOQUE : la table est
// renommée, donc Postgres lève vraiment 42P01. C'est la seule façon de
// savoir que le try/catch attrape ce que Postgres envoie réellement.

{
    await db.query(`ALTER TABLE api_journal RENAME TO api_journal_essai_reel`);
    try {
        let aLeve = false;
        try {
            await competences.consommationDuJour({ cleId: null, ip: IP, chemin: CHEMIN });
        } catch (err) {
            aLeve = true;
            verifier(err.code === "42P01",
                `Postgres doit lever 42P01 (table absente), a levé « ${err.code} »`);
        }
        verifier(aLeve, "la requête devait lever quand la table manque, elle a rendu une valeur");

        const decision = await competences.autoriser(
            competences.get("commerce-afrique-francophone"), { ip: IP, chemin: CHEMIN });
        verifier(decision.ok === false,
            "compteur aveugle : autoriser() doit FERMER — un ok:true ici signifierait "
            + "que le plafond a disparu sans que rien ne le dise");
        verifier(decision.code === "plafond_non_mesurable",
            `le code doit être plafond_non_mesurable, vaut « ${decision.code} »`);
    } finally {
        await db.query(`ALTER TABLE api_journal_essai_reel RENAME TO api_journal`);
    }
}

// ══════════════════════════════════════════════════════════════════════════
// H. ON N'A RIEN LAISSÉ DERRIÈRE
// ══════════════════════════════════════════════════════════════════════════

await nettoyer();
{
    const reste = await db.query(
        `SELECT COUNT(*)::int AS n FROM api_journal WHERE ip = $1 OR chemin = $2`, [IP, CHEMIN]);
    verifier(reste[0].n === 0, `le nettoyage doit tout retirer, ${reste[0].n} ligne(s) restent`);
}

// ── VERDICT ──────────────────────────────────────────────────────────────
if (echecs.length) {
    console.log(`\n❌ pont agents (base réelle) : ${echecs.length} problème(s) sur ${verifs} vérifications\n`);
    echecs.forEach((e) => console.log(`   • ${e}`));
    process.exit(1);
}
console.log(`✅ pont agents (base réelle) : ${verifs} vérifications passées`);
process.exit(0);

})().catch(async (err) => {
    // Si la suite plante au milieu, la table peut être restée renommée. On
    // essaie de la remettre : la laisser ainsi casserait toutes les suites
    // suivantes pour une raison qui n'a rien à voir avec elles.
    try { await db.query(`ALTER TABLE api_journal_essai_reel RENAME TO api_journal`); } catch { /* déjà en place */ }
    try { await nettoyer(); } catch { /* rien à faire de plus */ }
    console.error("❌ pont agents (base réelle) : la suite n'a pas pu être jouée —", err.message);
    console.error(err.stack);
    process.exit(1);
});
