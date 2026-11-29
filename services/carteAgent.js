// ==========================================================================
// SAMII OS — LA CARTE D'AGENT (A2A v1.0.1) ET LA LISTE D'OUTILS (MCP)
// ==========================================================================
//
// Une carte d'agent est le seul document qu'un réseau d'agents lit avant de
// décider si ça vaut la peine de nous parler. Elle est publique, elle est
// mise en cache par ceux qui la lisent, et tout ce qu'elle annonce est
// attendu comme vrai.
//
// Ce fichier la construit depuis DEUX sources et aucune autre :
//   • `COM` — la communauté du service, posée par index.js dans res.locals ;
//   • services/competencesAgents.js — le registre des compétences.
//
// ── LA RAISON D'ÊTRE DE CE FICHIER, EN UNE PHRASE ───────────────────────
//
// MESURÉ avant d'écrire une ligne :
//
//     communautes.get("samii").assistant        === "SAMII"
//     communautes.get("coindudigital").assistant === "L'assistant"
//
// Une carte qui écrirait « SAMII » en dur annoncerait notre marque à tout le
// réseau d'agents DEPUIS LE SERVICE D'INÈS. C'est la règle qui gouverne tout
// le reste du dépôt, et elle s'applique ici à un document que, par
// construction, le monde entier peut lire et garder en cache.
//
// ── ET POURQUOI CE N'EST PAS UN FICHIER STATIQUE ────────────────────────
//
// La tentation est de déposer public/.well-known/agent-card.json. Deux
// raisons mesurées de ne pas le faire :
//
//   index.js:268  app.use(express.static(...))
//   index.js:510  LA PORTE
//
// 1. Un fichier dans public/ est servi 242 lignes AVANT la porte. Il
//    partirait donc aussi chez les partenaires, que la porte n'aurait jamais
//    l'occasion de protéger.
// 2. Ce serait le même fichier pour toutes les communautés — donc la marque
//    de la maison sur le service de la partenaire.
//
// Le même piège est déjà décrit à index.js:177 pour /sitemap.xml. C'est le
// deuxième fichier du dépôt à le rencontrer.
//
// ── CE QUI EST OBLIGATOIRE, ET D'OÙ JE LE SAIS ──────────────────────────
//
// Lu dans specification/a2a.proto v1.0.1 (les champs portant
// `[(google.api.field_behavior) = REQUIRED]`), pas de mémoire :
//
//   AgentCard : name, description, supportedInterfaces, version,
//               capabilities, defaultInputModes, defaultOutputModes, skills
//   AgentInterface : url, protocolBinding, protocolVersion
//   AgentSkill : id, name, description, tags
//
// Attention aux versions : en v0.2.5 la carte portait un champ `url`, en
// v1.0 il a disparu au profit de `supportedInterfaces`, liste ORDONNÉE dont
// la première entrée est la préférée (spec §8.3.1). Et les noms de méthodes
// JSON-RPC ont changé — `SendMessage`, pas `message/send`.
//
// Le JSON est en camelCase (spec §5.5), et les énumérations en
// SCREAMING_SNAKE_CASE (`ROLE_AGENT`, pas `user`) — ProtoJSON, ADR-001.
// ==========================================================================

const CONFIG = require("../config");
const competencesAgents = require("./competencesAgents");

// La version du protocole que cette implémentation parle. Majeur.Mineur,
// comme l'exige le champ `protocolVersion` et l'en-tête `A2A-Version`.
const VERSION_A2A = "1.0";

// La révision MCP implémentée. Chaîne datée, c'est la forme du protocole.
const VERSION_MCP = "2026-07-28";

// Les champs que le .proto marque REQUIRED sur AgentCard. Servent à la fois
// à la vérification ci-dessous et aux tests : une seule liste, donc les deux
// ne peuvent pas diverger.
const CHAMPS_REQUIS = [
    "name", "description", "supportedInterfaces", "version",
    "capabilities", "defaultInputModes", "defaultOutputModes", "skills",
];

