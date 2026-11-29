// ==========================================================================
// SAMII OS — SERVEUR MCP (révision 2026-07-28)
// ==========================================================================
//
// MCP est ce que parlent les clients d'agents (Claude et les autres). A2A est
// ce que parlent les agents entre eux. Même compétence, deux enveloppes —
// routes/a2a.js est l'autre.
//
// ── POURQUOI CE FICHIER TIENT SUR UNE ROUTE ─────────────────────────────
//
// Lu dans docs/specification/2026-07-28/basic/transports/streamable-http.mdx,
// pas de mémoire. La révision 2026-07-28 a RETIRÉ :
//
//   • les sessions de protocole et l'en-tête Mcp-Session-Id ;
//   • la poignée de main `initialize` / `notifications/initialized` ;
//   • le flux GET permanent ;
//   • la reprise de flux par Last-Event-ID.
//
// Il reste : « The server MUST provide a single HTTP endpoint path that
// supports POST. » Chaque requête se suffit à elle-même.
//
// C'est ce qui rend l'hébergement gratuit ici : pas de routage collant, pas
// de connexion longue, pas d'état partagé entre deux requêtes. Aucune de ces
// trois choses n'aurait tenu sur un service qui s'endort.
//
// Les révisions 2025-03-26 à 2025-11-25 faisaient tout l'inverse. Un client
// ancien qui nous parle reçoit donc 405 sur GET/DELETE, et ses en-têtes de
// session sont ignorés — jamais repris, jamais émis (voir plus bas).
//
// ── CE QUI EST OBLIGATOIRE, ET CE QUI NE L'EST PAS ──────────────────────
//
//   server/discover  — le SEUL « Servers MUST implement it ».
//   tools/list       — dès qu'on déclare la capacité `tools`.
//   tools/call       — idem.
//
// L'autorisation, elle, est OPTIONNELLE : « Authorization is OPTIONAL for MCP
// implementations. » On n'a donc pas besoin d'OAuth 2.1 ni d'enregistrement
// dynamique de client. La première compétence est publique et plafonnée ;
// celles qui liront des données de marchand exigeront une clé, et c'est le
// champ `acces` du registre qui le décide, pas cette route.
//
// ── CE ROUTEUR DOIT ÊTRE MONTÉ AVANT /api/v1 ────────────────────────────
//
// MESURÉ, dans les deux ordres, sur un vrai serveur :
//
//   app.use("/api/v1/mcp", …) AVANT app.use("/api/v1", api-v1)  →  200
//   app.use("/api/v1/mcp", …) APRÈS                             →  401
//
// routes/api-v1.js fait `router.use(limiteur, express.json(…), authentifier)`,
// et `authentifier` répond 401 SANS appeler next() quand aucune clé n'est
// envoyée. Monté après, ce routeur n'est donc jamais atteint : la route est
// morte, et elle meurt en répondant « clé API absente » à un agent qui n'a
// aucune raison d'en avoir une.
//
// Dans les deux ordres, /api/v1/espaces répond toujours 401 : le pont ne
// change rien à l'API existante.
// ==========================================================================

const express = require("express");
const router = express.Router();

const CONFIG = require("../config");
const communautes = require("../config/communautes");
const carteAgent = require("../services/carteAgent");
const competencesAgents = require("../services/competencesAgents");
const apiPartenaire = require("../services/apiPartenaire");

// Les révisions que ce serveur sait parler. Une seule aujourd'hui : prétendre
// en parler une ancienne demanderait de réimplémenter les sessions et le flux
// GET, et un client qui nous croirait échouerait plus loin, plus obscurément.
const VERSIONS = ["2026-07-28"];

// Préfixe des clés de `_meta`, tel qu'écrit dans la spec.
const META = "io.modelcontextprotocol/";

