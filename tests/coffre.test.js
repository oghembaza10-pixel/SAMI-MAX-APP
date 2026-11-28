// ==========================================================================
// SAMII OS — LE COFFRE : CE QUI EST CHIFFRÉ, ET CE QUI DOIT RESTER LISIBLE
// ==========================================================================
//
// CE QUI ÉTAIT EN CLAIR. La colonne `connecteurs.config` contenait, en JSON
// texte : le jeton de rafraîchissement Google — qui donne accès à toute une
// boîte mail, sans expiration — le jeton d'une page Meta, celui d'un bot
// Telegram, la clé d'un transporteur.
//
// ── LES DEUX FAUTES SYMÉTRIQUES QUE CETTE SUITE SURVEILLE ────────────────
//
//   1. UN SECRET QUI RESTE EN CLAIR. C'est l'état d'avant, et c'est la
//      raison du chantier.
//
//   2. UN CHAMP DE ROUTAGE QUI SE FAIT CHIFFRER. Celle-là est pire, parce
//      qu'elle est SILENCIEUSE. Huit requêtes cherchent à l'intérieur de ce
//      JSON pour router — `config LIKE '%"chatId":"…"%'`,
//      `(config::jsonb)->>'pageId'`. Chiffrer un de ces champs ne lève aucune
//      erreur : la requête ne trouve simplement plus rien, et un message
//      WhatsApp entrant n'atteint plus son workspace.
//
// Les deux sont mesurées ici, et la seconde est mesurée avec les VRAIES
// formes de requête, contre un vrai Postgres.
//
// ── POURQUOI UN VRAI POSTGRES POUR LA SECONDE MOITIÉ ─────────────────────
//
// AGENTS.md : « les doublures de base de données n'exécutent pas le SQL ».
// Toute la question est de savoir si `LIKE` et `::jsonb` trouvent encore
// leur ligne après chiffrement. Une doublure répondrait ce qu'on lui a
// appris à répondre.
//
// Sans PGTEST_URL, la partie coffre tourne quand même : elle n'a besoin
// d'aucune base.
// ==========================================================================
const path = require("path");
const crypto = require("crypto");
const RACINE = path.join(__dirname, "..");

let verifs = 0;
const echecs = [];
const verifier = (ok, message) => { verifs++; if (!ok) echecs.push(message); };

// ⚠️ AVANT LE REQUIRE. services/connectorService.js charge services/db.js, qui
// lit DATABASE_URL à la construction de son pool. Le piège est déjà raconté
// dans tests/rls.test.js et tests/atelier-video.test.js.
if (process.env.PGTEST_URL) process.env.DATABASE_URL = process.env.PGTEST_URL;

// Deux clés de test, fabriquées ici. Ce ne sont pas des secrets : elles ne
// servent qu'à cette suite et meurent avec le processus.
const CLE_A = crypto.randomBytes(32).toString("base64");
const CLE_B = crypto.randomBytes(32).toString("base64");

const coffre = require(path.join(RACINE, "services/coffre.js"));

// Les champs sur lesquels les huit requêtes de routage cherchent. Relevés un
// par un dans le code le 2026-11-28. AUCUN ne doit jamais être chiffré.
const CHAMPS_DE_ROUTAGE = [
    "chatId",          // routes/telegram.js (×3)
    "apiId",           // routes/webhook-whatsapp.js — identifiant d'instance
    "phoneNumberId",   // routes/webhook-whatsapp.js
    "numero",          // routes/webhook-whatsapp.js
    "sourceUrl",       // routes/webhook-woocommerce.js
    "pageId",          // routes/auth-meta.js, engines/social/commentaires.js
    "igAccountId",     // idem
    "scope",           // services/secretaire.js — « gmail.send »
    "mode", "identifiant", "connectedAt", "email", "expiresAt",
];