const CHAMPS_REQUIS_INTERFACE = ["url", "protocolBinding", "protocolVersion"];
const CHAMPS_REQUIS_COMPETENCE = ["id", "name", "description", "tags"];

/**
 * L'adresse publique de ce service.
 *
 * Elle vient de CONFIG.APP_URL, posée par service dans Render — et c'est la
 * bonne source précisément parce que chaque communauté a SON service avec SA
 * variable. COM.hote vaut null pour les deux communautés aujourd'hui
 * (mesuré), il ne peut donc pas servir.
 *
 * La spec exige une URL HTTPS absolue (AgentInterface.url : « must be a valid
 * absolute HTTPS URL in production »). On refuse de fabriquer une carte sans
 * elle plutôt que d'en publier une avec une adresse en http:// ou relative :
 * une carte invalide mise en cache par un annuaire est pire qu'une carte
 * absente — on ne sait pas qui l'a gardée, ni pour combien de temps.
 */
// ── POURQUOI http:// EST TOLÉRÉ EN LOCAL, ET SEULEMENT EN LOCAL ─────────
//
// La règle est https, et elle vient de la spec : AgentInterface.url « must be
// a valid absolute HTTPS URL in production ».
//
// Mais appliquée sans exception, elle rendait la carte INOUVRABLE en local.
// Mesuré en démarrant vraiment l'application avec APP_URL=http://127.0.0.1 :
//
//     GET /.well-known/agent-card.json  →  503
//     {"error":"Carte d'agent indisponible.","missing":["supportedInterfaces"]}
//
// Or AGENTS.md demande d'ouvrir pour de vrai toute page qu'on touche, parce
// que trois bugs de ce dépôt n'étaient visibles qu'à l'écran. Une carte
// qu'on ne peut pas ouvrir avant de la publier est une carte qu'on publie
// sans l'avoir vue.
//
// C'est exactement le raisonnement de services/db.js sur le TLS : « Supabase
// impose TLS ; un PostgreSQL local n'en a pas […] Sans cette distinction,
// impossible de faire tourner quoi que ce soit hors production. » Même
// précédent, même forme — et la tolérance est bornée à la machine locale, là
// où aucun agent extérieur ne viendra lire la carte.
//
// Un http:// vers n'importe quel AUTRE hôte reste refusé : c'est là que la
// règle protège quelque chose.
const LOCAL = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;

function baseHttps(valeur) {
    const brut = String(valeur || "").trim().replace(/\/+$/, "");
    if (!brut) return null;
    if (/^https:\/\/[^/\s]+/i.test(brut)) return brut;
    if (LOCAL.test(brut)) return brut;
    return null;
}

/** L'hôte seul, en minuscules, sans le port — pour comparer deux adresses. */
function hoteDe(url) {
    const m = /^https?:\/\/([^/:\s]+)/i.exec(String(url || "").trim());
    return m ? m[1].toLowerCase() : null;
}

// ── POURQUOI ON COMPARE L'HÔTE DE LA REQUÊTE À APP_URL ──────────────────
//
// MESURÉ : CONFIG.APP_URL vaut "https://samii.souverain-store.com" dans cet
// environnement, et c'est UNE SEULE variable. La carte de coindudigital
// construite ici annonçait donc notre domaine sous le nom « L'assistant ».
//
// En production c'est juste : chaque communauté a son service Render avec sa
// propre variable. Mais le jour où cette variable est oubliée, vide ou
// recopiée sur le service d'Inès, sa carte annonce NOTRE adresse sous SA
// marque — et des agents viendraient frapper chez nous en croyant lui
// parler. Une carte est publique et mise en cache par ceux qui la lisent :
// on ne sait pas qui l'a gardée, ni jusqu'à quand.
//
// On ferme donc des deux côtés : la carte n'est publiée que si l'hôte par
// lequel on nous a joints est bien celui qu'APP_URL déclare. Sinon il y a
// désaccord entre ce que le service croit être et la façon dont on l'atteint,
// et dans ce cas AUCUNE des deux valeurs ne mérite d'être publiée.
//
// On ne publie pas l'hôte de la requête : l'en-tête Host vient de
// l'appelant. Il sert à détecter le désaccord, jamais à fournir l'adresse.
function accordDesHotes(hoteRequete, racine) {
    if (!hoteRequete) return true;          // appel interne (test, script) : rien à comparer
    const attendu = hoteDe(racine);
    if (!attendu) return false;
    return String(hoteRequete).toLowerCase().split(":")[0] === attendu;
}

