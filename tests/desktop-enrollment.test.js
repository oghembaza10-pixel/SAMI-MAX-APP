// DESKTOP BRIDGE — codes à usage unique, jetons hachés et cloisonnement.
const assert = require("assert");
const desktop = require("../services/desktopEnrollment");

const session = {
    loggedIn: true, userId: "u-1", email: "owner@example.test",
    workspaceId: "ws-1", typeCompte: "marchand",
};
const workspace = {
    workspaceId: "ws-1", owner: "owner@example.test",
    ownerEmail: "owner@example.test", actif: true,
};
const workspaceService = {
    async getById(id) { return id === "ws-1" ? workspace : null; },
    appartientA(w, email) { return w.ownerEmail === email; },
};

(async () => {
    let insertEnrollment;
    const dbCreation = {
        async query(sql, params) {
            if (sql.includes("SELECT email")) {
                return [{ email: session.email, communaute: "samii" }];
            }
            if (sql.includes("INSERT INTO desktop_enrollments")) {
                insertEnrollment = { sql, params };
                return [{ id: 7, expires_at: "2026-12-28T12:05:00Z" }];
            }
            return [];
        },
    };

    const creation = await desktop.creerEnrolement({
        db: dbCreation, session, communaute: "samii", workspaceService,
        nomAppareil: "Dynabook L50",
    });
    assert.strictEqual(creation.ok, true);
    assert.match(creation.code, /^[A-HJ-NP-Z2-9]{5}-[A-HJ-NP-Z2-9]{5}$/);
    assert.strictEqual(insertEnrollment.params[0], "u-1");
    assert.strictEqual(insertEnrollment.params[1], "ws-1");
    assert.strictEqual(insertEnrollment.params[2], "samii");
    assert.notStrictEqual(insertEnrollment.params[4], creation.code);
    assert.strictEqual(insertEnrollment.params[4], desktop.empreinte(creation.code.replace("-", "")));

    const sansSession = await desktop.creerEnrolement({
        db: dbCreation, session: null, communaute: "samii", workspaceService,
        nomAppareil: "PC",
    });
    assert.strictEqual(sansSession.status, 401);

    const mauvaiseCommunaute = await desktop.creerEnrolement({
        db: dbCreation, session, communaute: "coindudigital", workspaceService,
        nomAppareil: "PC",
    });
    assert.strictEqual(mauvaiseCommunaute.status, 403);

    const mauvaisWorkspaceService = {
        async getById() { return { ...workspace, ownerEmail: "autre@example.test" }; },
        appartientA() { return false; },
    };
    const workspaceRefuse = await desktop.creerEnrolement({
        db: dbCreation, session, communaute: "samii",
        workspaceService: mauvaisWorkspaceService, nomAppareil: "PC",
    });
    assert.strictEqual(workspaceRefuse.status, 403);

    let codeConsomme = false;
    let appareilInsere;
    const dbEchange = {
        async transaction(work) {
            return work(async (sql, params) => {
                if (sql.includes("UPDATE desktop_enrollments")) {
                    if (codeConsomme) return [];
                    codeConsomme = true;
                    assert.strictEqual(params[0], desktop.empreinte(creation.code.replace("-", "")));
                    assert.strictEqual(params[1], "samii");
                    return [{
                        user_id: "u-1", workspace_id: "ws-1",
                        community_slug: "samii", device_name: "Dynabook L50",
                    }];
                }
                if (sql.includes("INSERT INTO desktop_devices")) {
                    appareilInsere = params;
                    return [{ id: 42 }];
                }
                return [];
            });
        },
    };
    const echange = await desktop.echangerCode({
        db: dbEchange, code: creation.code.toLowerCase(), communaute: "samii",
    });
    assert.strictEqual(echange.ok, true);
    assert.strictEqual(echange.device.id, 42);
    assert.strictEqual(echange.device.userId, "u-1");
    assert.strictEqual(appareilInsere[0], "u-1");
    assert.strictEqual(appareilInsere[1], "ws-1");
    assert.strictEqual(appareilInsere[4], desktop.empreinte(echange.token));
    assert.strictEqual(appareilInsere[4].includes(echange.token), false);

    const doubleEchange = await desktop.echangerCode({
        db: dbEchange, code: creation.code, communaute: "samii",
    });
    assert.strictEqual(doubleEchange.ok, false, "un code ne peut être consommé qu'une fois");

    const invalide = await desktop.echangerCode({
        db: dbEchange, code: "pas-un-code", communaute: "samii",
    });
    assert.strictEqual(invalide.status, 400);

    let tokenRecherche;
    let majDerniereVue = false;
    const dbJeton = {
        async query(sql, params) {
            if (sql.includes("FROM desktop_devices d")) {
                tokenRecherche = params[0];
                if (params[1] !== "samii") return [];
                return [{
                    id: 42, user_id: "u-1", workspace_id: "ws-1",
                    community_slug: "samii", device_name: "Dynabook L50",
                    capabilities: [], email: "owner@example.test", type_compte: "marchand",
                }];
            }
            if (sql.includes("UPDATE desktop_devices SET last_seen_at")) {
                majDerniereVue = true;
                return [];
            }
            return [];
        },
    };
    const appareil = await desktop.verifierJeton({
        db: dbJeton, token: echange.token, communaute: "samii", workspaceService,
    });
    assert.strictEqual(appareil.id, 42);
    assert.strictEqual(tokenRecherche, desktop.empreinte(echange.token));
    assert.strictEqual(majDerniereVue, true);
    assert.strictEqual(await desktop.verifierJeton({
        db: dbJeton, token: echange.token, communaute: "coindudigital", workspaceService,
    }), null, "un jeton SAMII ne peut pas être utilisé chez une communauté partenaire");
    const appareilSansDroit = await desktop.verifierJeton({
        db: dbJeton, token: echange.token, communaute: "samii",
        workspaceService: { async getById() { return null; }, appartientA() { return false; } },
    });
    assert.strictEqual(appareilSansDroit, null, "le jeton cesse de fonctionner si le droit sur le QG disparaît");

    let revokeParams;
    const dbRevoke = {
        async query(sql, params) {
            revokeParams = params;
            return [{ id: 42 }];
        },
    };
    assert.strictEqual(await desktop.revoquerAppareil({
        db: dbRevoke, id: "42", userId: "u-1", communaute: "samii",
    }), true);
    assert.deepStrictEqual(revokeParams, ["42", "u-1", "samii"]);
    assert.strictEqual(await desktop.revoquerAppareil({
        db: dbRevoke, id: "42 OR 1=1", userId: "u-1", communaute: "samii",
    }), false);

    const liste = await desktop.listerAppareils({
        db: { async query(sql, params) {
            assert.match(sql, /WHERE user_id = \$1 AND community_slug = \$2/);
            assert.deepStrictEqual(params, ["u-1", "samii"]);
            return [{ id: 42, device_name: "Dynabook L50" }];
        } },
        userId: "u-1", communaute: "samii",
    });
    assert.strictEqual(liste.length, 1);

    console.log("✅ Desktop Bridge : enrôlement, usage unique, jetons et révocation vérifiés.");
})().catch((err) => {
    console.error("❌ Desktop Bridge :", err);
    process.exitCode = 1;
});
