// ==========================================================================
// SAMII OS — L'ATELIER VIDÉO : UN BRIEF UTILISABLE, OU UN REFUS CLAIR
// ==========================================================================
//
// CE QUI PEUT MAL TOURNER ICI, ET QUI EST DONC MESURÉ
//
// L'atelier ne publie rien tout seul : un humain filme entre la préparation
// et l'envoi. Les fautes graves ne sont donc pas des fautes d'envoi, ce sont
// des fautes de LECTURE :
//
//   1. un brief affiché en bouillie — titre dans la description, plans
//      perdus, hashtags collés — parce que le modèle a répondu un peu à côté
//      du format ;
//   2. une page qui laisse écrire un script, filmer, puis échoue à l'envoi
//      avec une erreur Google illisible, alors que l'autorisation manquante
//      était lisible AVANT.
//
// Le parseur est donc éprouvé sur des sorties IMPARFAITES, pas sur la sortie
// idéale : c'est l'imparfait qui arrive en vrai.
//
// La vérification des portées exige une vraie base — elle lit le connecteur
// stocké. Sans PGTEST_URL, cette partie se saute et le reste tourne quand
// même : le parseur n'a besoin d'aucune base.
// ==========================================================================
const path = require("path");
const RACINE = path.join(__dirname, "..");

let verifs = 0;
const echecs = [];
const verifier = (ok, message) => { verifs++; if (!ok) echecs.push(message); };

// ⚠️ AVANT LE REQUIRE, ET PAS APRÈS. services/atelierVideo.js requiert
// services/db.js au chargement du module, et db.js lit DATABASE_URL pour
// construire son pool À CE MOMENT-LÀ. Poser la variable plus bas, dans le
// corps asynchrone, arrivait trop tard : le pool visait déjà le port 5432 par
// défaut et toute requête échouait en ECONNREFUSED.
//
// C'est le piège exact que tests/rls.test.js raconte déjà, rencontré une
// deuxième fois ici.
if (process.env.PGTEST_URL) process.env.DATABASE_URL = process.env.PGTEST_URL;

const atelier = require(path.join(RACINE, "services/atelierVideo.js"));

