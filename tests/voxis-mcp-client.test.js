"use strict";

const assert = require("node:assert/strict");
const { creerClientVoxisMcp, normaliserUrlVoxis } = require("../desktop-bridge/voxis-mcp-client");

function reponse(status, payload, contentType = "application/json") {
    return {
        status,
        ok: status >= 200 && status < 300,
        headers: { get(name) { return name.toLowerCase() === "content-type" ? contentType : null; } },
        async json() { return payload; },
    };
}

(async () => {
    assert.equal(normaliserUrlVoxis(), "http://127.0.0.1:8766/mcp");
    assert.equal(normaliserUrlVoxis("http://localhost:8766/mcp"), null);
    assert.equal(normaliserUrlVoxis("https://127.0.0.1:8766/mcp"), null);
    assert.equal(normaliserUrlVoxis("http://192.168.1.20:8766/mcp"), null);
    assert.equal(normaliserUrlVoxis("http://127.0.0.1:8766/mcp?token=x"), null);

    const calls = [];
    const fetchImpl = async (url, options) => {
        calls.push({ url, options, body: JSON.parse(options.body) });
        const request = calls.at(-1).body;
        if (request.method === "initialize") {
            return reponse(200, { jsonrpc: "2.0", id: request.id,
                result: { protocolVersion: "2025-06-18", capabilities: {}, serverInfo: { name: "voxis", version: "0.3.0" } } });
        }
        if (request.method === "notifications/initialized") return reponse(202, null);
        if (request.method === "tools/list") {
            return reponse(200, { jsonrpc: "2.0", id: request.id, result: { tools: [
                { name: "voxis_observe" }, { name: "voxis_run_task" }, { name: "voxis_act" },
            ] } });
        }
        if (request.method === "tools/call") {
            return reponse(200, { jsonrpc: "2.0", id: request.id,
                result: { content: [{ type: "text", text: "dry-run terminé" }] } });
        }
        throw new Error("Méthode inattendue : " + request.method);
    };

    const client = creerClientVoxisMcp({ token: "x".repeat(40), fetchImpl });
    const tools = await client.listerOutils();
    assert.deepEqual(tools.map((tool) => tool.name), ["voxis_observe", "voxis_run_task"]);
    await client.appelerOutil("voxis_run_task", { text: "Observe l'écran", mode: "dry-run" });
    await assert.rejects(() => client.appelerOutil("voxis_act", { lines: ["click 1 1"] }), /non autorisé/);
    await assert.rejects(() => client.appelerOutil("voxis_run_task", { text: "Clique", mode: "drive" }), /uniquement/);
    assert.equal(calls[0].options.headers.Authorization, "Bearer " + "x".repeat(40));
    assert.equal(calls[0].url, "http://127.0.0.1:8766/mcp");
    assert.equal(client.etat().initialized, true);
    console.log("OK — client MCP Voxis : loopback, authentification, négociation et permissions dry-run vérifiés.");
})().catch((error) => {
    console.error("ÉCHEC — client MCP Voxis :", error);
    process.exitCode = 1;
});
