"use strict";

const assert = require("node:assert/strict");
const { creerConnecteurCloud } = require("../desktop-bridge/agent");

(async () => {
    const posted = [];
    let called = null;
    const fetchImpl = async (url, options = {}) => {
        posted.push({ url, options });
        return { ok: true, status: 200, json: async () => ({ success: true }) };
    };
    const voxisClient = {
        async appelerOutil(tool, args) {
            called = { tool, args };
            return {
                content: [
                    { type: "text", text: '{"mode":"guide","summary":"Aucun clic effectué"}' },
                    { type: "image", data: "NE_DOIT_PAS_PARTIR_AU_CLOUD", mimeType: "image/jpeg" },
                ],
            };
        },
    };
    const bridge = creerConnecteurCloud({
        fetchImpl,
        cloudUrl: "https://samii.example",
        tokenStore: { async load() { return "a".repeat(48); }, async save() {}, async clear() {} },
        voxisClient,
        logger: { log() {}, warn() {} },
    });
    await bridge.traiterMission({
        id: "91",
        task_type: "voxis.mcp",
        payload: { tool: "voxis_run_task", arguments: { text: "Décris la fenêtre", mode: "guide" } },
    });
    assert.deepEqual(called, {
        tool: "voxis_run_task",
        args: { text: "Décris la fenêtre", mode: "guide" },
    });
    assert.equal(posted.length, 1);
    assert.match(posted[0].url, /\/desktop-bridge\/device\/tasks\/91\/result$/);
    const result = JSON.parse(posted[0].options.body);
    assert.equal(result.ok, true);
    assert.equal(result.text, '{"mode":"guide","summary":"Aucun clic effectué"}');
    assert.equal(result.text.includes("NE_DOIT_PAS_PARTIR_AU_CLOUD"), false);

    const bridgeSansTexte = creerConnecteurCloud({
        fetchImpl,
        cloudUrl: "https://samii.example",
        tokenStore: { async load() { return "a".repeat(48); }, async save() {}, async clear() {} },
        voxisClient: {
            async appelerOutil() {
                return { content: [{ type: "image", data: "JPEG_SECRET_TEST", mimeType: "image/jpeg" }] };
            },
        },
        logger: { log() {}, warn() {} },
    });
    await bridgeSansTexte.traiterMission({
        id: "92",
        task_type: "voxis.mcp",
        payload: { tool: "voxis_observe", arguments: {} },
    });
    const resultSansTexte = JSON.parse(posted[1].options.body);
    assert.equal(resultSansTexte.ok, false);
    assert.equal(resultSansTexte.text, undefined);
    assert.equal(JSON.stringify(resultSansTexte).includes("JPEG_SECRET_TEST"), false);

    console.log("OK — mission Cloud vers Voxis : appel MCP et exclusion des images vérifiés.");
})().catch((error) => {
    console.error("ÉCHEC — mission Cloud vers Voxis :", error);
    process.exitCode = 1;
});
