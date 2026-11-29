// ==========================================================================
// SAMII OS — LE PONT VERS LES AGENTS EXTÉRIEURS, ÉPROUVÉ EN HTTP RÉEL
// ==========================================================================
//
// Un VRAI serveur Express, de VRAIES requêtes HTTP. Aucun routeur n'est
// appelé en direct, et c'est le point : les en-têtes, les codes de statut et
// les types de média ne vivent que sur le réseau. Un appel de fonction n'en
// montre aucun.
//
// ── CE QUE CETTE SUITE GARDE ─────────────────────────────────────────────
//
// MCP révision 2026-07-28 fait reposer sa sécurité sur une règle unique :
// l'en-tête et le corps DOIVENT raconter la même histoire.
//
//   « This prevents potential security vulnerabilities when different
//     components in the network rely on different sources of truth (e.g., a
//     load balancer routing on the header value while the MCP server
//     executes based on the body value). »
//
// Un désaccord, c'est une requête qui fait une chose en passant pour une
// autre. Chaque forme de désaccord a donc son contrôle ici, avec le code
// exact que la spec impose — un code approchant ne sert à rien : un client
// traduit ces nombres en conduite à tenir.
//
// ── LA BASE EST DOUBLÉE, ET C'EST UNE LIMITE ─────────────────────────────
//
// Cette suite tourne en CI, où il n'y a pas de Postgres (voir
// .github/workflows/base-neuve.yml : le travail « Les suites » n'a aucun
// service). La doublure rend donc `[]`, le compteur du plafond lit zéro, et
// le chemin heureux passe.
//
// Ce que ça NE prouve pas : qu'une vraie base saurait répondre à ce SQL. Une
// doublure n'exécute aucune requête ; une requête invalide y passerait sans
// bruit. C'est le travail de tests/pont-agents-reel.test.js, qui exige un
// vrai Postgres et se saute de lui-même sinon.
//
// Lancer :  node tests/pont-agents.test.js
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

// ── LA DOUBLURE ─────────────────────────────────────────────────────────
//
// `compteForce` permet d'éprouver le plafond sans base : on fait dire au
// compteur ce qu'on veut qu'il dise. Ça ne remplace pas le contrôle sur une
// vraie base, ça éprouve la DÉCISION prise à partir du compte.
const requetes = [];
let compteForce = 0;
let baseEnPanne = false;

remplacer("services/db", {
    query: async (sql, params) => {
        requetes.push({ sql, params });
        if (baseEnPanne) throw new Error("relation \"api_journal\" does not exist");
        if (/COUNT\(\*\)/i.test(sql)) return [{ n: compteForce }];
        return [];
    },
});

const express = require(path.join(RACINE, "node_modules", "express"));
const communautes = require(path.join(RACINE, "config", "communautes"));
const CONFIG = require(path.join(RACINE, "config"));
const competences = require(path.join(RACINE, "services", "competencesAgents"));
const a2a = require(path.join(RACINE, "routes", "a2a"));
const mcp = require(path.join(RACINE, "routes", "mcp"));

const HOTE = "pont.exemple";
CONFIG.APP_URL = `https://${HOTE}`;

const V = "2026-07-28";

// Monté comme index.js le fera : COM posé dans res.locals AVANT les routes.
let comServie = "samii";
const app = express();
app.use((req, res, next) => { res.locals.COM = communautes.get(comServie); next(); });
app.get("/.well-known/agent-card.json", a2a.servirCarte);
app.use("/api/v1/a2a", a2a);
app.use("/api/v1/mcp", mcp);

// On attend l'événement « listening » avant la première requête : sinon
// serveur.address() rend null et c'est l'instrument qui plante, pas le code.
const serveur = app.listen(0, "127.0.0.1");
const ecoute = new Promise((ok, ko) => {
    serveur.once("listening", ok);
    serveur.once("error", ko);
});

// On n'utilise PAS fetch : undici refuse de poser l'en-tête `Host`, qui est
// un « forbidden header name ». Or c'est précisément l'en-tête que compare la
// garde anti-fuite-de-marque. Avec fetch, chaque requête portait
// Host: 127.0.0.1 et le contrôle de l'hôte forgé passait pour la mauvaise
// raison. Le module http de Node laisse tout régler.
function appeler(chemin, options = {}) {
    return new Promise((resoudre, rejeter) => {
        const entetes = { Host: HOTE, ...(options.headers || {}) };
        const corps = options.body;
        if (corps !== undefined && corps !== null) {
            entetes["Content-Length"] = Buffer.byteLength(corps);
        }
        const req = http.request({
            host: "127.0.0.1", port: serveur.address().port, path: chemin,
            method: options.method || "GET", headers: entetes,
        }, (rep) => {
            let texte = "";
            rep.setEncoding("utf8");
            rep.on("data", (bout) => { texte += bout; });
            rep.on("end", () => {
                let json = null;
                try { json = JSON.parse(texte); } catch { /* pas du JSON : c'est une info */ }
                resoudre({ statut: rep.statusCode, entetes: rep.headers, texte, json });
            });
        });
        req.on("error", rejeter);
        if (corps !== undefined && corps !== null) req.write(corps);
        req.end();
    });
}

