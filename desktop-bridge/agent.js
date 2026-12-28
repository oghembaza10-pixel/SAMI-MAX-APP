// SAMII Desktop Bridge — runtime local de confiance (phase 1)
// Ce service n'est PAS encore le connecteur Cloud : il prépare une surface
// locale minimale, sans port réseau accessible depuis une autre machine.
"use strict";

const http = require("node:http");
const crypto = require("node:crypto");

const HOST = "127.0.0.1";
const PORT = 43127;
const OLLAMA_URL = "http://127.0.0.1:11434/api/generate";
const MODEL = "qwen3:4b";
const MAX_BODY = 16 * 1024;
const MAX_PROMPT = 12_000;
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
    let generationEnCours = false;

    const server = http.createServer(async (req, res) => {
        // Défense en profondeur : écoute loopback + vérification de l'adresse.
        if (!estBoucleLocale(req.socket.remoteAddress)) return reponse(res, 403, { error: "Accès local uniquement." });

        const host = String(req.headers.host || "").toLowerCase();
        if (host !== `${HOST}:${port}` && host !== `localhost:${port}` && !(port === 0 && /^127\\.0\\.0\\.1:\\d+$/.test(host))) {
            return reponse(res, 400, { error: "En-tête Host refusé." });
        }

        // Les navigateurs ne doivent pas pouvoir appeler le pont depuis une page web.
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

        if (!egalConstant(req.headers.authorization?.replace(/^Bearer\\s+/i, ""), token)) {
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
        if (body.prompt.length > MAX_PROMPT) return reponse(res, 413, { error: "Prompt limité à 12 000 caractères." });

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

if (require.main === module) {
    const bridge = creerBridge();
    bridge.listen().then((address) => {
        console.log("SAMII Bridge local actif sur http://127.0.0.1:" + address.port);
        console.log("Jeton temporaire (à garder privé) : " + bridge.token);
        console.log("Arrêt : Ctrl+C. Aucun accès Cloud n'est encore activé.");
    }).catch((error) => {
        console.error("Impossible de démarrer le Bridge :", error.message);
        process.exitCode = 1;
    });
}

module.exports = { creerBridge, HOST, PORT, MODEL };
