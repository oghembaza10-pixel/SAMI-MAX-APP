// ==========================================================================
// SAMII OS — API DU DESKTOP BRIDGE
// ==========================================================================

const express = require("express");
const rateLimit = require("express-rate-limit");
const db = require("../services/db");
const workspaceService = require("../services/workspaceService");
const { sessionValide, autoriserSession } = require("../services/socketAccess");
const desktop = require("../services/desktopEnrollment");
const desktopTasks = require("../services/desktopTasks");

const router = express.Router();
const COMMUNAUTE = String(process.env.COMMUNAUTE_PAR_DEFAUT || "samii").toLowerCase();

const limiterEnrolement = rateLimit({
    windowMs: 60 * 60 * 1000,
    max: 5,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: "Trop de codes demandés. Réessaie dans une heure." },
});

const limiterEchange = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 10,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: "Trop de tentatives. Réessaie dans quelques minutes." },
});

const limiterMissions = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 10,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: "Trop de missions créées. Réessaie dans quelques minutes." },
});

const limiterPolling = rateLimit({
    windowMs: 60 * 1000,
    max: 60,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: "Trop de demandes de missions." },
});

function requireSession(req, res, next) {
    if (!sessionValide(req.session)) return res.status(401).json({ error: "Non connecté." });
    autoriserSession(req.session, { db, communaute: COMMUNAUTE })
        .then((autorise) => {
            if (!autorise) return res.status(403).json({ error: "Compte inactif ou communauté non autorisée." });
            next();
        })
        .catch(() => res.status(503).json({ error: "Vérification du compte impossible." }));
}

function requireDevice(req, res, next) {
    const authorization = String(req.get("authorization") || "");
    const match = authorization.match(/^Bearer ([A-Za-z0-9_-]{40,100})$/);
    if (!match) return res.status(401).json({ error: "Jeton appareil manquant." });
    desktop.verifierJeton({ db, token: match[1], communaute: COMMUNAUTE, workspaceService })
        .then((device) => {
            if (!device) return res.status(401).json({ error: "Jeton invalide, expiré ou révoqué." });
            req.desktopDevice = device;
            next();
        })
        .catch((err) => {
            console.error("❌ Desktop Bridge : vérification du jeton impossible :", err.message);
            res.status(503).json({ error: "Vérification temporairement indisponible." });
        });
}

// Le navigateur connecté crée un code court. Le secret n'est affiché qu'une fois.
router.post("/enrollments", requireSession, limiterEnrolement, async (req, res) => {
    try {
        const resultat = await desktop.creerEnrolement({
            db,
            session: req.session,
            communaute: COMMUNAUTE,
            workspaceService,
            nomAppareil: req.body?.deviceName,
        });
        if (!resultat.ok) return res.status(resultat.status).json({ error: resultat.error });
        res.set("Cache-Control", "no-store").status(201).json({
            success: true,
            code: resultat.code,
            expiresAt: resultat.expiresAt,
            expiresInSeconds: 300,
            deviceName: String(req.body.deviceName).trim().slice(0, 80),
        });
    } catch (err) {
        console.error("❌ Desktop Bridge : création du code impossible :", err.message);
        res.status(500).json({ error: "Création du code impossible." });
    }
});

// Le client Desktop échange le code contre un jeton secret. Aucun cookie web requis.
router.post("/exchange", limiterEchange, async (req, res) => {
    try {
        const resultat = await desktop.echangerCode({
            db,
            code: req.body?.code,
            communaute: COMMUNAUTE,
        });
        if (!resultat.ok) return res.status(resultat.status).json({ error: resultat.error });
        res.set("Cache-Control", "no-store").status(201).json({
            success: true,
            token: resultat.token,
            expiresInDays: resultat.expiresInDays,
            device: resultat.device,
        });
    } catch (err) {
        console.error("❌ Desktop Bridge : échange du code impossible :", err.message);
        res.status(500).json({ error: "Enrôlement impossible." });
    }
});

// Une mission ne peut viser qu'un appareil actif appartenant à cette session.
router.post("/tasks", requireSession, limiterMissions, async (req, res) => {
    try {
        const resultat = await desktopTasks.creerMission({
            db,
            deviceId: req.body?.deviceId,
            userId: req.session.userId,
            workspaceId: req.session.workspaceId || null,
            communaute: COMMUNAUTE,
            prompt: req.body?.prompt,
        });
        if (!resultat.ok) return res.status(resultat.status).json({ error: resultat.error });
        res.set("Cache-Control", "no-store").status(201).json({ success: true, task: resultat.task });
    } catch (err) {
        console.error("❌ Desktop Bridge : création de mission impossible :", err.message);
        res.status(500).json({ error: "Création de mission impossible." });
    }
});