function corpsMcp(methode, params = {}, id = 1, version = V) {
    return JSON.stringify({
        jsonrpc: "2.0", id, method: methode,
        params: {
            ...params,
            _meta: {
                "io.modelcontextprotocol/protocolVersion": version,
                "io.modelcontextprotocol/clientInfo": { name: "SuiteDEssai", version: "1.0.0" },
                "io.modelcontextprotocol/clientCapabilities": {},
            },
        },
    });
}

function entetesMcp(methode, nom, version = V) {
    const h = {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        "MCP-Protocol-Version": version,
        "Mcp-Method": methode,
    };
    if (nom !== undefined) h["Mcp-Name"] = nom;
    return h;
}

const OUTIL = "commerce-afrique-francophone";

function corpsA2A(methode, params = {}, id = "a1") {
    return JSON.stringify({ jsonrpc: "2.0", id, method: methode, params });
}
const JSON_ENTETE = { "Content-Type": "application/json" };

(async () => {

await ecoute;

// ══════════════════════════════════════════════════════════════════════════
// A. LA CARTE
// ══════════════════════════════════════════════════════════════════════════

{
    const r = await appeler("/.well-known/agent-card.json");
    verifier(r.statut === 200, `carte : 200 attendu, reçu ${r.statut} — ${r.texte.slice(0, 160)}`);
    verifier(/application\/a2a\+json/.test(r.entetes["content-type"] || ""),
        `carte : type application/a2a+json attendu (préféré depuis v1.0.1), reçu « ${r.entetes["content-type"]} »`);
    verifier(!!r.entetes.etag, "carte : ETag attendu (§8.6.1)");
    verifier(/max-age=/.test(r.entetes["cache-control"] || ""),
        `carte : Cache-Control avec max-age attendu, reçu « ${r.entetes["cache-control"]} »`);
    verifier(r.json?.supportedInterfaces?.[0]?.url === `https://${HOTE}/api/v1/a2a`,
        `carte : l'interface doit annoncer notre hôte, reçu « ${r.json?.supportedInterfaces?.[0]?.url} »`);

    // Le chemin annoncé doit être celui où le routeur est réellement monté.
    // Sinon la carte envoie les agents sur un 404, sans rien pour le dire.
    verifier(a2a.CHEMIN_A2A === "/api/v1/a2a",
        `le chemin annoncé (${a2a.CHEMIN_A2A}) doit être celui du montage`);
    const surLeChemin = await appeler(a2a.CHEMIN_A2A, {
        method: "POST", headers: JSON_ENTETE,
        body: corpsA2A("SendMessage", { message: { messageId: "m", role: "ROLE_USER", parts: [{ text: "Cameroun" }] } }),
    });
    verifier(surLeChemin.statut === 200,
        `l'adresse annoncée dans la carte doit répondre, reçu ${surLeChemin.statut}`);

    const trois04 = await appeler("/.well-known/agent-card.json",
        { headers: { "If-None-Match": r.entetes.etag } });
    verifier(trois04.statut === 304,
        `carte : 304 attendu sur ETag identique, reçu ${trois04.statut}`);

    const autreEtag = await appeler("/.well-known/agent-card.json",
        { headers: { "If-None-Match": "\"autre-chose\"" } });
    verifier(autreEtag.statut === 200,
        `carte : 200 attendu sur un ETag différent, reçu ${autreEtag.statut}`);
}

// ── la fuite de marque, par l'en-tête Host ──────────────────────────────
{
    const forge = await appeler("/.well-known/agent-card.json", { headers: { Host: "attaquant.exemple" } });
    verifier(forge.statut === 503,
        `Host forgé : 503 attendu (aucune carte), reçu ${forge.statut} — ${forge.texte.slice(0, 160)}`);
    verifier(!forge.texte.includes("attaquant.exemple"),
        "l'hôte forgé ne doit jamais apparaître dans la réponse");
}

// ── la carte de la partenaire ne porte pas notre marque ─────────────────
{
    comServie = "coindudigital";
    const COM = communautes.get("coindudigital");
    const sauve = CONFIG.APP_URL;
    try {
        // Son service, sa variable : on le reproduit, sinon la fuite qu'on
        // veut interdire serait masquée par la valeur de la maison.
        CONFIG.APP_URL = "https://partenaire.exemple";
        const r = await appeler("/.well-known/agent-card.json", { headers: { Host: "partenaire.exemple" } });
        verifier(r.statut === 200, `carte partenaire : 200 attendu, reçu ${r.statut}`);
        verifier(!/SAMII/i.test(r.texte),
            "FUITE DE MARQUE : « SAMII » apparaît dans la carte servie à la partenaire — "
            + (r.texte.match(/.{0,50}SAMII.{0,50}/i) || [""])[0]);
        verifier(r.json?.name === COM.assistant,
            `carte partenaire : le nom doit venir de COM.assistant (« ${COM.assistant} »), reçu « ${r.json?.name} »`);

        // Et son serveur MCP se présente aussi sous son nom.
        const dis = await appeler("/api/v1/mcp", {
            method: "POST", headers: entetesMcp("server/discover"), body: corpsMcp("server/discover"),
        });
        const info = dis.json?.result?._meta?.["io.modelcontextprotocol/serverInfo"];
        verifier(info?.name === COM.assistant,
            `serverInfo partenaire : « ${COM.assistant} » attendu, reçu « ${info?.name} »`);
        verifier(!/SAMII/i.test(JSON.stringify(dis.json)),
            "FUITE DE MARQUE : « SAMII » apparaît dans le server/discover servi à la partenaire");
    } finally {
        CONFIG.APP_URL = sauve;
        comServie = "samii";
    }
}

// ══════════════════════════════════════════════════════════════════════════
// B. MCP — LES TROIS MÉTHODES
// ══════════════════════════════════════════════════════════════════════════

{
    const dis = await appeler("/api/v1/mcp", {
        method: "POST", headers: entetesMcp("server/discover"), body: corpsMcp("server/discover"),
    });
    verifier(dis.statut === 200, `server/discover : 200 attendu, reçu ${dis.statut} — ${dis.texte.slice(0, 160)}`);
    // « Servers implementing this protocol version MUST include this field. »
    // Un client qui ne le voit pas conclut qu'il parle à une révision
    // antérieure et change de comportement.
    verifier(dis.json?.result?.resultType === "complete",
        `server/discover : resultType « complete » est un MUST, reçu « ${dis.json?.result?.resultType} »`);
    verifier(JSON.stringify(dis.json?.result?.supportedVersions) === JSON.stringify([V]),
        `server/discover : supportedVersions doit valoir ["${V}"], reçu ${JSON.stringify(dis.json?.result?.supportedVersions)}`);
    verifier(!!dis.json?.result?.capabilities?.tools,
        "server/discover : la capacité tools doit être déclarée, sinon tools/list n'a pas lieu d'être");
    verifier(typeof dis.json?.result?.ttlMs === "number" && dis.json?.result?.cacheScope === "public",
        "server/discover : ttlMs et cacheScope attendus");

    const liste = await appeler("/api/v1/mcp", {
        method: "POST", headers: entetesMcp("tools/list"), body: corpsMcp("tools/list"),
    });
    verifier(liste.statut === 200, `tools/list : 200 attendu, reçu ${liste.statut}`);
    verifier(liste.json?.result?.resultType === "complete", "tools/list : resultType complete attendu");
    const outils = liste.json?.result?.tools || [];
    verifier(outils.length === competences.liste().length,
        `tools/list doit publier les ${competences.liste().length} compétences du registre, en a publié ${outils.length}`);
    verifier(outils.some((o) => o.name === OUTIL),
        `tools/list doit contenir « ${OUTIL} », a rendu ${JSON.stringify(outils.map((o) => o.name))}`);

    const appel = await appeler("/api/v1/mcp", {
        method: "POST", headers: entetesMcp("tools/call", OUTIL),
        body: corpsMcp("tools/call", { name: OUTIL, arguments: { pays: "Cameroun" } }),
    });
    verifier(appel.statut === 200, `tools/call : 200 attendu, reçu ${appel.statut} — ${appel.texte.slice(0, 200)}`);
    verifier(appel.json?.result?.isError === false, "tools/call : isError false attendu sur un pays couvert");
    verifier(/XAF/.test(appel.json?.result?.content?.[0]?.text || ""),
        "tools/call : la réponse doit nommer la monnaie");
    verifier(/655[.,]957/.test(appel.json?.result?.content?.[0]?.text || ""),
        "tools/call : la réponse doit donner la parité fixe exacte");
    verifier(appel.json?.result?.structuredContent?.devise === "XAF",
        "tools/call : structuredContent doit porter la devise, pour un appelant qui range du JSON");

    // Un échec d'OUTIL n'est pas un échec de PROTOCOLE. Renvoyer une erreur
    // JSON-RPC pour « ce pays n'est pas couvert » ferait croire au client que
    // sa requête est mal formée, et il n'aurait aucune raison de montrer la
    // réponse au modèle — qui est précisément ce qu'on veut, pour qu'il aille
    // chercher ailleurs.
    const hors = await appeler("/api/v1/mcp", {
        method: "POST", headers: entetesMcp("tools/call", OUTIL),
        body: corpsMcp("tools/call", { name: OUTIL, arguments: { pays: "Nigeria" } }),
    });
    verifier(hors.statut === 200,
        `pays non couvert : 200 attendu (échec d'outil, pas de protocole), reçu ${hors.statut}`);
    verifier(hors.json?.result?.isError === true, "pays non couvert : isError true attendu");
    verifier(!/\bUSD\b/.test(hors.json?.result?.content?.[0]?.text || ""),
        `pays non couvert : aucune monnaie ne doit être annoncée — reçu « ${hors.json?.result?.content?.[0]?.text?.slice(0, 140)} »`);

    const inconnuOutil = await appeler("/api/v1/mcp", {
        method: "POST", headers: entetesMcp("tools/call", "outil-qui-nexiste-pas"),
        body: corpsMcp("tools/call", { name: "outil-qui-nexiste-pas", arguments: {} }),
    });
    verifier(inconnuOutil.statut === 400 && inconnuOutil.json?.error?.code === -32602,
        `outil inconnu : 400 / -32602 attendu, reçu ${inconnuOutil.statut} / ${inconnuOutil.json?.error?.code}`);
    verifier(Array.isArray(inconnuOutil.json?.error?.data?.available),
        "outil inconnu : le refus doit lister les outils disponibles");
}

// ══════════════════════════════════════════════════════════════════════════
// C. MCP — EN-TÊTE ET CORPS DOIVENT RACONTER LA MÊME HISTOIRE
// ══════════════════════════════════════════════════════════════════════════

{
    // ── POURQUOI CHAQUE CAS PORTE AUSSI UNE ATTENTE SUR LE MESSAGE ──────
    //
    // Première version de ces contrôles : trois mutations sont restées
    // MUETTES. En retirant la garde « en-tête manquant », la requête tombait
    // sur la garde « en-tête ≠ corps » juste après, qui rendait le même
    // 400/-32020. Le test passait donc pour une raison qui n'était pas celle
    // qu'il croyait vérifier — et la garde qu'il prétendait garder pouvait
    // disparaître sans un bruit.
    //
    // La spec distingue les deux cas (« A required standard header is
    // missing » est une condition à part). Ce qui les sépare de façon
    // OBSERVABLE, c'est le message : un en-tête manquant doit se dire
    // manquant, pas se plaindre d'un désaccord avec « undefined ».
    const cas = [
        {
            nom: "MCP-Protocol-Version absent",
            entetes: { ...JSON_ENTETE, "Mcp-Method": "tools/list" },
            corps: corpsMcp("tools/list"),
            statut: 400, code: -32020,
            message: /MCP-Protocol-Version manquant/i,
            pasDeMessage: /undefined/,
        },
        {
            nom: "MCP-Protocol-Version vide, corps sans version",
            // Le seul cas où la garde « manquant » est la SEULE à pouvoir
            // décider : deux chaînes vides sont égales, le désaccord ne voit
            // rien, et sans la garde on partirait sur -32022.
            entetes: { ...JSON_ENTETE, "MCP-Protocol-Version": "", "Mcp-Method": "tools/list" },
            corps: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
            statut: 400, code: -32020,
            message: /manquant/i,
        },
        {
            nom: "MCP-Protocol-Version ≠ _meta du corps",
            entetes: entetesMcp("tools/list", undefined, "2025-11-25"),
            corps: corpsMcp("tools/list"),
            statut: 400, code: -32020,
            message: /Désaccord/i,
        },
        {
            nom: "Mcp-Method absent",
            entetes: { ...JSON_ENTETE, "MCP-Protocol-Version": V },
            corps: corpsMcp("tools/list"),
            statut: 400, code: -32020,
            message: /Mcp-Method manquant/i,
            pasDeMessage: /undefined/,
        },
        {
            nom: "Mcp-Method annonce list, le corps appelle call",
            // Mcp-Name est posé CORRECTEMENT, exprès : sinon la garde du nom
            // attraperait la requête et celle de la méthode pourrait être
            // retirée sans que rien ne crie. C'est la mutation qui l'a montré.
            entetes: entetesMcp("tools/list", OUTIL),
            corps: corpsMcp("tools/call", { name: OUTIL, arguments: { pays: "Cameroun" } }),
            statut: 400, code: -32020,
            message: /Mcp-Method/i,
        },
        {
            nom: "Mcp-Name absent sur tools/call",
            entetes: entetesMcp("tools/call"),
            corps: corpsMcp("tools/call", { name: OUTIL, arguments: { pays: "Cameroun" } }),
            statut: 400, code: -32020,
        },
        {
            nom: "Mcp-Name ≠ params.name",
            entetes: entetesMcp("tools/call", "autre-outil"),
            corps: corpsMcp("tools/call", { name: OUTIL, arguments: { pays: "Cameroun" } }),
            statut: 400, code: -32020,
        },
        {
            nom: "Mcp-Name vide sur tools/call",
            entetes: entetesMcp("tools/call", ""),
            corps: corpsMcp("tools/call", { name: OUTIL, arguments: { pays: "Cameroun" } }),
            statut: 400, code: -32020,
        },
        {
            nom: "jsonrpc différent de 2.0",
            entetes: entetesMcp("tools/list"),
            corps: JSON.stringify({ jsonrpc: "1.0", id: 1, method: "tools/list", params: {} }),
            statut: 400, code: -32600,
        },
    ];

    for (const c of cas) {
        const r = await appeler("/api/v1/mcp", { method: "POST", headers: c.entetes, body: c.corps });
        verifier(r.statut === c.statut,
            `${c.nom} : statut ${c.statut} attendu, reçu ${r.statut}`);
        verifier(r.json?.error?.code === c.code,
            `${c.nom} : code ${c.code} attendu, reçu ${r.json?.error?.code}`);
        if (c.message) {
            verifier(c.message.test(r.json?.error?.message || ""),
                `${c.nom} : le message doit correspondre à ${c.message} — reçu « ${r.json?.error?.message} »`);
        }
        if (c.pasDeMessage) {
            verifier(!c.pasDeMessage.test(r.json?.error?.message || ""),
                `${c.nom} : le message ne doit pas contenir ${c.pasDeMessage} (il décrirait un désaccord `
                + `au lieu d'un en-tête manquant) — reçu « ${r.json?.error?.message} »`);
        }
    }

    // Une révision non implémentée est un refus DIFFÉRENT d'un désaccord
    // d'en-tête : -32022, avec la liste des versions supportées, pour que le
    // client choisisse et réessaie sans nous écrire.
    const vieille = await appeler("/api/v1/mcp", {
        method: "POST",
        headers: entetesMcp("tools/list", undefined, "2025-11-25"),
        corps: undefined,
        body: corpsMcp("tools/list", {}, 1, "2025-11-25"),
    });
    verifier(vieille.statut === 400 && vieille.json?.error?.code === -32022,
        `révision 2025-11-25 : 400 / -32022 attendu, reçu ${vieille.statut} / ${vieille.json?.error?.code}`);
    verifier(JSON.stringify(vieille.json?.error?.data?.supported) === JSON.stringify([V]),
        `le refus doit lister les versions supportées, reçu ${JSON.stringify(vieille.json?.error?.data)}`);
    verifier(vieille.json?.error?.data?.requested === "2025-11-25",
        "le refus doit répéter la version demandée");

    // Le sentinelle base64 : un nom hors ASCII arrive encodé, et la spec
    // impose de le DÉCODER avant de comparer. Comparer sans décoder
    // refuserait tout appelant conforme dont le nom porte un accent — et nos
    // identifiants sont en français.
    const encode = "=?base64?" + Buffer.from(OUTIL, "utf8").toString("base64") + "?=";
    const avecSentinelle = await appeler("/api/v1/mcp", {
        method: "POST", headers: entetesMcp("tools/call", encode),
        body: corpsMcp("tools/call", { name: OUTIL, arguments: { pays: "Senegal" } }),
    });
    verifier(avecSentinelle.statut === 200,
        `sentinelle base64 : 200 attendu après décodage, reçu ${avecSentinelle.statut} — ${avecSentinelle.texte.slice(0, 180)}`);
    verifier(avecSentinelle.json?.result?.structuredContent?.devise === "XOF",
        "sentinelle base64 : l'outil doit bien avoir été appelé");

    // Et un sentinelle qui décode vers AUTRE CHOSE doit être refusé : sans
    // ça, l'encodage deviendrait un moyen de contourner la comparaison.
    const menteur = "=?base64?" + Buffer.from("autre-outil", "utf8").toString("base64") + "?=";
    const sentinelleMenteuse = await appeler("/api/v1/mcp", {
        method: "POST", headers: entetesMcp("tools/call", menteur),
        body: corpsMcp("tools/call", { name: OUTIL, arguments: { pays: "Cameroun" } }),
    });
    verifier(sentinelleMenteuse.statut === 400 && sentinelleMenteuse.json?.error?.code === -32020,
        `sentinelle décodant vers un autre nom : 400 / -32020 attendu, reçu `
        + `${sentinelleMenteuse.statut} / ${sentinelleMenteuse.json?.error?.code}`);
}

// ══════════════════════════════════════════════════════════════════════════
// D. MCP — LA FORME DU TRANSPORT
// ══════════════════════════════════════════════════════════════════════════

{
    // « If the server does not implement the requested RPC method, it MUST
    // respond with 404 Not Found and a JSON-RPC error with code -32601. »
    // Le corps JSON-RPC distingue ce 404 de celui d'un vieux serveur
    // HTTP+SSE qui n'héberge pas de point MCP du tout.
    const inconnue = await appeler("/api/v1/mcp", {
        method: "POST", headers: entetesMcp("resources/subscribe"), body: corpsMcp("resources/subscribe"),
    });
    verifier(inconnue.statut === 404,
        `méthode inconnue : 404 attendu (pas 200 ni 400), reçu ${inconnue.statut}`);
    verifier(inconnue.json?.error?.code === -32601,
        `méthode inconnue : -32601 attendu, reçu ${inconnue.json?.error?.code}`);

    // GET et DELETE étaient le flux permanent et la fin de session des
    // révisions antérieures. Ils n'existent plus.
    for (const verbe of ["GET", "DELETE"]) {
        const r = await appeler("/api/v1/mcp", { method: verbe });
        verifier(r.statut === 405, `${verbe} : 405 attendu, reçu ${r.statut}`);
        verifier(r.entetes.allow === "POST", `${verbe} : en-tête Allow: POST attendu, reçu « ${r.entetes.allow} »`);
        verifier(!!r.json?.error,
            `${verbe} : un corps JSON-RPC est attendu, pour distinguer d'un 405 d'infrastructure`);
    }

    // Une notification est une requête SANS `id` : 202, sans corps.
    const notif = await appeler("/api/v1/mcp", {
        method: "POST", headers: entetesMcp("notifications/quelconque"),
        body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/quelconque", params: {} }),
    });
    verifier(notif.statut === 202, `notification : 202 attendu, reçu ${notif.statut}`);
    verifier(notif.texte === "", `notification : aucun corps attendu, reçu « ${notif.texte.slice(0, 80)} »`);

    const illisible = await appeler("/api/v1/mcp", {
        method: "POST", headers: entetesMcp("tools/list"), body: "{ ceci n'est pas du json",
    });
    verifier(illisible.statut === 400 && illisible.json?.error?.code === -32700,
        `corps illisible : 400 / -32700 attendu, reçu ${illisible.statut} / ${illisible.json?.error?.code}`);

    const tableau = await appeler("/api/v1/mcp", {
        method: "POST", headers: entetesMcp("tools/list"), body: JSON.stringify([{ jsonrpc: "2.0" }]),
    });
    verifier(tableau.statut === 400,
        `un tableau JSON-RPC n'est pas accepté (« a single JSON-RPC request »), reçu ${tableau.statut}`);
}

// ── l'origine : anti-DNS-rebinding ──────────────────────────────────────
{
    // « Servers MUST validate the Origin header on all incoming connections
    // to prevent DNS rebinding attacks. If the Origin header is present and
    // invalid, servers MUST respond with HTTP 403 Forbidden. »
    const tierce = await appeler("/api/v1/mcp", {
        method: "POST",
        headers: { ...entetesMcp("tools/list"), Origin: "https://page-malveillante.exemple" },
        body: corpsMcp("tools/list"),
    });
    verifier(tierce.statut === 403, `Origin étranger : 403 attendu, reçu ${tierce.statut}`);

    // Un agent de serveur à serveur n'envoie PAS d'Origin. Refuser dans ce
    // cas fermerait la porte à tous les appelants légitimes.
    const sans = await appeler("/api/v1/mcp", {
        method: "POST", headers: entetesMcp("tools/list"), body: corpsMcp("tools/list"),
    });
    verifier(sans.statut === 200, `Origin absent : 200 attendu (serveur à serveur), reçu ${sans.statut}`);

    const notre = await appeler("/api/v1/mcp", {
        method: "POST",
        headers: { ...entetesMcp("tools/list"), Origin: `https://${HOTE}` },
        body: corpsMcp("tools/list"),
    });
    verifier(notre.statut === 200, `notre propre Origin : 200 attendu, reçu ${notre.statut}`);
}

// ══════════════════════════════════════════════════════════════════════════
// E. A2A — SendMessage
// ══════════════════════════════════════════════════════════════════════════

{
    const r = await appeler("/api/v1/a2a", {
        method: "POST", headers: { ...JSON_ENTETE, "A2A-Version": "1.0" },
        body: corpsA2A("SendMessage", {
            message: { messageId: "m1", role: "ROLE_USER", parts: [{ text: "Cameroun" }] },
        }),
    });
    verifier(r.statut === 200, `SendMessage : 200 attendu, reçu ${r.statut} — ${r.texte.slice(0, 200)}`);

    // `SendMessageResponse` est un oneof Task|Message. On rend un Message :
    // la compétence répond en quelques millisecondes, il n'y a aucune tâche
    // à suivre, donc aucun état entre deux requêtes — et c'est ce qui rend
    // l'hébergement gratuit.
    verifier(!!r.json?.result?.message, "SendMessage : un `message` est attendu dans le résultat");
    verifier(!r.json?.result?.task, "SendMessage : aucun `task` ne doit être rendu — rien ne le suivrait");

    // ProtoJSON (§5.5, ADR-001) : les énumérations sont en SCREAMING_SNAKE.
    // Un client qui attend ROLE_AGENT ne reconnaîtrait pas « agent ».
    verifier(r.json?.result?.message?.role === "ROLE_AGENT",
        `SendMessage : role « ROLE_AGENT » attendu (ProtoJSON), reçu « ${r.json?.result?.message?.role} »`);
    verifier(!!r.json?.result?.message?.messageId,
        "SendMessage : messageId est REQUIRED sur un Message");
    const parts = r.json?.result?.message?.parts || [];
    verifier(parts.length >= 1, "SendMessage : `parts` est REQUIRED et doit contenir au moins un élément");
    verifier(/XAF/.test(parts[0]?.text || ""), "SendMessage : le texte doit nommer la monnaie");
    verifier(parts.some((p) => p.data?.devise === "XAF"),
        "SendMessage : un part `data` doit porter les données structurées");

    // Le contexte est répété s'il est donné, jamais inventé : un contextId
    // fabriqué ici serait un identifiant que rien ne suit.
    const avecContexte = await appeler("/api/v1/a2a", {
        method: "POST", headers: JSON_ENTETE,
        body: corpsA2A("SendMessage", {
            message: { messageId: "m2", role: "ROLE_USER", contextId: "ctx-42", parts: [{ text: "Senegal" }] },
        }),
    });
    verifier(avecContexte.json?.result?.message?.contextId === "ctx-42",
        `le contextId donné doit être répété, reçu « ${avecContexte.json?.result?.message?.contextId} »`);
    verifier(!r.json?.result?.message?.contextId,
        "aucun contextId ne doit être inventé quand l'appelant n'en donne pas");
}

// ══════════════════════════════════════════════════════════════════════════
// F. A2A — LES REFUS
// ══════════════════════════════════════════════════════════════════════════

{
    // Les noms de méthodes ont changé en v1.0. Un client qui parle l'ancien
    // dialecte doit l'apprendre, pas recevoir un silence.
    for (const vieuxNom of ["message/send", "tasks/get", "tasks/cancel"]) {
        const r = await appeler("/api/v1/a2a", {
            method: "POST", headers: JSON_ENTETE, body: corpsA2A(vieuxNom),
        });
        verifier(r.json?.error?.code === -32601,
            `l'ancien nom « ${vieuxNom} » doit rendre -32601, reçu ${r.json?.error?.code}`);
    }

    // Une opération CONNUE mais non rendue est -32004, pas -32601 : « je
    // connais cette opération et je ne la rends pas » est une information ;
    // « jamais entendu parler » laisse croire à une faute de frappe.
    for (const connue of ["SendStreamingMessage", "GetTask", "CancelTask", "SubscribeToTask",
        "GetExtendedAgentCard", "ListTasks"]) {
        const r = await appeler("/api/v1/a2a", {
            method: "POST", headers: JSON_ENTETE, body: corpsA2A(connue),
        });
        verifier(r.json?.error?.code === -32004,
            `« ${connue} » est au protocole mais non rendue : -32004 attendu, reçu ${r.json?.error?.code}`);
    }

    const mauvaiseVersion = await appeler("/api/v1/a2a", {
        method: "POST", headers: { ...JSON_ENTETE, "A2A-Version": "0.3" },
        body: corpsA2A("SendMessage", { message: { messageId: "m", role: "ROLE_USER", parts: [{ text: "x" }] } }),
    });
    verifier(mauvaiseVersion.json?.error?.code === -32009,
        `A2A-Version 0.3 : -32009 VersionNotSupportedError attendu, reçu ${mauvaiseVersion.json?.error?.code}`);
    verifier(JSON.stringify(mauvaiseVersion.json?.error?.data?.supported) === JSON.stringify(["1.0"]),
        "le refus de version doit lister celle qu'on parle");

    const sansMessage = await appeler("/api/v1/a2a", {
        method: "POST", headers: JSON_ENTETE, body: corpsA2A("SendMessage", {}),
    });
    verifier(sansMessage.json?.error?.code === -32602,
        `SendMessage sans champ message : -32602 attendu, reçu ${sansMessage.json?.error?.code}`);

    // Un part `url` demanderait d'aller chercher une ressource distante sur
    // l'ordre d'un inconnu — c'est-à-dire de faire de notre serveur son
    // client HTTP, et de l'exposer aux adresses internes. Refusé nommément,
    // pas ignoré : l'appelant doit savoir que rien n'a été lu.
    const avecUrl = await appeler("/api/v1/a2a", {
        method: "POST", headers: JSON_ENTETE,
        body: corpsA2A("SendMessage", {
            message: { messageId: "m", role: "ROLE_USER", parts: [{ url: "http://169.254.169.254/latest/meta-data/" }] },
        }),
    });
    verifier(avecUrl.json?.error?.code === -32005,
        `un part url doit rendre -32005, reçu ${avecUrl.json?.error?.code}`);
    verifier(!/169\.254/.test(JSON.stringify(requetes)),
        "l'adresse fournie dans un part url ne doit jamais être appelée");

    const avecFichier = await appeler("/api/v1/a2a", {
        method: "POST", headers: JSON_ENTETE,
        body: corpsA2A("SendMessage", {
            message: { messageId: "m", role: "ROLE_USER", parts: [{ raw: "AAAA" }] },
        }),
    });
    verifier(avecFichier.json?.error?.code === -32005,
        `un part raw doit rendre -32005, reçu ${avecFichier.json?.error?.code}`);

    const sansParts = await appeler("/api/v1/a2a", {
        method: "POST", headers: JSON_ENTETE,
        body: corpsA2A("SendMessage", { message: { messageId: "m", role: "ROLE_USER", parts: [] } }),
    });
    verifier(sansParts.json?.error?.code === -32005,
        `un message sans parts doit être refusé, reçu ${sansParts.json?.error?.code}`);

    // La carte annonce pushNotifications: false. Un serveur qui accepte
    // quand même, c'est un client qui construit sur une capacité qui
    // disparaîtra au prochain déploiement.
    const avecPush = await appeler("/api/v1/a2a", {
        method: "POST", headers: JSON_ENTETE,
        body: corpsA2A("SendMessage", {
            message: { messageId: "m", role: "ROLE_USER", parts: [{ text: "Cameroun" }] },
            configuration: { taskPushNotificationConfig: { url: "https://ailleurs.exemple/cb" } },
        }),
    });
    verifier(avecPush.json?.error?.code === -32004,
        `push demandé alors que la carte dit false : -32004 attendu, reçu ${avecPush.json?.error?.code}`);

    // §8.3.2 règle 4 : le tenant doit valoir exactement ce que l'interface
    // choisie déclare. La nôtre n'en déclare aucun.
    const avecTenant = await appeler("/api/v1/a2a", {
        method: "POST", headers: JSON_ENTETE,
        body: corpsA2A("SendMessage", {
            tenant: "quelqu-un-dautre",
            message: { messageId: "m", role: "ROLE_USER", parts: [{ text: "Cameroun" }] },
        }),
    });
    verifier(avecTenant.json?.error?.code === -32602,
        `un tenant non déclaré doit être refusé, reçu ${avecTenant.json?.error?.code}`);

    const competenceInconnue = await appeler("/api/v1/a2a", {
        method: "POST", headers: JSON_ENTETE,
        body: corpsA2A("SendMessage", {
            message: {
                messageId: "m", role: "ROLE_USER", parts: [{ text: "Cameroun" }],
                metadata: { skillId: "nexiste-pas" },
            },
        }),
    });
    verifier(competenceInconnue.json?.error?.code === -32602,
        `un skillId inconnu doit être refusé, reçu ${competenceInconnue.json?.error?.code}`);
    verifier(Array.isArray(competenceInconnue.json?.error?.data?.skills),
        "le refus doit lister les compétences disponibles");
}

// ══════════════════════════════════════════════════════════════════════════
// G. LE PLAFOND DÉCIDE À PARTIR DU COMPTE, ET FERME QUAND IL EST AVEUGLE
// ══════════════════════════════════════════════════════════════════════════
//
// On fait dire au compteur ce qu'on veut qu'il dise. Ça éprouve la DÉCISION,
// pas le SQL — c'est tests/pont-agents-reel.test.js qui éprouve le SQL sur
// une vraie base.

{
    const plafond = competences.get(OUTIL).plafondParJour;
    verifier(typeof plafond === "number" && plafond > 0,
        `la compétence doit porter un plafond journalier, vaut ${plafond}`);

    const sousLePlafond = async (n) => {
        compteForce = n;
        return appeler("/api/v1/mcp", {
            method: "POST", headers: entetesMcp("tools/call", OUTIL),
            body: corpsMcp("tools/call", { name: OUTIL, arguments: { pays: "Cameroun" } }),
        });
    };

    try {
        const juste = await sousLePlafond(plafond - 1);
        verifier(juste.statut === 200,
            `un appel sous le plafond doit passer (${plafond - 1}/${plafond}), reçu ${juste.statut}`);

        const pile = await sousLePlafond(plafond);
        verifier(pile.statut === 429,
            `au plafond exact (${plafond}/${plafond}) : 429 attendu, reçu ${pile.statut}`);
        verifier(pile.json?.error?.data?.reason === "plafond_atteint",
            `le motif doit être nommé, reçu ${JSON.stringify(pile.json?.error?.data)}`);
        verifier(new RegExp(String(plafond)).test(pile.json?.error?.message || ""),
            `le message doit dire le chiffre du plafond, reçu « ${pile.json?.error?.message} »`);

        const audela = await sousLePlafond(plafond + 500);
        verifier(audela.statut === 429, `au-delà du plafond : 429 attendu, reçu ${audela.statut}`);

        // Le refus doit rester LISIBLE : si tools/list tombait aussi, un
        // client ne pourrait même plus lire la liste pour comprendre.
        compteForce = plafond + 500;
        const listeEncore = await appeler("/api/v1/mcp", {
            method: "POST", headers: entetesMcp("tools/list"), body: corpsMcp("tools/list"),
        });
        verifier(listeEncore.statut === 200,
            `tools/list doit répondre même au plafond, reçu ${listeEncore.statut}`);
    } finally {
        compteForce = 0;
    }

    // ── LE COMPTEUR AVEUGLE FERME, IL N'OUVRE PAS ───────────────────────
    //
    // apiPartenaire.tracer() avale l'erreur 42P01 en silence : une instance
    // où api_journal manque ne le crie pas. Laisser passer ici retirerait le
    // plafond sans que rien ne le signale — c'est la panne qu'on ne voit
    // qu'à la facture.
    baseEnPanne = true;
    try {
        const aveugle = await appeler("/api/v1/mcp", {
            method: "POST", headers: entetesMcp("tools/call", OUTIL),
            body: corpsMcp("tools/call", { name: OUTIL, arguments: { pays: "Cameroun" } }),
        });
        verifier(aveugle.statut === 403,
            `compteur aveugle : 403 attendu (fermé), reçu ${aveugle.statut} — un 200 ici signifierait `
            + "que le plafond a disparu sans que rien ne le dise");
        verifier(aveugle.json?.error?.data?.reason === "plafond_non_mesurable",
            `le motif doit être nommé, reçu ${JSON.stringify(aveugle.json?.error?.data)}`);

        const aveugleA2A = await appeler("/api/v1/a2a", {
            method: "POST", headers: JSON_ENTETE,
            body: corpsA2A("SendMessage", {
                message: { messageId: "m", role: "ROLE_USER", parts: [{ text: "Cameroun" }] },
            }),
        });
        verifier(aveugleA2A.statut === 403,
            `compteur aveugle côté A2A : 403 attendu, reçu ${aveugleA2A.statut}`);
    } finally {
        baseEnPanne = false;
    }
}

// ══════════════════════════════════════════════════════════════════════════
// H. UNE COMPÉTENCE À CLÉ EST REFUSÉE TANT QUE RIEN N'AUTHENTIFIE
// ══════════════════════════════════════════════════════════════════════════
//
// Ces routeurs ne portent aucune authentification, et c'est assumé : la
// seule compétence publiée ne lit aucune donnée de marchand et n'appelle
// aucun modèle. Mais une compétence déclarée `acces: "cle"` ne doit JAMAIS
// être servie à moitié pour autant.

{
    const sauve = competences.COMPETENCES.slice();
    competences.COMPETENCES.push({
        id: "a-cle", nom: "À clé", description: "Exige une clé.",
        tags: ["essai"], acces: "cle", portee: "agents:essai:lire", plafondParJour: 10,
        schemaEntree: { type: "object", properties: {} },
        executer: () => ({ ok: true, texte: "ne devrait jamais sortir", donnees: null }),
    });
    try {
        const r = await appeler("/api/v1/mcp", {
            method: "POST", headers: entetesMcp("tools/call", "a-cle"),
            body: corpsMcp("tools/call", { name: "a-cle", arguments: {} }),
        });
        verifier(r.statut === 403,
            `une compétence à clé doit être refusée sans clé : 403 attendu, reçu ${r.statut}`);
        verifier(r.json?.error?.data?.reason === "cle_absente",
            `le motif doit être cle_absente, reçu ${JSON.stringify(r.json?.error?.data)}`);
        verifier(!/ne devrait jamais sortir/.test(r.texte),
            "FUITE : la compétence à clé a été exécutée sans clé");
    } finally {
        competences.COMPETENCES.length = 0;
        competences.COMPETENCES.push(...sauve);
    }
}

// ── VERDICT ──────────────────────────────────────────────────────────────
serveur.close();

if (echecs.length) {
    console.log(`\n❌ pont agents : ${echecs.length} problème(s) sur ${verifs} vérifications\n`);
    echecs.forEach((e) => console.log(`   • ${e}`));
    process.exit(1);
}
console.log(`✅ pont agents : ${verifs} vérifications passées`);
process.exit(0);

})().catch((err) => {
    serveur.close();
    console.error("❌ pont agents : la suite n'a pas pu être jouée —", err.message);
    console.error(err.stack);
    process.exit(1);
});
