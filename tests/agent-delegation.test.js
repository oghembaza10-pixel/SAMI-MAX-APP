const assert = require("assert");
const path = require("path");
const root = path.join(__dirname, "..");
const calls = { sent: [], logs: [] };
const storePath = require.resolve(path.join(root, "services/agentsExternesStore"));
const messagingPath = require.resolve(path.join(root, "services/agentMessaging"));
const brainPath = require.resolve(path.join(root, "brain/agents"));
const configPath = require.resolve(path.join(root, "config/agents"));

require.cache[storePath] = { id: storePath, filename: storePath, loaded: true, exports: {
    obtenir: async ({ userId, workspaceId, id }) => {
        calls.lookup = { userId, workspaceId, id };
        return { id, nom: "Partenaire", protocol: "a2a", statut: "active", endpoint_url: "https://agent.example/a2a" };
    },
    journaliserEchange: async (entry) => { calls.logs.push(entry); },
} };
require.cache[messagingPath] = { id: messagingPath, filename: messagingPath, loaded: true, exports: {
    envoyer: async ({ agent, texte }) => {
        calls.sent.push({ agent, texte });
        return { message: "Proposition distante", requestId: "req-1", httpStatus: 200 };
    },
} };
require.cache[brainPath] = { id: brainPath, filename: brainPath, loaded: true, exports: {
    autoriser: ({ missionId }) => missionId === "mission-ok"
        ? { autorise: true, effet: "prepare", mission: { agents: ["analyste"] } }
        : { autorise: false, refus: "niveau insuffisant" },
} };
require.cache[configPath] = { id: configPath, filename: configPath, loaded: true, exports: {
    agent: (id) => id === "analyste" ? { id, interne: true } : null,
} };

const delegation = require(path.join(root, "services/agentDelegation"));

(async () => {
    const base = {
        userId: "u1", workspaceId: "w1", agentId: 9,
        missionId: "mission-ok", agentInterneId: "analyste",
        instruction: "Analyse cette stratégie.", consentementUtilisateur: true,
        contexte: { niveau: "maitre", moteur: "gemini" },
    };
    await assert.rejects(delegation.deleguer({ ...base, consentementUtilisateur: false }), /consentement explicite/);
    await assert.rejects(delegation.deleguer({ ...base, missionId: "mission-refusee" }), /Mission SAMII non autorisée/);
    await assert.rejects(delegation.deleguer({ ...base, agentInterneId: "publisher" }), /ne fait pas partie/);
    await assert.rejects(delegation.deleguer({ ...base, instruction: " " }), /instruction est obligatoire/);

    const resultat = await delegation.deleguer(base);
    assert.strictEqual(calls.lookup.userId, "u1");
    assert.strictEqual(calls.lookup.workspaceId, "w1");
    assert.match(calls.sent[0].texte, /Mission : mission-ok/);
    assert.strictEqual(resultat.ok, true);
    assert.strictEqual(resultat.resultatExterneNonFiable, true);
    assert.strictEqual(resultat.validationInterneRequise, true);
    assert.strictEqual(calls.logs[0].success, true);

    const publieurPath = require.resolve(path.join(root, "brain/agents"));
    require.cache[publieurPath].exports.autoriser = () => ({
        autorise: true, effet: "publie", mission: { agents: ["analyste"] },
    });
    await assert.rejects(delegation.deleguer({ ...base, missionId: "mission-publication" }), /interdite/);

    console.log("✅ Passerelle de délégation : consentement, permissions, cloisonnement et réponse non fiable.");
})().catch(err => { console.error(err); process.exit(1); });
