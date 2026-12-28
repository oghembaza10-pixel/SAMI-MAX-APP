const assert = require("assert");
const { sessionValide, autoriserSession, autoriserSalon } = require("../services/socketAccess");

let verifs = 0;
function verifier(ok, message) {
    verifs++;
    assert.ok(ok, message);
}

const session = {
    loggedIn: true,
    userId: "user-123",
    email: "marchand@example.test",
    workspaceId: "ws-123",
    shop: "boutique-123",
    typeCompte: "marchand",
};
const workspace = {
    workspaceId: "ws-123",
    owner: "marchand@example.test",
    ownerEmail: "marchand@example.test",
    agenceId: null,
    actif: true,
};
const workspaceService = {
    async getById(id) { return id === "ws-123" ? workspace : null; },
    appartientA(w, email) { return w.ownerEmail === email; },
};
const db = {
    async query(sql, params) {
        if (sql.includes("SELECT email")) {
            return [{ email: "marchand@example.test", communaute: "samii" }];
        }
        if (sql.includes("FROM utilisateurs")) {
            return [{ telephone: params[0] === "user-123" ? "0550123456" : null }];
        }
        if (sql.includes("FROM livreurs")) {
            return params[0] === "user-123" ? [{ id: "user-123" }] : [];
        }
        return [];
    },
};

(async () => {
    verifier(sessionValide(session), "une session authentifiée complète doit être valide");
    verifier(!sessionValide({ loggedIn: true, userId: "user-123" }),
        "une session sans email ne doit pas être valide");
    verifier(!sessionValide({ loggedIn: false, userId: "user-123", email: "a@b.test" }),
        "une session déconnectée doit être refusée");
    verifier(await autoriserSession(session, { db, communaute: "samii" }),
        "le compte actif de la communauté du service peut ouvrir Socket.IO");
    verifier(!(await autoriserSession(session, { db, communaute: "coindudigital" })),
        "un compte SAMII ne peut pas ouvrir Socket.IO sur le service partenaire");
    const dbCompteInconnu = { async query() { return []; } };
    verifier(!(await autoriserSession(session, { db: dbCompteInconnu, communaute: "samii" })),
        "un identifiant de session absent ou supprimé en base doit être refusé");

    verifier(await autoriserSalon("user-123", session, { workspaceService, db }),
        "un utilisateur peut recevoir ses propres notifications");
    verifier(!(await autoriserSalon("user-999", session, { workspaceService, db })),
        "un utilisateur ne peut pas écouter les notifications d'un autre compte");

    verifier(await autoriserSalon("ws-123", session, { workspaceService, db }),
        "le propriétaire peut rejoindre son workspace actif");
    verifier(!(await autoriserSalon("ws-999", session, { workspaceService, db })),
        "un identifiant de workspace arbitraire doit être refusé");
    verifier(!(await autoriserSalon("ws-123", { ...session, workspaceId: "ws-autre" }, { workspaceService, db })),
        "un workspace différent de celui de la session doit être refusé");

    const mauvaisWorkspaceService = {
        ...workspaceService,
        appartientA() { return false; },
    };
    verifier(!(await autoriserSalon("ws-123", session, { workspaceService: mauvaisWorkspaceService, db })),
        "un workspace dont l'appartenance échoue doit être refusé");

    verifier(await autoriserSalon("boutique-123", session, { workspaceService, db }),
        "la room boutique historique de la session reste autorisée");
    verifier(await autoriserSalon("0550123456", session, { workspaceService, db }),
        "le client peut rejoindre uniquement son propre salon téléphone");
    verifier(!(await autoriserSalon("0660998877", session, { workspaceService, db })),
        "un numéro appartenant à un autre compte doit être refusé");

    verifier(await autoriserSalon("livreurs-online", session, { workspaceService, db }),
        "un livreur actif et en ligne peut écouter les demandes");
    const dbSansLivreur = {
        async query(sql) {
            if (sql.includes("FROM utilisateurs")) return [{ telephone: "0550123456" }];
            return [];
        },
    };
    verifier(!(await autoriserSalon("livreurs-online", session, { workspaceService, db: dbSansLivreur })),
        "un compte qui n'est pas livreur ne peut pas rejoindre le salon livreurs");

    verifier(!(await autoriserSalon("salon-invente", session, { workspaceService, db })),
        "tout salon non répertorié doit être refusé");
    verifier(!(await autoriserSalon("ws-123", null, { workspaceService, db })),
        "une connexion sans session doit être refusée");
    verifier(!(await autoriserSalon("   ", session, { workspaceService, db })),
        "un nom de salon vide doit être refusé");
    verifier(!(await autoriserSalon("x".repeat(201), session, { workspaceService, db })),
        "un nom de salon trop long doit être refusé");

    console.log(`✅ ${verifs} vérifications Socket.IO réussies.`);
})().catch((err) => {
    console.error("❌ Tests Socket.IO :", err);
    process.exitCode = 1;
});
