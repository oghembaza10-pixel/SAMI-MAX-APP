// ==========================================================================
// SAMII OS — AGENT A2A (v1.0.1)
// ==========================================================================
//
// A2A est ce que parlent les agents entre eux ; MCP ce que parlent les
// clients d'agents. Même compétence, deux enveloppes — routes/mcp.js est
// l'autre, et services/competencesAgents.js est le métier commun.
//
// Ce routeur sert DEUX choses :
//
//   GET /.well-known/agent-card.json   la carte, publique, en cache
//   POST <ce routeur>                  JSON-RPC, méthode SendMessage
//
// ── LES NOMS ONT CHANGÉ EN v1.0, ET C'EST UN PIÈGE ──────────────────────
//
// Lu dans specification/a2a.proto et docs/specification.md §5.3 de la
// v1.0.1 (publiée le 26 mai 2026), pas de mémoire :
//
//   v1.0 : SendMessage, GetTask, CancelTask, SubscribeToTask
//   avant : message/send, tasks/get, tasks/cancel
//
// Et la carte a perdu son champ `url` au profit de `supportedInterfaces`.
// Un code écrit d'après les anciens noms parle un dialecte mort : il
// répondrait -32601 à tout client conforme, sans que rien ne dise pourquoi.
//
// ── POURQUOI IL N'Y A PAS DE MACHINE À TÂCHES ICI ───────────────────────
//
// `SendMessageResponse` est un oneof :
//
//     oneof payload { Task task = 1; Message message = 2; }
//
// Un agent peut donc répondre un Message directement. Comme nos compétences
// répondent en quelques millisecondes — elles lisent des registres en
// mémoire — il n'y a aucune tâche à suivre, donc aucun `Task` à stocker,
// aucun `GetTask` à servir, aucun état entre deux requêtes.
//
// Le jour où une compétence prendra du temps, il faudra une table de tâches
// et GetTask. Ce jour-là, `capabilities.streaming` passera peut-être à true
// aussi. Aujourd'hui les deux sont à false et les demander renvoie -32004,
// ce qui est la réponse exacte et pas un silence.
//
// ── DEUX CONTRAINTES DE MONTAGE, MESURÉES ───────────────────────────────
//
// 1. CE ROUTEUR DOIT ÊTRE MONTÉ AVANT /api/v1.
//
//    Mesuré dans les deux ordres, sur un vrai serveur :
//
//      app.use("/api/v1/a2a", …) AVANT app.use("/api/v1", api-v1)  →  200
//      app.use("/api/v1/a2a", …) APRÈS                             →  401
//
//    routes/api-v1.js fait `router.use(limiteur, express.json(…),
//    authentifier)`, et `authentifier` répond 401 SANS appeler next() quand
//    aucune clé n'est envoyée. Monté après, ce routeur est injoignable — et
//    il meurt en réclamant une clé à un agent qui n'a aucune raison d'en
//    avoir une.
//
// 2. LA CARTE DOIT ÊTRE MONTÉE APRÈS LA PORTE.
//
//      index.js:268  app.use(express.static(path.join(__dirname, "public")))
//      index.js:510  LA PORTE
//
//    La porte est 242 lignes APRÈS express.static. Un fichier déposé dans
//    public/.well-known/ serait donc servi sans qu'elle le voie : il
//    partirait aussi chez les partenaires, et ce serait le même fichier pour
//    toutes les communautés. Mesuré : chez coindudigital, la porte rend
//    /.well-known/agent-card.json FERMÉ — ce qui est le bon défaut, on
//    n'inscrit pas l'agent de quelqu'un d'autre dans un réseau extérieur
//    sans qu'elle l'ait demandé.
// ==========================================================================

const express = require("express");
const crypto = require("crypto");
const router = express.Router();

const CONFIG = require("../config");
const communautes = require("../config/communautes");
const carteAgent = require("../services/carteAgent");
const competencesAgents = require("../services/competencesAgents");
const apiPartenaire = require("../services/apiPartenaire");

// Les codes d'erreur A2A, table §5.4. On n'en invente aucun : un client
// traduit ces nombres en comportements (réessayer, changer de version,
// abandonner), et un nombre inventé le laisse sans conduite à tenir.
const TACHE_INTROUVABLE = -32001;
const OPERATION_NON_SUPPORTEE = -32004;
const TYPE_CONTENU_NON_SUPPORTE = -32005;
const VERSION_NON_SUPPORTEE = -32009;
const METHODE_INCONNUE = -32601;
const PARAMS_INVALIDES = -32602;
const ERREUR_INTERNE = -32603;
const REQUETE_INVALIDE = -32600;

