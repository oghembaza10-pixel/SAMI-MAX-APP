const assert = require("assert");
const path = require("path");
const root = path.join(__dirname, "..");
const dbPath = require.resolve(path.join(root, "services/db"));
const appels = [];
let approved = false;
let dernierVerdict = null;
require.cache[dbPath] = {
    id: dbPath, filename: dbPath, loaded: true,
    exports: { query: async (sql, params) => {
        appels.push({ sql, params });
        if (/INSERT INTO samii_apprentissages_evaluations/i.test(sql)) {
            dernierVerdict = params[8];
            return [{
            id: appels.filter(x => /INSERT INTO samii_apprentissages_evaluations/i.test(x.sql)).length, mission_id: params[2], source: params[3], agent_source_id: params[4],
            controles: JSON.parse(params[6]), score: params[7], verdict: params[8],
            validation_humaine: "en_attente", resume: params[9],
        }];
        }
        if (/UPDATE samii_apprentissages_evaluations/i.test(sql)) {
            if (dernierVerdict !== "conforme" || !/verdict = 'conforme'/.test(sql) || approved) return [];
            approved = true;
            return [{ id: 41, mission_id: "analyse", validation_humaine: "approuve" }];
        }
        if (/INSERT INTO samii_methodes_validees/i.test(sql)) return approved ? [{ id: 81, evaluation_id: 2, titre: params[3], statut: "active" }] : [];
        if (/FROM samii_methodes_validees/i.test(sql)) return [{ id: 81, statut: "active" }];
        if (/UPDATE samii_methodes_validees/i.test(sql)) return [{ id: params[0], statut: "retiree" }];
        return [];
    }},
};
const apprentissage = require(path.join(root, "services/agentLearning"));
(async () => {
    const resultat = { synthese: "ok", plan: ["étape 1"] };
    const e = await apprentissage.evaluerResultat({
        userId: "u1", workspaceId: "w1", missionId: "analyse", source: "externe",
        agentSourceId: "agent-7",
        criteres: [{ champ: "synthese" }, { champ: "plan" }, { champ: "sources" }],
        resultat,
    });
    assert.strictEqual(e.score, 67);
    assert.strictEqual(e.verdict, "a_revoir");
    assert(!JSON.stringify(appels[0].params).includes("étape 1"), "le résultat brut ne doit pas être persisté");
    await assert.rejects(apprentissage.approuverEvaluation({ userId: "u1", workspaceId: "w1", evaluationId: 2, approuver: true }), /non conforme/);
    const ok = await apprentissage.evaluerResultat({
        userId: "u1", workspaceId: "w1", missionId: "analyse", source: "interne",
        criteres: [{ champ: "synthese" }, { champ: "plan" }], resultat,
    });
    assert.strictEqual(ok.verdict, "conforme");
    await assert.rejects(apprentissage.enregistrerMethode({
        userId: "u1", workspaceId: "w1", evaluationId: 2,
        methode: { titre: "x", domaine: "x", declencheur: "x", procedure: ["x"], limites: ["x"] },
        confirmationSansDonneesPrivees: false,
    }), /Confirme/);
    const revue = await apprentissage.approuverEvaluation({ userId: "u1", workspaceId: "w1", evaluationId: 2, approuver: true });
    assert.strictEqual(revue.validation_humaine, "approuve");
    const methode = await apprentissage.enregistrerMethode({
        userId: "u1", workspaceId: "w1", evaluationId: 2,
        methode: { titre: "Analyse fiable", domaine: "analyse",
            declencheur: "Avant une analyse stratégique",
            procedure: ["Vérifier les sources", "Comparer les hypothèses"],
            limites: ["Ne pas inventer les chiffres"], tags: ["qualité"] },
        confirmationSansDonneesPrivees: true,
    });
    assert.strictEqual(methode.statut, "active");
    assert.match(appels.find(x => /INSERT INTO samii_methodes_validees/.test(x.sql)).sql, /validation_humaine = 'approuve'/);
    await apprentissage.listerMethodes({ userId: "u1", workspaceId: "w1" });
    await apprentissage.retirerMethode({ userId: "u1", workspaceId: "w1", methodeId: 81 });
    assert.throws(() => apprentissage.normaliserCriteres([{ champ: "x" }, { champ: "x" }]), /dupliqué/);
    await assert.rejects(apprentissage.evaluerResultat({
        userId: "u1", workspaceId: "w1", missionId: "analyse", source: "inconnue",
        criteres: [{ champ: "x" }], resultat: {},
    }), /Source d'évaluation/);
    console.log("✅ Apprentissage contrôlé : contrôles structurels, validation humaine, provenance, méthodes sans données brutes.");
})().catch(err => { console.error(err); process.exit(1); });
