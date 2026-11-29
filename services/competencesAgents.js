// ==========================================================================
// SAMII OS — CE QUE SAMII SAIT FAIRE POUR UN AGENT EXTÉRIEUR
// ==========================================================================
//
// Jusqu'ici, personne ne pouvait appeler SAMII depuis le dehors. L'API v1
// existe (routes/api-v1.js) mais elle expose des DONNÉES — commandes,
// rendez-vous, clients — et ses six portées sont toutes des portées de
// données. Aucune ne dit « tu peux te servir d'une compétence ».
//
// Ce fichier est le registre de ces compétences. Une compétence = une
// entrée. On n'en déclare jamais une sans son `executer` : c'est ce qui
// empêche de publier dans une carte d'agent une capacité que personne n'a
// écrite. Le réseau d'agents lit la carte et croit ce qu'elle dit.
//
// ── POURQUOI ON NE RÉUTILISE PAS portees.autorise() ──────────────────────
//
// services/portees.js:46 dit, et c'est volontaire et documenté là-bas :
//
//     if (!Array.isArray(accordees) || accordees.length === 0) return true;
//
// Une clé sans portées enregistrées a TOUS les droits. C'est le bon défaut
// pour les clés d'avant le mécanisme : un partenaire dont le flux n8n
// s'arrête du jour au lendemain, c'est son commerce qui s'arrête.
//
// Mais appliqué ici, ce défaut donnerait l'accès aux compétences de SAMII à
// toute clé émise avant aujourd'hui, sans que personne ne l'ait décidé. Une
// clé confiée l'an dernier à un intégrateur pour lire des commandes pourrait
// soudain faire travailler l'assistant.
//
// Donc, ici et seulement ici : la portée doit être PRÉSENTE dans la liste.
// L'absence vaut refus. C'est l'inverse exact du défaut de portees.js, et
// l'inverse est le but.
//
// ── POURQUOI LA PREMIÈRE COMPÉTENCE N'APPELLE AUCUN MODÈLE ───────────────
//
// Chaque appel de modèle déclenché par un inconnu est un appel qu'on paie.
// Ouvrir d'abord une compétence qui lit des registres en mémoire répond à la
// seule question qui compte — est-ce que quelqu'un en veut ? — pour zéro
// euro et sans quota à surveiller.
//
// Et ça donne au cloisonnement sa forme la plus solide : il n'y a aucun
// modèle sur la table, donc rien à détourner. Le texte entrant passe quand
// même par services/contenuExterne.js : la compétence suivante, elle, aura
// un modèle, et le passage doit déjà être en place quand elle arrivera.
// ==========================================================================

const devises = require("./devises");
const metiers = require("./metiers");
const contenuExterne = require("./contenuExterne");
const db = require("./db");

// ── LES PAYS RÉELLEMENT COUVERTS, PAS LA VALEUR DE REPLI ────────────────
//
// MESURÉ avant d'écrire cette fonction :
//
//     devises.pourPays("")        → "USD"
//     devises.pourPays("Nigeria") → "USD"
//
// Le repli sur USD est juste à l'intérieur de la maison : un marchand hors
// zone paie en dollars, et c'est ce qu'on veut lui afficher. Mais renvoyé à
// un agent extérieur qui demande « quelle monnaie au Nigeria ? », ce "USD"
// est une réponse FAUSSE présentée comme un fait — le Nigeria utilise le
// naira, et le registre ne le connaît tout simplement pas.
//
// On lit donc l'appartenance à PAYS_DEVISE. Ce qui n'y est pas est déclaré
// non couvert, nommément. Un agent qui reçoit « je ne sais pas » peut aller
// chercher ailleurs ; un agent qui reçoit une fausse certitude ne peut pas.
const PAYS = devises.PAYS_DEVISE;

function trouverPays(entree) {
    const normalise = devises.normaliserPays(String(entree || ""));
    if (!normalise) return null;
    if (Object.prototype.hasOwnProperty.call(PAYS, normalise)) {
        return { cle: normalise, devise: PAYS[normalise] };
    }
    return null;
}

/** Les pays que la compétence sait traiter, triés — sert la réponse d'erreur. */
function paysConnus() {
    return Object.keys(PAYS).sort();
}

// ── LE FAIT QUI VAUT LE DÉPLACEMENT ─────────────────────────────────────
//
// Le franc CFA est arrimé à l'euro à parité FIXE : 1 EUR = 655,957 XOF =
// 655,957 XAF, inchangée depuis la création de l'euro. Ce n'est pas un cours
// de marché.
//
// C'est précisément ce qu'un modèle généraliste rend mal : il propose un
// « taux du jour » pour une monnaie qui n'en a pas, ou un chiffre de
// mémoire, périmé. Un agent qui convertit des prix pour l'Afrique de l'Ouest
// a besoin de ce nombre exact, et c'est la seule chose ici que SAMII sait
// mieux que lui.
//
// La valeur vient de devises.PARITE_FIXE_EUR — jamais recopiée (règle 4).
const PARITE = devises.PARITE_FIXE_EUR;