// Les méthodes du protocole. Celles qu'on n'implémente pas sont listées ici
// exprès : répondre -32004 « je connais cette opération et je ne la rends
// pas » est une information ; répondre -32601 « jamais entendu parler »
// laisse croire à une erreur de frappe.
const IMPLEMENTEES = ["SendMessage"];
const CONNUES_NON_RENDUES = [
    "SendStreamingMessage", "GetTask", "ListTasks", "CancelTask",
    "SubscribeToTask", "GetExtendedAgentCard",
    "CreateTaskPushNotificationConfig", "GetTaskPushNotificationConfig",
    "ListTaskPushNotificationConfigs", "DeleteTaskPushNotificationConfig",
];

// Le chemin sous lequel ce routeur est monté, tel qu'il doit apparaître dans
// la carte. Déclaré ici — AVANT servirCarte, qui le lit — pour que la carte
// et le montage ne puissent pas diverger : si index.js monte ailleurs, la
// carte annoncerait une adresse qui répond 404, et un agent n'a aucun moyen
// de le deviner.
//
// Déclaré en tête et pas près de son usage à cause du piège que ce dépôt a
// rencontré trois fois : un `const` lu avant sa déclaration met la page en
// erreur 500, et seul un rendu réel le montre.
const CHEMIN_A2A = "/api/v1/a2a";

function resultat(id, charge) {
    return { jsonrpc: "2.0", id, result: charge };
}

function erreur(id, code, message, data) {
    const corps = { jsonrpc: "2.0", id: id === undefined ? null : id, error: { code, message } };
    if (data !== undefined) corps.error.data = data;
    return corps;
}

function tracer(req, res) {
    res.on("finish", () => {
        apiPartenaire.tracer({
            cleId: req.cleId || null,
            workspaceId: null,
            agenceId: null,
            methode: req.method,
            chemin: req.baseUrl || req.originalUrl.split("?")[0],
            statut: res.statusCode,
            portee: req.porteeRefusee || null,
            refusee: res.statusCode === 403 || res.statusCode === 429,
            ip: req.ip,
        });
    });
}

// ══════════════════════════════════════════════════════════════════════════
// LA CARTE
// ══════════════════════════════════════════════════════════════════════════
//
// Montée séparément dans index.js sur /.well-known/agent-card.json, parce
// que ce chemin est fixé par la spec §8.2 et ne peut pas vivre sous le
// préfixe du routeur.
//
// Elle est PUBLIQUE par nature : « A2A Servers MUST make an Agent Card
// available. » Il n'y a donc ni clé ni plafond ici — mais la porte
// d'index.js la ferme chez les partenaires, et c'est le bon défaut : on
// n'inscrit pas l'agent de quelqu'un d'autre dans un réseau extérieur sans
// qu'elle l'ait demandé.
function servirCarte(req, res) {
    tracer(req, res);

    const COM = res.locals?.COM || communautes.get(communautes.DEFAUT);
    const { carte, manquants, ecartees } = carteAgent.construire(COM, {
        hoteRequete: req.headers.host || null,
        cheminA2A: CHEMIN_A2A,
    });

    if (!carte) {
        // On ne publie pas une carte incomplète. Un annuaire la mettrait en
        // cache et on ne saurait ni qui l'a gardée, ni jusqu'à quand.
        console.error("❌ carte d'agent non publiable — manque :", manquants.join(", "));
        return res.status(503).json({
            error: "Carte d'agent indisponible.",
            missing: manquants,
        });
    }

    if (ecartees.length) {
        console.warn("⚠️ compétences écartées de la carte :", JSON.stringify(ecartees));
    }

    // §8.6.1 : ETag et Cache-Control sont des SHOULD. L'ETag vient du
    // contenu, pas du champ `version` — sinon l'ajout d'une compétence ne
    // changerait pas l'empreinte et les annuaires garderaient l'ancienne
    // carte sans jamais revenir voir.
    const etag = `"${carteAgent.empreinte(carte)}"`;
    res.set("ETag", etag);
    res.set("Cache-Control", "public, max-age=3600");

    if (req.headers["if-none-match"] === etag) return res.status(304).end();

    // Le type de média préféré du binding HTTP depuis la v1.0.1 (« prefer
    // application/a2a+json in HTTP binding »). On le déclare, en gardant le
    // jeu de caractères : la carte contient des accents.
    res.type("application/a2a+json; charset=utf-8");
    return res.send(JSON.stringify(carte));
}

