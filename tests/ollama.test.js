// OLLAMA — tests du connecteur HTTP local (sans dépendance à un serveur réel)
const assert = require("assert");
const servicePath = require.resolve("../services/ollama");
delete require.cache[servicePath];
const ollama = require("../services/ollama");

(async () => {
    const originalFetch = global.fetch;
    try {
        console.log("── Ollama valide le prompt ──");
        let r = await ollama.generate("");
        assert.strictEqual(r.success, false);
        assert.match(r.error, /prompt/i);

        console.log("── Ollama transforme une réponse API en résultat SAMII ──");
        let appel;
        global.fetch = async (url, options) => {
            appel = { url, options };
            return { ok: true, json: async () => ({ model: "qwen2.5:3b", response: "Bonjour SAMII", done: true, eval_count: 12 }) };
        };
        r = await ollama.generate("Dis bonjour", { system: "Tu es SAMII." });
        assert.strictEqual(r.success, true);
        assert.strictEqual(r.response, "Bonjour SAMII");
        assert.strictEqual(r.model, "qwen2.5:3b");
        assert.match(appel.url, /127\.0\.0\.1:11434\/api\/generate$/);
        assert.strictEqual(JSON.parse(appel.options.body).stream, false);

        console.log("── Une erreur HTTP est signalée proprement ──");
        global.fetch = async () => ({ ok: false, status: 404, text: async () => "model not found" });
        r = await ollama.generate("test");
        assert.strictEqual(r.success, false);
        assert.match(r.error, /404/);

        console.log("── L'état vérifie la présence de l'instance et du modèle ──");
        global.fetch = async () => ({ ok: true, json: async () => ({ models: [{ name: "qwen2.5:3b" }] }) });
        r = await ollama.verifierConnexion();
        assert.strictEqual(r.disponible, true);
        assert.strictEqual(r.modeleInstalle, true);

        console.log("── Une panne réseau ne fait pas tomber SAMII ──");
        global.fetch = async () => { throw new Error("connexion refusée"); };
        r = await ollama.generate("test");
        assert.strictEqual(r.success, false);
        assert.match(r.error, /inaccessible/i);

        console.log("\n✅ ollama : 5 groupes de vérifications passés");
    } catch (error) {
        console.error("❌ ollama :", error.message);
        process.exitCode = 1;
    } finally {
        global.fetch = originalFetch;
    }
})();
