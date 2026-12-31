// ==========================================================================
// SAMII — AGENTS EXTERNES (catalogue privé au compte et au workspace)
// ==========================================================================
const express = require("express");
const router = express.Router();
const store = require("../services/agentsExternesStore");
const discovery = require("../services/agentDiscovery");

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

// Découverte A2A depuis une URL fournie par l'utilisateur.
// Fetch HTTPS uniquement, DNS public épinglé, sans redirection,
// avec délai et taille maximum. La découverte ne donne aucun droit d'action.
router.post("/discover", async (req, res) => {
    const ctx = contexte(req, res);
    if (!ctx) return;
    try {
        const carte = await discovery.decouvrirCarte(req.body?.url);
        const agent = await store.enregistrerCarte({ ...ctx, carte });
        return res.status(201).json({ success: true, agent });
    } catch (err) {
        const message = String(err.message || "");
        const client = /URL|HTTPS|Hôte|adresse IP|carte|Carte|endpoint|JSON|Chemin|accès|HTTP|Délai/i.test(message);
        console.warn("⚠️ Découverte A2A refusée :", message);
        return res.status(client ? 400 : 502).json({
            success: false,
            error: client ? message : "La découverte de cet agent a échoué.",
        });
    }
});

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
