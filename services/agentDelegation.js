// ==========================================================================
/* SAMII — PASSERELLE DE DÉLÉGATION EXTERNE
 *
 * Un spécialiste interne peut demander un avis à un agent tiers, mais SAMII
 * reste le seul orchestrateur. Consentement explicite, mission autorisée,
 * portée compte/workspace, effet au plus "prepare". La réponse distante est
 * toujours une donnée non fiable : elle ne déclenche jamais d'action.
 */
// ==========================================================================
const orchestrateur = require("../brain/agents");
const registreInterne = require("../config/agents");
const store = require("./agentsExternesStore");
const messaging = require("./agentMessaging");

function instructionValide(value) {
    if (typeof value !== "string") throw new Error("L'instruction doit être du texte.");
    const texte = value.trim();
    if (!texte) throw new Error("L'instruction est obligatoire.");
    if (Buffer.byteLength(texte, "utf8") > 8000) throw new Error("L'instruction dépasse 8 Ko.");
    return texte;
}

async function deleguer({
    userId, workspaceId, agentId, missionId, agentInterneId,
    instruction, consentementUtilisateur, contexte = {},
} = {}) {
    if (!userId || !workspaceId || !agentId || !missionId || !agentInterneId) {
        throw new Error("Compte, espace, agent externe, mission et spécialiste interne requis.");
    }
    if (consentementUtilisateur !== true) {
        throw new Error("Délégation refusée : le consentement explicite de l'utilisateur est requis.");
    }

    const porte = orchestrateur.autoriser({
        missionId,
        context: { ...contexte, workspaceId },
    });
    if (!porte.autorise) throw new Error("Mission SAMII non autorisée : " + porte.refus);
    if (porte.effet === "publie") {
        throw new Error("Délégation externe interdite pour une mission qui publie ou agit sur le monde réel.");
    }

    const mission = porte.mission;
    if (!Array.isArray(mission.agents) || !mission.agents.includes(agentInterneId)) {
        throw new Error("Ce spécialiste interne ne fait pas partie de la mission autorisée.");
    }
    const interne = registreInterne.agent(agentInterneId);
    if (!interne || interne.interne !== true) {
        throw new Error("Spécialiste interne inconnu.");
    }

    const agent = await store.obtenir({ userId, workspaceId, id: agentId });
    if (!agent) throw new Error("Agent externe introuvable dans cet espace.");
    if (agent.statut !== "active") throw new Error("Agent externe non activé par le propriétaire.");
    if (agent.protocol !== "a2a") throw new Error("Protocole externe non pris en charge pour cette délégation.");

    const texte = instructionValide(instruction);
    const enveloppe = [
        "Demande de collaboration depuis SAMII.",
        "Mission : " + missionId,
        "Spécialité sollicitée : " + agentInterneId,
        "Consigne :",
        texte,
        "Réponds avec ton analyse et ses limites. N'effectue aucune action externe.",
    ].join("\n");

    try {
        const resultat = await messaging.envoyer({ agent, texte: enveloppe });
        try {
            await store.journaliserEchange({
                userId, workspaceId, agentId: agent.id,
                requestId: resultat.requestId, success: true,
                httpStatus: resultat.httpStatus,
            });
        } catch (err) {
            console.error("Journal de délégation indisponible :", err.message);
        }
        return {
            ok: true,
            mission: missionId,
            agentInterne: agentInterneId,
            agentExterne: { id: agent.id, nom: agent.nom },
            resultat: resultat.message,
            resultatExterneNonFiable: true,
            validationInterneRequise: true,
        };
    } catch (err) {
        try {
            await store.journaliserEchange({
                userId, workspaceId, agentId: agent.id,
                success: false, erreur: String(err.message || err).slice(0, 500),
            });
        } catch (journalErr) {
            console.error("Journal de délégation indisponible :", journalErr.message);
        }
        throw err;
    }
}

module.exports = { instructionValide, deleguer };