// Missions Voxis : outils MCP en liste blanche, sans shell ni action libre.
router.post("/tasks/voxis", requireSession, limiterMissions, async (req, res) => {
    try {
        const resultat = await desktopTasks.creerMissionVoxis({
            db,
            deviceId: req.body?.deviceId,
            userId: req.session.userId,
            workspaceId: req.session.workspaceId || null,
            communaute: COMMUNAUTE,
            tool: req.body?.tool,
            args: req.body?.args || {},
        });
        if (!resultat.ok) return res.status(resultat.status).json({ error: resultat.error });
        res.set("Cache-Control", "no-store").status(201).json({ success: true, task: resultat.task });
    } catch (err) {
        console.error("❌ Desktop Bridge : création de mission Voxis impossible :", err.message);
        res.status(500).json({ error: "Création de mission Voxis impossible." });
    }
});

router.get("/tasks/:id", requireSession, async (req, res) => {
    try {
        const task = await desktopTasks.lireMission({
            db,
            taskId: req.params.id,
            userId: req.session.userId,
            workspaceId: req.session.workspaceId || null,
            communaute: COMMUNAUTE,
        });
        if (!task) return res.status(404).json({ error: "Mission introuvable." });
        res.set("Cache-Control", "no-store").json({ success: true, task });
    } catch (err) {
        console.error("❌ Desktop Bridge : lecture de mission impossible :", err.message);
        res.status(500).json({ error: "Lecture de mission impossible." });
    }
});

// Gestion des appareils : toujours limitée au compte et à la communauté de la session.
router.get("/devices", requireSession, async (req, res) => {
    try {
        const appareils = await desktop.listerAppareils({
            db, userId: req.session.userId, communaute: COMMUNAUTE,
        });
        res.json({ success: true, devices: appareils });
    } catch (err) {
        console.error("❌ Desktop Bridge : liste des appareils impossible :", err.message);
        res.status(500).json({ error: "Liste des appareils indisponible." });
    }
});

router.delete("/devices/:id", requireSession, async (req, res) => {
    try {
        const revoque = await desktop.revoquerAppareil({
            db, id: req.params.id, userId: req.session.userId, communaute: COMMUNAUTE,
        });
        if (!revoque) return res.status(404).json({ error: "Appareil introuvable ou déjà révoqué." });
        res.json({ success: true, revoked: true });
    } catch (err) {
        console.error("❌ Desktop Bridge : révocation impossible :", err.message);
        res.status(500).json({ error: "Révocation impossible." });
    }
});

// Le PC ne reçoit que les missions de son identité vérifiée. Aucun accès shell.
router.get("/device/tasks/next", requireDevice, limiterPolling, async (req, res) => {
    try {
        const task = await desktopTasks.prendreMission({ db, device: req.desktopDevice });
        res.set("Cache-Control", "no-store").json({ success: true, task: task || null });
    } catch (err) {
        console.error("❌ Desktop Bridge : récupération de mission impossible :", err.message);
        res.status(503).json({ error: "File de missions temporairement indisponible." });
    }
});

router.post("/device/tasks/:id/result", requireDevice, async (req, res) => {
    try {
        const resultat = await desktopTasks.terminerMission({
            db,
            device: req.desktopDevice,
            taskId: req.params.id,
            ok: req.body?.ok,
            text: req.body?.text,
            errorCode: req.body?.errorCode,
        });
        if (!resultat.ok) return res.status(resultat.status).json({ error: resultat.error });
        res.set("Cache-Control", "no-store").json({ success: true, task: resultat.task });
    } catch (err) {
        console.error("❌ Desktop Bridge : retour de mission impossible :", err.message);
        res.status(503).json({ error: "Enregistrement du résultat impossible." });
    }
});

// Point de contrôle utilisé par le runtime local pour confirmer son identité.
router.get("/device/me", requireDevice, (req, res) => {
    const d = req.desktopDevice;
    res.json({
        success: true,
        device: {
            id: d.id,
            userId: d.user_id,
            workspaceId: d.workspace_id,
            name: d.device_name,
            capabilities: d.capabilities || [],
            community: d.community_slug,
        },
    });
});

module.exports = router;