// ══════════════════════════════════════════════════════════════════════════
// LE POINT JSON-RPC
// ══════════════════════════════════════════════════════════════════════════

router.use(express.json({ limit: "256kb" }));

router.use((err, req, res, next) => {
    if (err && (err.type === "entity.parse.failed" || err instanceof SyntaxError)) {
        tracer(req, res);
        return res.status(400).json(erreur(null, -32700, "Corps JSON illisible."));
    }
    if (err && err.type === "entity.too.large") {
        tracer(req, res);
        return res.status(413).json(erreur(null, REQUETE_INVALIDE, "Corps trop volumineux (max 256 ko)."));
    }
    return next(err);
});

router.post("/", async (req, res) => {
    tracer(req, res);

    // ── A2A-Version ─────────────────────────────────────────────────────
    //
    // Paramètre de service transmis en en-tête HTTP (§3.2.6). « Agents MUST
    // process requests using the semantics of the requested A2A-Version
    // (matching Major.Minor). If the version is not supported by the
    // interface, agents MUST return a VersionNotSupportedError. »
    //
    // Absent, on sert la nôtre : un client qui ne la précise pas accepte
    // implicitement ce que la carte annonce, et la carte annonce 1.0.
    const versionDemandee = String(req.headers["a2a-version"] || "").trim();
    if (versionDemandee && versionDemandee !== carteAgent.VERSION_A2A) {
        return res.status(400).json(erreur(req.body?.id, VERSION_NON_SUPPORTEE,
            `Version A2A « ${versionDemandee} » non supportée par cette interface.`,
            { supported: [carteAgent.VERSION_A2A] }));
    }

    const corps = req.body;
    if (!corps || typeof corps !== "object" || Array.isArray(corps)) {
        return res.status(400).json(erreur(null, REQUETE_INVALIDE,
            "Le corps doit être un unique objet JSON-RPC."));
    }
    if (corps.jsonrpc !== "2.0") {
        return res.status(400).json(erreur(corps.id, REQUETE_INVALIDE,
            "Champ jsonrpc manquant ou différent de « 2.0 »."));
    }

    const methode = typeof corps.method === "string" ? corps.method : "";
    const params = (corps.params && typeof corps.params === "object") ? corps.params : {};
    const id = corps.id === undefined ? null : corps.id;

    try {
        if (methode === "SendMessage") return await repondreEnvoi(req, res, id, params);

        if (CONNUES_NON_RENDUES.includes(methode)) {
            return res.status(400).json(erreur(id, OPERATION_NON_SUPPORTEE,
                `L'opération « ${methode} » fait partie du protocole mais n'est pas rendue par cet agent.`,
                { implemented: IMPLEMENTEES }));
        }

        return res.status(400).json(erreur(id, METHODE_INCONNUE,
            `Méthode « ${methode || "(absente)"} » inconnue.`,
            { implemented: IMPLEMENTEES }));
    } catch (err) {
        console.error("❌ A2A :", err.message);
        return res.status(500).json(erreur(id, ERREUR_INTERNE, "Erreur interne."));
    }
});

