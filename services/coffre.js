// ==========================================================================
// SAMII OS — LE COFFRE : LES JETONS NE DORMENT PLUS EN CLAIR
// ==========================================================================
//
// CE QUI ÉTAIT EN CLAIR, ET CE QUE ÇA VALAIT.
//
// La colonne `connecteurs.config` est du JSON texte. Elle contient, selon le
// connecteur : le jeton de rafraîchissement Google (qui donne accès à TOUTE
// une boîte mail, sans expiration), le jeton d'une page Meta, le jeton d'un
// bot Telegram, la clé d'un transporteur. Tout cela lisible par quiconque
// obtient une lecture de la base.
//
// ── POURQUOI ON NE CHIFFRE PAS LE BLOB ENTIER ─────────────────────────────
//
// C'était mon premier réflexe, et il était faux. Mesuré le 2026-11-28 : HUIT
// requêtes cherchent À L'INTÉRIEUR de ce JSON pour router, avec
// `config LIKE $1` —
//
//   routes/webhook-whatsapp.js   retrouve le workspace par le NUMÉRO qui écrit
//   routes/telegram.js (×4)      retrouve le workspace par le chatId
//   routes/auth-meta.js          par l'identifiant de page
//   routes/webhook-woocommerce.js
//   services/secretaire.js       par la portée gmail.send
//
// Chiffrer le blob les casse toutes, et en SILENCE : un message WhatsApp
// entrant n'irait plus nulle part, sans aucune erreur. Vingt-cinq lectures
// directes de cette colonne existent dans quinze fichiers ; les faire toutes
// passer par un déchiffrement, c'était quinze occasions d'en oublier une.
//
// ── CE QU'ON CHIFFRE DONC : LES VALEURS SECRÈTES, UNE PAR UNE ─────────────
//
// Un chatId n'est pas un secret. Un identifiant de page n'est pas un secret.
// Le risque que l'audit a nommé, c'est « les JETONS sont en clair ».
//
//     {"chatId":"111","refreshToken":"coffre1.aB…"}
//
// Le JSON reste du JSON : lisible, cherchable, et les huit routages marchent
// sans être touchés. Seules les valeurs des clés listées dans
// `CHAMPS_SECRETS` deviennent des enveloppes.
//
// ── ÉCHEC : BRUYANT, JAMAIS SILENCIEUX ───────────────────────────────────
//
// Sans clé, l'écriture se fait EN CLAIR et le dit, fort, à chaque fois. Ce
// n'est pas un repli confortable, c'est un choix mesuré : refuser l'écriture
// casserait toute connexion de connecteur sur un déploiement où la clé n'est
// pas encore posée — donc le jour même de la mise en service. AGENTS.md
// interdit « une valeur de repli sur une clé » parce que « rien ne le
// signale » ; ici, tout le signale. Et dès que la clé existe, chaque écriture
// chiffre.
//
// ── ROTATION ─────────────────────────────────────────────────────────────
//
// Deux variables : la clé courante chiffre et déchiffre, l'ancienne
// déchiffre seulement. On pose la nouvelle, on garde l'ancienne le temps que
// les lignes se réécrivent, puis on la retire. Aucune coupure, aucun grand
// soir.
//
// ── CE QUI N'EST JAMAIS ÉCRIT DANS UN JOURNAL ────────────────────────────
//
// Aucune valeur secrète, aucune clé, ni en clair ni chiffrée. Les messages
// d'erreur de ce fichier nomment le CHAMP et la CAUSE, jamais le contenu.
// ==========================================================================
const crypto = require("crypto");

const ALGO = "aes-256-gcm";
const MARQUE = "coffre1";          // préfixe d'enveloppe, et numéro de format

