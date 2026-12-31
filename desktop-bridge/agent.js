// SAMII Desktop Bridge — runtime local de confiance (phase 1)
// Ce service n'est PAS encore le connecteur Cloud : il prépare une surface
// locale minimale, sans port réseau accessible depuis une autre machine.
"use strict";

const http = require("node:http");
const crypto = require("node:crypto");
const { creerStockageJeton } = require("./secure-token");
const { creerClientVoxisMcp } = require("./voxis-mcp-client");

let generationEnCours = false;

const HOST = "127.0.0.1";
const PORT = 43127;
const OLLAMA_URL = "http://127.0.0.1:11434/api/generate";
const MODEL = "qwen3:4b";
const MAX_BODY = 56 * 1024;
const MAX_PROMPT = 48_000;
const TIMEOUT_MS = 90_000;
const FRENCH_SYSTEM = "Tu es un agent local de SAMII. Réponds en français, clairement et précisément. Tu ne prétends jamais avoir exécuté une action externe.";

function estBoucleLocale(address) {
    return address === "127.0.0.1" || address === "::1" || address === "::ffff:127.0.0.1";
}

function reponse(res, status, body) {
    res.writeHead(status, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'",
    });
    res.end(JSON.stringify(body));
}

function egalConstant(a, b) {
    const aa = Buffer.from(String(a || ""));
    const bb = Buffer.from(String(b || ""));
    return aa.length === bb.length && crypto.timingSafeEqual(aa, bb);
}

function lireCorps(req) {
    return new Promise((resolve, reject) => {
        let total = 0;
        const morceaux = [];
        req.on("data", (chunk) => {
            total += chunk.length;
            if (total > MAX_BODY) {
                reject(Object.assign(new Error("Corps trop volumineux."), { status: 413 }));
                req.destroy();
                return;
            }
            morceaux.push(chunk);
        });
        req.on("end", () => {
            try {
                resolve(JSON.parse(Buffer.concat(morceaux).toString("utf8")));
            } catch {
                reject(Object.assign(new Error("JSON invalide."), { status: 400 }));
            }
        });
        req.on("error", reject);
    });
}

function creerBridge({ fetchImpl = global.fetch, token = crypto.randomBytes(32).toString("base64url"), port = PORT } = {}) {
    if (typeof fetchImpl !== "function") throw new TypeError("fetch doit être disponible.");
    let dernieresRequetes = [];

    const server = http.createServer(async (req, res) => {
        if (!estBoucleLocale(req.socket.remoteAddress)) return reponse(res, 403, { error: "Accès local uniquement." });

        const host = String(req.headers.host || "").toLowerCase();
        const hostAutorise = host === `${HOST}:${port}` || host === `localhost:${port}` ||
            (port === 0 && /^127\.0\.0\.1:\d+$/.test(host));
        if (!hostAutorise) return reponse(res, 400, { error: "En-tête Host refusé." });

        if (req.headers.origin) return reponse(res, 403, { error: "Requêtes navigateur interdites." });

        if (req.method === "GET" && req.url === "/health") {
            let ollama = { disponible: false };
            try {
                const r = await fetchImpl("http://127.0.0.1:11434/api/tags", { signal: AbortSignal.timeout(2500) });
                if (r.ok) {
                    const data = await r.json();
                    const models = Array.isArray(data.models) ? data.models.map((m) => m.name) : [];
                    ollama = { disponible: true, modeleInstalle: models.includes(MODEL), modele: MODEL };
                }
            } catch { /* L'état reste indisponible ; le pont continue de répondre. */ }
            return reponse(res, 200, { status: "local", version: 1, ollama });
        }

        if (req.method !== "POST" || req.url !== "/v1/llm/generate") {
            return reponse(res, 404, { error: "Capacité inconnue." });
        }

        if (!egalConstant(req.headers.authorization?.replace(/^Bearer\s+/i, ""), token)) {
            return reponse(res, 401, { error: "Jeton local invalide." });
        }

        if (generationEnCours) return reponse(res, 429, { error: "Une génération est déjà en cours." });

        let body;
        try {
            body = await lireCorps(req);
        } catch (error) {
            if (!res.headersSent && !res.writableEnded) reponse(res, error.status || 400, { error: error.message });
            return;
        }

        if (!body || typeof body.prompt !== "string" || !body.prompt.trim()) {
            return reponse(res, 400, { error: "Le champ prompt est obligatoire." });
        }
        if (body.prompt.length > MAX_PROMPT) return reponse(res, 413, { error: "Prompt limité à 48 000 caractères." });

        const maintenant = Date.now();
        dernieresRequetes = dernieresRequetes.filter((t) => maintenant - t < 60_000);
        if (dernieresRequetes.length >= 10) return reponse(res, 429, { error: "Limite locale : 10 générations par minute." });
        dernieresRequetes.push(maintenant);

        generationEnCours = true;
        try {
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
            let upstream;
            try {
                upstream = await fetchImpl(OLLAMA_URL, {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({
                        model: MODEL,
                        prompt: body.prompt,
                        system: FRENCH_SYSTEM,
                        format: "json",
                        stream: false,
                    }),
                    signal: controller.signal,
                });
            } finally {
                clearTimeout(timer);
            }

            if (!upstream.ok) return reponse(res, 502, { error: `Ollama a répondu HTTP ${upstream.status}.` });
            const data = await upstream.json();
            if (typeof data.response !== "string" || !data.response.trim()) {
                return reponse(res, 502, { error: "Réponse Ollama vide ou invalide." });
            }
            return reponse(res, 200, { ok: true, model: MODEL, text: data.response });
        } catch (error) {
            return reponse(res, 502, {
                error: error.name === "AbortError" ? "Délai Ollama dépassé." : "Ollama local inaccessible.",
            });
        } finally {
            generationEnCours = false;
        }
    });

    return {
        server,
        token,
        listen() {
            return new Promise((resolve, reject) => {
                server.once("error", reject);
                server.listen(port, HOST, () => {
                    server.removeListener("error", reject);
                    resolve(server.address());
                });
            });
        },
        close() {
            return new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
        },
    };
}


