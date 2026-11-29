// ==========================================================================
// SAMII OS — UNE PANNE TOTALE D'IA N'EST NI UNE RÉPONSE, NI UNE VENTE
// ==========================================================================
//
// ── LE DÉFAUT, MESURÉ AVANT D'ÉCRIRE UNE LIGNE ───────────────────────────
//
// `geminiService.sansReponse()` pose `degrade: true` quand TOUTE la chaîne de
// secours a échoué, et rend quand même une phrase d'attente :
//
//     « SAMII réfléchit un peu plus longtemps que prévu, réessaie dans une
//       minute. »
//
// Son commentaire dit l'intention : la phrase est pour l'humain, le drapeau
// est pour la machine. `tests/failover.test.js` garde déjà cette source.
//
// Mais le drapeau MOURAIT là. Mesuré :
//
//     grep -rn "degrade" brain/ services/aiguilleur.js services/cerveau*.js
//       →  ZÉRO
//     grep -c "degrade" routes/api.js
//       →  0
//
// La route du chat recevait donc une phrase d'attente indiscernable d'une
// vraie réponse, et la traitait comme telle. TROIS conséquences, et la
// première coûte de l'argent au marchand :
//
//   1. LE TOUR ÉTAIT FACTURÉ. `if (surCredits && result.reply)` — or la
//      phrase d'attente EST un `reply`. Le commentaire juste au-dessus du
//      débit promet pourtant : « on ne facture QUE si SAMII a réellement
//      répondu […] facturer une panne qui est chez nous est le plus court
//      chemin pour qu'une personne ne recharge jamais plus ». La promesse
//      était écrite ; le test ne pouvait pas la tenir.
//
//   2. LA PHRASE ENTRAIT EN MÉMOIRE comme étant la réponse de SAMII, et
//      `memoireUtilisateur` en tirait des « faits » sur le marchand.
//
//   3. L'ESCALADE pouvait la lire comme un aveu d'insuffisance et relancer
//      un SECOND appel — vers la même chaîne morte, payé deux fois.
//
// ── CE QUE CETTE SUITE FAIT, ET CE QU'ELLE REFUSE DE FAIRE ───────────────
//
// Elle PILOTE la vraie route par HTTP, avec des doublures qui ENREGISTRENT
// ce qu'on leur demande. Elle ne lit pas la source : une garde écrite
// `if (false && …)` passerait un test de source, et ne garderait rien.
//
// Et elle porte son CONTRE-EXEMPLE : un tour normal doit continuer à
// facturer et à mémoriser. Sans lui, « ne jamais rien faire » satisferait
// toutes les assertions de panne.
//
// Lancer :  node tests/panne-ia.test.js
// ==========================================================================

const path = require("path");
const http = require("node:http");
const RACINE = path.join(__dirname, "..");

let verifs = 0;
const echecs = [];
const verifier = (condition, message) => {
    verifs++;
    if (!condition) echecs.push(message);
};

function remplacer(chemin, exports) {
    const r = require.resolve(path.join(RACINE, chemin));
    require.cache[r] = { id: r, filename: r, loaded: true, exports };
}

// ── CE QUE LES DOUBLURES ENREGISTRENT ───────────────────────────────────
const vu = {
    debits: [],
    memoire: [],
    memoireUtilisateur: [],
    journal: [],
    montees: 0,
};

// Ce que le planner rendra au prochain tour. Chaque cas le repose.
let prochainTour = null;

remplacer("brain/planner", {
    build: async () => prochainTour,
    buildFlux: async (obj, ctx, hist, onMorceau) => {
        if (typeof onMorceau === "function" && prochainTour?.reply) onMorceau(prochainTour.reply);
        return prochainTour;
    },
});

remplacer("services/creditsSamii", {
    peutPayer: async () => true,
    debiterTour: async (userId, opts) => {
        vu.debits.push({ userId, opts });
        return { debite: 1, solde: 41 };
    },
    solde: async () => 42,
});

