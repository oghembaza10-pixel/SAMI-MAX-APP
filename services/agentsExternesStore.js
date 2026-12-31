// ==========================================================================
// SAMII OS — PERSISTANCE DES AGENTS EXTERNES
// Identité distante enregistrée dans la base PostgreSQL centrale.
// Découvrir une carte ne donne aucun droit d'exécution.
// ==========================================================================
const db = require("./db");

const STATUTS = new Set(["pending", "active", "paused", "blocked"]);

function endpointSecurise(valeur) {
    let url;
    try { url = new URL(String(valeur || "").trim()); }
    catch { throw new Error("URL d'agent invalide."); }

    const hote = url.hostname.toLowerCase();
    const estIp = /^\d{1,3}(\.\d{1,3}){3}$/.test(hote) || hote.includes(":");
    if (url.protocol !== "https:" || !hote || estIp ||
        hote === "localhost" || hote.endsWith(".localhost") ||
        url.username || url.password || url.hash || url.search) {
        throw new Error("L'endpoint doit être une URL HTTPS publique, sans identifiants ni fragment.");
    }
    return url.toString().replace(/\/+$/, "");
}

function carteValide(carte) {
    if (!carte || typeof carte !== "object" || Array.isArray(carte)) {
        throw new Error("Carte A2A absente ou invalide.");
    }
    const face = Array.isArray(carte.supportedInterfaces) ? carte.supportedInterfaces[0] : null;
    if (!String(carte.name || "").trim() || !String(carte.description || "").trim() ||
        !String(carte.version || "").trim() || !face ||
        face.protocolBinding !== "JSONRPC" || !String(face.protocolVersion || "").trim()) {
        throw new Error("Carte A2A incomplète : identité, version et interface JSON-RPC requises.");
    }
    const endpoint = endpointSecurise(face.url);
    const skills = (Array.isArray(carte.skills) ? carte.skills : []).slice(0, 100).map((skill) => ({
        id: String(skill?.id || "").slice(0, 120),
        name: String(skill?.name || "").slice(0, 160),
        description: String(skill?.description || "").slice(0, 1000),
        tags: Array.isArray(skill?.tags) ? skill.tags.slice(0, 30).map(x => String(x).slice(0, 80)) : [],
    })).filter(skill => skill.id && skill.name);
    return {
        nom: String(carte.name).trim().slice(0, 160),
        description: String(carte.description).trim().slice(0, 2000),
        endpoint,
        protocolVersion: String(face.protocolVersion).slice(0, 30),
        agentVersion: String(carte.version).slice(0, 40),
        skills,
        capabilities: {
            streaming: carte.capabilities?.streaming === true,
            pushNotifications: carte.capabilities?.pushNotifications === true,
        },
    };
}

/**
 * Enregistre ou actualise la carte d'un agent pour un compte donné.
 * Le statut reste "pending" à la première inscription : aucune délégation
 * n'est autorisée par cette seule opération.
 */
async function enregistrerCarte({ userId, workspaceId, carte }) {
    if (!userId || typeof userId !== "string") throw new Error("Compte SAMII requis.");
    if (!workspaceId || typeof workspaceId !== "string") throw new Error("Espace SAMII requis.");
    const agent = carteValide(carte);
    const rows = await db.query(
        `INSERT INTO samii_agents_externes
            (user_id, workspace_id, nom, description, endpoint_url, protocol,
             protocol_version, agent_version, skills, capabilities,
             statut, confiance, derniere_verification, updated_at)
         VALUES ($1, $2, $3, $4, $5, 'a2a', $6, $7, $8::jsonb, $9::jsonb,
                 'pending', 'unverified', NOW(), NOW())
         ON CONFLICT (user_id, workspace_id, endpoint_url) DO UPDATE SET
            workspace_id = EXCLUDED.workspace_id,
            nom = EXCLUDED.nom,
            description = EXCLUDED.description,
            protocol_version = EXCLUDED.protocol_version,
            agent_version = EXCLUDED.agent_version,
            skills = EXCLUDED.skills,
            capabilities = EXCLUDED.capabilities,
            derniere_verification = NOW(),
            updated_at = NOW()
         RETURNING id, user_id, workspace_id, nom, description, endpoint_url,
                   protocol, protocol_version, agent_version, skills,
                   capabilities, statut, confiance, derniere_verification,
                   derniere_activite, created_at, updated_at`,
        [userId, workspaceId, agent.nom, agent.description, agent.endpoint,
            agent.protocolVersion, agent.agentVersion, JSON.stringify(agent.skills),
            JSON.stringify(agent.capabilities)],
    );
    return rows[0] || null;
}

