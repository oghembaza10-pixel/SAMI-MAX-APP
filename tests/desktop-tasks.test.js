"use strict";

const assert = require("node:assert/strict");
const tasks = require("../services/desktopTasks");

(async () => {
    const device = {
        id: 42, user_id: "u-1", workspace_id: "ws-1",
        community_slug: "samii",
    };

    let createSql = "";
    let createParams;
    const created = await tasks.creerMission({
        db: { async query(sql, params) {
            createSql = sql;
            createParams = params;
            return [{ id: "91", status: "queued" }];
        } },
        deviceId: "42", userId: "u-1", workspaceId: "ws-1",
        communaute: "samii", prompt: "Réponds en français.",
    });
    assert.equal(created.ok, true);
    assert.match(createSql, /d\.revoked_at IS NULL/);
    assert.match(createSql, /d\.workspace_id IS NOT DISTINCT FROM \$4/);
    assert.match(createSql, /active\.status IN \('queued', 'leased'\)/);
    assert.match(createSql, /recent\.created_at > NOW\(\) - INTERVAL '15 minutes'/);
    assert.deepEqual(createParams, ["42", "u-1", "samii", "ws-1", "Réponds en français."]);

    const badId = await tasks.creerMission({
        db: { async query() { throw new Error("ne doit pas appeler la DB"); } },
        deviceId: "42 OR 1=1", userId: "u-1", communaute: "samii", prompt: "x",
    });
    assert.equal(badId.status, 400);


    let voxisParams;
    const voxisMission = await tasks.creerMissionVoxis({
        db: { async query(sql, params) {
            voxisParams = params;
            assert.match(sql, /'voxis\.mcp'/);
            return [{ id: "92", status: "queued" }];
        } },
        deviceId: "42", userId: "u-1", workspaceId: "ws-1", communaute: "samii",
        tool: "voxis_decide",
        args: { questions: [{ name: "screen", instructions: "Décris la fenêtre active." }] },
    });
    assert.equal(voxisMission.ok, true);
    assert.equal(voxisParams[4], "voxis_decide");
    assert.deepEqual(JSON.parse(voxisParams[5]), {
        questions: [{ name: "screen", instructions: "Décris la fenêtre active." }],
    });

    const invalidVoxis = await tasks.creerMissionVoxis({
        db: { async query() { throw new Error("ne doit pas appeler la DB"); } },
        deviceId: "42", userId: "u-1", communaute: "samii",
        tool: "voxis_decide", args: { questions: [] },
    });
    assert.equal(invalidVoxis.status, 400);

    let readParams;
    const ownedTask = await tasks.lireMission({
        db: { async query(sql, params) {
            assert.match(sql, /WHERE id = \$1 AND user_id = \$2 AND community_slug = \$3/);
            readParams = params;
            return [{ id: "91", status: "queued" }];
        } },
        taskId: "91", userId: "u-1", workspaceId: "ws-1", communaute: "samii",
    });
    assert.equal(ownedTask.status, "queued");
    assert.deepEqual(readParams, ["91", "u-1", "samii", "ws-1"]);

    const calls = [];
    const leased = await tasks.prendreMission({
        db: { async transaction(work) {
            return work(async (sql, params) => {
                calls.push({ sql, params });
                if (sql.includes("SELECT d.id FROM desktop_devices")) return [{ id: 42 }];
                if (sql.includes("SELECT id, task_type, payload")) {
                    return [{ id: "91", task_type: "llm.generate", payload: { prompt: "Bonjour" } }];
                }
                if (sql.includes("UPDATE desktop_tasks") && sql.includes("RETURNING id, task_type")) {
                    return [{ id: "91", task_type: "llm.generate", payload: { prompt: "Bonjour" } }];
                }
                return [];
            });
        } },
        device,
    });
    assert.equal(leased.id, "91");
    assert.ok(calls.some(c => /FOR UPDATE SKIP LOCKED/.test(c.sql)));
    assert.ok(calls.some(c => /lease_expires_at <= NOW\(\)/.test(c.sql)));

    let finishSql = "";
    let finishParams;
    const finished = await tasks.terminerMission({
        db: { async query(sql, params) {
            finishSql = sql;
            finishParams = params;
            return [{ id: "91", status: "succeeded" }];
        } },
        device, taskId: "91", ok: true, text: "Bonjour !",
    });
    assert.equal(finished.ok, true);
    assert.match(finishSql, /t\.device_id = \$2/);
    assert.match(finishSql, /t\.lease_expires_at > NOW\(\)/);
    assert.match(finishSql, /d\.revoked_at IS NULL/);
    assert.equal(finishParams[5], "succeeded");
    assert.equal(finishParams[6], "Bonjour !");

    const invalidOutput = await tasks.terminerMission({
        db: { async query() { throw new Error("ne doit pas appeler la DB"); } },
        device, taskId: "91", ok: true, text: "x".repeat(32001),
    });
    assert.equal(invalidOutput.status, 400);

    console.log("✅ Desktop Tasks : attribution, verrouillage, cloisonnement et retour vérifiés.");
})().catch((err) => {
    console.error("❌ Desktop Tasks :", err);
    process.exitCode = 1;
});