remplacer("services/samiiMemoire", {
    getHistorique: async () => [],
    enregistrerTour: async (userId, question, reponse) => {
        vu.memoire.push({ userId, question, reponse });
        return 1234;
    },
});

remplacer("services/memoireUtilisateur", {
    get: async () => null,
    extraireEtMemoriser: (userId, goal, reponse) => {
        vu.memoireUtilisateur.push({ userId, goal, reponse });
    },
});

remplacer("services/journalService", {
    log: (entree) => { vu.journal.push(entree); },
});

// On garde le VRAI niveauAuto — `choisir()` fait un vrai travail de pesée et
// la route en dépend. On n'instrumente que `doitMonter`, le seul appel qu'on
// doit observer, et on le force à vrai : si la route n'a pas de garde, elle
// montera d'un cran et relancera un second appel vers la chaîne morte. Le
// compteur est ce qui le prouve.
const niveauAutoReel = require(path.join(RACINE, "services", "niveauAuto"));
remplacer("services/niveauAuto", {
    ...niveauAutoReel,
    doitMonter: () => { vu.montees++; return true; },
});

// `surCredits` n'est vrai que si le quota gratuit est épuisé — c'est la
// condition d'entrée du débit, donc elle doit l'être pour que le contrôle
// ait un sens.
// Les noms de champs sont ceux que routes/api.js lit vraiment — `restant`,
// `illimite`, `depassementFacturable`, `palier`. Relus sur place : une
// première version disait `reste`, et `surCredits` restait faux, donc le
// contre-exemple de facturation ne mesurait rien.
remplacer("services/samiiQuota", {
    getEtatQuota: async () => ({
        palier: "free",
        illimite: false,
        restant: 0,                    // quota gratuit épuisé
        depassementFacturable: false,   // pas de moyen de paiement lié
        total: 10,
        fenetreHeures: 7,
    }),
    enregistrerMessageDepassement: async () => {},
});

remplacer("services/connaissances", { texteAgrege: async () => "" });
remplacer("services/projetsService", { appartientA: async () => true, toucher: async () => {} });
remplacer("services/db", { query: async () => [] });
remplacer("services/evenements", { publier: () => {} });

const express = require(path.join(RACINE, "node_modules", "express"));
const routeurApi = require(path.join(RACINE, "routes", "api"));

const app = express();
app.use(express.json());
// requireAuth de routes/api.js ne regarde que `req.session?.loggedIn`.
app.use((req, res, next) => {
    req.session = { loggedIn: true, userId: "u-essai", workspaceId: "ws-essai" };
    res.locals.COM = require(path.join(RACINE, "config", "communautes")).get("samii");
    next();
});
app.use("/api", routeurApi);

const serveur = app.listen(0, "127.0.0.1");
const ecoute = new Promise((ok, ko) => {
    serveur.once("listening", ok);
    serveur.once("error", ko);
});

function poster(chemin, corps) {
    return new Promise((ok, ko) => {
        const charge = JSON.stringify(corps);
        const req = http.request({
            host: "127.0.0.1", port: serveur.address().port, path: chemin, method: "POST",
            headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(charge) },
        }, (rep) => {
            let t = "";
            rep.setEncoding("utf8");
            rep.on("data", (d) => { t += d; });
            rep.on("end", () => {
                let json = null;
                try { json = JSON.parse(t); } catch { /* pas du JSON : c'est une info */ }
                ok({ statut: rep.statusCode, texte: t, json });
            });
        });
        req.on("error", ko);
        req.write(charge);
        req.end();
    });
}

function remettreACompteur() {
    vu.debits.length = 0;
    vu.memoire.length = 0;
    vu.memoireUtilisateur.length = 0;
    vu.journal.length = 0;
    vu.montees = 0;
}

// La phrase exacte que geminiService rend en panne totale. Écrite ici pour
// que le test parle de ce que la personne VOIT, pas d'un drapeau abstrait.
const PHRASE_ATTENTE = "SAMII réfléchit un peu plus longtemps que prévu, réessaie dans une minute.";

