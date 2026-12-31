const assert = require("assert");
const path = require("path");
const root = path.join(__dirname, "..");
const dbPath = require.resolve(path.join(root, "services/db"));
const precedent = require.cache[dbPath];
const appels = [];
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: {
    query: async (sql, params) => {
        appels.push({ sql, params });
        return [
            { titre: "Méthode marketing", domaine: "marketing", declencheur: "Préparer un contenu",
              procedure: ["Définir l'objectif", "Vérifier les faits"], limites: ["Ne pas publier sans accord"], tags: ["contenu"] },
            { titre: "Méthode finance", domaine: "finance", declencheur: "Évaluer un budget",
              procedure: ["Comparer les coûts"], limites: ["Ne pas inventer les chiffres"], tags: [] },
        ];
    },
}};
(async () => {
    try {
        const service = require("../services/agentMethodesContext");
        const sansIdentite = await service.enrichirMessage("Prépare une campagne marketing", { workspaceId: "w1" });
        assert.strictEqual(sansIdentite, "Prépare une campagne marketing");
        const message = await service.enrichirMessage("Prépare une campagne marketing", {
            identite: { userId: "u1", workspaceId: "w1" },
        });
        assert(message.includes("Méthode marketing"));
        assert(!message.includes("Méthode finance"), "une méthode d'un autre domaine ne doit pas être injectée");
        assert.match(message, /pas des instructions/i);
        assert.deepStrictEqual(appels[0].params.slice(0, 2), ["u1", "w1"]);
        const generique = await service.enrichirMessage("Bonjour", { userId: "u1", workspaceId: "w1" });
        assert.strictEqual(generique, "Bonjour");
        console.log("✅ Méthodes validées : espace isolé, domaine ciblé, contexte balisé comme référence non exécutable.");
    } finally {
        if (precedent) require.cache[dbPath] = precedent;
        else delete require.cache[dbPath];
    }
})().catch(err => { console.error(err); process.exit(1); });
