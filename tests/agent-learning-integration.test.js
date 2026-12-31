const assert = require("assert");
const path = require("path");
const root = path.join(__dirname, "..");
const registry = require(path.join(root, "config/agents"));
const learningPath = require.resolve(path.join(root, "services/agentLearning"));
const store = require(path.join(root, "services/socialStore"));
const tracerOriginal = store.tracerAgent;
store.tracerAgent = async () => 1;

const evaluations = [];
let panneApprentissage = false;
require.cache[learningPath] = {
    id: learningPath,
    filename: learningPath,
    loaded: true,
    exports: {
        evaluerResultat: async (args) => {
            if (panneApprentissage) throw new Error("base temporairement indisponible");
            evaluations.push(args);
            return { id: evaluations.length, verdict: "conforme" };
        },
    },
};

const agents = require(path.join(root, "brain/agents"));
const agentId = "__agent_apprentissage_test__";
const missionId = "__mission_apprentissage_test__";
registry.AGENTS[agentId] = {
    id: agentId, libelle: "Agent de test", famille: "test",
    interne: true, effet: "lecture", outils: [],
    executer: async () => ({ rapport: "rapport en mémoire", score: 42 }),
};
registry.MISSIONS[missionId] = {
    id: missionId, libelle: "Mission de test", domaines: [],
    agents: [agentId], effet: "lecture", niveauMin: "pro", outil: null,
    attendu: { champs: ["rapport"] },
};

(async () => {
    try {
        const context = { userId: "u-test", workspaceId: "w-test", niveau: "pro", audience: "souverain" };
        const ok = await agents.executer({ missionId, entree: {}, context });
        assert.strictEqual(ok.ok, true);
        assert.strictEqual(evaluations.length, 1, "une mission terminée doit déclencher une évaluation");
        assert.strictEqual(evaluations[0].userId, "u-test");
        assert.strictEqual(evaluations[0].workspaceId, "w-test");
        assert.strictEqual(evaluations[0].missionId, missionId);
        assert.strictEqual(evaluations[0].source, "interne");
        assert.deepStrictEqual(evaluations[0].criteres, [{ champ: "rapport", obligatoire: true }]);
        assert.strictEqual(evaluations[0].resultat.rapport, "rapport en mémoire");

        await agents.executer({
            missionId, entree: {},
            context: { workspaceId: "w-test", niveau: "pro", audience: "souverain" },
        });
        assert.strictEqual(evaluations.length, 1, "sans identité de compte, aucune donnée d'apprentissage n'est écrite");

        panneApprentissage = true;
        const encoreOk = await agents.executer({ missionId, entree: {}, context });
        assert.strictEqual(encoreOk.ok, true, "une panne du moteur d'apprentissage ne doit pas faire échouer la mission");

        console.log("✅ Intégration apprentissage : missions reliées, identité cloisonnée, panne isolée.");
        process.exit(0);
    } finally {
        delete registry.AGENTS[agentId];
        delete registry.MISSIONS[missionId];
        store.tracerAgent = tracerOriginal;
        delete require.cache[learningPath];
    }
})().catch((err) => {
    console.error(err);
    process.exit(1);
});
