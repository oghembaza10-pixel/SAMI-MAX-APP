"use strict";

// Client MCP local vers Voxis. Voxis expose son endpoint JSON-RPC directement :
// pas de handshake initialize, pas de session MCP et pas de version négociée.
// Le client reste strictement limité à loopback et aux outils autorisés.

const OUTILS_AUTORISES = new Set([
    "voxis_observe",
    "voxis_decide",
    "voxis_run_task",
    "voxis_task_status",
    "voxis_tasks",
    "voxis_stop",
    "voxis_set_mode",
]);

function normaliserUrlVoxis(value = "http://127.0.0.1:8766/mcp") {
    let url;
    try { url = new URL(String(value)); } catch { return null; }
    if (url.protocol !== "http:" || url.hostname !== "127.0.0.1"
        || url.username || url.password || url.search || url.hash
        || !["/mcp", "/"].includes(url.pathname)) return null;
    url.pathname = "/mcp";
    return url.toString();
}

function creerClientVoxisMcp({
    url = process.env.VOXIS_MCP_URL || "http://127.0.0.1:8766/mcp",
    token = process.env.VOXIS_MCP_TOKEN,
    fetchImpl = global.fetch,
    timeoutMs = 10000,
} = {}) {
    const endpoint = normaliserUrlVoxis(url);
    if (!endpoint) throw new Error("Voxis MCP doit rester sur http://127.0.0.1:8766/mcp.");
    if (typeof token !== "string" || token.length < 32
        || !/^[\x21-\x7E]+$/.test(token)) {
        throw new Error("VOXIS_MCP_TOKEN doit contenir au moins 32 caractères ASCII imprimables sans espace.");
    }
    if (typeof fetchImpl !== "function") throw new Error("Fetch indisponible.");
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 60000) {
        throw new Error("Délai MCP invalide.");
    }

    let sequence = 0;
    let derniereReponse = null;

    async function requete(method, params = {}) {
        const id = ++sequence;
        const response = await fetchImpl(endpoint, {
            method: "POST",
            headers: {
                "Authorization": "Bearer " + token,
                "Content-Type": "application/json",
                "Accept": "application/json, text/event-stream",
            },
            body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
            signal: AbortSignal.timeout(timeoutMs),
        });
        if (response.status === 401) throw new Error("Jeton Voxis MCP refusé.");
        if (!response.ok) throw new Error("Voxis MCP HTTP " + response.status + ".");
        const type = response.headers?.get?.("content-type") || "";
        let payload;
        if (type.includes("text/event-stream")) {
            const raw = await response.text();
            for (const line of raw.split(/\r?\n/)) {
                if (!line.startsWith("data:")) continue;
                const value = line.slice(5).trim();
                if (!value || value === "[DONE]") continue;
                try { payload = JSON.parse(value); } catch { /* événement non JSON */ }
            }
        } else {
            payload = await response.json();
        }
        if (!payload || typeof payload !== "object") throw new Error("Réponse MCP Voxis vide ou illisible.");
        if (payload.error) throw new Error("Erreur MCP " + payload.error.code + " : " + payload.error.message);
        if (payload.id !== id) throw new Error("Identifiant de réponse MCP incorrect.");
        derniereReponse = Date.now();
        return payload.result;
    }

    async function listerOutils() {
        const result = await requete("tools/list");
        const tools = Array.isArray(result?.tools) ? result.tools : [];
        return tools.filter((tool) => OUTILS_AUTORISES.has(tool.name));
    }

    async function appelerOutil(name, args = {}) {
        if (!OUTILS_AUTORISES.has(name)) throw new Error("Outil Voxis non autorisé par SAMII.");
        if (!args || typeof args !== "object" || Array.isArray(args)) {
            throw new Error("Arguments MCP invalides.");
        }
        if (name === "voxis_run_task") {
            if (typeof args.text !== "string" || !args.text.trim() || args.text.length > 4000
                || !["dry-run", "guide"].includes(args.mode)) {
                throw new Error("SAMII autorise uniquement les missions Voxis dry-run ou guide, avec un texte limité à 4 000 caractères.");
            }
            args = { text: args.text.trim(), mode: args.mode };
        }
        if (name === "voxis_decide") {
            if (!Array.isArray(args.questions) || args.questions.length < 1 || args.questions.length > 10
                || args.questions.some((q) => !q || typeof q !== "object" || Array.isArray(q)
                    || typeof q.name !== "string" || !q.name.trim() || q.name.length > 120
                    || typeof q.instructions !== "string" || !q.instructions.trim() || q.instructions.length > 1000
                    || (q.kind !== undefined && !["predicate", "choice", "score"].includes(q.kind))
                    || (q.options !== undefined && q.options !== null
                        && (!Array.isArray(q.options) || q.options.length > 20
                            || q.options.some((v) => typeof v !== "string" || v.length > 200)))
                    || (q.levels !== undefined && q.levels !== null
                        && (!Number.isInteger(q.levels) || q.levels < 2 || q.levels > 10)))) {
                throw new Error("Questions Voxis invalides : 1 à 10 questions avec name et instructions sont requises.");
            }
            args = { questions: args.questions };
        }
        if (name === "voxis_task_status" && (!Number.isInteger(args.id) || args.id < 0)) {
            throw new Error("Identifiant de tâche Voxis invalide.");
        }
        if (name === "voxis_set_mode" && !["dry-run", "guide"].includes(args.mode)) {
            throw new Error("SAMII ne peut sélectionner que dry-run ou guide.");
        }
        const result = await requete("tools/call", { name, arguments: args });
        if (result?.isError) throw new Error("L'outil Voxis a signalé une erreur.");
        return result;
    }

    return {
        initialiser: async () => true, // compatibilité avec les anciens appelants
        listerOutils,
        appelerOutil,
        etat: () => ({ initialized: derniereReponse !== null, protocolVersion: "Voxis JSON-RPC direct", sessionActive: false }),
    };
}

module.exports = { creerClientVoxisMcp, normaliserUrlVoxis, OUTILS_AUTORISES };
