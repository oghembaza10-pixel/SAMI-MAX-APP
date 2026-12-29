"use strict";

const assert = require("node:assert/strict");
const { creerConnecteurCloud, normaliserUrlCloud } = require("../desktop-bridge/agent");

(async () => {
    assert.equal(normaliserUrlCloud("https://samii.example/"), "https://samii.example");
    assert.equal(normaliserUrlCloud("http://127.0.0.1:3000"), "http://127.0.0.1:3000");
    assert.equal(normaliserUrlCloud("http://samii.example"), null);
    assert.equal(normaliserUrlCloud("javascript:alert(1)"), null);
    assert.equal(normaliserUrlCloud("https://user:pass@samii.example"), null);
    assert.equal(normaliserUrlCloud("https://samii.example/?token=x"), null);

    const appelsCloud = [];
    let connecteur;
    const tokenStore = {
        async load() { return "a".repeat(48); },
        async save() { throw new Error("ne doit pas ré-enrôler"); },
        async clear() {},
    };
    const fetchCloud = async (url, options = {}) => {
        appelsCloud.push({ url, options });
        if (String(url).endsWith("/desktop-bridge/device/tasks/next")) {
            return {
                status: 200, ok: true,
                json: async () => ({
                    task: {
                        id: "15", task_type: "llm.generate",
                        payload: { prompt: '{"decision":"local","reply":"Bonjour"}' },
                    },
                }),
            };
        }
        return { status: 200, ok: true, json: async () => ({ success: true }) };
    };
    const ollamaFetch = async (url, options) => {
        assert.match(url, /127\.0\.0\.1:11434\/api\/generate$/);
        const payload = JSON.parse(options.body);
        assert.equal(payload.model, "qwen3:4b");
        assert.equal(payload.format, "json");
        return { ok: true, json: async () => ({ response: '{"decision":"local","reply":"Bonjour"}' }) };
    };

    connecteur = creerConnecteurCloud({
        fetchImpl: fetchCloud,
        ollamaFetch,
        cloudUrl: "https://samii.example",
        tokenStore,
        intervalMs: 1,
        attendre: async () => connecteur.stop(),
        logger: { log() {}, warn() {} },
    });
    const stopped = await connecteur.start();
    assert.equal(stopped.stopped, true);
    assert.equal(appelsCloud.length, 2);
    assert.match(appelsCloud[0].url, /\/device\/tasks\/next$/);
    assert.equal(appelsCloud[0].options.headers.Authorization, "Bearer " + "a".repeat(48));
    assert.match(appelsCloud[1].url, /\/device\/tasks\/15\/result$/);
    assert.deepEqual(JSON.parse(appelsCloud[1].options.body), {
        ok: true, text: '{"decision":"local","reply":"Bonjour"}',
    });

    console.log("✅ Desktop Bridge Cloud : HTTPS sortant, polling et retour Qwen vérifiés.");
})().catch((err) => {
    console.error("❌ Desktop Bridge Cloud :", err);
    process.exitCode = 1;
});