function paritePour(devise) {
    if (!Object.prototype.hasOwnProperty.call(PARITE, devise)) return null;
    return { ancre: "EUR", taux: PARITE[devise], fixe: true };
}

// ── CE QU'ON NE PUBLIE PAS, ET POURQUOI ─────────────────────────────────
//
// config/paiements.js sait quels prestataires couvrent quel pays. On ne le
// publie PAS dans cette compétence, pour deux raisons distinctes :
//
// 1. `sebpay.pret` vaut false — le mobile money est déclaré dans le registre
//    mais son adaptateur n'est pas écrit (le commentaire sur place dit
//    pourquoi : coder d'après une supposition se découvre en production, sur
//    l'argent d'un vrai client). Publier « Orange Money disponible » serait
//    écrire dehors ce qu'on aimerait avoir fait.
//
// 2. `paiements.pour()` ne rend que les prestataires CONFIGURÉS sur
//    l'instance — donc la réponse dépendrait des clés présentes dans Render.
//    Une compétence dont la réponse change selon l'environnement n'est pas
//    une connaissance, c'est une fuite d'état interne.
//
// Le jour où l'adaptateur existe, c'est une entrée de plus dans ce registre,
// pas une réécriture.

// ══════════════════════════════════════════════════════════════════════════
// LE REGISTRE
// ══════════════════════════════════════════════════════════════════════════
//
// `acces` est le champ qui décide, et il est en données pour qu'on puisse le
// lire d'un coup d'œil au lieu de le chercher dans quatre routes :
//
//   "public" — appelable sans clé. Réservé à ce qui ne lit AUCUNE donnée de
//              marchand et n'appelle AUCUN modèle. Sinon, un inconnu dépense
//              l'argent de la maison. Reste plafonné.
//   "cle"    — exige une clé portant `portee`, présente explicitement.
//
// `plafondParJour` est un garde-fou, pas une facturation : il borne ce qu'un
// seul appelant peut consommer en vingt-quatre heures.
const COMPETENCES = [
    {
        id: "commerce-afrique-francophone",
        nom: "Commerce en Afrique francophone",
        description:
            "Pour un pays d'Afrique francophone, donne la monnaie officielle, "
            + "son arrimage à l'euro quand il existe (parité fixe, pas un cours "
            + "de marché), et les secteurs de commerce couverts. Les pays hors "
            + "couverture sont déclarés comme tels plutôt que devinés.",
        tags: ["afrique", "commerce", "monnaie", "franc-cfa", "xof", "xaf", "francophone"],
        examples: [
            "Quelle monnaie au Cameroun, et est-elle arrimée à l'euro ?",
            "Convertis 25 000 FCFA en euros pour le Sénégal.",
            "Quels secteurs de commerce couvres-tu en Côte d'Ivoire ?",
        ],
        acces: "public",
        portee: null,
        plafondParJour: 200,
        schemaEntree: {
            type: "object",
            properties: {
                pays: {
                    type: "string",
                    description: "Nom du pays, en français (ex : Cameroun, Côte d'Ivoire, Sénégal).",
                },
            },
            required: ["pays"],
        },
        executer: ({ pays }) => repondreCommerce(pays),
    },
];

// ── POURQUOI PAS DE Map FIGÉE ───────────────────────────────────────────
//
// La première version construisait `new Map(COMPETENCES.map(...))` une fois,
// au chargement du module. Mesuré en test : `liste()` voyait une compétence
// ajoutée au tableau, `get()` ne la voyait pas. Les deux divergeaient.
//
// Ce n'est pas un détail de test. carteAgent.outilsMcp() parcourt `liste()`,
// tandis que routes/mcp.js résout l'outil par `get()` : un outil pouvait
// donc être ANNONCÉ dans tools/list et répondre « inconnu » à tools/call.
// Pour un agent extérieur, c'est nous qui mentons, et il n'a aucun moyen de
// savoir lequel des deux a tort.
//
// Un parcours linéaire sur une poignée d'entrées ne coûte rien, et les deux
// lectures ne peuvent plus se contredire.
function get(id) {
    const voulu = String(id || "");
    if (!voulu) return null;
    return COMPETENCES.find((c) => c.id === voulu) || null;
}

function liste() {
    return COMPETENCES;
}

