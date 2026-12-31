// Persistance PostgreSQL des agents tiers — tests isolés sans base réelle.
const assert = require("assert");
const dbPath = require.resolve("../services/db");
const appels = [];
require.cache[dbPath] = {
    id: dbPath, filename: dbPath, loaded: true,
    exports: {
        query: async (sql, params) => {
            appels.push({ sql, params });
            if (/INSERT INTO samii_agents_externes_echanges/i.test(sql)) {
                return [{ id: 99, agent_id: params[0], request_id: params[3], success: params[4], http_status: params[5] }];
            }
            if (/INSERT INTO samii_agents_externes/i.test(sql)) {
                return [{ id: 7, user_id: params[0], nom: params[2], endpoint_url: params[4], statut: "pending" }];
            }
            if (/SELECT .*samii_agents_externes/i.test(sql)) return [];
            if (/UPDATE samii_agents_externes/i.test(sql)) return [{ id: params[2], statut: params[3] }];
            return [];
        },
    },
};

const store = require("../services/agentsExternesStore");
const schema = require("../services/schema");
const carte = {
    name: "Agent partenaire",
    description: "Agent de test",
    version: "2.1.0",
    capabilities: { streaming: false, pushNotifications: false },
    supportedInterfaces: [{
        url: "https://agents.example.org/a2a",
        protocolBinding: "JSONRPC",
        protocolVersion: "1.0",
    }],
    skills: [{ id: "catalogue", name: "Catalogue", description: "Recherche", tags: ["commerce"] }],
};

(async () => {
    assert.strictEqual(store.endpointSecurise("https://agents.example.org/a2a"), "https://agents.example.org/a2a");
    for (const url of ["http://agents.example.org", "https://localhost/a2a", "https://127.0.0.1/a2a",
        "https://user:pass@agents.example.org/a2a", "https://agents.example.org/a2a#fragment", "https://agents.example.org/a2a?token=x"]) {
        assert.throws(() => store.endpointSecurise(url), /HTTPS publique/);
    }
    assert.throws(() => store.carteValide({ ...carte, supportedInterfaces: [] }), /incomplète/);

    await assert.rejects(store.enregistrerCarte({ userId: "user-1", carte }), /Espace SAMII requis/);
    assert.throws(() => store.lister({ userId: "user-1" }), /Espace SAMII requis/);
    assert.strictEqual(await store.obtenir({ userId: "user-1", id: 7 }), null);

    const enregistre = await store.enregistrerCarte({ userId: "user-1", workspaceId: "ws-1", carte });
    assert.strictEqual(enregistre.statut, "pending");
        assert.ok(appels[0].sql.includes("ON CONFLICT (user_id, workspace_id, endpoint_url) DO UPDATE"));
    assert.strictEqual(appels[0].params[0], "user-1");
    assert.strictEqual(appels[0].params[7], JSON.stringify([{ id: "catalogue", name: "Catalogue", description: "Recherche", tags: ["commerce"] }]));
    assert.strictEqual(appels[0].params[8], JSON.stringify({ streaming: false, pushNotifications: false }));

    await store.lister({ userId: "user-1", workspaceId: "ws-1", statut: "pending" });
    assert.match(appels[1].sql, /user_id = \$1 AND workspace_id = \$2 AND statut = \$3/);
    assert.strictEqual(await store.changerStatut({ userId: "user-1", workspaceId: "ws-1", id: 7, statut: "active" }).then(x => x.statut), "active");
        assert.ok(appels[2].sql.includes("WHERE user_id = $1 AND workspace_id = $2 AND id = $3"));
    await assert.rejects(store.changerStatut({ userId: "user-1", workspaceId: "ws-1", id: 7, statut: "trusted" }), /non autorisé/);
    const journal = await store.journaliserEchange({
        userId: "user-1", workspaceId: "ws-1", agentId: 7,
        requestId: "req-1", success: true, httpStatus: 200,
    });
    assert.strictEqual(journal.success, true);
    assert.ok(appels[3].sql.includes("FROM samii_agents_externes a"));
    assert.deepStrictEqual(appels[3].params.slice(0, 3), [7, "user-1", "ws-1"]);
    await store.listerEchanges({ userId: "user-1", workspaceId: "ws-1", agentId: 7 });
    assert.ok(appels[4].sql.includes("e.user_id = $1 AND e.workspace_id = $2 AND e.agent_id = $3"));

    const sql = schema.BLOCS.flatMap(b => b.sql).join("\n");
    assert.match(sql, /CREATE TABLE IF NOT EXISTS samii_agents_externes/);
    assert.match(sql, /CREATE TABLE IF NOT EXISTS samii_agents_externes_echanges/);
    assert(schema.A_VERROUILLER.includes("samii_agents_externes"), "la table doit être protégée par RLS");
    assert(schema.A_VERROUILLER.includes("samii_agents_externes_echanges"), "le journal doit être protégé par RLS");
    console.log("✅ Agents externes PostgreSQL : validation, cloisonnement, persistance et RLS.");
})().catch(err => { console.error(err); process.exit(1); });
