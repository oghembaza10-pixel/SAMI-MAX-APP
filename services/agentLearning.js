// SAMII — apprentissage contrôlé : aucun prompt ou résultat brut n'est persisté.
const db = require("./db");
const SOURCES = new Set(["interne", "externe"]);

function texteCourt(value, nom, max = 160) {
    if (typeof value !== "string") throw new Error(nom + " doit être du texte.");
    const s = value.trim();
    if (!s || s.length > max) throw new Error(nom + " est obligatoire (maximum " + max + " caractères).");
    return s;
}
function listeTextes(value, nom, maxItems, maxLength) {
    if (!Array.isArray(value) || value.length < 1 || value.length > maxItems) throw new Error(nom + " invalide.");
    return value.map((v, i) => texteCourt(v, nom + "[" + i + "]", maxLength));
}
function normaliserCriteres(criteres) {
    if (!Array.isArray(criteres) || criteres.length < 1 || criteres.length > 30) throw new Error("Il faut entre 1 et 30 critères structurels.");
    const vus = new Set();
    return criteres.map(c => {
        const champ = texteCourt(c?.champ, "Nom du champ", 80);
        if (!/^[a-zA-Z][a-zA-Z0-9_.-]*$/.test(champ) || vus.has(champ)) throw new Error("Nom de critère invalide ou dupliqué.");
        vus.add(champ);
        return { champ, obligatoire: c.obligatoire !== false };
    });
}
// Contrôle structurel uniquement : le résultat reste en mémoire et n'est jamais stocké.
function controlerChamps(resultat, criteres) {
    const source = resultat && typeof resultat === "object" && !Array.isArray(resultat) ? resultat : {};
    const controles = criteres.map(({ champ, obligatoire }) => ({
        champ, obligatoire,
        present: Object.prototype.hasOwnProperty.call(source, champ) &&
            source[champ] !== undefined && source[champ] !== null && source[champ] !== "",
    }));
    const obligatoires = controles.filter(c => c.obligatoire);
    const passes = obligatoires.filter(c => c.present).length;
    const score = obligatoires.length ? Math.round(passes * 100 / obligatoires.length) : 100;
    return { controles, score, conforme: obligatoires.every(c => c.present),
        resume: passes + "/" + obligatoires.length + " critères obligatoires présents" };
}
async function evaluerResultat({ userId, workspaceId, missionId, source = "interne", agentSourceId = null, criteres, resultat } = {}) {
    if (!userId || !workspaceId) throw new Error("Compte et espace SAMII requis.");
    const mission = texteCourt(missionId, "Mission", 120);
    if (!SOURCES.has(source)) throw new Error("Source d'évaluation non autorisée.");
    if (agentSourceId !== null) agentSourceId = texteCourt(String(agentSourceId), "Agent source", 120);
    const schema = normaliserCriteres(criteres);
    const controle = controlerChamps(resultat, schema);
    const verdict = controle.conforme ? "conforme" : "a_revoir";
    const rows = await db.query(
        `INSERT INTO samii_apprentissages_evaluations
            (user_id, workspace_id, mission_id, source, agent_source_id, criteres,
             controles, score, verdict, validation_humaine, resume)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8, $9, 'en_attente', $10)
         RETURNING id, mission_id, source, agent_source_id, controles, score,
                   verdict, validation_humaine, resume, created_at`,
        [userId, workspaceId, mission, source, agentSourceId, JSON.stringify(schema),
            JSON.stringify(controle.controles), controle.score, verdict, controle.resume]);
    return rows[0] || null;
}
async function approuverEvaluation({ userId, workspaceId, evaluationId, approuver } = {}) {
    if (!userId || !workspaceId || !evaluationId) throw new Error("Compte, espace et évaluation requis.");
    if (approuver !== true) throw new Error("Une approbation explicite est requise.");
    const rows = await db.query(
        `UPDATE samii_apprentissages_evaluations
            SET validation_humaine = 'approuve', reviewer_user_id = $4, reviewed_at = NOW()
          WHERE id = $1 AND user_id = $2 AND workspace_id = $3
            AND verdict = 'conforme' AND validation_humaine = 'en_attente'
          RETURNING id, mission_id, validation_humaine, reviewed_at`,
        [evaluationId, userId, workspaceId, userId]);
    if (!rows[0]) throw new Error("Évaluation introuvable, non conforme ou déjà traitée.");
    return rows[0];
}
async function refuserEvaluation({ userId, workspaceId, evaluationId } = {}) {
    if (!userId || !workspaceId || !evaluationId) throw new Error("Compte, espace et évaluation requis.");
    const rows = await db.query(
        `UPDATE samii_apprentissages_evaluations
            SET validation_humaine = 'refuse', reviewer_user_id = $4, reviewed_at = NOW()
          WHERE id = $1 AND user_id = $2 AND workspace_id = $3
            AND validation_humaine = 'en_attente'
          RETURNING id, validation_humaine, reviewed_at`,
        [evaluationId, userId, workspaceId, userId]);
    if (!rows[0]) throw new Error("Évaluation introuvable ou déjà traitée.");
    return rows[0];
}
function normaliserMethode(methode) {
    if (!methode || typeof methode !== "object" || Array.isArray(methode)) throw new Error("Méthode structurée requise.");
    return {
        titre: texteCourt(methode.titre, "Titre", 160),
        domaine: texteCourt(methode.domaine, "Domaine", 100),
        declencheur: texteCourt(methode.declencheur, "Déclencheur", 500),
        procedure: listeTextes(methode.procedure, "Procédure", 20, 1000),
        limites: listeTextes(methode.limites, "Limites", 20, 500),
        tags: Array.isArray(methode.tags) ? methode.tags.slice(0, 20).map((t, i) => texteCourt(t, "Tag " + i, 50)) : [],
    };
}
async function enregistrerMethode({ userId, workspaceId, evaluationId, methode, confirmationSansDonneesPrivees } = {}) {
    if (!userId || !workspaceId || !evaluationId) throw new Error("Compte, espace et évaluation requis.");
    if (confirmationSansDonneesPrivees !== true) throw new Error("Confirme que la méthode ne contient aucun prompt privé, secret ou donnée personnelle.");
    const m = normaliserMethode(methode);
    const rows = await db.query(
        `INSERT INTO samii_methodes_validees
            (user_id, workspace_id, evaluation_id, titre, domaine, declencheur,
             procedure, limites, tags, version, statut, approuvee_par)
         SELECT e.user_id, e.workspace_id, e.id, $4, $5, $6,
                $7::jsonb, $8::jsonb, $9::jsonb, 1, 'active', e.reviewer_user_id
           FROM samii_apprentissages_evaluations e
          WHERE e.id = $1 AND e.user_id = $2 AND e.workspace_id = $3
            AND e.verdict = 'conforme' AND e.validation_humaine = 'approuve'
         RETURNING id, evaluation_id, titre, domaine, declencheur,
                   procedure, limites, tags, version, statut, created_at`,
        [evaluationId, userId, workspaceId, m.titre, m.domaine, m.declencheur,
            JSON.stringify(m.procedure), JSON.stringify(m.limites), JSON.stringify(m.tags)]);
    if (!rows[0]) throw new Error("Une évaluation conforme et approuvée dans cet espace est obligatoire.");
    return rows[0];
}
async function listerMethodes({ userId, workspaceId, statut = "active", limite = 50 } = {}) {
    if (!userId || !workspaceId) throw new Error("Compte et espace SAMII requis.");
    if (!new Set(["active", "retiree"]).has(statut)) throw new Error("Statut de méthode non autorisé.");
    return db.query(
        `SELECT id, evaluation_id, titre, domaine, declencheur, procedure, limites,
                tags, version, statut, created_at, updated_at
           FROM samii_methodes_validees
          WHERE user_id = $1 AND workspace_id = $2 AND statut = $3
          ORDER BY updated_at DESC LIMIT $4`,
        [userId, workspaceId, statut, Math.max(1, Math.min(100, Number(limite) || 50))]);
}
async function retirerMethode({ userId, workspaceId, methodeId } = {}) {
    if (!userId || !workspaceId || !methodeId) throw new Error("Compte, espace et méthode requis.");
    const rows = await db.query(
        `UPDATE samii_methodes_validees SET statut = 'retiree', updated_at = NOW()
          WHERE id = $1 AND user_id = $2 AND workspace_id = $3 AND statut = 'active'
          RETURNING id, statut, updated_at`,
        [methodeId, userId, workspaceId,]);
    return rows[0] || null;
}
module.exports = { normaliserCriteres, controlerChamps, evaluerResultat,
    approuverEvaluation, refuserEvaluation, normaliserMethode, enregistrerMethode,
    listerMethodes, retirerMethode };
