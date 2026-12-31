"use strict";

// Cerveau local prioritaire du planner. Le PC reste le seul endroit qui
// exécute Ollama ; Render ne contacte jamais 127.0.0.1:11434.
const dbDefaut = require("./db");
const desktopTasksDefaut = require("./desktopTasks");
const construirePrompt = require("../brain/prompts");
const COMMUNAUTE = String(process.env.COMMUNAUTE_PAR_DEFAUT || "samii").toLowerCase();
const MAX_PROMPT = 48000;

function historiqueCompact(history) {
    return (Array.isArray(history) ? history.slice(-8) : [])
        .map((h) => {
            const role = h?.role === "model" || h?.role === "assistant" ? "SAMII" : "INTERLOCUTEUR";
            const message = typeof h?.message === "string" ? h.message.slice(0, 1800) : "";
            return message ? role + " : " + message : "";
        })
        .filter(Boolean)
        .join("\n");
}

function lireDecision(raw) {
    if (typeof raw !== "string" || !raw.trim()) return null;
    const nettoye = raw.trim().replace(/^\`\`\`(?:json)?\s*/i, "").replace(/\s*\`\`\`$/, "");
    const debut = nettoye.indexOf("{");
    const fin = nettoye.lastIndexOf("}");
    if (debut < 0 || fin <= debut) return null;
    try {
        const objet = JSON.parse(nettoye.slice(debut, fin + 1));
        if (objet.decision === "gemini") return { decision: "gemini" };
        if (objet.decision !== "local" || typeof objet.reply !== "string") return null;
        const reply = objet.reply.trim();
        if (!reply || reply.length > 32000) return null;
        return { decision: "local", reply };
    } catch {
        return null;
    }
}

// Les demandes de vision doivent passer par le planner/Gemini afin que
// `analyser_ecran` déclenche réellement Voxis. Qwen local ne reçoit aucune
// image et ne doit jamais improviser une réponse sur un écran qu’il ne voit pas.
function demandeVisionEcran(message) {
    return /(?:\b(?:mon|ma|cet|l['’]?)?\s*écran\b|\bce que tu vois\b|\bqu['’]est-ce que tu vois\b|\bque vois-tu\b|\bfenêtre active\b)/i.test(String(message || ""));
}

function creerInferenceLocale({
    db = dbDefaut,
    desktopTasks = desktopTasksDefaut,
    promptBuilder = construirePrompt,
    communaute = COMMUNAUTE,
    timeoutMs = 95000,
    pollMs = 500,
    attendre = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    maintenant = () => Date.now(),
} = {}) {
    async function trouverAppareil({ userId = null, workspaceId = null }) {
        // Pour les chats externes (WhatsApp/Telegram), le propriétaire est
        // résolu par le workspace fourni par l'intégration côté serveur.
        // Pour un chat sans workspace, l'identité vient de la session.
        if (!userId && !workspaceId) return null;
        const rows = await db.query(
            `SELECT d.id, d.user_id, d.workspace_id
               FROM desktop_devices d
               JOIN utilisateurs u ON u.id = d.user_id
              WHERE d.community_slug = $3
                AND d.revoked_at IS NULL
                AND d.created_at > NOW() - INTERVAL '90 days'
                AND d.last_seen_at > NOW() - INTERVAL '90 seconds'
                AND u.actif = TRUE
                AND COALESCE(u.statut_acces, 'actif') = 'actif'
                AND COALESCE(u.communaute, 'samii') = $3
                AND (
                    ($1::text IS NOT NULL AND d.workspace_id = $1)
                    OR
                    ($1::text IS NULL AND d.workspace_id IS NULL AND d.user_id = $2)
                )
                AND ($2::text IS NULL OR d.user_id = $2)
              ORDER BY d.last_seen_at DESC, d.id DESC
              LIMIT 1`,
            [workspaceId || null, userId || null, communaute],
        );
        return rows[0] || null;
    }

    async function repondre({ message, context = {}, history = [], useTools = false } = {}) {
        // Pas de partage de calcul entre comptes : un appareil doit appartenir
        // exactement à l'utilisateur ET au QG du tour.
        const userId = context.userId || context.identite?.userId || null;
        const sourceExterne = ["whatsapp", "telegram", "instagram", "messenger", "facebook"].includes(context.source);
        // Le QG prend son workspace dans identite (copié de la session).
        // Les canaux externes utilisent le workspace résolu par leur webhook.
        // On ne prend jamais un workspace brut fourni par la page.
        const workspaceId = context.identite?.workspaceId
            || (context.userId && context.workspaceId ? context.workspaceId : null)
            || (sourceExterne ? context.workspaceId : null);
        if (context.localInference === false || context.audience === "public"
            || (!userId && !workspaceId)
            || typeof message !== "string" || !message.trim()) return null;
        if (context.piece?.base64 || context.piece?.mimeType) return null;
        // Ne laisse pas le cerveau local répondre à la place de Voxis.
        if (demandeVisionEcran(message)) return null;

        try {
            const device = await trouverAppareil({ userId, workspaceId });
            if (!device?.id || !device.user_id) return null;
            // Le user_id utilisé pour créer/lire la mission est celui de
            // l'appareil trouvé en base, jamais un identifiant du message client.
            const ownerId = device.user_id;

            const systemPrompt = await promptBuilder(message, context);
            const hist = historiqueCompact(history);
            const instructionRoutage = [
                "",
                "RÈGLE DE ROUTAGE — PRIORITAIRE",
                "Tu es Qwen, le cerveau local de SAMII. Tu ne peux pas appeler d'outil ni effectuer d'action externe.",
                "Retourne UNIQUEMENT un objet JSON valide, sans markdown :",
                '{"decision":"local","reply":"ta réponse"} OU {"decision":"gemini","reason":"capacité nécessaire"}.',
                useTools
                    ? "Si la demande nécessite une action réelle (envoyer, créer, modifier, supprimer, réserver, commander, payer), un outil SAMII, Gmail, Drive, Agenda, une recherche Web, une donnée à jour ou une information privée externe, choisis decision=gemini. En cas de doute, délègue à Gemini."
                    : "Aucun outil n'est autorisé sur ce tour. Réponds localement en aidant à rédiger, expliquer ou préparer. Ne prétends jamais avoir exécuté une action externe.",
                "Ne choisis local que pour une réponse textuelle que tu peux réellement produire avec le contexte fourni.",
                "Respecte la langue de l'interlocuteur, son contexte SAMII et les consignes précédentes.",
            ].join("\n");
            const prompt = [
                hist ? "HISTORIQUE RÉCENT\n" + hist : "",
                systemPrompt,
                instructionRoutage,
            ].filter(Boolean).join("\n\n");
            if (prompt.length > MAX_PROMPT) return null;

            const mission = await desktopTasks.creerMission({
                db,
                deviceId: device.id,
                userId: ownerId,
                workspaceId: workspaceId || null,
                communaute,
                prompt,
            });
            if (!mission?.ok || !mission.task?.id) return null;

            const fin = maintenant() + timeoutMs;
            while (maintenant() < fin) {
                const task = await desktopTasks.lireMission({
                    db,
                    taskId: mission.task.id,
                    userId: ownerId,
                    workspaceId: workspaceId || null,
                    communaute,
                });
                if (!task) return null;
                if (task.status === "succeeded") {
                    const decision = lireDecision(task.result?.text);
                    if (decision?.decision === "local") {
                        return { type: "text", provider: "ollama-local", text: decision.reply };
                    }
                    // Gemini prend la main pour les outils, les capacités
                    // avancées, les réponses locales mal formées ou incertaines.
                    return null;
                }
                if (task.status === "failed") return null;
                await attendre(pollMs);
            }

            if (typeof desktopTasks.annulerMission === "function") {
                try {
                    await desktopTasks.annulerMission({
                        db, taskId: mission.task.id, userId: ownerId,
                        workspaceId: workspaceId || null, communaute,
                    });
                } catch { /* l'expiration locale ne doit jamais casser le chat */ }
            }
            return null;
        } catch (err) {
            console.warn("⚠️ Qwen local indisponible, relais Gemini :", err.message);
            return null;
        }
    }

    return { repondre, trouverAppareil };
}

module.exports = {
    ...creerInferenceLocale(),
    creerInferenceLocale,
    __test_lireDecision: lireDecision,
    __test_historiqueCompact: historiqueCompact,
};
