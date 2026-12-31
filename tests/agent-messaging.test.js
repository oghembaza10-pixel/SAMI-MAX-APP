const assert = require("assert");
const EventEmitter = require("events");
const https = require("https");

let optionsRecues;
let corpsEnvoye;
let resolutions = 0;
const discoveryPath = require.resolve("../services/agentDiscovery");
require.cache[discoveryPath] = {
    id: discoveryPath, filename: discoveryPath, loaded: true,
    exports: { resoudrePublic: async host => {
        resolutions++;
        assert.strictEqual(host, "agents.example.org");
        return [{ address: "8.8.8.8", family: 4 }];
    } },
};

https.request = (options, callback) => {
    optionsRecues = options;
    const req = new EventEmitter();
    req.end = body => {
        corpsEnvoye = body;
        const parsed = JSON.parse(body);
        const res = new EventEmitter();
        res.statusCode = 200;
        res.setEncoding = () => {};
        callback(res);
        setImmediate(() => {
            res.emit("data", JSON.stringify({
                jsonrpc: "2.0", id: parsed.id,
                result: { message: { parts: [{ text: "Réponse partenaire" }] } },
            }));
            res.emit("end");
        });
    };
    req.destroy = error => req.emit("error", error);
    return req;
};

const messaging = require("../services/agentMessaging");

(async () => {
    assert.throws(() => messaging.texteValide("  "), /vide/);
    assert.throws(() => messaging.texteValide("x".repeat(9000)), /8 Ko/);
    await assert.rejects(
        messaging.envoyer({ agent: { statut: "pending", endpoint_url: "https://agents.example.org/a2a" }, texte: "Salut" }),
        /active-le explicitement/,
    );
    assert.strictEqual(resolutions, 0, "un agent en attente ne doit déclencher aucun appel réseau");

    const result = await messaging.envoyer({
        agent: { id: 12, statut: "active", endpoint_url: "https://agents.example.org/a2a" },
        texte: "Bonjour partenaire",
    });
    assert.strictEqual(result.message, "Réponse partenaire");
    assert.strictEqual(resolutions, 1);
    assert.strictEqual(optionsRecues.method, "POST");
    assert.strictEqual(optionsRecues.headers["A2A-Version"], "1.0");
    assert.strictEqual(optionsRecues.hostname, "agents.example.org");
    let ipEpinglee = null;
    optionsRecues.lookup("agents.example.org", {}, (err, address, family) => {
        assert.ifError(err);
        ipEpinglee = { address, family };
    });
    assert.deepStrictEqual(ipEpinglee, { address: "8.8.8.8", family: 4 });
    const payload = JSON.parse(corpsEnvoye);
    assert.strictEqual(payload.method, "SendMessage");
    assert.strictEqual(payload.params.message.role, "ROLE_USER");
    assert.strictEqual(payload.params.message.parts[0].text, "Bonjour partenaire");
    console.log("✅ A2A sortant : activation obligatoire, DNS revalidé, requête JSON-RPC et réponse vérifiée.");
})().catch(err => { console.error(err); process.exit(1); });
