"use strict";

const assert = require("node:assert/strict");
const {
    creerInferenceLocale,
    __test_lireDecision: lireDecision,
    __test_historiqueCompact: historiqueCompact,
} = require("../services/desktopInference");

(async () => {
    assert.deepEqual(lireDecision('{"decision":"local","reply":"Bonjour"}'),
        { decision: "local", reply: "Bonjour" });
    assert.deepEqual(lireDecision(' ```json\n{"decision":"gemini","reason":"outil"}\n```'),
        { decision: "gemini" });
    assert.equal(lireDecision('{"decision":"local","reply":""}'), null);
    assert.equal(lireDecision("réponse libre non structurée"), null);
    assert.match(historiqueCompact([
        { role: "user", message: "Salut" },
        { role: "model", message: "Bonjour" },
    ]), /INTERLOCUTEUR : Salut[\s\S]*SAMII : Bonjour/);

    // Une demande de vision ne doit jamais être traitée par Qwen local :
    // elle doit remonter au planner pour appeler analyser_ecran/Voxis.
    let visionDbCalls = 0;
    const visionBypass = creerInferenceLocale({
        db: { async query() { visionDbCalls++; throw new Error("Qwen ne doit pas être appelé"); } },
        desktopTasks, promptBuilder: async () => "prompt",
    });
    assert.equal(await visionBypass.repondre({
        message: "Que vois-tu sur mon écran ?",
        context: { userId: "u-1", workspaceId: "ws-1", audience: "souverain" },
        useTools: true,
    }), null);
    assert.equal(visionDbCalls, 0);

    let sql = "";
    let params = [];
    let missionPrompt = "";
    const db = { async query(q, p) {
        sql = q; params = p;
        return [{ id: "7", user_id: "u-1", workspace_id: "ws-1" }];
    } };
    const desktopTasks = {
        async creerMission(args) {
            missionPrompt = args.prompt;
            assert.equal(args.deviceId, "7");
            assert.equal(args.userId, "u-1");
            assert.equal(args.workspaceId, "ws-1");
            return { ok: true, task: { id: "12" } };
        },
        async lireMission(args) {
            assert.equal(args.taskId, "12");
            return {
                status: "succeeded",
                result: { text: '{"decision":"local","reply":"Réponse Qwen"}' },
            };
        },
    };
    const inference = creerInferenceLocale({
        db, desktopTasks, promptBuilder: async () => "Prompt SAMII",
        communaute: "samii", timeoutMs: 1000, pollMs: 1,
        attendre: async () => {},
    });
    const result = await inference.repondre({
        message: "Bonjour",
        context: { userId: "u-1", workspaceId: "ws-1", audience: "souverain" },
        history: [{ role: "user", message: "Avant" }],
        useTools: false,
    });
    assert.equal(result.provider, "ollama-local");
    assert.equal(result.text, "Réponse Qwen");
    assert.match(sql, /d\.workspace_id = \$1/);
    assert.match(sql, /d\.user_id = \$2/);
    assert.match(sql, /d\.last_seen_at > NOW\(\) - INTERVAL '90 seconds'/);
    assert.deepEqual(params, ["ws-1", "u-1", "samii"]);
    assert.match(missionPrompt, /Prompt SAMII/);
    assert.match(missionPrompt, /HISTORIQUE RÉCENT/);
    assert.match(missionPrompt, /Aucun outil n'est autorisé sur ce tour/);

    let appelsDb = 0;
    const sansIdentite = creerInferenceLocale({
        db: { async query() { appelsDb++; return []; } },
        desktopTasks, promptBuilder: async () => "prompt",
    });
    assert.equal(await sansIdentite.repondre({ message: "Salut", context: {} }), null);
    assert.equal(appelsDb, 0);

    const appareilAbsent = creerInferenceLocale({
        db: { async query() { return []; } },
        desktopTasks, promptBuilder: async () => "prompt",
    });
    assert.equal(await appareilAbsent.repondre({
        message: "Salut", context: { userId: "u-2" },
    }), null);

    let workspaceSessionUsed = null;
    const inferenceQG = creerInferenceLocale({
        db: { async query(q, p) {
            assert.deepEqual(p, ["ws-session", "u-session", "samii"]);
            return [{ id: "9", user_id: "u-session", workspace_id: "ws-session" }];
        } },
        desktopTasks: {
            async creerMission(args) {
                workspaceSessionUsed = args.workspaceId;
                return { ok: true, task: { id: "19" } };
            },
            async lireMission() {
                return { status: "succeeded", result: { text: '{"decision":"local","reply":"Réponse QG"}' } };
            },
        },
        promptBuilder: async () => "Prompt QG",
        attendre: async () => {},
    });
    const reponseQG = await inferenceQG.repondre({
        message: "Salut",
        context: {
            workspaceId: "workspace-injecté",
            identite: { userId: "u-session", workspaceId: "ws-session" },
            audience: "souverain",
        },
    });
    assert.equal(workspaceSessionUsed, "ws-session");
    assert.equal(reponseQG.text, "Réponse QG");

    let workspaceOwnerUsed = null;
    const inferenceWhatsApp = creerInferenceLocale({
        db: { async query(q, p) {
            assert.deepEqual(p, ["ws-client", null, "samii"]);
            return [{ id: "8", user_id: "owner-8", workspace_id: "ws-client" }];
        } },
        desktopTasks: {
            async creerMission(args) {
                workspaceOwnerUsed = args.userId;
                assert.equal(args.workspaceId, "ws-client");
                return { ok: true, task: { id: "18" } };
            },
            async lireMission() {
                return { status: "succeeded", result: { text: '{"decision":"local","reply":"Bonjour du Qwen"}' } };
            },
        },
        promptBuilder: async () => "Prompt client",
        attendre: async () => {},
    });
    const reponseWhatsApp = await inferenceWhatsApp.repondre({
        message: "Bonjour",
        context: { workspaceId: "ws-client", audience: "client", source: "whatsapp" },
        useTools: true,
    });
    assert.equal(workspaceOwnerUsed, "owner-8");
    assert.equal(reponseWhatsApp.text, "Bonjour du Qwen");

    const delegation = creerInferenceLocale({
        db, desktopTasks: {
            async creerMission() { return { ok: true, task: { id: "13" } }; },
            async lireMission() {
                return { status: "succeeded", result: { text: '{"decision":"gemini"}' } };
            },
        },
        promptBuilder: async () => "prompt",
    });
    assert.equal(await delegation.repondre({
        message: "Envoie un email", context: { userId: "u-1" }, useTools: true,
    }), null);

    console.log("✅ Desktop Inference : priorité locale, cloisonnement et délégation Gemini vérifiés.");
})().catch((err) => {
    console.error("❌ Desktop Inference :", err);
    process.exitCode = 1;
});