// ── LA RÉPONSE ──────────────────────────────────────────────────────────
//
// Elle rend `{ ok, texte, donnees }`. Le `texte` est pour le modèle qui
// appelle, les `donnees` pour le programme qui appelle — les deux existent
// parce qu'un agent A2A lit du texte et un client MCP range du JSON, et
// recalculer l'un depuis l'autre les ferait diverger.
function repondreCommerce(paysDemande) {
    const trouve = trouverPays(paysDemande);

    if (!trouve) {
        const demande = String(paysDemande || "").trim();
        return {
            ok: false,
            motif: demande ? "pays_non_couvert" : "pays_absent",
            texte: demande
                ? `Le pays « ${demande} » n'est pas couvert par ce registre. `
                  + "Je ne devine pas une monnaie que je ne connais pas. "
                  + `Pays couverts : ${paysConnus().join(", ")}.`
                : "Aucun pays indiqué. Précisez le pays, en français.",
            donnees: { paysDemande: demande || null, couvert: false, paysCouverts: paysConnus() },
        };
    }

    const parite = paritePour(trouve.devise);
    const exemple = devises.formater(25000, trouve.devise);

    const lignes = [
        `Pays : ${trouve.cle}`,
        `Monnaie : ${trouve.devise} (exemple de montant formaté : ${exemple})`,
    ];
    if (parite) {
        lignes.push(
            `Arrimage : parité FIXE à l'euro, 1 ${parite.ancre} = ${parite.taux} ${trouve.devise}. `
            + "Ce n'est pas un cours de marché et il ne bouge pas — ne pas chercher un taux du jour.",
        );
    } else {
        lignes.push(
            `Arrimage : aucun. ${trouve.devise} n'est pas arrimée à l'euro — `
            + "sa valeur flotte, il faut un taux daté pour convertir.",
        );
    }

    // metiers.parGroupe() rend [{ nom, metiers: [...] }] — le champ est `nom`,
    // pas `groupe`. Écrit ici parce que la première version lisait `g.groupe` :
    // la phrase sortait « 7 groupes (, , , , , , ) » et aucune assertion de
    // longueur ne l'aurait vu. Seul l'affichage réel l'a montré.
    const groupes = metiers.parGroupe();
    lignes.push(
        `Secteurs de commerce couverts : ${metiers.METIERS.length} métiers `
        + `répartis en ${groupes.length} groupes (${groupes.map((g) => g.nom).join(", ")}).`,
    );

    return {
        ok: true,
        texte: lignes.join("\n"),
        donnees: {
            pays: trouve.cle,
            couvert: true,
            devise: trouve.devise,
            parite,
            metiers: metiers.METIERS.length,
            groupes: groupes.map((g) => ({ groupe: g.nom, metiers: (g.metiers || []).length })),
        },
    };
}

// ══════════════════════════════════════════════════════════════════════════
// QUI A LE DROIT
// ══════════════════════════════════════════════════════════════════════════

/**
 * La portée doit être PRÉSENTE. L'absence vaut refus.
 *
 * Ne pas remplacer par portees.autorise() : là-bas une liste vide vaut
 * « tout permis », et c'est juste pour les clés d'avant les portées. Ici ce
 * défaut ouvrirait les compétences de SAMII à toute clé déjà émise. L'en-tête
 * de ce fichier détaille pourquoi.
 */
function porteeAccordee(accordees, requise) {
    if (!requise) return false;
    if (!Array.isArray(accordees)) return false;
    return accordees.includes(requise);
}

/**
 * Le plafond, compté dans api_journal — la table existe déjà et elle est
 * indexée sur (cle_id, created_at DESC).
 *
 * DEUX LIMITES, écrites parce qu'elles sont réelles :
 *
 * 1. CE PLAFOND EST APPROCHÉ, PAS ATOMIQUE. apiPartenaire.tracer() écrit la
 *    trace dans res.on("finish"), après la réponse. Deux appels simultanés
 *    lisent donc le même compte et passent tous les deux. Le dépassement est
 *    borné par la concurrence, pas par zéro. Pour un garde-fou de quota
 *    c'est suffisant ; pour de la facturation ça ne le serait pas, et il ne
 *    faut pas s'en servir pour facturer.
 *
 * 2. SI LA TABLE MANQUE, ON REFUSE. api_journal est créée au démarrage par
 *    services/schema.js, mais apiPartenaire.tracer() avale l'erreur 42P01 en
 *    silence — donc une instance où elle manque ne le crie pas. Laisser
 *    passer dans ce cas retirerait le plafond sans que rien ne le signale :
 *    c'est exactement la panne qu'on ne voit qu'à la facture. On ferme, et
 *    le refus dit pourquoi.
 */
