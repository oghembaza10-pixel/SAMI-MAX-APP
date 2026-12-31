// ==========================================================================
// SAMII — AGENTS EXTERNES (catalogue privé au compte et au workspace)
// ==========================================================================
const express = require("express");
const router = express.Router();
const store = require("../services/agentsExternesStore");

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

// La carte est fournie par l'utilisateur ou son outil de découverte.
// Aucun appel réseau sortant n'est fait à cette étape.
router.post("/", async (req, res) => {
    const ctx = contexte(req, res);
    if (!ctx) return;
    try {
        const carte = req.body?.carte;
        const agent = await store.enregistrerCarte({ ...ctx, carte });
        return res.status(201).json({ success: true, agent });
    } catch (err) {
        const message = String(err.message || "");
        const client = /URL|Carte|endpoint|HTTPS|Compte SAMII/.test(message);
        console.warn("⚠️ Enregistrement agent externe :", message);
        return res.status(client ? 400 : 500).json({
            success: false,
            error: client ? message : "Impossible d'enregistrer cet agent.",
        });
    }
});

router.get("/", async (req, res) => {
    const ctx = contexte(req, res);
    if (!ctx) return;
    try {
        const agents = await store.lister(ctx);
        return res.json({ success: true, agents });
    } catch (err) {
        console.error("❌ Liste agents externes :", err.message);
        return res.status(500).json({ success: false, error: "Impossible de lire le registre." });
    }
});

router.patch("/:id/statut", async (req, res) => {
    const ctx = contexte(req, res);
    if (!ctx) return;
    try {
        const agent = await store.changerStatut({
            ...ctx, id: req.params.id, statut: req.body?.statut,
        });
        if (!agent) return res.status(404).json({ success: false, error: "Agent introuvable dans cet espace." });
        return res.json({ success: true, agent });
    } catch (err) {
        const client = /Statut d'agent/.test(String(err.message || ""));
        return res.status(client ? 400 : 500).json({
            success: false,
            error: client ? err.message : "Impossible de modifier cet agent.",
        });
    }
});

module.exports = router;
