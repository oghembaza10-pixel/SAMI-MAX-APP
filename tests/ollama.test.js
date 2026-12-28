// OLLAMA — tests du connecteur HTTP local (sans dépendance à un serveur réel)
const assert = require("assert");
const servicePath = require.resolve("../services/ollama");
delete require.cache[servicePath];
const ollama = require("../services/ollama");

(async () => {
    const originalFetch = global.fetch;
    try {
        console.log("── La configuration utilise Qwen3 4B par défaut ──");
        assert.strictEqual(ollama.configuration().model, "qwen3:4b");
        assert.strictEqual(ollama.configuration().baseUrl, "http://127.0.0.1:11434");

        console.log("── Ollama valide le prompt ──");
        let r = await ollama.generate("");
        assert.strictEqual(r.success, false);
        assert.match(r.error, /prompt/i);

        console.log("── Ollama transforme une réponse API en résultat SAMII ──");
        let appel;
        global.fetch = async (url, options) => {
            appel = { url, options };
            return { ok: true, json: async () => ({ model: "qwen3:4b", response: "Bonjour SAMII", done: true, eval_count: 12 }) };
        };
        r = await ollama.generate("Dis bonjour", { system: "Tu es SAMII." });
        assert.strictEqual(r.success, true);
        assert.strictEqual(r.response, "Bonjour SAMII");
        assert.strictEqual(r.model, "qwen3:4b");
        assert.match(appel.url, /127\.0\.0\.1:11434\/api\/generate$/);
        const payload = JSON.parse(appel.options.body);
        assert.strictEqual(payload.stream, false);
        assert.strictEqual(payload.model, "qwen3:4b");
        assert.match(payload.system, /français/i);
        assert.match(payload.system, /Tu es SAMII/);

        console.log("── Une erreur HTTP est signalée proprement ──");
        global.fetch = async () => ({ ok: false, status: 404, text: async () => "model not found" });
        r = await ollama.generate("test");
        assert.strictEqual(r.success, false);
        assert.match(r.error, /404/);

        console.log("── L'état vérifie la présence de l'instance et du modèle ──");
        global.fetch = async () => ({ ok: true, json: async () => ({ models: [{ name: "qwen3:4b" }] }) });
        r = await ollama.verifierConnexion();
        assert.strictEqual(r.disponible, true);
        assert.strictEqual(r.modeleInstalle, true);

        console.log("── Une panne réseau ne fait pas tomber SAMII ──");
        global.fetch = async () => { throw new Error("connexion refusée"); };
        r = await ollama.generate("test");
        assert.strictEqual(r.success, false);
        assert.match(r.error, /inaccessible/i);

        console.log("── Les agents gardent Gemini par défaut ──");
        const baseAgents = require("../engines/social/agents/base");
        const gemini = require("../services/geminiService");
        const ancienChat = gemini.chat;
        const ancienneGeneration = ollama.generate;
        const ancienUrl = process.env.OLLAMA_BASE_URL;
        let appelsGemini = 0;
        gemini.chat = async () => { appelsGemini++; return { type: "text", text: "Réponse Gemini" }; };
        ollama.generate = async () => ({ success: true, response: "Réponse Qwen" });
        try {
            let texte = await baseAgents.demander("Analyse", { workspaceId: "test-agent" });
            assert.strictEqual(texte, "Réponse Gemini");
            assert.strictEqual(appelsGemini, 1);

            console.log("── Qwen exige une autorisation interne explicite ──");
            await assert.rejects(
                () => baseAgents.demander("Analyse", { moteur: "ollama" }),
                /non autorisé/i
            );

            console.log("── Qwen local sert uniquement du texte sur boucle locale ──");
            delete process.env.OLLAMA_BASE_URL;
            texte = await baseAgents.demander("Analyse", {
                moteur: "ollama", ollamaLocalAutorise: true,
            });
            assert.strictEqual(texte, "Réponse Qwen");
            assert.strictEqual(appelsGemini, 1);

            console.log("── Une URL Ollama distante est refusée ──");
            process.env.OLLAMA_BASE_URL = "https://example.invalid";
            await assert.rejects(
                () => baseAgents.demander("Analyse", {
                    moteur: "ollama", ollamaLocalAutorise: true,
                }),
                /Ollama distant refusé/i
            );
        } finally {
            gemini.chat = ancienChat;
            ollama.generate = ancienneGeneration;
            if (ancienUrl === undefined) delete process.env.OLLAMA_BASE_URL;
            else process.env.OLLAMA_BASE_URL = ancienUrl;
        }

        console.log("\\n✅ ollama : connecteur et pont agent vérifiés");
    } catch (error) {
        console.error("❌ ollama :", error.message);
        process.exitCode = 1;
    } finally {
        global.fetch = originalFetch;
    }
})();