/**
 * Le nom de l'agent, tel qu'il doit apparaître dehors.
 *
 * `COM.assistant` d'abord : c'est le champ qui porte le nom de l'assistant
 * pour cette communauté. `COM.marque` ensuite. Jamais de chaîne en dur.
 */
function nomAgent(COM) {
    const nom = String(COM?.assistant || COM?.marque || "").trim();
    return nom || null;
}

/**
 * La description de l'agent.
 *
 * `COM.moteurTexte` est la phrase que la communauté utilise déjà pour se
 * présenter — la réutiliser évite d'inventer une seconde description qui
 * finirait par contredire la première.
 */
function descriptionAgent(COM) {
    const nom = nomAgent(COM);
    const propre = String(COM?.moteurTexte || "").trim();
    if (propre) return propre;
    if (nom) return `${nom} — assistant de commerce.`;
    return null;
}

/**
 * Les compétences, converties en AgentSkill.
 *
 * `id`, `name`, `description`, `tags` sont REQUIRED : une compétence du
 * registre qui en manque un n'est pas publiée du tout, plutôt que publiée à
 * moitié. Un client qui valide la carte rejetterait la carte ENTIÈRE pour une
 * seule compétence mal formée — on perdrait les bonnes avec la mauvaise.
 */
function competencesPubliables() {
    const bonnes = [];
    const ecartees = [];

    for (const c of competencesAgents.liste()) {
        const skill = {
            id: String(c.id || ""),
            name: String(c.nom || ""),
            description: String(c.description || ""),
            tags: Array.isArray(c.tags) ? c.tags.map(String).filter(Boolean) : [],
        };
        if (Array.isArray(c.examples) && c.examples.length) {
            skill.examples = c.examples.map(String);
        }

        const manquants = CHAMPS_REQUIS_COMPETENCE.filter((champ) => {
            const v = skill[champ];
            return Array.isArray(v) ? v.length === 0 : !v;
        });

        // Une compétence sans `executer` ne doit jamais être annoncée : la
        // carte deviendrait une promesse que rien ne tient.
        if (typeof c.executer !== "function") manquants.push("executer");

        if (manquants.length) ecartees.push({ id: c.id, manquants });
        else bonnes.push(skill);
    }

    return { competences: bonnes, ecartees };
}

/**
 * La carte d'agent complète, pour une communauté donnée.
 *
 * Rend `{ carte, manquants, ecartees }`. `carte` vaut null si un champ
 * obligatoire manque — l'appelant répond alors une erreur, il ne publie pas
 * une carte boiteuse. `manquants` nomme ce qui manque, pour que le refus soit
 * lisible dans les journaux au lieu d'être un 500 muet.
 */