// Les clés dont la VALEUR est un secret. Comparées en minuscules : les
// connecteurs de ce dépôt écrivent tantôt `botToken`, tantôt `bot_token`.
//
// Ajouter un nom ici suffit à le protéger partout, puisque tout passe par
// `fermerConfig`. En oublier un ne casse rien — ça laisse seulement un
// secret en clair, ce qui est l'état d'avant. Le test tient la liste des
// noms réellement vus en production.
// ⚠️ CE QUI N'EST PAS DANS CETTE LISTE, ET POURQUOI C'EST VÉRIFIÉ.
//
// Aucun champ servant au ROUTAGE ne doit s'y trouver. Les huit requêtes
// `config LIKE` ont été relevées une par une le 2026-11-28, et elles
// cherchent toutes sur un champ non secret :
//
//   chatId          routes/telegram.js (×3)
//   apiId           routes/webhook-whatsapp.js   (identifiant d'instance)
//   phoneNumberId   routes/webhook-whatsapp.js
//   numero          routes/webhook-whatsapp.js
//   sourceUrl       routes/webhook-woocommerce.js
//   pageId/igAccountId  routes/auth-meta.js
//   scope           services/secretaire.js       (gmail.send)
//
// Chiffrer l'un de ceux-là casserait un routage en silence — un message
// WhatsApp entrant ne trouverait plus son workspace. C'est la raison pour
// laquelle `apiId` reste en clair alors que `apiToken`, juste à côté, est
// protégé : l'un identifie, l'autre autorise.
const CHAMPS_SECRETS = [
    "refreshtoken", "accesstoken", "pageaccesstoken", "bottoken", "apitoken",
    "apikey", "apisecret", "clientsecret", "appsecret", "consumersecret",
    "token", "authtoken", "secret", "password", "motdepasse",
    "privatekey", "webhooksecret", "signingsecret",
];

const VARIABLE = "CLE_CONNECTEURS";
const VARIABLE_ANCIENNE = "CLE_CONNECTEURS_ANCIENNE";

function estSecret(nom) {
    return CHAMPS_SECRETS.includes(String(nom || "").toLowerCase());
}

// ── LA CLÉ ───────────────────────────────────────────────────────────────
//
// 32 octets, en base64. On vérifie la LONGUEUR : une clé tronquée produirait
// des enveloppes qu'on ne saurait plus ouvrir, et on ne s'en apercevrait
// qu'au prochain rafraîchissement de jeton — c'est-à-dire trop tard.
function lireCle(variable) {
    const brut = String(process.env[variable] || "").trim();
    if (!brut) return null;
    let octets;
    try {
        octets = Buffer.from(brut, "base64");
    } catch {
        console.error(`❌ coffre : ${variable} n'est pas du base64 valide.`);
        return null;
    }
    if (octets.length !== 32) {
        console.error(
            `❌ coffre : ${variable} fait ${octets.length} octets au lieu de 32. `
            + "Génère-la avec : node -e \"console.log(require('crypto').randomBytes(32).toString('base64'))\"",
        );
        return null;
    }
    return octets;
}

function disponible() {
    return lireCle(VARIABLE) !== null;
}

function estEnveloppe(valeur) {
    return typeof valeur === "string" && valeur.startsWith(`${MARQUE}.`);
}

// ── FERMER ───────────────────────────────────────────────────────────────
//
// Un vecteur d'initialisation ALÉATOIRE par écriture. Le réutiliser avec la
// même clé en GCM ne dégrade pas la confidentialité : il la détruit.
function fermer(valeurClaire) {
    const cle = lireCle(VARIABLE);
    if (!cle) return null;

    const iv = crypto.randomBytes(12);
    const chiffreur = crypto.createCipheriv(ALGO, cle, iv);
    const data = Buffer.concat([
        chiffreur.update(String(valeurClaire), "utf8"),
        chiffreur.final(),
    ]);
    return [MARQUE, iv.toString("base64url"),
        chiffreur.getAuthTag().toString("base64url"),
        data.toString("base64url")].join(".");
}

// ── OUVRIR ───────────────────────────────────────────────────────────────
//
// Essaie la clé courante, puis l'ancienne. Rend `null` si rien n'ouvre — et
// le dit. Un `null` silencieux serait pire que l'enveloppe : l'appelant
// croirait le connecteur vide et redemanderait une connexion.
function ouvrir(valeur) {
    if (!estEnveloppe(valeur)) return valeur;

    const [, ivB64, tagB64, dataB64] = String(valeur).split(".");
    if (!ivB64 || !tagB64 || !dataB64) {
        console.error("❌ coffre : enveloppe mal formée (3 parties attendues).");
        return null;
    }

    for (const variable of [VARIABLE, VARIABLE_ANCIENNE]) {
        const cle = lireCle(variable);
        if (!cle) continue;
        try {
            const dechiffreur = crypto.createDecipheriv(
                ALGO, cle, Buffer.from(ivB64, "base64url"));
            dechiffreur.setAuthTag(Buffer.from(tagB64, "base64url"));
            return Buffer.concat([
                dechiffreur.update(Buffer.from(dataB64, "base64url")),
                dechiffreur.final(),
            ]).toString("utf8");
        } catch {
            // Mauvaise clé ou contenu altéré : on essaie la suivante.
        }
    }

    console.error(
        `❌ coffre : une enveloppe n'a pu être ouverte avec aucune clé connue `
        + `(${VARIABLE}${lireCle(VARIABLE_ANCIENNE) ? `, ${VARIABLE_ANCIENNE}` : ""}). `
        + "Le connecteur concerné va paraître déconnecté.",
    );
    return null;
}