(async () => {
    process.env.CLE_CONNECTEURS = CLE_A;
    delete process.env.CLE_CONNECTEURS_ANCIENNE;

    // ══════════════════════════════════════════════════════════════════════
    // 1. UN SECRET QUI ENTRE RESSORT IDENTIQUE
    // ══════════════════════════════════════════════════════════════════════
    const JETON = "1//0gLUn-éàç_LONG-jeton-de-rafraichissement_" + "x".repeat(120);

    const enveloppe = coffre.fermer(JETON);
    verifier(typeof enveloppe === "string" && coffre.estEnveloppe(enveloppe),
        `fermer() ne rend pas une enveloppe reconnaissable : ${JSON.stringify(enveloppe)}`);
    verifier(!enveloppe.includes(JETON) && !enveloppe.includes("jeton-de-rafraichissement"),
        "le secret apparaît EN CLAIR dans l'enveloppe : le chiffrement ne chiffre rien");
    verifier(coffre.ouvrir(enveloppe) === JETON,
        "le tour fermer/ouvrir ne rend pas le secret d'origine — accents et longueur compris");

    // Deux fermetures du même secret doivent différer. Réutiliser le vecteur
    // d'initialisation en GCM ne dégrade pas la confidentialité : il la
    // détruit.
    verifier(coffre.fermer(JETON) !== coffre.fermer(JETON),
        "deux chiffrements du même secret sont identiques : le vecteur d'initialisation est " +
        "réutilisé, et en GCM cela casse complètement la confidentialité");

    // ── ON DÉTECTE QU'ON A TOUCHÉ AU CONTENU ──────────────────────────────
    //
    // C'est l'intérêt de GCM sur un simple CBC : une enveloppe modifiée ne
    // s'ouvre pas, au lieu de rendre des octets arbitraires qu'on enverrait
    // ensuite à Google comme s'il s'agissait d'un jeton.
    const morceaux = enveloppe.split(".");
    const altere = [morceaux[0], morceaux[1], morceaux[2],
        morceaux[3].slice(0, -4) + "AAAA"].join(".");
    verifier(coffre.ouvrir(altere) === null,
        "une enveloppe ALTÉRÉE s'ouvre quand même : on utiliserait un contenu fabriqué par " +
        "quelqu'un d'autre comme jeton d'accès");

    const tagCasse = [morceaux[0], morceaux[1], "AAAAAAAAAAAAAAAAAAAAAA", morceaux[3]].join(".");
    verifier(coffre.ouvrir(tagCasse) === null,
        "une enveloppe dont le sceau d'authenticité est faux s'ouvre quand même");

    // ── UNE AUTRE CLÉ N'OUVRE PAS ─────────────────────────────────────────
    process.env.CLE_CONNECTEURS = CLE_B;
    verifier(coffre.ouvrir(enveloppe) === null,
        "une enveloppe s'ouvre avec une AUTRE clé : le chiffrement ne protège de rien");

    // ── LA ROTATION ───────────────────────────────────────────────────────
    //
    // On pose la nouvelle clé, on garde l'ancienne le temps que les lignes se
    // réécrivent. Sans ce double essai, changer de clé rendrait tous les
    // connecteurs muets d'un coup.
    process.env.CLE_CONNECTEURS = CLE_B;
    process.env.CLE_CONNECTEURS_ANCIENNE = CLE_A;
    verifier(coffre.ouvrir(enveloppe) === JETON,
        "pendant une rotation, l'ancienne clé n'ouvre plus les enveloppes qu'elle a fermées : " +
        "changer de clé couperait tous les connecteurs d'un coup");
    const avecB = coffre.fermer(JETON);
    delete process.env.CLE_CONNECTEURS_ANCIENNE;
    verifier(coffre.ouvrir(avecB) === JETON,
        "une enveloppe fermée pendant la rotation ne s'ouvre pas avec la clé COURANTE : la " +
        "rotation ne finirait jamais");
    verifier(coffre.ouvrir(enveloppe) === null,
        "l'ancienne clé ouvre encore alors qu'elle a été retirée : la rotation ne protège de rien");

    process.env.CLE_CONNECTEURS = CLE_A;

    // ══════════════════════════════════════════════════════════════════════
    // 2. CE QUI EST CHIFFRÉ, ET CE QUI RESTE LISIBLE
    // ══════════════════════════════════════════════════════════════════════
    const CONFIG = {
        // routage — doit rester en clair
        chatId: "111222333", apiId: "7103", phoneNumberId: "9988",
        numero: "237600000000", sourceUrl: "https://boutique.example",
        pageId: "PAGE-1", igAccountId: "IG-1", mode: "reel",
        scope: "https://www.googleapis.com/auth/gmail.send https://www.googleapis.com/auth/calendar",
        // secrets — doivent être fermés
        refreshToken: JETON, pageAccessToken: "EAAG-page", botToken: "8123:AAH-bot",
        apiToken: "green-api-token", apiKey: "d360-key",
    };

    const ferme = coffre.fermerConfig(CONFIG);

    for (const champ of ["refreshToken", "pageAccessToken", "botToken", "apiToken", "apiKey"]) {
        verifier(coffre.estEnveloppe(ferme[champ]),
            `« ${champ} » n'est PAS chiffré : c'est un secret, et c'est tout l'objet de ce ` +
            "chantier");
    }

    // ── LA FAUTE SILENCIEUSE, CELLE QUI CASSE LE ROUTAGE ──────────────────
    for (const champ of CHAMPS_DE_ROUTAGE) {
        if (!(champ in CONFIG)) continue;
        verifier(ferme[champ] === CONFIG[champ],
            `« ${champ} » a été CHIFFRÉ alors qu'il sert à ROUTER. Aucune erreur ne serait ` +
            "levée : la requête ne trouverait simplement plus sa ligne. Pour « numero » ou " +
            "« apiId », cela veut dire qu'un message WhatsApp entrant n'atteint plus son " +
            "workspace, et personne ne le voit passer");
    }

    // Et aucun de ces noms ne figure dans la liste des champs protégés —
    // vérifié par NOM, pas seulement par effet, pour attraper un ajout
    // malheureux à la liste.
    for (const champ of CHAMPS_DE_ROUTAGE) {
        verifier(!coffre.estSecret(champ),
            `« ${champ} » est entré dans CHAMPS_SECRETS alors qu'une requête de routage ` +
            "cherche dessus : la casse serait totale et muette");
    }

    const ouvert = coffre.ouvrirConfig(ferme);
    verifier(ouvert.refreshToken === JETON && ouvert.botToken === "8123:AAH-bot",
        "le tour complet d'une config ne rend pas ses secrets d'origine");
    verifier(ouvert.chatId === "111222333" && ouvert.scope === CONFIG.scope,
        "le tour complet altère un champ de routage");

    // ── FERMER DEUX FOIS NE CHIFFRE PAS DEUX FOIS ─────────────────────────
    //
    // connectorService.save() relit, fusionne, réécrit. Sans ce garde-fou, la
    // deuxième sauvegarde chiffrerait l'enveloppe, et la lecture suivante
    // rendrait une enveloppe au lieu du jeton.
    const refermé = coffre.fermerConfig(ferme);
    verifier(coffre.ouvrir(refermé.refreshToken) === JETON,
        "fermer une config DÉJÀ fermée chiffre une deuxième fois : après deux sauvegardes, le " +
        "jeton devient illisible");

    // ── UN CHAMP VIDE N'EST PAS CHIFFRÉ ───────────────────────────────────
    //
    // Les connecteurs « placeholder » de cette base ont des jetons vides.
    // Chiffrer une chaîne vide produirait une enveloppe, donc une valeur
    // VRAIE là où le code teste `if (!config.botToken)`.
    const vide = coffre.fermerConfig({ botToken: "", refreshToken: null, chatId: "1" });
    verifier(vide.botToken === "" && vide.refreshToken === null,
        `un secret vide est chiffré (${JSON.stringify(vide)}) : le code qui teste « si pas de ` +
        "jeton » croirait en trouver un, et tenterait l'appel avec une enveloppe");

    // ══════════════════════════════════════════════════════════════════════
    // 3. PERDRE LA CLÉ NE DOIT PAS DÉTRUIRE LES JETONS
    // ══════════════════════════════════════════════════════════════════════
    //
    // ⚠️ LE PIÈGE LE PLUS DANGEREUX DE CE CHANTIER, et il est irréversible.
    //
    // connectorService.save() relit la config, la FUSIONNE, puis réécrit le
    // tout. Si ouvrirConfig() rendait `null` pour une enveloppe illisible, ce
    // `null` se propagerait par-dessus le jeton chiffré et l'EFFACERAIT en
    // base. Perdre la clé aurait alors voulu dire perdre les jetons, à la
    // première sauvegarde, sans retour possible.
    process.env.CLE_CONNECTEURS = CLE_B;   // mauvaise clé pour `ferme`
    const sansLaBonneCle = coffre.ouvrirConfig(ferme);
    verifier(sansLaBonneCle.refreshToken === ferme.refreshToken,
        "une enveloppe illisible est remplacée au lieu d'être conservée : la prochaine " +
        "sauvegarde écrirait cette valeur par-dessus le jeton et le DÉTRUIRAIT. Reposer la " +
        "bonne clé ne suffirait plus — il n'y aurait plus rien à ouvrir");

    // Le tour doit être sans perte : rouvrir avec la bonne clé après un
    // aller-retour par la mauvaise.
    const reecrit = coffre.fermerConfig(sansLaBonneCle);
    process.env.CLE_CONNECTEURS = CLE_A;
    verifier(coffre.ouvrirConfig(reecrit).refreshToken === JETON,
        "après une lecture ratée puis une réécriture, le jeton est perdu : le tour n'est pas " +
        "sans perte, et une clé mal posée quelques minutes coûterait tous les connecteurs");

    // ══════════════════════════════════════════════════════════════════════
    // 4. SANS CLÉ : ÇA MARCHE, ET ÇA SE DIT
    // ══════════════════════════════════════════════════════════════════════
    //
    // Refuser l'écriture casserait toute connexion sur un déploiement où la
    // clé n'est pas encore posée — donc le jour de la mise en service. On
    // écrit en clair, et on le DIT à chaque fois. Ce que AGENTS.md interdit,
    // c'est le repli SILENCIEUX.
    delete process.env.CLE_CONNECTEURS;
    delete process.env.CLE_CONNECTEURS_ANCIENNE;

    verifier(coffre.disponible() === false,
        "le coffre se déclare actif sans aucune clé posée");
    verifier(coffre.fermer("x") === null,
        "fermer() rend quelque chose sans clé : on croirait avoir chiffré");

    const criees = [];
    const warnReel = console.warn;
    console.warn = (m) => criees.push(String(m));
    const sansCle = coffre.fermerConfig({ refreshToken: JETON, chatId: "1" });
    console.warn = warnReel;

    verifier(sansCle.refreshToken === JETON,
        "sans clé, l'écriture est refusée : aucune connexion de connecteur ne serait plus " +
        "possible sur un déploiement où la clé n'est pas encore posée");
    verifier(criees.some((m) => /EN CLAIR/.test(m) && /refreshToken/.test(m)),
        `sans clé, l'écriture en clair ne crie PAS (${JSON.stringify(criees)}). C'est exactement ` +
        "le repli muet qu'AGENTS.md interdit : « rien ne le signale »");

    // Une clé mal formée vaut une absence de clé, et le dit aussi.
    const errReel = console.error;
    const erreurs = [];
    console.error = (m) => erreurs.push(String(m));
    process.env.CLE_CONNECTEURS = Buffer.from("trop-courte").toString("base64");
    const avecCleCourte = coffre.disponible();
    console.error = errReel;
    verifier(avecCleCourte === false,
        "une clé de mauvaise longueur est acceptée : elle produirait des enveloppes qu'on ne " +
        "saurait plus ouvrir, et on ne s'en apercevrait qu'au prochain rafraîchissement");
    // Le message doit donner la longueur ATTENDUE et la commande qui
    // fabrique une clé correcte. Un refus qui dit seulement « non » laisse
    // chercher, et c'est à ce moment-là qu'on bricole.
    verifier(erreurs.some((m) => /au lieu de 32/.test(m)),
        `une clé de mauvaise longueur ne dit pas la longueur attendue : ${JSON.stringify(erreurs)}`);
    verifier(erreurs.some((m) => /randomBytes\(32\)/.test(m)),
        "le refus ne donne pas la commande qui fabrique une clé correcte");

    // Et aucune clé, jamais, dans un message.
    verifier(!criees.concat(erreurs).some((m) => m.includes(CLE_A) || m.includes(CLE_B)),
        "une CLÉ apparaît dans un message de journal : elle serait à changer immédiatement");
    verifier(!criees.concat(erreurs).some((m) => m.includes(JETON)),
        "un SECRET apparaît dans un message de journal");

    process.env.CLE_CONNECTEURS = CLE_A;

    // ══════════════════════════════════════════════════════════════════════
    // 5. SUR UNE VRAIE BASE : LE ROUTAGE SURVIT AU CHIFFREMENT
    // ══════════════════════════════════════════════════════════════════════
    const URL = process.env.PGTEST_URL;
    if (!URL) {
        console.log("⏭️  Aucune PGTEST_URL — routage SQL après chiffrement non vérifié.");
    } else if (!/localhost|127\.0\.0\.1|host=\//.test(URL) || !/test/i.test(URL)) {
        console.error("❌ PGTEST_URL doit être une base LOCALE dont le nom contient « test ». Suite refusée.");
        process.exit(1);
    } else {
        const db = require(path.join(RACINE, "services/db.js"));
        const connecteurs = require(path.join(RACINE, "services/connectorService.js"));

        await db.query(`CREATE TABLE IF NOT EXISTS connecteurs (
            id SERIAL PRIMARY KEY, workspace_id TEXT, user_id TEXT, type TEXT NOT NULL,
            plateforme TEXT, config TEXT, mode TEXT DEFAULT 'reel',
            actif BOOLEAN DEFAULT true, created_at TIMESTAMP DEFAULT NOW())`);

        const WS = `WS-coffre-${process.pid}`;
        const nettoyer = () => db.query(`DELETE FROM connecteurs WHERE workspace_id = $1`, [WS]);
        await nettoyer();

        await connecteurs.save(WS, "telegram", { chatId: "111222333", botToken: "8123:AAH-bot" });
        await connecteurs.save(WS, "whatsapp", {
            apiId: "7103", numero: "237600000000", phoneNumberId: "9988",
            apiToken: "green-token", token: "cloud-token",
        });
        await connecteurs.save(WS, "google", {
            scope: CONFIG.scope, refreshToken: JETON, expiresAt: 123,
        });

        // ── CE QUI DORT VRAIMENT DANS LA COLONNE ──────────────────────────
        const brutes = await db.query(
            `SELECT type, config FROM connecteurs WHERE workspace_id = $1`, [WS]);
        const toutLeTexte = brutes.map((r) => r.config).join("\n");

        verifier(!toutLeTexte.includes(JETON),
            "le jeton de rafraîchissement est stocké EN CLAIR dans la colonne : c'est " +
            "précisément ce que ce chantier devait supprimer");
        verifier(!toutLeTexte.includes("8123:AAH-bot") && !toutLeTexte.includes("green-token"),
            "un jeton de bot ou de fournisseur est stocké en clair dans la colonne");
        verifier((toutLeTexte.match(new RegExp(coffre.MARQUE, "g")) || []).length >= 4,
            `moins de quatre enveloppes en base (${toutLeTexte.match(new RegExp(coffre.MARQUE, "g"))?.length}) : ` +
            "des secrets sont passés à côté du coffre");

        // La colonne reste du JSON VALIDE — sinon `(config::jsonb)->>` casse.
        for (const r of brutes) {
            let valide = true;
            try { JSON.parse(r.config); } catch { valide = false; }
            verifier(valide,
                `la config du connecteur « ${r.type} » n'est plus du JSON valide : ` +
                "engines/social/commentaires.js interroge cette colonne avec (config::jsonb)->> " +
                "et tomberait en erreur SQL");
        }

        // ── LES VRAIES FORMES DE REQUÊTE DE ROUTAGE, UNE PAR UNE ──────────
        //
        // Ce sont les motifs exacts relevés dans le code. S'ils ne trouvent
        // plus leur ligne, le routage est mort — et muet.
        const routages = [
            ["chatId (routes/telegram.js)", `%"chatId":"111222333"%`],
            ["apiId (webhook-whatsapp.js)", `%"apiId":"7103"%`],
            ["phoneNumberId (webhook-whatsapp.js)", `%"phoneNumberId":"9988"%`],
            ["numero (webhook-whatsapp.js)", `%"numero":"237600000000"%`],
            ["scope gmail.send (secretaire.js)", `%gmail.send%`],
        ];
        for (const [nom, motif] of routages) {
            const trouve = await db.query(
                `SELECT id FROM connecteurs WHERE workspace_id = $1 AND config LIKE $2`, [WS, motif]);
            verifier(trouve.length === 1,
                `le routage par ${nom} ne trouve plus sa ligne après chiffrement ` +
                `(${trouve.length} résultat(s)). Aucune erreur n'est levée : c'est une panne ` +
                "silencieuse, et pour WhatsApp cela veut dire qu'un message entrant est perdu");
        }

        // Et la lecture par jsonb, l'autre forme employée.
        const parJsonb = await db.query(
            `SELECT id FROM connecteurs WHERE workspace_id = $1 AND (config::jsonb)->>$2 = $3`,
            [WS, "chatId", "111222333"]);
        verifier(parJsonb.length === 1,
            "la lecture par (config::jsonb)->> ne trouve plus sa ligne : c'est la forme " +
            "qu'emploie engines/social/commentaires.js pour retrouver un workspace");

        // ── ET LE SERVICE REND LES SECRETS EN CLAIR À SES APPELANTS ───────
        const relu = await connecteurs.getOne(WS, "google");
        verifier(relu?.config?.refreshToken === JETON,
            `connectorService ne rend plus le jeton déchiffré (${JSON.stringify(relu?.config?.refreshToken)?.slice(0, 40)}) : ` +
            "services/google.js le lit tel quel et tous les appels Google échoueraient");
        verifier(relu?.config?.scope === CONFIG.scope,
            "le champ de portée est altéré à la relecture");

        // ── UNE SAUVEGARDE SUR UNE LIGNE DÉJÀ CHIFFRÉE NE PERD RIEN ──────
        //
        // C'est le chemin de services/google.js à chaque rafraîchissement de
        // jeton : il réécrit accessToken et expiresAt SANS toucher au
        // refreshToken. La fusion doit préserver ce dernier.
        await connecteurs.save(WS, "google", { accessToken: "nouveau", expiresAt: 456 });
        const apres = await connecteurs.getOne(WS, "google");
        verifier(apres?.config?.refreshToken === JETON,
            "une sauvegarde partielle a PERDU le jeton de rafraîchissement. C'est le chemin " +
            "pris à chaque renouvellement de jeton Google : le connecteur se déconnecterait " +
            "tout seul au bout d'une heure");
        verifier(apres?.config?.accessToken === "nouveau",
            "la sauvegarde partielle n'a pas écrit le nouveau jeton d'accès");

        // ── LES LIGNES D'AVANT LE CHIFFREMENT SE LISENT ENCORE ────────────
        //
        // C'est ce qui permet de poser la clé sans migration et sans coupure.
        await db.query(
            `INSERT INTO connecteurs (workspace_id, type, config, actif) VALUES ($1,'ancien',$2,true)`,
            [WS, JSON.stringify({ chatId: "999", refreshToken: "jeton-en-clair-d-avant" })]);
        const ancien = await connecteurs.getOne(WS, "ancien");
        verifier(ancien?.config?.refreshToken === "jeton-en-clair-d-avant",
            "une ligne écrite AVANT le chiffrement n'est plus lisible : poser la clé aurait " +
            "coupé tous les connecteurs existants d'un coup");

        // Et elle se chiffre à la première réécriture, sans intervention.
        await connecteurs.save(WS, "ancien", { expiresAt: 1 });
        const migre = (await db.query(
            `SELECT config FROM connecteurs WHERE workspace_id = $1 AND type = 'ancien'`, [WS]))[0];
        verifier(!migre.config.includes("jeton-en-clair-d-avant"),
            "une ligne ancienne reste en clair après réécriture : la migration ne se fait " +
            "jamais, et le chantier ne protège que les nouveaux connecteurs");

        await nettoyer();
    }
})().then(() => {
    if (echecs.length) {
        console.log(`\n❌ coffre : ${echecs.length} problème(s) sur ${verifs} vérifications\n`);
        for (const e of echecs) console.log(`   • ${e}`);
        console.log("");
        process.exit(1);
    }
    console.log(`✅ coffre : ${verifs} vérifications passées`);
}).catch((err) => {
    console.log(`\n❌ coffre : la suite n'a pas pu s'exécuter — ${err.message}\n${err.stack}\n`);
    process.exit(1);
});