// ── SendMessage ─────────────────────────────────────────────────────────
//
// On rend un `Message` (le second membre du oneof), jamais un `Task`. Les
// champs REQUIRED d'un Message, lus dans le .proto : `messageId`, `role`,
// `parts`. `role` vaut ROLE_AGENT — SCREAMING_SNAKE_CASE, parce que la
// sérialisation JSON est du ProtoJSON (§5.5, ADR-001) et qu'un client qui
// attend `ROLE_AGENT` ne reconnaîtrait pas `agent`.
async function repondreEnvoi(req, res, id, params) {
    const message = (params.message && typeof params.message === "object") ? params.message : null;
    if (!message) {
        return res.status(400).json(erreur(id, PARAMS_INVALIDES,
            "Le champ `message` est obligatoire sur SendMessage."));
    }

    // Le `tenant` doit valoir exactement ce que l'interface choisie déclare
    // (§8.3.2 règle 4). Notre carte n'en déclare aucun, donc en recevoir un
    // signifie que l'appelant suit une autre carte que la nôtre.
    if (params.tenant) {
        return res.status(400).json(erreur(id, PARAMS_INVALIDES,
            "Cet agent ne déclare aucun `tenant` ; le champ doit être omis."));
    }

    // Les capacités annoncées à false doivent être refusées pour de vrai.
    // Une carte qui dit false et un serveur qui accepte quand même, c'est un
    // client qui construit sur une capacité qui disparaîtra au prochain
    // déploiement.
    if (params.configuration?.taskPushNotificationConfig) {
        return res.status(400).json(erreur(id, OPERATION_NON_SUPPORTEE,
            "Cet agent n'envoie pas de notifications poussées "
            + "(capabilities.pushNotifications vaut false dans sa carte)."));
    }

    const demande = extraireTexte(message.parts);
    if (demande.refus) {
        return res.status(400).json(erreur(id, TYPE_CONTENU_NON_SUPPORTE, demande.refus,
            { accepted: ["text/plain", "application/json"] }));
    }

    // Une seule compétence publiée : on la prend. Le jour où il y en a
    // plusieurs, c'est ici qu'un aiguillage s'ajoutera — et l'identifiant
    // viendra de `message.metadata.skillId`, pas d'une devinette sur le texte.
    const voulue = String(message.metadata?.skillId || "").trim();
    const competences = competencesAgents.liste();
    const competence = voulue ? competencesAgents.get(voulue) : competences[0];

    if (!competence) {
        return res.status(400).json(erreur(id, PARAMS_INVALIDES,
            voulue ? `Compétence « ${voulue} » inconnue.` : "Aucune compétence disponible.",
            { skills: competences.map((c) => c.id) }));
    }

    const decision = await competencesAgents.autoriser(competence, {
        cleId: req.cleId || null,
        portees: req.portees || null,
        ip: req.ip,
        chemin: req.baseUrl || req.originalUrl.split("?")[0],
    });

    if (!decision.ok) {
        const statut = decision.code === "plafond_atteint" ? 429 : 403;
        if (decision.code === "portee_absente") req.porteeRefusee = competence.portee;
        return res.status(statut).json(erreur(id, REQUETE_INVALIDE, decision.message,
            { reason: decision.code }));
    }

    const sortie = competencesAgents.executer(competence, { pays: demande.texte });

    return res.json(resultat(id, {
        message: {
            messageId: crypto.randomUUID(),
            role: "ROLE_AGENT",
            parts: [
                { text: sortie.texte, mediaType: "text/plain" },
                // Les données structurées en plus du texte : un agent qui
                // range du JSON n'a pas à réanalyser une phrase française.
                ...(sortie.donnees
                    ? [{ data: sortie.donnees, mediaType: "application/json" }]
                    : []),
            ],
            // On fait suivre le contexte si l'appelant en a donné un, pour
            // qu'il retrouve sa conversation. On n'en INVENTE pas : un
            // contextId fabriqué ici serait un identifiant que rien ne suit.
            ...(message.contextId ? { contextId: String(message.contextId) } : {}),
        },
    }));
}

/**
 * Le texte utile d'un message A2A.
 *
 * Un `Part` est un oneof text|raw|url|data. On ne lit que `text` et `data` :
 * `url` demanderait d'aller chercher une ressource distante sur l'ordre d'un
 * inconnu — c'est-à-dire de faire de notre serveur son client HTTP, et de
 * l'exposer aux adresses internes. Et `raw` serait un fichier à analyser.
 * Les deux sont refusés nommément, avec -32005, plutôt qu'ignorés : un
 * appelant doit savoir que sa pièce jointe n'a pas été lue.
 */
function extraireTexte(parts) {
    if (!Array.isArray(parts) || parts.length === 0) {
        return { refus: "Le message doit contenir au moins un `part`." };
    }

    const morceaux = [];
    for (const part of parts) {
        if (!part || typeof part !== "object") continue;
        if (typeof part.text === "string") { morceaux.push(part.text); continue; }
        if (part.data !== undefined && part.data !== null) {
            // Une donnée structurée : on prend le champ `pays` s'il existe,
            // sinon on sérialise. On ne fouille pas plus loin — devine moins,
            // refuse plus clairement.
            if (typeof part.data === "object" && typeof part.data.pays === "string") {
                morceaux.push(part.data.pays);
            } else {
                morceaux.push(typeof part.data === "string" ? part.data : JSON.stringify(part.data));
            }
            continue;
        }
        if (typeof part.url === "string") {
            return {
                refus: "Les `parts` de type `url` ne sont pas acceptés : cet agent ne va pas "
                    + "chercher une ressource distante sur demande. Envoyez le contenu en `text`.",
            };
        }
        if (part.raw !== undefined) {
            return { refus: "Les `parts` de type `raw` (fichier) ne sont pas acceptés par cet agent." };
        }
    }

    const texte = morceaux.join(" ").trim();
    if (!texte) return { refus: "Aucun contenu lisible dans les `parts`." };
    return { texte };
}

module.exports = router;
module.exports.servirCarte = servirCarte;
module.exports.CHEMIN_A2A = CHEMIN_A2A;