(async () => {
    // ══════════════════════════════════════════════════════════════════════
    // 1. UNE SORTIE BIEN FORMÉE SE LIT ENTIÈREMENT
    // ══════════════════════════════════════════════════════════════════════
    const propre = [
        "TITRE: Encaisser par Mobile Money sans terminal",
        "ACCROCHE: Tu perds des ventes parce que le client n'a pas de liquide ?",
        "DESCRIPTION:",
        "Trois façons d'encaisser depuis ton téléphone.",
        "Sans machine, sans frais d'installation.",
        "HASHTAGS: #MobileMoney commerce #Douala #MobileMoney vente_directe",
        "PLANS:",
        "1. (0-3s) Toi face caméra, dans ta boutique | Tu perds des ventes faute de liquide ?",
        "2. (3-12s) Gros plan sur le téléphone | Voilà comment tu encaisses en dix secondes.",
        "3. (12-20s) L'écran de confirmation | Le client paye, tu vois l'argent arriver.",
        "4. (20-25s) Toi face caméra | Écris-moi en commentaire pour la marche à suivre.",
    ].join("\n");

    const b = atelier.analyserBrief(propre);

    verifier(b.titre === "Encaisser par Mobile Money sans terminal",
        `le titre est lu « ${b.titre} » : c'est la première chose affichée et celle qui part dans `
        + "YouTube, une erreur ici se voit sur la vidéo publiée");

    verifier(b.accroche === "Tu perds des ventes parce que le client n'a pas de liquide ?",
        `l'accroche est lue « ${b.accroche} » : c'est la phrase des trois premières secondes, `
        + "celle qui décide si la vidéo est regardée");

    verifier(b.description.includes("Trois façons") && b.description.includes("sans frais"),
        `la description perd des lignes (« ${b.description} ») : elle est multi-lignes, et un `
        + "parseur qui ne garde que la première publierait une description tronquée");

    verifier(!/HASHTAGS/i.test(b.description) && !/PLANS/i.test(b.description),
        `la description déborde sur la section suivante (« ${b.description} ») : les mots-dièse `
        + "ou les plans finiraient dans le texte publié sur YouTube");

    // ── LES HASHTAGS : NORMALISÉS, DÉDOUBLONNÉS, DANS L'ORDRE ─────────────
    //
    // Le montage en contient un SANS dièse (« commerce »), un EN DOUBLE
    // (« #MobileMoney ») et un avec un underscore. Les trois cas arrivent.
    verifier(b.hashtags.every((h) => h.startsWith("#")),
        `tous les mots-dièse ne portent pas le dièse (${JSON.stringify(b.hashtags)}) : publiés `
        + "tels quels, ceux qui en manquent ne servent à rien");

    verifier(b.hashtags.includes("#commerce"),
        "un mot écrit sans dièse n'est pas rattrapé : le modèle le fait une fois sur trois");

    verifier(b.hashtags.filter((h) => h.toLowerCase() === "#mobilemoney").length === 1,
        `« #MobileMoney » apparaît ${b.hashtags.filter((h) => h.toLowerCase() === "#mobilemoney").length} `
        + "fois : un doublon dans une description YouTube se voit, et fait négligé");

    verifier(b.hashtags[0] === "#MobileMoney",
        `l'ordre des mots-dièse n'est pas conservé (premier : ${b.hashtags[0]}) : l'ordre porte `
        + "l'importance, le premier est celui qui compte");

    verifier(b.hashtags.includes("#vente_directe"),
        "un mot-dièse avec underscore est rejeté alors qu'il est valide sur YouTube");

    // ── LES PLANS ─────────────────────────────────────────────────────────
    verifier(b.plans.length === 4,
        `${b.plans.length} plans lus au lieu de 4 : c'est le découpage qui sert à filmer, un plan `
        + "perdu est une partie de la vidéo qui ne sera pas tournée");

    // ⚠️ ÉGALITÉ EXACTE, ET PAS UN « CONTIENT ». La première version vérifiait
    // que « ce qu'on voit » CONTENAIT « face caméra » — et cette assertion
    // était creuse : en laissant la durée collée devant, « ce qu'on voit »
    // valait « (0-3s) Toi face caméra, dans ta boutique » et le contient
    // passait toujours. La colonne du tableau affichait la durée deux fois,
    // et la mutation restait muette.
    verifier(b.plans[0].duree === "0-3s"
             && b.plans[0].voit === "Toi face caméra, dans ta boutique"
             && b.plans[0].dit === "Tu perds des ventes faute de liquide ?",
        `le premier plan est mal découpé : ${JSON.stringify(b.plans[0])} — la durée, ce qu'on voit `
        + "et ce qu'on dit doivent être séparés proprement, sinon la colonne du tableau répète la "
        + "durée au milieu de la description du plan");

    verifier(b.plans[3].dit.includes("commentaire"),
        "le dernier plan perd son appel à l'action, qui est la seule chose que la vidéo demande");

    // ── CE QUI PART DANS YOUTUBE ──────────────────────────────────────────
    const pourYoutube = atelier.descriptionPourYoutube(b);
    verifier(pourYoutube.includes("Trois façons") && pourYoutube.includes("#MobileMoney"),
        `la description YouTube ne réunit pas le texte ET les mots-dièse (« ${pourYoutube} ») : `
        + "YouTube lit les hashtags dans la description, il n'a pas de champ séparé");

    verifier(!atelier.descriptionPourYoutube({ description: "", hashtags: [] }).trim(),
        "un brief vide produit une description faite de lignes vides au lieu de rien");

    // ══════════════════════════════════════════════════════════════════════
    // 2. LES SORTIES IMPARFAITES, QUI SONT CELLES QUI ARRIVENT
    // ══════════════════════════════════════════════════════════════════════
    //
    // Une section manquante ne doit pas tout jeter : un titre utilisable vaut
    // mieux qu'une erreur parce que les hashtags n'ont pas été produits.
    const sansHashtags = atelier.analyserBrief(
        "TITRE: Un titre seul\nPLANS:\n1. (5s) une image | une phrase");
    verifier(sansHashtags.titre === "Un titre seul" && sansHashtags.plans.length === 1
             && Array.isArray(sansHashtags.hashtags) && sansHashtags.hashtags.length === 0,
        "une section absente casse la lecture du reste : on perdrait un brief utilisable à cause "
        + `d'une partie manquante — lu : ${JSON.stringify(sansHashtags)}`);

    // Numérotation avec une parenthèse : le modèle alterne « 1. » et « 1) ».
    const parenthese = atelier.analyserBrief("PLANS:\n1) (3s) image | phrase\n2) (4s) autre | suite");
    verifier(parenthese.plans.length === 2,
        `une numérotation « 1) » fait perdre les plans (${parenthese.plans.length} lus) alors que `
        + "le modèle l'emploie une fois sur deux");

    // Plan sans durée : on garde le plan, on perd juste la durée.
    const sansDuree = atelier.analyserBrief("PLANS:\n1. la boutique | bonjour");
    verifier(sansDuree.plans.length === 1 && sansDuree.plans[0].duree === ""
             && sansDuree.plans[0].voit === "la boutique",
        `un plan sans durée est jeté ou mal lu (${JSON.stringify(sansDuree.plans)}) : la durée est `
        + "un confort, le plan est l'essentiel");

    // Plan sans séparateur : ce qu'on voit est renseigné, ce qu'on dit vide.
    const sansBarre = atelier.analyserBrief("PLANS:\n1. (2s) juste une image sans dialogue");
    verifier(sansBarre.plans.length === 1 && sansBarre.plans[0].voit.includes("juste une image"),
        `un plan sans barre verticale est perdu (${JSON.stringify(sansBarre.plans)})`);

    // Rien d'exploitable : on REFUSE, au lieu d'afficher un écran vide où
    // l'utilisateur chercherait son erreur.
    const bouillie = atelier.analyserBrief("Je pense qu'une vidéo sur le Mobile Money serait bien.");
    verifier(!bouillie.titre && bouillie.plans.length === 0,
        "une réponse hors format produit un faux brief au lieu de rien : la page afficherait un "
        + "titre inventé à partir d'une phrase de conversation");

    verifier(atelier.analyserBrief(null).plans.length === 0
             && atelier.analyserBrief(undefined).titre === "",
        "une entrée vide lève une exception au lieu de rendre un brief vide");

    // ── UNE PANNE DE MODÈLE N'EST PAS UNE IDÉE MAL FORMULÉE ───────────────
    //
    // geminiService pose `degrade: true` quand toute la chaîne de secours a
    // échoué. Sans lire ce drapeau, on accuse le modèle d'avoir mal répondu et
    // on envoie l'utilisateur reformuler son idée — alors qu'il n'a qu'à
    // attendre. La cause et le remède ne sont pas les mêmes.
    const gemini = require(path.join(RACINE, "services/geminiService.js"));
    const geminiReel = gemini.chatLibre;
    gemini.chatLibre = async () => ({
        degrade: true, motif: "quota épuisé sur toutes les clés",
        text: "SAMII réfléchit un peu plus longtemps que prévu, réessaie dans une minute.",
    });
    const enPanne = await atelier.preparer("une idée parfaitement valable");
    gemini.chatLibre = geminiReel;

    verifier(enPanne.ok === false && /aucun modèle/i.test(enPanne.raison)
             && /quota épuisé/.test(enPanne.raison),
        `en panne totale de modèle, la raison annoncée est « ${enPanne.raison} » : elle doit dire ` +
        "que personne n'a répondu, et pourquoi, au lieu de laisser croire que l'idée était mal " +
        "formulée");

    verifier(enPanne.ok === false && !/format attendu/i.test(enPanne.raison || ""),
        "en panne totale de modèle, on accuse encore le format de la réponse : l'utilisateur " +
        "réécrirait son idée indéfiniment sans que ça change quoi que ce soit");

    const refus = await atelier.preparer("   ");
    verifier(refus.ok === false && /une phrase/i.test(refus.raison),
        `une idée vide n'est pas refusée clairement (${JSON.stringify(refus)}) : on appellerait le `
        + "modèle pour rien, et l'utilisateur ne saurait pas quoi corriger");

    // ══════════════════════════════════════════════════════════════════════
    // 3. L'AUTORISATION SE VÉRIFIE AVANT, PAS APRÈS LE TOURNAGE
    // ══════════════════════════════════════════════════════════════════════
    // ⚠️ LA RAISON, PAS SEULEMENT LE REFUS. La première version se contentait
    // de « peutPublier === false », et cette assertion était creuse : sans la
    // garde, la requête part avec workspace_id = NULL, ne rend aucune ligne,
    // et le refus tombe sur « Google n'est pas connecté sur cet espace ».
    // Même verdict — mais le MAUVAIS message, qui enverrait reconnecter Google
    // alors qu'il faut choisir un espace de travail. La page affiche cette
    // phrase telle quelle : elle doit désigner la bonne action.
    const sansEspace = await atelier.etatEnvoi(null);
    verifier(sansEspace.peutPublier === false && /espace de travail/i.test(sansEspace.raison || ""),
        "sans espace de travail, le refus ne dit pas que c'est l'espace qui manque — il annonce "
        + `« ${sansEspace.raison} », ce qui envoie l'utilisateur reconnecter Google pour rien`);

    const URL = process.env.PGTEST_URL;
    if (!URL) {
        console.log("⏭️  Aucune PGTEST_URL — vérification des portées non éprouvée sur base réelle.");
    } else if (!/localhost|127\.0\.0\.1|host=\//.test(URL) || !/test/i.test(URL)) {
        console.error("❌ PGTEST_URL doit être une base LOCALE dont le nom contient « test ». Suite refusée.");
        process.exit(1);
    } else {
        const db = require(path.join(RACINE, "services/db.js"));
        await db.query(`CREATE TABLE IF NOT EXISTS connecteurs (
            id SERIAL PRIMARY KEY, workspace_id TEXT, user_id TEXT, type TEXT NOT NULL,
            plateforme TEXT, config TEXT, mode TEXT DEFAULT 'reel',
            actif BOOLEAN DEFAULT true, created_at TIMESTAMP DEFAULT NOW())`);

        const WS = (suffixe) => `WS-atelier-${process.pid}-${suffixe}`;
        await db.query(`DELETE FROM connecteurs WHERE workspace_id LIKE $1`,
            [`WS-atelier-${process.pid}-%`]);

        const poser = (suffixe, config) => db.query(
            `INSERT INTO connecteurs (workspace_id, type, config, actif) VALUES ($1,'google',$2,true)`,
            [WS(suffixe), JSON.stringify(config)]);

        const AVEC = "https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/calendar";
        const SANS = "https://www.googleapis.com/auth/gmail.send https://www.googleapis.com/auth/calendar";

        await poser("ok",      { refreshToken: "r", scope: AVEC });
        await poser("portee",  { refreshToken: "r", scope: SANS });
        await poser("sansjeton", { scope: AVEC });

        const bon = await atelier.etatEnvoi(WS("ok"));
        verifier(bon.peutPublier === true,
            `un connecteur portant youtube.upload et un jeton renouvelable est refusé `
            + `(${bon.raison}) : la seule plateforme où SAMII peut encore publier deviendrait `
            + "inaccessible");

        // LE CAS RÉEL MESURÉ LE 2026-11-28 : le connecteur dont le jeton est
        // vivant porte gmail.send et calendar, mais AUCUNE portée YouTube.
        const mauvaisePortee = await atelier.etatEnvoi(WS("portee"));
        verifier(mauvaisePortee.peutPublier === false && /youtube\.upload/.test(mauvaisePortee.raison),
            `un connecteur Google SANS la portée youtube.upload est annoncé publiable `
            + `(${JSON.stringify(mauvaisePortee)}) : c'est le cas réel de ce compte, et la page `
            + "laisserait écrire un script puis filmer avant d'échouer à l'envoi");

        const sansJeton = await atelier.etatEnvoi(WS("sansjeton"));
        verifier(sansJeton.peutPublier === false && /jeton/i.test(sansJeton.raison),
            `un connecteur sans jeton renouvelable est annoncé publiable (${sansJeton.raison}) : `
            + "il ne survivra pas à la première heure");

        const inconnu = await atelier.etatEnvoi(WS("jamais-cree"));
        verifier(inconnu.peutPublier === false && /pas connect/i.test(inconnu.raison),
            `un espace sans connecteur Google est annoncé publiable (${inconnu.raison})`);

        await db.query(`DELETE FROM connecteurs WHERE workspace_id LIKE $1`,
            [`WS-atelier-${process.pid}-%`]);
    }
})().then(() => {
    if (echecs.length) {
        console.log(`\n❌ atelier vidéo : ${echecs.length} problème(s) sur ${verifs} vérifications\n`);
        for (const e of echecs) console.log(`   • ${e}`);
        console.log("");
        process.exit(1);
    }
    console.log(`✅ atelier vidéo : ${verifs} vérifications passées`);
}).catch((err) => {
    console.log(`\n❌ atelier vidéo : la suite n'a pas pu s'exécuter — ${err.message}\n${err.stack}\n`);
    process.exit(1);
});
