// Tests autonomes du runtime Desktop Bridge (Node.js natif, sans dépendance).
"use strict";

const assert = require("node:assert/strict");
const { creerBridge, MODEL } = require("./agent");

(async () => {
    const appels = [];
    const fetchImpl = async (url, options = {}) => {
        appels.push({ url, options });
        if (url.endsWith("/api/tags")) {
            return { ok: true, json: async () => ({ models: [{ name: MODEL }] }) };
        }
        return { ok: true, json: async () => ({ response: "Bonjour depuis Qwen." }) };
    };

    const bridge = creerBridge({ fetchImpl, port: 0, token: "test-token-secret" });
    const address = await bridge.listen();
    const base = `http://127.0.0.1:${address.port}`;

    try {
        console.log("── Le pont écoute uniquement sur la boucle locale ──");
        assert.equal(address.address, "127.0.0.1");

        console.log("── Le healthcheck ne révèle aucun jeton ──");
        let r = await fetch(base + "/health");
        let data = await r.json();
        assert.equal(r.status, 200);
        assert.equal(data.ollama.modeleInstalle, true);
        assert.equal(JSON.stringify(data).includes("test-token-secret"), false);

        console.log("── Une génération sans jeton est refusée ──");
        r = await fetch(base + "/v1/llm/generate", {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ prompt: "Bonjour" }),
        });
        assert.equal(r.status, 401);

        console.log("── Une origine navigateur est refusée ──");
        r = await fetch(base + "/v1/llm/generate", {
            method: "POST",
            headers: { "Content-Type": "application/json", "Authorization": "Bearer test-token-secret", "Origin": "https://evil.example" },
            body: JSON.stringify({ prompt: "Bonjour" }),
        });
        assert.equal(r.status, 403);

        console.log("── La capacité autorisée appelle Qwen avec le modèle imposé ──");
        r = await fetch(base + "/v1/llm/generate", {
            method: "POST",
            headers: { "Content-Type": "application/json", "Authorization": "Bearer test-token-secret" },
            body: JSON.stringify({ prompt: "Réponds bonjour", model: "un-modele-inattendu" }),
        });
        data = await r.json();
        assert.equal(r.status, 200);
        assert.equal(data.text, "Bonjour depuis Qwen.");
        const appel = appels.find((a) => a.url.endsWith("/api/generate"));
        const payload = JSON.parse(appel.options.body);
        assert.equal(payload.model, MODEL);
        assert.equal(payload.stream, false);
        assert.match(payload.system, /français/i);
        assert.equal(payload.model === "un-modele-inattendu", false);

        console.log("── Les chemins non déclarés sont refusés ──");
        r = await fetch(base + "/v1/shell", { headers: { "Authorization": "Bearer test-token-secret" } });
        assert.equal(r.status, 404);

        console.log("── Le runtime local : toutes les vérifications passent ──");
    } finally {
        await bridge.close();
    }
})().catch((error) => {
    console.error("Échec Desktop Bridge :", error);
    process.exitCode = 1;
});