(async () => {

await ecoute;

// ══════════════════════════════════════════════════════════════════════════
// A. LE DRAPEAU TRAVERSE LE PLANNER
// ══════════════════════════════════════════════════════════════════════════
//
// Ancrage indépendant : on n'interroge pas le planner sur lui-même, on lui
// fait traverser une panne de geminiService et on regarde ce qui sort.

{
    // Le planner réel, avec geminiService doublé. On recharge les deux pour
    // que le planner capte la doublure.
    const cheminGemini = require.resolve(path.join(RACINE, "services", "geminiService"));
    const cheminPlanner = require.resolve(path.join(RACINE, "brain", "planner"));
    const sauveGemini = require.cache[cheminGemini];
    const sauvePlanner = require.cache[cheminPlanner];

    // La forme EXACTE de geminiService.sansReponse() — relue dans le service.
    const panneTotale = {
        type: "text",
        provider: "gemini",
        degrade: true,
        motif: "aucun fournisseur n'a répondu",
        text: PHRASE_ATTENTE,
    };
    const tourNormal = { type: "text", provider: "gemini", text: "Bonjour, je t'écoute." };

    for (const [nom, sortie, attenduDegrade] of [
        ["panne totale", panneTotale, true],
        ["tour normal", tourNormal, false],
    ]) {
        delete require.cache[cheminGemini];
        delete require.cache[cheminPlanner];
        require.cache[cheminGemini] = {
            id: cheminGemini, filename: cheminGemini, loaded: true,
            exports: {
                chat: async () => sortie,
                chatFlux: async () => sortie,
                chatWithSearch: async () => sortie,
                chatWithFunctionResult: async () => sortie.text,
            },
        };
        const plannerReel = require(cheminPlanner);

        const bloc = await plannerReel.build({ goal: "salut" }, {}, []);
        verifier(bloc.degrade === attenduDegrade,
            `planner.build sur « ${nom} » : degrade devrait valoir ${attenduDegrade}, vaut ${bloc.degrade}`);

        const fil = await plannerReel.buildFlux({ goal: "salut" }, {}, [], () => {}, () => {});
        verifier(fil.degrade === attenduDegrade,
            `planner.buildFlux sur « ${nom} » : degrade devrait valoir ${attenduDegrade}, vaut ${fil.degrade}`);

        // Les deux transports doivent rendre le MÊME bilan : sinon la même
        // panne se facture sur un écran et pas sur l'autre.
        verifier(bloc.degrade === fil.degrade,
            `les deux transports divergent sur « ${nom} » : bloc=${bloc.degrade} fil=${fil.degrade}`);

        if (attenduDegrade) {
            verifier(typeof bloc.motifPanne === "string" && bloc.motifPanne.length > 0,
                `le motif de la panne doit remonter, vaut ${JSON.stringify(bloc.motifPanne)}`);
            // La phrase d'attente est bien rendue : on ne l'a pas remplacée
            // par une page d'erreur, on l'a seulement qualifiée.
            verifier(bloc.reply === PHRASE_ATTENTE,
                `la phrase d'attente doit être rendue telle quelle, reçu ${JSON.stringify(bloc.reply)}`);
        } else {
            verifier(!bloc.motifPanne,
                `un tour normal ne doit porter aucun motif de panne, vaut ${JSON.stringify(bloc.motifPanne)}`);
        }
    }

    // Et une EXCEPTION dans le planner doit aussi se signaler : elle rend
    // une phrase ("SAMII est momentanément indisponible"), donc elle a
    // exactement le même pouvoir de se faire facturer.
    delete require.cache[cheminGemini];
    delete require.cache[cheminPlanner];
    require.cache[cheminGemini] = {
        id: cheminGemini, filename: cheminGemini, loaded: true,
        exports: {
            chat: async () => { throw new Error("moteur injoignable"); },
            chatFlux: async () => { throw new Error("moteur injoignable"); },
            chatWithSearch: async () => { throw new Error("moteur injoignable"); },
            chatWithFunctionResult: async () => { throw new Error("moteur injoignable"); },
        },
    };
    const plannerQuiLeve = require(cheminPlanner);
    const apresLevee = await plannerQuiLeve.build({ goal: "salut" }, {}, []);
    verifier(apresLevee.degrade === true,
        `une exception du planner doit poser degrade: true, vaut ${apresLevee.degrade}`);
    const apresLeveeFil = await plannerQuiLeve.buildFlux({ goal: "salut" }, {}, [], () => {}, () => {});
    verifier(apresLeveeFil.degrade === true,
        `une exception au fil doit poser degrade: true, vaut ${apresLeveeFil.degrade}`);

    // On remet les modules d'origine pour la suite de la suite.
    delete require.cache[cheminGemini];
    delete require.cache[cheminPlanner];
    if (sauveGemini) require.cache[cheminGemini] = sauveGemini;
    if (sauvePlanner) require.cache[cheminPlanner] = sauvePlanner;
}

// ══════════════════════════════════════════════════════════════════════════
// B. LE CONTRE-EXEMPLE — UN TOUR NORMAL FACTURE ET MÉMORISE
// ══════════════════════════════════════════════════════════════════════════
//
// Il vient AVANT les contrôles de panne, exprès. Sans lui, une route qui ne
// facture et ne mémorise plus JAMAIS passerait tout ce qui suit.

for (const chemin of ["/api/chat", "/api/chat/flux"]) {
    remettreACompteur();
    prochainTour = { success: true, reply: "Bonjour, je t'écoute.", actes: [], degrade: false, motifPanne: null };

    const r = await poster(chemin, { message: "salut" });
    verifier(r.statut === 200, `${chemin} (tour normal) : 200 attendu, reçu ${r.statut} — ${r.texte.slice(0, 160)}`);
    verifier(vu.memoire.length === 1,
        `${chemin} (tour normal) : le tour doit être écrit en mémoire, ${vu.memoire.length} écriture(s)`);
    verifier(vu.debits.length === 1,
        `${chemin} (tour normal) : le tour doit être facturé, ${vu.debits.length} débit(s)`);
    verifier(vu.memoireUtilisateur.length === 1,
        `${chemin} (tour normal) : la mémoire utilisateur doit être alimentée, ${vu.memoireUtilisateur.length} appel(s)`);
}

// ══════════════════════════════════════════════════════════════════════════
// C. UNE PANNE TOTALE N'EST PAS FACTURÉE
// ══════════════════════════════════════════════════════════════════════════

for (const chemin of ["/api/chat", "/api/chat/flux"]) {
    remettreACompteur();
    prochainTour = {
        success: true, reply: PHRASE_ATTENTE, actes: [],
        degrade: true, motifPanne: "aucun fournisseur n'a répondu",
    };

    const r = await poster(chemin, { message: "salut" });

    verifier(r.statut === 200,
        `${chemin} (panne) : 200 attendu — la personne doit lire la phrase, pas une page d'erreur. Reçu ${r.statut}`);

    verifier(vu.debits.length === 0,
        `${chemin} : UNE PANNE A ÉTÉ FACTURÉE (${vu.debits.length} débit) — c'est exactement ce que le `
        + "commentaire du débit promet de ne jamais faire");

    verifier(vu.memoire.length === 0,
        `${chemin} : la phrase d'attente a été écrite en mémoire comme réponse de SAMII `
        + `(${vu.memoire.length} écriture)`);

    verifier(vu.memoireUtilisateur.length === 0,
        `${chemin} : des « faits » sur le marchand ont été extraits d'un tour où personne n'a parlé `
        + `(${vu.memoireUtilisateur.length} appel)`);

    verifier(vu.montees === 0,
        `${chemin} : l'escalade a été tentée sur une panne (${vu.montees} appel) — elle relancerait `
        + "un second appel vers la même chaîne morte");

    // La panne doit être écrite au journal : c'est là que SAMII va la lire
    // quand on lui demandera ce qui s'est passé. C'était le défaut d'origine
    // du drapeau — le journal accusait le modèle d'avoir mal écrit.
    const trace = vu.journal.find((e) => e.action === "chat.panne_ia");
    verifier(!!trace, `${chemin} : la panne doit laisser une trace « chat.panne_ia » au journal`);
    verifier(trace && /aucun fournisseur/.test(trace.details || ""),
        `${chemin} : la trace doit porter le motif réel, reçu ${JSON.stringify(trace?.details)}`);
}

// ══════════════════════════════════════════════════════════════════════════
// D. CE QUI PART AU NAVIGATEUR, ET CE QUI N'EN PART PAS
// ══════════════════════════════════════════════════════════════════════════
//
// La charge de routes/api.js fait `...result` : tout ce que le planner met
// dans son bilan part. `degrade` DOIT partir — la page en a besoin pour
// cesser d'afficher une panne comme une réponse. Le motif NE DOIT PAS : il
// peut contenir le message d'une exception, donc un nom de table, une URL
// interne, le texte d'un fournisseur.

{
    remettreACompteur();
    prochainTour = {
        success: true, reply: PHRASE_ATTENTE, actes: [],
        degrade: true,
        motifPanne: "relation \"table_interne_secrete\" does not exist",
    };

    const r = await poster("/api/chat", { message: "salut" });

    verifier(r.json?.degrade === true,
        `la charge doit porter degrade: true, reçu ${JSON.stringify(r.json?.degrade)}`);
    verifier(r.json?.reply === PHRASE_ATTENTE,
        "la charge doit porter la phrase d'attente : on qualifie la réponse, on ne la remplace pas");

    verifier(!("motifPanne" in (r.json || {})),
        `FUITE : motifPanne est parti au navigateur — ${JSON.stringify(r.json?.motifPanne)}`);
    verifier(!/table_interne_secrete/.test(r.texte),
        `FUITE : le motif de la panne apparaît dans la réponse HTTP — ${r.texte.slice(0, 200)}`);

    // Et sur un tour normal, degrade doit valoir false, pas disparaître :
    // une page qui teste `if (charge.degrade)` doit pouvoir s'y fier.
    remettreACompteur();
    prochainTour = { success: true, reply: "Voilà.", actes: [], degrade: false, motifPanne: null };
    const bon = await poster("/api/chat", { message: "salut" });
    verifier(bon.json?.degrade === false,
        `sur un tour normal la charge doit porter degrade: false, reçu ${JSON.stringify(bon.json?.degrade)}`);
}

// ══════════════════════════════════════════════════════════════════════════
// E. LE CRÉDIT N'EST PAS ANNONCÉ NON PLUS
// ══════════════════════════════════════════════════════════════════════════
//
// Si la page affiche « il te reste X crédits » après un tour non facturé,
// elle annonce un solde qu'aucun débit n'a produit.

{
    remettreACompteur();
    prochainTour = {
        success: true, reply: PHRASE_ATTENTE, actes: [],
        degrade: true, motifPanne: "aucun fournisseur n'a répondu",
    };
    const r = await poster("/api/chat", { message: "salut" });
    verifier(!r.json?.credits,
        `aucun crédit ne doit être annoncé sur une panne, reçu ${JSON.stringify(r.json?.credits)}`);
    verifier(r.json?.messageId === null || r.json?.messageId === undefined,
        `aucun messageId ne doit être rendu sur une panne (rien n'a été enregistré), reçu ${JSON.stringify(r.json?.messageId)}`);
}

// ── VERDICT ──────────────────────────────────────────────────────────────
serveur.close();

if (echecs.length) {
    console.log(`\n❌ panne IA : ${echecs.length} problème(s) sur ${verifs} vérifications\n`);
    echecs.forEach((e) => console.log(`   • ${e}`));
    process.exit(1);
}
console.log(`✅ panne IA : ${verifs} vérifications passées`);
process.exit(0);

})().catch((err) => {
    serveur.close();
    console.error("❌ panne IA : la suite n'a pas pu être jouée —", err.message);
    console.error(err.stack);
    process.exit(1);
});