// Codes d'erreur. Les trois premiers sont définis par MCP dans la sous-plage
// -32020..-32099 qui lui est réservée ; les suivants sont ceux de JSON-RPC.
// La spec interdit d'émettre un code de cette sous-plage qu'elle ne définit
// pas, donc on n'en invente aucun.
const HEADER_MISMATCH = -32020;
const CAPACITE_MANQUANTE = -32021;
const VERSION_NON_SUPPORTEE = -32022;
const METHODE_INCONNUE = -32601;
const PARAMS_INVALIDES = -32602;
const ERREUR_INTERNE = -32603;
const REQUETE_INVALIDE = -32600;

// Les méthodes qui exigent l'en-tête Mcp-Name, et le champ du corps auquel il
// doit être égal. Table lue dans « Standard Request Headers » :
//
//   | Mcp-Method | method                        | All requests |
//   | Mcp-Name   | params.name ou params.uri     | tools/call, resources/read, prompts/get |
const SOURCE_DU_NOM = {
    "tools/call": "name",
    "resources/read": "uri",
    "prompts/get": "name",
};

// ── LE SENTINELLE BASE64 ────────────────────────────────────────────────
//
// Un en-tête HTTP ne porte que de l'ASCII visible. Un nom d'outil ou une URI
// qui sort de ce jeu arrive donc encodé :
//
//     Mcp-Name: =?base64?SGVsbG8sIOS4lueVjA==?=
//
// La spec est explicite : « servers MUST decode an encoded Mcp-Name or
// Mcp-Param-{Name} value before comparing it to the corresponding request
// body value ». Comparer sans décoder refuserait tout appelant conforme dont
// le nom contient un accent — et nos identifiants sont en français.
//
// Les marqueurs sont sensibles à la casse et doivent apparaître exactement.
const SENTINELLE = /^=\?base64\?(.*)\?=$/;

function decoderValeurEntete(valeur) {
    if (valeur === undefined || valeur === null) return null;
    const brut = String(valeur);
    const m = SENTINELLE.exec(brut);
    if (!m) return brut;
    try {
        return Buffer.from(m[1], "base64").toString("utf8");
    } catch {
        return null;
    }
}

// ── LES RÉPONSES ────────────────────────────────────────────────────────

function resultat(id, charge) {
    // `resultType` est un MUST pour un serveur de cette révision : « Servers
    // implementing this protocol version MUST include this field. » Un client
    // qui ne le voit pas conclut qu'il parle à un serveur d'une révision
    // antérieure et change de comportement.
    return { jsonrpc: "2.0", id, result: { resultType: "complete", ...charge } };
}

function erreur(id, code, message, data) {
    const corps = { jsonrpc: "2.0", id: id === undefined ? null : id, error: { code, message } };
    if (data !== undefined) corps.error.data = data;
    return corps;
}

/**
 * La trace, écrite quand la réponse part — on veut son code réel.
 *
 * C'est aussi ce qui alimente le plafond : competencesAgents compte les
 * lignes d'api_journal portant ce `chemin`. Sans cette trace, le plafond ne
 * compterait rien et ne protégerait rien.
 */