function lister({ userId, workspaceId, statut = null, limite = 100 } = {}) {
    if (!userId) throw new Error("Compte SAMII requis.");
    if (!workspaceId || typeof workspaceId !== "string") throw new Error("Espace SAMII requis.");
    const params = [userId, workspaceId];
    let sql = `SELECT id, user_id, workspace_id, nom, description, endpoint_url,
                      protocol, protocol_version, agent_version, skills,
                      capabilities, statut, confiance, derniere_verification,
                      derniere_activite, created_at, updated_at
                 FROM samii_agents_externes WHERE user_id = $1 AND workspace_id = $2`;
    if (statut && STATUTS.has(statut)) { params.push(statut); sql += ` AND statut = $${params.length}`; }
    params.push(Math.max(1, Math.min(200, Number(limite) || 100)));
    sql += ` ORDER BY updated_at DESC LIMIT $${params.length}`;
    return db.query(sql, params);
}

async function obtenir({ userId, workspaceId, id }) {
    if (!userId || !workspaceId || !id) return null;
    const rows = await db.query(
        `SELECT id, user_id, workspace_id, nom, description, endpoint_url,
                protocol, protocol_version, agent_version, skills,
                capabilities, statut, confiance, derniere_verification,
                derniere_activite, created_at, updated_at
           FROM samii_agents_externes WHERE user_id = $1 AND workspace_id = $2 AND id = $3 LIMIT 1`,
        [userId, workspaceId, id],
    );
    return rows[0] || null;
}

/** Activation explicite du propriétaire ; jamais automatique à la découverte. */
async function changerStatut({ userId, workspaceId, id, statut }) {
    if (!userId || !workspaceId) throw new Error("Compte et espace SAMII requis.");
    if (!STATUTS.has(statut)) throw new Error("Statut d'agent non autorisé.");
    const rows = await db.query(
        `UPDATE samii_agents_externes SET statut = $4, updated_at = NOW()
          WHERE user_id = $1 AND workspace_id = $2 AND id = $3
          RETURNING id, nom, endpoint_url, statut, confiance, updated_at`,
        [userId, workspaceId, id, statut],
    );
    return rows[0] || null;
}

async function journaliserEchange({ userId, workspaceId, agentId, requestId = null, success, httpStatus = null, erreur = null }) {
    if (!userId || !workspaceId || !agentId) throw new Error("Compte, espace et agent requis pour le journal.");
    const rows = await db.query(
        `INSERT INTO samii_agents_externes_echanges
            (agent_id, user_id, workspace_id, request_id, success, http_status, erreur)
         SELECT a.id, a.user_id, a.workspace_id, $4, $5, $6, $7
           FROM samii_agents_externes a
          WHERE a.id = $1 AND a.user_id = $2 AND a.workspace_id = $3
         RETURNING id, agent_id, request_id, success, http_status, erreur, created_at`,
        [agentId, userId, workspaceId, requestId, success === true,
            Number.isInteger(httpStatus) ? httpStatus : null,
            String(erreur || "").slice(0, 500) || null],
    );
    return rows[0] || null;
}

async function listerEchanges({ userId, workspaceId, agentId, limite = 50 } = {}) {
    if (!userId || !workspaceId || !agentId) throw new Error("Compte, espace et agent requis.");
    return db.query(
        `SELECT e.id, e.agent_id, e.request_id, e.success, e.http_status, e.erreur, e.created_at
           FROM samii_agents_externes_echanges e
           JOIN samii_agents_externes a ON a.id = e.agent_id
          WHERE e.user_id = $1 AND e.workspace_id = $2 AND e.agent_id = $3
            AND a.user_id = $1 AND a.workspace_id = $2
          ORDER BY e.created_at DESC LIMIT $4`,
        [userId, workspaceId, agentId, Math.max(1, Math.min(100, Number(limite) || 50))],
    );
}

module.exports = { STATUTS: [...STATUTS], endpointSecurise, carteValide,
    enregistrerCarte, lister, obtenir, changerStatut, journaliserEchange, listerEchanges };
