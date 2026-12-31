"use strict";

const assert = require("node:assert/strict");
const { creerMissionVoxis } = require("../services/desktopTasks");

(async () => {
    const calls = [];
    const db = {
        async query(sql, params) {
            calls.push({ sql, params });
            return [{ id: "101", status: "queued", created_at: "now" }];
        },
    };
    const base = {
        db, deviceId: "7", userId: "user-1", workspaceId: "ws-1",
        communaute: "samii",
    };
    const ok = await creerMissionVoxis({
        ...base,
        tool: "voxis_run_task",
        args: { text: "Décris la fenêtre", mode: "guide" },
    });
    assert.equal(ok.ok, true);
    assert.match(calls[0].sql, /'voxis\.mcp'/);
    assert.deepEqual(JSON.parse(calls[0].params[5]), {
        text: "Décris la fenêtre", mode: "guide",
    });

    const deniedTool = await creerMissionVoxis({
        ...base, tool: "voxis_act", args: { lines: ["click 10 10"] },
    });
    assert.equal(deniedTool.ok, false);
    assert.equal(deniedTool.status, 400);

    const deniedMode = await creerMissionVoxis({
        ...base, tool: "voxis_run_task", args: { text: "Clique", mode: "drive" },
    });
    assert.equal(deniedMode.ok, false);
    assert.equal(deniedMode.status, 400);
    assert.equal(calls.length, 1);

    console.log("OK — missions Voxis Cloud : liste blanche, mode guide et SQL paramétré vérifiés.");
})().catch((error) => {
    console.error("ÉCHEC — missions Voxis Cloud :", error);
    process.exitCode = 1;
});