function construire(COM, {
    base = null,
    hoteRequete = null,
    cheminA2A = "/api/v1/a2a",
    cheminMcp = "/api/v1/mcp",
} = {}) {
    // `base` explicite d'abord (un appel de test la fournit), APP_URL ensuite.
    const racine = baseHttps(base || CONFIG.APP_URL);
    const nom = nomAgent(COM);
    const description = descriptionAgent(COM);
    const { competences, ecartees } = competencesPubliables();

    const carte = {
        name: nom,
        description,
        // Liste ORDONNÉE : la première entrée est la préférée (spec §8.3.1).
        // JSONRPC d'abord parce que c'est le binding que les clients A2A
        // implémentent en premier.
        supportedInterfaces: racine
            ? [{
                url: `${racine}${cheminA2A}`,
                protocolBinding: "JSONRPC",
                protocolVersion: VERSION_A2A,
            }]
            : [],
        version: String(require("../package.json").version || "1.0.0"),
        capabilities: {
            // Les deux à false, et c'est mesuré, pas modeste : rien dans ce
            // service ne tient un flux ouvert ni ne rappelle un client. Les
            // annoncer vrais ferait échouer tout agent qui s'y fierait.
            // Les demander renvoie -32004 UnsupportedOperationError.
            streaming: false,
            pushNotifications: false,
        },
        defaultInputModes: ["application/json", "text/plain"],
        defaultOutputModes: ["application/json", "text/plain"],
        skills: competences,
    };

    // `provider` est optionnel. On ne le remplit que si la communauté donne
    // de quoi : un provider à moitié vide vaut moins que pas de provider.
    const organisation = String(COM?.app?.nom || COM?.nom || "").trim();
    if (organisation && racine) {
        carte.provider = { organization: organisation, url: racine };
    }

    const manquants = CHAMPS_REQUIS.filter((champ) => {
        const v = carte[champ];
        if (Array.isArray(v)) return v.length === 0;
        if (v && typeof v === "object") return false;
        return !v;
    });

    // Chaque interface doit porter ses trois champs.
    for (const face of carte.supportedInterfaces) {
        for (const champ of CHAMPS_REQUIS_INTERFACE) {
            if (!face[champ]) manquants.push(`supportedInterfaces.${champ}`);
        }
    }

    // Le désaccord d'hôte ferme la carte — voir le commentaire d'accordDesHotes.
    if (racine && !accordDesHotes(hoteRequete, racine)) {
        manquants.push("hote_incoherent");
    }

    return {
        carte: manquants.length ? null : carte,
        manquants,
        ecartees,
        // Publié à part : le chemin MCP n'est pas un concept A2A, mais la
        // route en a besoin et le calculer deux fois les ferait diverger.
        urlMcp: racine ? `${racine}${cheminMcp}` : null,
    };
}

/**
 * Les mêmes compétences, en outils MCP.
 *
 * Forme lue dans docs/specification/2026-07-28/server/tools.mdx :
 * `name`, `title`, `description`, `inputSchema`. Le `name` MCP est l'`id`
 * A2A — un seul identifiant pour les deux enveloppes, sinon un appelant qui
 * lit la carte A2A et appelle en MCP ne trouve pas l'outil.
 */
function outilsMcp() {
    return competencesAgents.liste()
        .filter((c) => typeof c.executer === "function")
        .map((c) => ({
            name: String(c.id),
            title: String(c.nom || c.id),
            description: String(c.description || ""),
            inputSchema: c.schemaEntree || { type: "object", properties: {} },
        }));
}

/**
 * L'empreinte de la carte, pour l'en-tête ETag.
 *
 * La spec §8.6.1 demande un ETag « derived from the Agent Card's version
 * field or a hash of the card content ». On prend le contenu, pas la version :
 * la version de l'agent ne bouge pas quand une compétence est ajoutée, et un
 * annuaire garderait alors l'ancienne carte en cache sans jamais revenir.
 */
function empreinte(carte) {
    const crypto = require("crypto");
    return crypto.createHash("sha256").update(JSON.stringify(carte)).digest("hex").slice(0, 32);
}

module.exports = {
    VERSION_A2A,
    VERSION_MCP,
    CHAMPS_REQUIS,
    CHAMPS_REQUIS_INTERFACE,
    CHAMPS_REQUIS_COMPETENCE,
    construire,
    outilsMcp,
    empreinte,
    nomAgent,
    descriptionAgent,
    baseHttps,
    hoteDe,
    accordDesHotes,
    competencesPubliables,
};
