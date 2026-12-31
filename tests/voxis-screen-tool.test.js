"use strict";

const assert = require("node:assert/strict");
const planner = require("../brain/planner");
const db = require("../services/db");
const desktopTasks = require("../services/desktopTasks");

(async () => {
    const originalQuery = db.query;
    const originalCreate = desktopTasks.creerMissionVoxis;
    const originalRead = desktopTasks.lireMission;
    const originalCancel = desktopTasks.annulerMission;
    try {
        let queryParams;
        db.query = async (_sql, params) => {
            queryParams = params;
            return [{ id: "42" }];
        };
        let missionArgs;
        desktopTasks.creerMissionVoxis = async (args) => {
            missionArgs = args;
            return { ok: true, task: { id: "92" } };
        };
        desktopTasks.lireMission = async () => ({
            id: "92", status: "succeeded", result: { text: "La fenêtre active affiche SAMII." },
        });
        desktopTasks.annulerMission = async () => ({ ok: true });

        const result = await planner.analyserEcran(
            { question: "Que vois-tu à l'écran ?" },
            { identite: { userId: "u-1", workspaceId: "ws-1" }, communaute: "samii" },
        );
        assert.equal(result.success, true);
        assert.equal(result.observation, "La fenêtre active affiche SAMII.");
        assert.deepEqual(queryParams, ["u-1", "samii", "ws-1"]);
        assert.equal(missionArgs.deviceId, "42");
        assert.equal(missionArgs.tool, "voxis_decide");
        assert.equal(missionArgs.args.questions[0].instructions, "Que vois-tu à l'écran ?");

        const noIdentity = await planner.analyserEcran({ question: "Lis l'écran." }, {});
        assert.equal(noIdentity.success, false);

        db.query = async () => [];
        const noDevice = await planner.analyserEcran(
            { question: "Lis l'écran." },
            { identite: { userId: "u-1", workspaceId: "ws-1" }, communaute: "samii" },
        );
        assert.equal(noDevice.success, false);
        assert.match(noDevice.error, /Aucun Desktop Bridge actif/);

        console.log("OK — SAMII transmet la question écran au Desktop Bridge et restitue la réponse Voxis.");
    } finally {
        db.query = originalQuery;
        desktopTasks.creerMissionVoxis = originalCreate;
        desktopTasks.lireMission = originalRead;
        desktopTasks.annulerMission = originalCancel;
    }
})().catch((error) => {
    console.error("ÉCHEC — intégration SAMII/Voxis écran :", error);
    process.exitCode = 1;
});