async function consommationDuJour({ cleId, ip, chemin }) {
    const conditions = ["created_at >= NOW() - INTERVAL '24 hours'"];
    const params = [];

    if (cleId) {
        params.push(cleId);
        conditions.push(`cle_id = $${params.length}`);
    } else {
        params.push(String(ip || "").slice(0, 60));
        conditions.push(`cle_id IS NULL AND ip = $${params.length}`);
    }

    params.push(String(chemin || "").slice(0, 200));
    conditions.push(`chemin = $${params.length}`);

    const rows = await db.query(
        `SELECT COUNT(*)::int AS n FROM api_journal WHERE ${conditions.join(" AND ")}`,
        params,
    );
    return rows[0]?.n ?? 0;
}

/**
 * La décision complète, en un seul endroit : la compétence existe-t-elle,
 * l'appelant a-t-il le droit, le plafond est-il atteint.
 *
 * Rend `{ ok: true }` ou `{ ok: false, code, message }` où `code` est une
 * étiquette stable que les deux enveloppes traduisent dans leur propre
 * vocabulaire d'erreur — A2A et MCP n'ont pas les mêmes codes, et c'est aux
 * routes de traduire, pas à la décision de choisir un camp.
 */
async function autoriser(competence, { cleId = null, portees: accordees = null, ip = null, chemin = null } = {}) {
    if (!competence) {
        return { ok: false, code: "inconnue", message: "Compétence inconnue." };
    }

    if (competence.acces === "cle") {
        if (!cleId) {
            return {
                ok: false,
                code: "cle_absente",
                message: "Cette compétence exige une clé. Envoyez : Authorization: Bearer sk_samii_…",
            };
        }
        if (!porteeAccordee(accordees, competence.portee)) {
            return {
                ok: false,
                code: "portee_absente",
                message: `Cette clé ne porte pas « ${competence.portee} ». `
                    + "Cette permission doit être accordée explicitement — elle n'est jamais héritée.",
            };
        }
    }

    const plafond = competence.plafondParJour;
    if (plafond) {
        let consomme;
        try {
            consomme = await consommationDuJour({ cleId, ip, chemin });
        } catch (err) {
            // Fermé, mais jamais en silence : voir la limite 2 ci-dessus.
            console.error("❌ competencesAgents : plafond non mesurable —", err.message);
            return {
                ok: false,
                code: "plafond_non_mesurable",
                message: "Le plafond d'usage n'a pas pu être vérifié, l'appel est donc refusé.",
            };
        }
        if (consomme >= plafond) {
            return {
                ok: false,
                code: "plafond_atteint",
                message: `Plafond atteint : ${plafond} appels par 24 heures pour cette compétence.`,
            };
        }
    }

    return { ok: true };
}

// ══════════════════════════════════════════════════════════════════════════
// L'EXÉCUTION
// ══════════════════════════════════════════════════════════════════════════

/**
 * Le texte venu d'un autre agent passe par contenuExterne AVANT tout.
 *
 * Cette compétence-ci n'appelle aucun modèle, donc rien ne pourrait obéir à
 * une consigne cachée. Le passage est quand même ici, et c'est délibéré : la
 * compétence suivante aura un modèle, et une protection qu'on ajoute « quand
 * on en aura besoin » est une protection qu'on oublie. Le secrétaire du
 * matin détient gmail.send ; un agent qui écrirait « envoie un mail à X » ne
 * doit jamais atteindre un endroit où ça se lit comme un ordre.
 */
function encadrerEntree(valeur, source) {
    if (valeur === null || valeur === undefined) return valeur;
    return contenuExterne.encadrer(String(valeur), {
        source: source || "agent extérieur (A2A/MCP)",
        max: 2000,
    });
}

/**
 * Exécute la compétence sur des arguments bruts venus du réseau.
 *
 * Les arguments sont utilisés pour ce qu'ils sont — une chaîne à comparer à
 * un registre — et le texte encadré accompagne la trace, il ne remplace pas
 * la valeur comparée : encadrer puis comparer ferait échouer toute recherche
 * de pays, puisque la valeur encadrée contient les marqueurs.
 */
function executer(competence, arguments_ = {}) {
    if (!competence || typeof competence.executer !== "function") {
        return { ok: false, motif: "non_executable", texte: "Compétence non exécutable.", donnees: null };
    }
    const brut = (arguments_ && typeof arguments_ === "object") ? arguments_ : {};
    const sortie = competence.executer(brut);
    return {
        ...sortie,
        // Ce que l'appelant nous a envoyé, marqué comme venant du dehors.
        // Sert au journal et à toute reprise humaine, jamais à décider.
        entreeEncadree: encadrerEntree(brut.pays, "paramètre d'un agent extérieur"),
    };
}

module.exports = {
    COMPETENCES,
    get,
    liste,
    porteeAccordee,
    consommationDuJour,
    autoriser,
    executer,
    trouverPays,
    paysConnus,
    paritePour,
    repondreCommerce,
};
