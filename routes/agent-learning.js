// SAMII — API de revue et de méthodes d'apprentissage.
const express = require("express");
const router = express.Router();
const learning = require("../services/agentLearning");

function contexte(req, res) {
    const userId = req.session?.userId;
    const workspaceId = req.session?.workspaceId;
    if (!req.session?.loggedIn || !userId) {
        res.status(401).json({ success: false, error: "Connexion requise." });
        return null;
    }
    if (!workspaceId) {
        res.status(409).json({ success: false, error: "Aucun espace actif. Ouvre d'abord ton QG." });
        return null;
    }
    return { userId, workspaceId };
}
function erreur(res, err, fallback) {
    const message = String(err.message || "");
    const client = /requis|obligatoire|doit|maximum|invalide|non autorisée|non autorisé|entre 1|Confirme|critère|critères|approbation explicite|non conforme|déjà traitée/i.test(message);
    console.warn("⚠️ Apprentissage SAMII :", message);
    return res.status(client ? 400 : 500).json({
        success: false, error: client ? message : fallback,
    });
}

// Le résultat est inspecté en mémoire, mais seul le contrôle structurel est gardé.
router.post("/evaluations", async (req, res) => {
    const ctx = contexte(req, res);
    if (!ctx) return;
    try {
        const evaluation = await learning.evaluerResultat({ ...req.body, ...ctx });
        return res.status(201).json({ success: true, evaluation });
    } catch (err) {
        return erreur(res, err, "Impossible d'évaluer ce résultat.");
    }
});
router.post("/evaluations/:id/approuver", async (req, res) => {
    const ctx = contexte(req, res);
    if (!ctx) return;
    try {
        const evaluation = await learning.approuverEvaluation({
            ...ctx, evaluationId: req.params.id, approuver: req.body?.confirmation === true,
        });
        return res.json({ success: true, evaluation });
    } catch (err) {
        return erreur(res, err, "Impossible d'approuver cette évaluation.");
    }
});
router.post("/evaluations/:id/refuser", async (req, res) => {
    const ctx = contexte(req, res);
    if (!ctx) return;
    try {
        const evaluation = await learning.refuserEvaluation({ ...ctx, evaluationId: req.params.id });
        return res.json({ success: true, evaluation });
    } catch (err) {
        return erreur(res, err, "Impossible de refuser cette évaluation.");
    }
});
router.get("/methodes", async (req, res) => {
    const ctx = contexte(req, res);
    if (!ctx) return;
    try {
        const methodes = await learning.listerMethodes({ ...ctx, statut: req.query?.statut || "active", limite: req.query?.limite });
        return res.json({ success: true, methodes });
    } catch (err) {
        return erreur(res, err, "Impossible de lire les méthodes validées.");
    }
});
router.post("/methodes", async (req, res) => {
    const ctx = contexte(req, res);
    if (!ctx) return;
    try {
        const methode = await learning.enregistrerMethode({ ...req.body, ...ctx });
        return res.status(201).json({ success: true, methode });
    } catch (err) {
        return erreur(res, err, "Impossible d'enregistrer cette méthode.");
    }
});
router.patch("/methodes/:id/retirer", async (req, res) => {
    const ctx = contexte(req, res);
    if (!ctx) return;
    try {
        const methode = await learning.retirerMethode({ ...ctx, methodeId: req.params.id });
        if (!methode) return res.status(404).json({ success: false, error: "Méthode introuvable dans cet espace." });
        return res.json({ success: true, methode });
    } catch (err) {
        return erreur(res, err, "Impossible de retirer cette méthode.");
    }
});
module.exports = router;
