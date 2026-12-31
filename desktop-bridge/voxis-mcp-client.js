"use strict";

// Client MCP local vers Voxis. Cette première couche reste volontairement
// limitée aux observations et aux missions sans action réelle (dry-run/guide).
// Elle n'ouvre aucun port et refuse toute destination non-loopback.

const OUTILS_AUTORISES = new Set([
    "voxis_observe",
    "voxis_run_task",
    "voxis_task_status",
    "voxis_tasks",
    "voxis_decide",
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
        || !token.isAscii || !/^[\x21-\x7E]+$/.test(token)) {
        throw new Error("VOXIS_MCP_TOKEN doit contenir au moins 32 caractères ASCII imprimables sans espace.");
    }
    if (typeof fetchImpl !== "function") throw new Error("Fetch indisponible.");
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 60000) {
        throw new Error("Délai MCP invalide.");
    }

    let sequence = 0;
    let protocolVersion = null;
    let sessionId = null;
    let initialized = false;

    async function envoyer(message, { notification = false } = {}) {
        const headers = {
            "Authorization": "Bearer " + token,
            "Content-Type": "application/json",
            "Accept": "application/json, text/event-stream",
        };
        if (protocolVersion) headers["MCP-Protocol-Version"] = protocolVersion;
        if (sessionId) headers["Mcp-Session-Id"] = sessionId;

        const response = await fetchImpl(endpoint, {
            method: "POST",
            headers,
            body: JSON.stringify(message),
            signal: AbortSignal.timeout(timeoutMs),
        });
        if (response.status === 401) throw new Error("Jeton Voxis MCP refusé.");
        if (!response.ok && response.status !== 202) {
            throw new Error("Voxis MCP HTTP " + response.status + ".");
        }
        const sid = response.headers?.get?.("mcp-session-id");
        if (sid) sessionId = sid;
        if (notification || response.status === 202 || response.status === 204) return null;

        const type = response.headers?.get?.("content-type") || "";
        let payload;
        if (type.includes("text/event-stream")) {
            const raw = await response.text();
            const events = raw.split(/\r?\n/).filter((line) => line.startsWith("data:"));
            for (const event of events) {
                const value = event.slice(5).trim();
                if (value && value !== "[DONE]") {
                    try { payload = JSON.parse(value); } catch { /* événement non JSON ignoré */ }
                }
            }
        } else {
            payload = await response.json();
        }
        if (!payload || typeof payload !== "object") throw new Error("Réponse MCP vide ou illisible.");
        if (payload.error) throw new Error("Erreur MCP " + payload.error.code + " : " + payload.error.message);
        return payload;
    }

    async function initialiser() {
        if (initialized) return;
        const payload = await envoyer({
            jsonrpc: "2.0",
            id: ++sequence,
            method: "initialize",
            params: {
                protocolVersion: "2025-06-18",
                capabilities: {},
                clientInfo: { name: "samii-desktop-bridge", version: "0.1.0" },
            },
        });
        const negotiated = payload?.result?.protocolVersion;
        if (typeof negotiated !== "string") throw new Error("Négociation MCP Voxis invalide.");
        protocolVersion = negotiated;
        await envoyer({ jsonrpc: "2.0", method: "notifications/initialized" }, { notification: true });
        initialized = true;
    }

    async function requete(method, params = {}) {
        await initialiser();
        const payload = await envoyer({ jsonrpc: "2.0", id: ++sequence, method, params });
        if (!payload || payload.id !== sequence) throw new Error("Identifiant de réponse MCP incorrect.");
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
        if (name === "voxis_set_mode" && !["dry-run", "guide"].includes(args.mode)) {
            throw new Error("SAMII ne peut sélectionner que dry-run ou guide.");
        }
        const result = await requete("tools/call", { name, arguments: args });
        if (result?.isError) throw new Error("L'outil Voxis a signalé une erreur.");
        return result;
    }

    return {
        initialiser,
        listerOutils,
        appelerOutil,
        etat: () => ({ initialized, protocolVersion, sessionActive: Boolean(sessionId) }),
    };
}

module.exports = { creerClientVoxisMcp, normaliserUrlVoxis, OUTILS_AUTORISES };
