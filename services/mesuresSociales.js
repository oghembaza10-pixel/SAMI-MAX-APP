// ==========================================================================
// SAMII OS — CE QUE LES MESURES DISENT VRAIMENT
// ==========================================================================
//
// POURQUOI CE FICHIER EXISTE, ET L'ERREUR QU'IL EMPÊCHE DE REFAIRE
//
// `social_analytics` porte UNE LIGNE PAR RELEVÉ, et c'est voulu : le
// commentaire de services/socialStore.js le dit — « une ligne par RELEVÉ,
// jamais une mise à jour : les chiffres d'un post bougent pendant des jours,
// et écraser l'ancien relevé rendrait impossible de dire ce post a explosé
// le mardi ».
//
// Conséquence que personne n'avait tirée : la table se relit PLUSIEURS FOIS
// la même publication. Au 2026-11-28 la base portait 1766 lignes de mesure
// pour 101 publications — environ 17,5 relevés par publication.
//
// Faire la somme de la colonne `likes` sur ces 1766 lignes compte donc chaque
// like autant de fois qu'il a été relevé. C'est l'erreur que j'ai commise
// moi-même dans un rapport : j'ai annoncé 90 likes et 51 commentaires là où
// la réalité est 7 et 4. Un facteur treize, et le propriétaire l'a vu avant
// moi — « c'est où tu vois, il y a des commentaires, il y a des likes ? Moi,
// je ne vois nulle part. » Il avait raison, et il n'avait aucun écran pour le
// vérifier.
//
// Ce fichier est la réponse aux deux problèmes : il déduplique, et il expose
// de quoi vérifier (le nombre de lignes repliées est RENDU, pas caché).
//
// ── LE DERNIER RELEVÉ PAR MÉTRIQUE, ET PAS LA DERNIÈRE LIGNE ──────────────
//
// Prendre simplement la ligne la plus récente ne suffit pas : un collecteur
// qui tombe en panne écrit `null` (c'est sa règle — voir
// engines/social/collecteurs.js : « un collecteur qui ne peut pas mesurer
// rend null »). La dernière ligne effacerait alors un chiffre qu'on avait.
//
// On prend donc, pour CHAQUE métrique séparément, le dernier relevé qui a
// réellement mesuré quelque chose. Et pas le maximum : un like peut être
// retiré, un commentaire supprimé. Le maximum mentirait vers le haut — et
// c'est précisément le sens dans lequel on ne veut plus se tromper.
//
// ── LE CLOISONNEMENT ──────────────────────────────────────────────────────
//
// `social_analytics` n'a pas de colonne `communaute` : sans filtre elle est
// GLOBALE par défaut, la fuite revenue cinq fois dans ce projet. La
// communauté se lit sur `social_posts`, en remontant par la publication puis
// la variante — exactement le chemin que prend déjà
// socialStore.listerPublications. Le COALESCE range les lignes antérieures à
// la colonne dans la maison : tout ce qui existait avant a été créé chez nous.
// ==========================================================================
const db = require("./db");
const communautes = require("../config/communautes");

// Le dernier relevé non nul d'une métrique. Écrit une fois ici plutôt que
// recopié huit fois dans la requête.
function derniereValeur(colonne) {
    return `(array_agg(a.${colonne} ORDER BY a.releve_le DESC) `
         + `FILTER (WHERE a.${colonne} IS NOT NULL))[1] AS ${colonne}`;
}

const METRIQUES = ["vues", "likes", "commentaires", "partages", "clics", "impressions", "abonnes_gagnes"];

// Une ligne par couple (publication, plateforme), dédupliquée.
function requetePublications(filtreExtra = "") {
    return `
        SELECT p.id, p.plateforme, p.statut, p.externe_url, p.created_at,
               s.titre, s.id AS post_id, v.texte,
               count(a.id)::int AS releves,
               max(a.releve_le)  AS dernier_releve,
               ${METRIQUES.map(derniereValeur).join(",\n               ")}
          FROM social_publications p
          JOIN social_post_variants v ON v.id = p.variant_id
          JOIN social_posts s         ON s.id = v.post_id
          LEFT JOIN social_analytics a ON a.publication_id = p.id
         WHERE COALESCE(s.communaute, $2) = $1 ${filtreExtra}
         GROUP BY p.id, p.plateforme, p.statut, p.externe_url, p.created_at,
                  s.titre, s.id, v.texte
         ORDER BY (COALESCE((array_agg(a.likes ORDER BY a.releve_le DESC)
                             FILTER (WHERE a.likes IS NOT NULL))[1], 0)
                 + COALESCE((array_agg(a.commentaires ORDER BY a.releve_le DESC)
                             FILTER (WHERE a.commentaires IS NOT NULL))[1], 0)
                 + COALESCE((array_agg(a.partages ORDER BY a.releve_le DESC)
                             FILTER (WHERE a.partages IS NOT NULL))[1], 0)) DESC,
                  p.created_at DESC`;
}

