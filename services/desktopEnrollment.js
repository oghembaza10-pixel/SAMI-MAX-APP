// ==========================================================================
// SAMII OS — ENRÔLEMENT ET IDENTITÉ DES APPAREILS DESKTOP
// ==========================================================================
// Les secrets ne sont jamais conservés en clair :
// - code court : empreinte SHA-256, usage unique, durée de vie de 5 minutes ;
// - jeton appareil : empreinte SHA-256, révocable, durée de vie de 90 jours.
// Le domaine du service fournit toujours la communauté. Elle ne vient jamais
// du navigateur ni du client Desktop.
// ==========================================================================

const crypto = require("crypto");
const { sessionValide, autoriserSession } = require("./socketAccess");

const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const DUREE_JETON_JOURS = 90;

function empreinte(secret) {
    return crypto.createHash("sha256").update(String(secret)).digest("hex");
}

function nouveauCode() {
    const octets = crypto.randomBytes(10);
    const brut = Array.from(octets, (octet) => ALPHABET[octet & 31]).join("");
    return brut.slice(0, 5) + "-" + brut.slice(5);
}

function normaliserCode(code) {
    if (typeof code !== "string") return "";
    const normalise = code.toUpperCase().replace(/[\s-]/g, "");
    return /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{10}$/.test(normalise) ? normalise : "";
}

function communauteValide(communaute) {
    return typeof communaute === "string" && /^[a-z0-9-]{1,64}$/.test(communaute);
}

async function creerEnrolement({ db, session, communaute, workspaceService, nomAppareil }) {
    if (!sessionValide(session)) return { ok: false, status: 401, error: "Session invalide." };
    if (!db || !communauteValide(communaute)) return { ok: false, status: 503, error: "Service indisponible." };
    if (!(await autoriserSession(session, { db, communaute }))) {
        return { ok: false, status: 403, error: "Compte inactif ou communauté non autorisée." };
    }

    const nom = typeof nomAppareil === "string" ? nomAppareil.trim().slice(0, 80) : "";
    if (!nom) return { ok: false, status: 400, error: "Donne un nom à cet appareil." };

    const workspaceId = session.workspaceId ? String(session.workspaceId) : null;
    if (workspaceId) {
        try {
            const workspace = await workspaceService?.getById(workspaceId);
            if (!workspace || workspace.actif === false
                || !workspaceService?.appartientA(workspace, session.email, session)) {
                return { ok: false, status: 403, error: "Ce QG ne t'appartient pas." };
            }
        } catch {
            return { ok: false, status: 503, error: "Vérification du QG impossible." };
        }
    }

    const code = nouveauCode();
    const rows = await db.query(
        `INSERT INTO desktop_enrollments
            (user_id, workspace_id, community_slug, device_name, code_hash, expires_at)
         SELECT u.id, $2, $3, $4, $5, NOW() + INTERVAL '5 minutes'
           FROM utilisateurs u
          WHERE u.id = $1
            AND lower(u.email) = lower($6)
            AND u.actif = TRUE
            AND COALESCE(u.statut_acces, 'actif') = 'actif'
            AND COALESCE(u.communaute, 'samii') = $3
         RETURNING id, expires_at`,
        [session.userId, workspaceId, communaute, nom, empreinte(code.replace("-", "")), session.email],
    );
    if (!rows.length) return { ok: false, status: 403, error: "Compte non autorisé." };

    return { ok: true, code, expiresAt: rows[0].expires_at, enrollmentId: rows[0].id };
}