function normaliserUrlCloud(value) {
    let url;
    try { url = new URL(String(value || "")); } catch { return null; }
    const local = ["localhost", "127.0.0.1"].includes(url.hostname);
    if (url.username || url.password || url.search || url.hash || !["", "/"].includes(url.pathname)) return null;
    if (url.protocol !== "https:" && !(local && url.protocol === "http:")) return null;
    return url.toString().replace(/\/+$/, "");
}

function creerConnecteurCloud({
    fetchImpl = global.fetch,
    ollamaFetch = global.fetch,
    cloudUrl = process.env.SAMII_CLOUD_URL,
    enrollmentCode = process.env.SAMII_ENROLLMENT_CODE,
    tokenStore = creerStockageJeton(),
    intervalMs = 2000,
    backoffMaxMs = 30000,
    attendre = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    logger = console,
    voxisClient = null,
} = {}) {
    const base = normaliserUrlCloud(cloudUrl);
    const clientVoxis = voxisClient || (process.env.VOXIS_MCP_TOKEN ? creerClientVoxisMcp() : null);
    let token = null;
    let arrete = false;

    async function jsonFetch(url, options = {}) {
        const response = await fetchImpl(url, options);
        let data = null;
        try { data = await response.json(); } catch { /* réponse non JSON */ }
        return { response, data };
    }

    async function enrôler() {
        if (!enrollmentCode) throw new Error("Aucun jeton ni code d'enrôlement configuré.");
        const { response, data } = await jsonFetch(base + "/desktop-bridge/exchange", {
            method: "POST",
            headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
            body: JSON.stringify({ code: enrollmentCode }),
            signal: AbortSignal.timeout(10000),
        });
        if (!response.ok || !data?.token) {
            throw new Error(data?.error || "Échange du code d'enrôlement refusé.");
        }
        await tokenStore.save(data.token);
        token = data.token;
        if (process.env.SAMII_ENROLLMENT_CODE) delete process.env.SAMII_ENROLLMENT_CODE;
        logger.log("✅ Desktop Bridge : appareil enrôlé auprès de SAMII Cloud.");
    }

    async function envoyerResultat(task, result) {
        const url = base + "/desktop-bridge/device/tasks/" + encodeURIComponent(String(task.id)) + "/result";
        const { response, data } = await jsonFetch(url, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "Authorization": "Bearer " + token,
                "Cache-Control": "no-store",
            },
            body: JSON.stringify(result),
            signal: AbortSignal.timeout(10000),
        });
        if (!response.ok) throw new Error(data?.error || "Retour de mission refusé (HTTP " + response.status + ").");
    }

    async function genererLocale(prompt) {
        if (generationEnCours) throw new Error("ollama_busy");
        generationEnCours = true;
        try {
            const response = await ollamaFetch(OLLAMA_URL, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    model: MODEL, prompt, system: FRENCH_SYSTEM,
                    format: "json", stream: false,
                }),
                signal: AbortSignal.timeout(TIMEOUT_MS),
            });
            if (!response.ok) throw new Error("ollama_http_" + response.status);
            const data = await response.json();
            if (typeof data.response !== "string" || !data.response.trim()) {
                throw new Error("ollama_empty_response");
            }
            return data.response;
        } finally {
            generationEnCours = false;
        }
    }

    async function executerMissionVoxis(task) {
        if (!clientVoxis) throw new Error("voxis_unavailable");
        const tool = task.payload?.tool;
        const args = task.payload?.arguments || {};
        const resultat = await clientVoxis.appelerOutil(tool, args);
        // Les images MCP (captures d'écran) restent locales et ne sont jamais
        // renvoyées au Cloud. Seul le texte descriptif est transmis.
        const morceaux = Array.isArray(resultat?.content)
            ? resultat.content.filter((item) => item?.type === "text" && typeof item.text === "string")
                .map((item) => item.text)
            : [];
        const output = morceaux.join("\n").trim();
        // Ne jamais sérialiser le résultat MCP complet : il peut contenir une capture JPEG.
        if (!output) throw new Error("voxis_no_text_result");
        if (!output || output.length > 30000) throw new Error("voxis_result_too_large");
        return output;
    }

    async function traiterMission(task) {
        if (!task || !/^\d{1,18}$/.test(String(task.id || ""))) {
            throw new Error("Mission Cloud invalide.");
        }
        if (task.task_type === "voxis.mcp") {
            try {
                const text = await executerMissionVoxis(task);
                await envoyerResultat(task, { ok: true, text });
            } catch (error) {
                const code = error.message === "voxis_unavailable" ? "voxis_unavailable"
                    : error.message === "voxis_result_too_large" ? "voxis_result_too_large"
                    : /refus|non autoris|invalide|uniquement/i.test(error.message) ? "voxis_policy_denied"
                    : "voxis_mcp_error";
                await envoyerResultat(task, { ok: false, errorCode: code });
            }
            return;
        }
        if (task.task_type !== "llm.generate" || typeof task.payload?.prompt !== "string"
            || !task.payload.prompt.trim() || task.payload.prompt.length > MAX_PROMPT) {
            await envoyerResultat(task, { ok: false, errorCode: "unsupported_task" });
            return;
        }
        try {
            const text = await genererLocale(task.payload.prompt);
            await envoyerResultat(task, { ok: true, text });
        } catch (error) {
            const code = error.message === "ollama_busy" ? "ollama_busy"
                : /^ollama_http_/.test(error.message) ? "ollama_http_error"
                : error.name === "TimeoutError" || error.name === "AbortError" ? "ollama_timeout"
                : "ollama_unavailable";
            await envoyerResultat(task, { ok: false, errorCode: code });
        }
    }

    async function cycle() {
        const { response, data } = await jsonFetch(base + "/desktop-bridge/device/tasks/next", {
            headers: { "Authorization": "Bearer " + token, "Cache-Control": "no-store" },
            signal: AbortSignal.timeout(10000),
        });
        if (response.status === 401) {
            await tokenStore.clear();
            token = null;
            arrete = true;
            throw new Error("Jeton appareil refusé ou révoqué ; nouvel enrôlement requis.");
        }
        if (!response.ok) throw new Error(data?.error || "Polling Cloud impossible (HTTP " + response.status + ").");
        if (data?.task) await traiterMission(data.task);
        return Boolean(data?.task);
    }

    async function start() {
        if (!base) throw new Error("SAMII_CLOUD_URL doit être une URL HTTPS valide.");
        if (typeof fetchImpl !== "function" || typeof ollamaFetch !== "function") {
            throw new Error("Fetch indisponible sur cette version de Node.");
        }
        token = await tokenStore.load();
        if (!token) await enrôler();
        if (!token) throw new Error("Aucun jeton appareil disponible.");

        let backoff = intervalMs;
        logger.log("🔗 Desktop Bridge : connexion sortante sécurisée vers SAMII Cloud active.");
        while (!arrete) {
            try {
                const missionTraitee = await cycle();
                backoff = intervalMs;
                await attendre(missionTraitee ? 100 : intervalMs);
            } catch (error) {
                if (arrete) break;
                logger.warn("⚠️ Desktop Bridge Cloud :", error.message);
                if (arrete) break;
                await attendre(backoff);
                backoff = Math.min(backoff * 2, backoffMaxMs);
            }
        }
        return { stopped: true };
    }

    function stop() { arrete = true; }

    return { start, stop, traiterMission, normaliserUrlCloud };
}

if (require.main === module) {
    const bridge = creerBridge();
    const cloud = process.env.SAMII_CLOUD_URL ? creerConnecteurCloud() : null;
    bridge.listen().then((address) => {
        console.log("SAMII Bridge local actif sur http://127.0.0.1:" + address.port);
        console.log("Jeton local temporaire (à garder privé) : " + bridge.token);
        if (cloud) cloud.start().catch((error) => {
            console.error("Desktop Bridge Cloud arrêté :", error.message);
            process.exitCode = 1;
        });
        else console.log("SAMII_CLOUD_URL absent : le connecteur Cloud n'est pas lancé.");
    }).catch((error) => {
        console.error("Impossible de démarrer le Bridge :", error.message);
        process.exitCode = 1;
    });

    const arreter = async () => {
        cloud?.stop();
        try { await bridge.close(); } catch { /* arrêt déjà engagé */ }
        process.exit(0);
    };
    process.once("SIGINT", arreter);
    process.once("SIGTERM", arreter);
}

module.exports = { creerBridge, creerConnecteurCloud, normaliserUrlCloud, HOST, PORT, MODEL };