// ── CE QUE L'ÉCRAN AFFICHE ───────────────────────────────────────────────
async function tableauDeBord(COM, { limite = 200 } = {}) {
    const slug = COM?.slug || communautes.DEFAUT;
    const params = [slug, communautes.DEFAUT];

    const publications = await db.query(requetePublications(), params);
    const retenues = publications.slice(0, Math.min(Number(limite) || 200, 500));

    const somme = (cle) => retenues.reduce((t, r) => t + (Number(r[cle]) || 0), 0);
    const releves = retenues.reduce((t, r) => t + (Number(r.releves) || 0), 0);

    const avecReaction = retenues.filter(
        (r) => (Number(r.likes) || 0) + (Number(r.commentaires) || 0) + (Number(r.partages) || 0) > 0);

    // Jamais mesurée du tout : publiée, mais aucun relevé. C'est une
    // information en soi — ça veut dire qu'aucun collecteur ne sait lire
    // cette plateforme, pas que la publication n'a rien fait.
    const jamaisMesurees = retenues.filter((r) => !Number(r.releves));

    // Par plateforme, pour voir d'un coup laquelle rapporte et laquelle est
    // muette.
    const parPlateforme = new Map();
    for (const r of retenues) {
        const cle = r.plateforme || "(inconnue)";
        const acc = parPlateforme.get(cle)
            || { plateforme: cle, publications: 0, releves: 0, vues: 0, likes: 0, commentaires: 0, partages: 0 };
        acc.publications += 1;
        acc.releves      += Number(r.releves) || 0;
        acc.vues         += Number(r.vues) || 0;
        acc.likes        += Number(r.likes) || 0;
        acc.commentaires += Number(r.commentaires) || 0;
        acc.partages     += Number(r.partages) || 0;
        parPlateforme.set(cle, acc);
    }

    return {
        communaute: slug,
        total: {
            publications : retenues.length,
            releves,
            // Rendu exprès : c'est le chiffre qui explique pourquoi une somme
            // naïve sur la table donne un résultat gonflé, et de combien.
            relevesParPublication: retenues.length ? +(releves / retenues.length).toFixed(1) : 0,
            vues         : somme("vues"),
            likes        : somme("likes"),
            commentaires : somme("commentaires"),
            partages     : somme("partages"),
            clics        : somme("clics"),
            impressions  : somme("impressions"),
            avecReaction : avecReaction.length,
            jamaisMesurees: jamaisMesurees.length,
        },
        parPlateforme: [...parPlateforme.values()].sort((a, b) => b.publications - a.publications),
        publications : retenues,
        // Les seules qui ont fait quelque chose. Quand il y en a sept sur
        // cent-une, les nommer vaut mieux que n'importe quelle moyenne.
        quiOntMarche : avecReaction.slice(0, 20),
    };
}

// ── L'ÉTAT DE LA BOUCLE D'APPRENTISSAGE ──────────────────────────────────
//
// La question du propriétaire était « est-ce qu'il apprend ? ». La réponse
// n'est pas une opinion : elle est dans `social_agent_runs`. Deux agents
// existent dans le code et ne sont appelés par AUCUNE tâche planifiée —
// `learning` et `strategist`. Zéro passage, c'est zéro apprentissage, et
// l'écran doit le DIRE au lieu de laisser croire le contraire.
async function etatDeLaBoucle() {
    try {
        const parAgent = await db.query(
            `SELECT agent, count(*)::int AS passages,
                    count(*) FILTER (WHERE statut <> 'ok')::int AS echecs,
                    max(created_at) AS dernier
               FROM social_agent_runs GROUP BY agent ORDER BY passages DESC`);

        const total = parAgent.reduce((t, a) => t + a.passages, 0);
        const muets = ["learning", "strategist"].map((nom) => ({
            nom,
            passages: parAgent.find((a) => a.agent === nom)?.passages || 0,
        }));

        return { total, parAgent, muets, boucleFermee: muets.every((m) => m.passages > 0) };
    } catch (err) {
        console.error("❌ mesuresSociales.etatDeLaBoucle :", err.message);
        return { total: 0, parAgent: [], muets: [], boucleFermee: false, erreur: err.message };
    }
}

module.exports = { tableauDeBord, etatDeLaBoucle, requetePublications, METRIQUES };