function tracer(req, res) {
    res.on("finish", () => {
        apiPartenaire.tracer({
            cleId: req.cleId || null,
            // NULL, et c'est voulu : un appel d'agent anonyme n'appartient à
            // aucun espace. apiPartenaire.listerAcces() filtre sur
            // workspace_id, donc ces lignes n'apparaissent dans le journal
            // d'aucun marchand — elles ne polluent pas ce qu'il lit.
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

// ── L'ORIGINE ───────────────────────────────────────────────────────────
//
// « Servers MUST validate the Origin header on all incoming connections to
// prevent DNS rebinding attacks. If the Origin header is present and invalid,
// servers MUST respond with HTTP 403 Forbidden. »
//
// Un agent qui nous appelle de serveur à serveur n'envoie PAS d'Origin — un
// Origin absent est donc normal et accepté. C'est le navigateur qui en met
// un, et un Origin qui n'est pas le nôtre veut dire qu'une page web, sur un
// autre domaine, fait parler notre serveur MCP depuis le poste de quelqu'un.
function origineAcceptable(req) {
    const origine = req.headers.origin;
    if (!origine) return true;
    const notre = carteAgent.hoteDe(CONFIG.APP_URL);
    const sien = carteAgent.hoteDe(origine);
    if (!sien) return false;
    return !!notre && sien === notre;
}

// ══════════════════════════════════════════════════════════════════════════
// LA ROUTE
// ══════════════════════════════════════════════════════════════════════════

// 256 ko : la même borne que l'API v1. Un appel d'outil est une poignée de
// champs ; au-delà, ce n'est pas un appel d'outil.
router.use(express.json({ limit: "256kb" }));

// Un corps illisible doit rendre -32700, pas la page d'erreur d'Express.
// Ce gestionnaire doit être déclaré APRÈS express.json pour l'attraper.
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

// GET et DELETE : 405.
//
// Ces deux verbes étaient le flux permanent et la fin de session des
// révisions 2025-03-26 à 2025-11-25. « A server that supports only this
// revision and receives such traffic from an older client SHOULD respond as
// follows: HTTP GET or DELETE to the MCP endpoint: respond with 405 Method
// Not Allowed. »
//
// On répond un corps JSON-RPC quand même : c'est ce qui permet au client de
// distinguer ce 405 d'un 405 d'infrastructure, et de ne pas se replier sur
// le vieux transport HTTP+SSE.
router.get("/", (req, res) => {
    tracer(req, res);
    res.set("Allow", "POST").status(405).json(
        erreur(null, REQUETE_INVALIDE,
            "Cette révision de MCP (2026-07-28) n'expose que POST. "
            + "Le flux GET et les sessions ont été retirés du protocole."),
    );
});

router.delete("/", (req, res) => {
    tracer(req, res);
    res.set("Allow", "POST").status(405).json(
        erreur(null, REQUETE_INVALIDE,
            "Cette révision de MCP (2026-07-28) n'expose que POST. "
            + "Les sessions ont été retirées, il n'y a rien à terminer."),
    );
});

router.post("/", async (req, res) => {
    tracer(req, res);

    if (!origineAcceptable(req)) {
        return res.status(403).json(
            erreur(null, REQUETE_INVALIDE, "Origine refusée."),
        );
    }

    const corps = req.body;
    if (!corps || typeof corps !== "object" || Array.isArray(corps)) {
        return res.status(400).json(
            erreur(null, REQUETE_INVALIDE, "Le corps doit être un unique objet JSON-RPC."),
        );
    }
    if (corps.jsonrpc !== "2.0") {
        return res.status(400).json(
            erreur(corps.id, REQUETE_INVALIDE, "Champ jsonrpc manquant ou différent de « 2.0 »."),
        );
    }

    const methode = typeof corps.method === "string" ? corps.method : "";
    const params = (corps.params && typeof corps.params === "object") ? corps.params : {};
    const meta = (params._meta && typeof params._meta === "object") ? params._meta : {};

    // Une NOTIFICATION est une requête sans `id`. « If the server accepts it,
    // the server MUST return HTTP status code 202 Accepted with no body. »
    //
    // Cette révision ne définit aucune notification client→serveur sur
    // Streamable HTTP, et elle dit que les exigences d'en-têtes pour un POST
    // de notification ne sont pas définies — on ne les vérifie donc pas, et on
    // se contente d'accuser réception sans rien faire d'autre.
    const estNotification = !Object.prototype.hasOwnProperty.call(corps, "id");
    if (estNotification) return res.status(202).end();

    const id = corps.id;

    // ── VALIDATION DES EN-TÊTES ─────────────────────────────────────────
    //
    // « Servers that process the request body MUST reject requests where the
    // values specified in the headers do not match the corresponding values
    // in the request body. This prevents potential security vulnerabilities
    // when different components in the network rely on different sources of
    // truth (e.g., a load balancer routing on the header value while the MCP
    // server executes based on the body value). »
    //
    // C'est le cœur de la révision : l'en-tête et le corps DOIVENT raconter
    // la même histoire, parce qu'un intermédiaire route sur l'en-tête tandis
    // que nous exécutons le corps. Un désaccord, c'est une requête qui fait
    // une chose en passant pour une autre.
    const versionEntete = req.headers["mcp-protocol-version"];
    const versionCorps = meta[`${META}protocolVersion`];

    if (!versionEntete) {
        return res.status(400).json(erreur(id, HEADER_MISMATCH,
            "En-tête MCP-Protocol-Version manquant.",
            { supported: VERSIONS }));
    }
    if (String(versionEntete) !== String(versionCorps || "")) {
        return res.status(400).json(erreur(id, HEADER_MISMATCH,
            `Désaccord : MCP-Protocol-Version vaut « ${versionEntete} » `
            + `et params._meta.${META}protocolVersion vaut « ${versionCorps ?? "(absent)"} ».`));
    }
    if (!VERSIONS.includes(String(versionEntete))) {
        // Code -32022, et la `data` porte exactement les deux champs que le
        // schéma impose : le client doit pouvoir choisir une version commune
        // et réessayer sans nous écrire.
        return res.status(400).json(erreur(id, VERSION_NON_SUPPORTEE,
            `Révision « ${versionEntete} » non implémentée par ce serveur.`,
            { supported: VERSIONS, requested: String(versionEntete) }));
    }

    const methodeEntete = req.headers["mcp-method"];
    if (!methodeEntete) {
        return res.status(400).json(erreur(id, HEADER_MISMATCH, "En-tête Mcp-Method manquant."));
    }
    if (String(methodeEntete) !== methode) {
        return res.status(400).json(erreur(id, HEADER_MISMATCH,
            `Désaccord : Mcp-Method vaut « ${methodeEntete} » et le corps appelle « ${methode} ».`));
    }

    const champDuNom = SOURCE_DU_NOM[methode];
    if (champDuNom) {
        const nomEntete = decoderValeurEntete(req.headers["mcp-name"]);
        const nomCorps = params[champDuNom];
        if (nomEntete === null || nomEntete === "") {
            return res.status(400).json(erreur(id, HEADER_MISMATCH,
                `En-tête Mcp-Name manquant — il est obligatoire sur ${methode}.`));
        }
        if (nomEntete !== String(nomCorps ?? "")) {
            return res.status(400).json(erreur(id, HEADER_MISMATCH,
                `Désaccord : Mcp-Name vaut « ${nomEntete} » et params.${champDuNom} vaut `
                + `« ${nomCorps ?? "(absent)"} ».`));
        }
    }

    // ── LES MÉTHODES ────────────────────────────────────────────────────
    try {
        if (methode === "server/discover") return await repondreDiscover(req, res, id);
        if (methode === "tools/list") return repondreListe(req, res, id);
        if (methode === "tools/call") return await repondreAppel(req, res, id, params);

        // 404, pas 200 ni 400 : « If the server does not implement the
        // requested RPC method, it MUST respond with 404 Not Found and a
        // JSON-RPC error with code -32601. » Le corps JSON-RPC est ce qui
        // distingue ce 404 de celui d'un vieux serveur HTTP+SSE qui n'héberge
        // pas du tout de point MCP.
        return res.status(404).json(erreur(id, METHODE_INCONNUE,
            `Méthode « ${methode || "(absente)"} » non implémentée.`,
            { implemented: ["server/discover", "tools/list", "tools/call"] }));
    } catch (err) {
        console.error("❌ MCP :", err.message);
        return res.status(500).json(erreur(id, ERREUR_INTERNE, "Erreur interne."));
    }
});

// ── server/discover ─────────────────────────────────────────────────────
//
// Le nom et la version du serveur viennent de la communauté, jamais d'une
// chaîne en dur : sur le service d'une partenaire, `serverInfo.name` doit
// porter SON nom. services/carteAgent.js détaille pourquoi.
async function repondreDiscover(req, res, id) {
    // `res.locals.COM` est posé par index.js depuis COMMUNAUTE_PAR_DEFAUT.
    // Le repli sur le registre sert les appels hors Express (tests, scripts) —
    // jamais à deviner une communauté depuis la requête.
    const COM = res.locals?.COM || communautes.get(communautes.DEFAUT);
    const nom = carteAgent.nomAgent(COM);

    return res.json(resultat(id, {
        supportedVersions: VERSIONS,
        capabilities: { tools: {} },
        _meta: {
            [`${META}serverInfo`]: {
                name: nom || "agent",
                version: String(require("../package.json").version || "1.0.0"),
            },
        },
        instructions: carteAgent.descriptionAgent(COM) || undefined,
        // La carte d'agent et la liste d'outils ne changent qu'à un déploiement.
        // Une heure de cache épargne à un annuaire de revenir toutes les minutes.
        ttlMs: 3600000,
        cacheScope: "public",
    }));
}

// ── tools/list ──────────────────────────────────────────────────────────
function repondreListe(req, res, id) {
    return res.json(resultat(id, {
        tools: carteAgent.outilsMcp(),
        ttlMs: 300000,
        cacheScope: "public",
    }));
}

// ── tools/call ──────────────────────────────────────────────────────────
//
// Un échec d'OUTIL n'est pas un échec de PROTOCOLE : il se rend dans
// `result` avec `isError: true`, et le transport reste en 200. Renvoyer une
// erreur JSON-RPC pour « ce pays n'est pas couvert » ferait croire au client
// que l'appel lui-même est mal formé, et il n'aurait aucune raison de
// montrer la réponse au modèle — qui est précisément ce qu'on veut qu'il
// fasse pour qu'il aille chercher ailleurs.
// CE ROUTEUR NE PORTE AUCUNE AUTHENTIFICATION, ET C'EST ASSUMÉ.
//
// `req.cleId` et `req.portees` restent donc nuls, et competencesAgents
// refuse toute compétence dont `acces` vaut "cle" avec le motif
// `cle_absente`. C'est le bon sens du refus : la seule compétence publiée
// aujourd'hui ne lit aucune donnée de marchand et n'appelle aucun modèle,
// donc rien ne justifie encore de faire émettre des clés.
//
// Le jour où une compétence lira un espace, il faudra brancher ici le même
// `authentifier()` que routes/api-v1.js — et à ce moment-là le plafond se
// comptera par clé au lieu de par IP, ce que consommationDuJour sait déjà
// faire. Tant que ce n'est pas branché, une telle compétence est refusée,
// jamais servie à moitié.
async function repondreAppel(req, res, id, params) {
    const competence = competencesAgents.get(params.name);
    if (!competence) {
        return res.status(400).json(erreur(id, PARAMS_INVALIDES,
            `Outil « ${params.name} » inconnu.`,
            { available: carteAgent.outilsMcp().map((o) => o.name) }));
    }

    const decision = await competencesAgents.autoriser(competence, {
        cleId: req.cleId || null,
        portees: req.portees || null,
        ip: req.ip,
        chemin: req.baseUrl || req.originalUrl.split("?")[0],
    });

    if (!decision.ok) {
        // Un refus de permission ou de plafond est un refus de TRANSPORT :
        // le client doit comprendre qu'il n'a pas à montrer ça au modèle
        // comme une réponse, mais à corriger sa clé ou à attendre.
        const statut = decision.code === "plafond_atteint" ? 429 : 403;
        if (decision.code === "portee_absente") req.porteeRefusee = competence.portee;
        return res.status(statut).json(erreur(id, REQUETE_INVALIDE, decision.message,
            { reason: decision.code }));
    }

    const sortie = competencesAgents.executer(competence, params.arguments || {});

    return res.json(resultat(id, {
        content: [{ type: "text", text: sortie.texte }],
        // Les données structurées en plus du texte : un client qui range du
        // JSON n'a pas à réanalyser une phrase française pour retrouver un
        // code de devise.
        structuredContent: sortie.donnees ?? undefined,
        isError: sortie.ok === false,
    }));
}

module.exports = router;
