const assert = require("assert");
const path = require("path");
const learningPath = require.resolve(path.join(__dirname, "../services/agentLearning"));
const precedent = require.cache[learningPath];
const appels = [];
require.cache[learningPath] = {
    id: learningPath, filename: learningPath, loaded: true,
    exports: {
        evaluerResultat: async (payload) => {
            appels.push(payload);
            return { id: 91, score: 100, verdict: "conforme", validation_humaine: "en_attente" };
        },
    },
};

(async () => {
    try {
        const orchestration = require("../brain/agents");
        const mission = { id: "strategie_complete", attendu: { champs: ["analyse", "plan"] } };
        const resultat = { analyse: "Analyse validée", plan: ["étape 1"], donneesPrivees: "ne pas enregistrer" };
        const evaluation = await orchestration.enregistrerApprentissageMission(
            mission, resultat, { identite: { userId: "u1" }, workspaceId: "w1" });
        assert.deepStrictEqual(evaluation, {
            id: 91, score: 100, verdict: "conforme", validation_humaine: "en_attente",
        });
        assert.strictEqual(appels.length, 1);
        assert.strictEqual(appels[0].userId, "u1");
        assert.strictEqual(appels[0].workspaceId, "w1");
        assert.strictEqual(appels[0].source, "interne");
        assert.deepStrictEqual(appels[0].criteres, [
            { champ: "analyse", obligatoire: true },
            { champ: "plan", obligatoire: true },
        ]);
        assert.strictEqual(await orchestration.enregistrerApprentissageMission(
            mission, resultat, { workspaceId: "w1" }), null);
        assert.strictEqual(await orchestration.enregistrerApprentissageMission(
            { id: "sans_criteres", attendu: { champs: [] } }, resultat,
            { userId: "u1", workspaceId: "w1" }), null);
        assert.strictEqual(appels.length, 1, "aucune évaluation sans identité, workspace et critères");
        console.log("✅ Apprentissage branché aux missions : identité cloisonnée, critères déclarés, validation humaine en attente.");
    } finally {
        if (precedent) require.cache[learningPath] = precedent;
        else delete require.cache[learningPath];
    }
})().catch(err => { console.error(err); process.exit(1); });