// ── UNE CONFIG ENTIÈRE ───────────────────────────────────────────────────
//
// `fermerConfig` ne touche QUE les champs secrets, et jamais une enveloppe
// déjà fermée : sans ce garde-fou, une sauvegarde qui relit puis réécrit
// chiffrerait deux fois, et la troisième lecture rendrait une enveloppe au
// lieu d'un jeton.
function fermerConfig(config) {
    if (!config || typeof config !== "object") return config;

    const laisses = [];
    const sortie = {};

    for (const [nom, valeur] of Object.entries(config)) {
        if (!estSecret(nom) || valeur === null || valeur === undefined || valeur === "") {
            sortie[nom] = valeur;
            continue;
        }
        if (estEnveloppe(valeur)) { sortie[nom] = valeur; continue; }

        const ferme = fermer(valeur);
        if (ferme) { sortie[nom] = ferme; continue; }

        // Pas de clé : on écrit en clair, et on le DIT. Voir l'en-tête.
        sortie[nom] = valeur;
        laisses.push(nom);
    }

    if (laisses.length) {
        console.warn(
            `⚠️ coffre : ${laisses.join(", ")} ${laisses.length > 1 ? "sont écrits" : "est écrit"} `
            + `EN CLAIR dans la base — ${VARIABLE} n'est pas posée. `
            + "Un jeton de rafraîchissement en clair donne accès au compte sans expiration.",
        );
    }
    return sortie;
}

// Ouvre tous les champs secrets d'une config. Tolérant par construction : un
// champ en clair (ligne d'avant le chiffrement) traverse inchangé, un champ
// chiffré est ouvert. C'est ce qui permet de poser la clé sans migration et
// sans coupure.
// ⚠️ UNE ENVELOPPE QU'ON NE SAIT PAS OUVRIR EST CONSERVÉE TELLE QUELLE, et
// ce détail évite une perte de données irréversible.
//
// Rendre `null` aurait été plus lisible pour l'appelant — mais
// connectorService.save() relit la config, la FUSIONNE avec les nouveaux
// champs, puis réécrit le tout. Un `null` se serait donc propagé par-dessus
// le jeton chiffré et l'aurait EFFACÉ en base. Perdre la clé aurait alors
// voulu dire perdre les jetons, à la première sauvegarde, sans retour
// possible.
//
// En gardant l'enveloppe, le tour reste sans perte : l'appelant reçoit une
// valeur qui ne marchera pas — l'appel Google échoue en `invalid_grant`, et
// services/google.js sait déjà déconnecter le connecteur et l'écrire au
// journal — mais rien n'est détruit, et reposer la bonne clé suffit.
function ouvrirConfig(config) {
    if (!config || typeof config !== "object") return config;
    const sortie = {};
    for (const [nom, valeur] of Object.entries(config)) {
        if (!estEnveloppe(valeur)) { sortie[nom] = valeur; continue; }
        const clair = ouvrir(valeur);
        sortie[nom] = clair === null ? valeur : clair;
    }
    return sortie;
}

// Pour une page d'état ou un journal : ce que le coffre sait faire, sans
// jamais rendre la clé ni un secret.
function etat() {
    return {
        actif: disponible(),
        variable: VARIABLE,
        rotationEnCours: lireCle(VARIABLE_ANCIENNE) !== null,
        champsProteges: CHAMPS_SECRETS.length,
    };
}

module.exports = {
    fermer, ouvrir, estEnveloppe, estSecret,
    fermerConfig, ouvrirConfig,
    disponible, etat,
    CHAMPS_SECRETS, MARQUE, VARIABLE, VARIABLE_ANCIENNE,
};
