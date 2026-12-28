// ==========================================================================
// SAMII OS — AUTORISATION DES SALONS SOCKET.IO
// ==========================================================================
//
// Un navigateur ne choisit jamais librement un salon. Il ne peut rejoindre
// que les salons correspondant à son identité et à ses droits en session.
// Les identifiants de salon restent compatibles avec les émetteurs existants.
//
// Les erreurs de base ferment l'accès : aucune room n'est rejointe si le
// contrôle d'appartenance n'a pas pu être effectué.
// ==========================================================================

const ROOM_MAX = 200;

function sessionValide(session) {
    return Boolean(
        session
        && session.loggedIn === true
        && typeof session.userId === "string"
        && session.userId.trim()
        && typeof session.email === "string"
        && session.email.trim()
    );
}

async function autoriserSession(session, { db, communaute } = {}) {
    if (!sessionValide(session) || !db || !communaute) return false;
    try {
        const lignes = await db.query(
            `SELECT email, COALESCE(communaute, 'samii') AS communaute
               FROM utilisateurs
              WHERE id = $1
                AND actif = TRUE
                AND COALESCE(statut_acces, 'actif') = 'actif'
              LIMIT 1`,
            [session.userId],
        );
        const utilisateur = lignes[0];
        if (!utilisateur) return false;
        const emailSession = String(session.email).trim().toLowerCase();
        const emailBase = String(utilisateur.email || "").trim().toLowerCase();
        return Boolean(emailBase && emailBase === emailSession
            && utilisateur.communaute === communaute);
    } catch (err) {
        console.error("❌ Socket : authentification de session impossible :", err.message);
        return false;
    }
}

async function autoriserSalon(room, session, { workspaceService, db } = {}) {
    if (!sessionValide(session)) return false;
    if (typeof room !== "string" || !room.trim() || room.length > ROOM_MAX) return false;

    const salon = room.trim();
    const userId = session.userId;

    // Les notifications privées sont toujours limitées à l'identifiant
    // présent dans la session serveur, jamais à celui fourni par le navigateur.
    if (salon === userId) return true;

    // Compatibilité avec les anciennes sessions qui portent leur boutique.
    if (session.shop && salon === String(session.shop)) return true;

    // Le QG marchand ne peut rejoindre que le workspace actif de sa session,
    // et son appartenance est revérifiée en base à chaque demande de room.
    if (session.workspaceId && salon === String(session.workspaceId)) {
        try {
            const workspace = await workspaceService?.getById(salon);
            return Boolean(
                workspace
                && workspace.actif !== false
                && workspaceService?.appartientA(workspace, session.email, session)
            );
        } catch (err) {
            console.error("❌ Socket : contrôle workspace impossible :", err.message);
            return false;
        }
    }

    // Le QG client reçoit encore ses notifications par numéro. Le numéro
    // accepté est lu depuis le compte connecté, jamais depuis le navigateur.
    try {
        const lignes = await db.query(
            "SELECT telephone FROM utilisateurs WHERE id = $1 LIMIT 1",
            [userId],
        );
        const telephone = String(lignes[0]?.telephone || "").trim();
        if (telephone && salon === telephone) return true;
    } catch (err) {
        console.error("❌ Socket : contrôle téléphone impossible :", err.message);
        return false;
    }

    // Le salon commun des livreurs est réservé aux livreurs actifs, déjà
    // passés en ligne dans le système. Un compte ordinaire ne peut pas l'écouter.
    if (salon === "livreurs-online") {
        try {
            const lignes = await db.query(
                "SELECT id FROM livreurs WHERE id = $1 AND actif = TRUE AND en_ligne = TRUE LIMIT 1",
                [userId],
            );
            return lignes.length > 0;
        } catch (err) {
            console.error("❌ Socket : contrôle livreur impossible :", err.message);
            return false;
        }
    }

    return false;
}

module.exports = { sessionValide, autoriserSession, autoriserSalon, ROOM_MAX };