async function echangerCode({ db, code, communaute }) {
    const normalise = normaliserCode(code);
    if (!normalise) return { ok: false, status: 400, error: "Code invalide." };
    if (!db?.transaction || !communauteValide(communaute)) {
        return { ok: false, status: 503, error: "Service indisponible." };
    }

    const jeton = crypto.randomBytes(32).toString("base64url");
    const resultat = await db.transaction(async (q) => {
        // UPDATE atomique : deux clients qui présentent le même code ne
        // peuvent pas tous les deux le consommer.
        const enrollments = await q(
            `UPDATE desktop_enrollments e
                SET consumed_at = NOW()
               FROM utilisateurs u
              WHERE e.user_id = u.id
                AND e.code_hash = $1
                AND e.consumed_at IS NULL
                AND e.expires_at > NOW()
                AND e.community_slug = $2
                AND COALESCE(u.communaute, 'samii') = $2
                AND u.actif = TRUE
                AND COALESCE(u.statut_acces, 'actif') = 'actif'
              RETURNING e.user_id, e.workspace_id, e.community_slug, e.device_name`,
            [empreinte(normalise), communaute],
        );
        if (!enrollments.length) return null;

        const enrollment = enrollments[0];
        const appareils = await q(
            `INSERT INTO desktop_devices
                (user_id, workspace_id, community_slug, device_name,
                 token_hash, token_prefix, capabilities, last_seen_at)
             VALUES ($1, $2, $3, $4, $5, $6, '{}'::text[], NOW())
             RETURNING id`,
            [
                enrollment.user_id,
                enrollment.workspace_id,
                enrollment.community_slug,
                enrollment.device_name,
                empreinte(jeton),
                jeton.slice(0, 10),
            ],
        );
        if (!appareils.length) throw new Error("Création de l'appareil impossible.");
        return { id: appareils[0].id, userId: enrollment.user_id,
            workspaceId: enrollment.workspace_id, deviceName: enrollment.device_name };
    });

    if (!resultat) return { ok: false, status: 400, error: "Code expiré, déjà utilisé ou non reconnu." };
    return { ok: true, token: jeton, device: resultat, expiresInDays: DUREE_JETON_JOURS };
}

async function listerAppareils({ db, userId, communaute }) {
    if (!userId || !communauteValide(communaute)) return [];
    return db.query(
        `SELECT id, device_name, token_prefix, capabilities, last_seen_at,
                created_at, revoked_at
           FROM desktop_devices
          WHERE user_id = $1 AND community_slug = $2
          ORDER BY created_at DESC`,
        [userId, communaute],
    );
}

async function revoquerAppareil({ db, id, userId, communaute }) {
    if (!/^\d{1,18}$/.test(String(id || "")) || !userId || !communauteValide(communaute)) return false;
    const rows = await db.query(
        `UPDATE desktop_devices
            SET revoked_at = NOW(), updated_at = NOW()
          WHERE id = $1 AND user_id = $2 AND community_slug = $3
            AND revoked_at IS NULL
          RETURNING id`,
        [String(id), userId, communaute],
    );
    return rows.length > 0;
}

async function verifierJeton({ db, token, communaute, workspaceService }) {
    if (typeof token !== "string" || token.length < 40 || token.length > 100
        || !communauteValide(communaute)) return null;
    const rows = await db.query(
        `SELECT d.id, d.user_id, d.workspace_id, d.community_slug,
                d.device_name, d.capabilities, u.email, u.type_compte
           FROM desktop_devices d
           JOIN utilisateurs u ON u.id = d.user_id
          WHERE d.token_hash = $1
            AND d.community_slug = $2
            AND d.revoked_at IS NULL
            AND d.created_at > NOW() - INTERVAL '90 days'
            AND COALESCE(u.communaute, 'samii') = $2
            AND u.actif = TRUE
            AND COALESCE(u.statut_acces, 'actif') = 'actif'
          LIMIT 1`,
        [empreinte(token), communaute],
    );
    if (!rows.length) return null;
    if (rows[0].workspace_id) {
        try {
            const workspace = await workspaceService?.getById(rows[0].workspace_id);
            const sessionAppareil = { userId: rows[0].user_id, typeCompte: rows[0].type_compte };
            if (!workspace || workspace.actif === false
                || !workspaceService?.appartientA(workspace, rows[0].email, sessionAppareil)) return null;
        } catch {
            return null;
        }
    }
    await db.query(
        "UPDATE desktop_devices SET last_seen_at = NOW(), updated_at = NOW() WHERE id = $1",
        [rows[0].id],
    );
    return rows[0];
}

module.exports = {
    creerEnrolement,
    echangerCode,
    listerAppareils,
    revoquerAppareil,
    verifierJeton,
    normaliserCode,
    empreinte,
    DUREE_JETON_JOURS,
};
