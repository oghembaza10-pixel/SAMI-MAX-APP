// ==========================================================================
// SAMII OS — GMAIL, AU NIVEAU DU FIL DE DISCUSSION
// ==========================================================================
//
// POURQUOI UN FICHIER DE PLUS, À CÔTÉ DE services/google.js
//
// services/google.js sait déjà lire et envoyer, et il marche — il n'est pas
// touché ici. Mais ses deux fonctions ne savent pas faire ce qu'un secrétaire
// doit faire, et pour des raisons précises :
//
//   listRecentEmails()  demande "format: metadata" et ne garde que
//                       From/Subject/Date + le snippet. On ne peut pas rédiger
//                       une réponse sur un extrait de 100 caractères, et il ne
//                       rend ni threadId ni Message-ID.
//
//   sendEmail()         écrit l'objet en clair dans l'en-tête et n'envoie
//                       aucun en-tête de fil. Deux conséquences mesurables :
//                       un objet accentué arrive en mojibake (un en-tête MIME
//                       ne transporte que de l'ASCII — RFC 2047), et la
//                       réponse s'affiche comme un message NEUF chez le
//                       destinataire au lieu de se ranger sous sa question.
//
// Pour un client qui attend un devis, une réponse qui ouvre un fil parallèle
// avec un objet illisible, c'est pire que pas de réponse.
//
// ── LES PORTÉES DONT CE FICHIER DÉPEND ───────────────────────────────────
//
// Lecture : gmail.readonly — accordée.
// Envoi   : gmail.send     — accordée.
//
// Ce qui N'EST PAS accordé, et qu'on ne tente donc jamais : gmail.compose /
// gmail.modify. On ne peut pas créer un brouillon dans la boîte, ni marquer un
// message comme lu. Le brouillon vit donc ailleurs (voir services/secretaire.js),
// et la boîte n'est jamais modifiée — ce fichier ne fait que LIRE et ENVOYER.
// ==========================================================================
const axiosBase = require("axios");
const google    = require("./google");

const axios = axiosBase.create({ timeout: 20000 });
const API   = "https://gmail.googleapis.com/gmail/v1/users/me";

// ── L'OBJET, ENCODÉ COMME UN EN-TÊTE MIME L'EXIGE ────────────────────────
//
// RFC 2047. Un mot encodé ne doit pas dépasser 75 caractères, donc un objet
// long se découpe en plusieurs mots encodés séparés par un retour + espace.
// On découpe par CARACTÈRE et non par octet : couper au milieu d'un caractère
// multi-octets produirait un losange noir à l'écran du destinataire.
function objetEncode(sujet) {
    const texte = String(sujet || "");
    if (/^[\x20-\x7E]*$/.test(texte)) return texte;   // ASCII pur : rien à faire

    const morceaux = [];
    let courant = "";
    for (const caractere of texte) {
        // 30 octets -> 40 caractères en base64, plus les 12 du gabarit
        // "=?UTF-8?B??=" : on reste sous les 75 imposés.
        if (Buffer.byteLength(courant + caractere, "utf8") > 30) {
            morceaux.push(courant);
            courant = caractere;
        } else {
            courant += caractere;
        }
    }
    if (courant) morceaux.push(courant);

    return morceaux
        .map((m) => "=?UTF-8?B?" + Buffer.from(m, "utf8").toString("base64") + "?=")
        .join("\r\n ");
}

// Le corps part en base64 avec le jeu annoncé, pour la même raison que
// l'objet : un "é" envoyé brut dans un message déclaré en ASCII arrive cassé.
// RFC 2045 veut des lignes d'au plus 76 caractères.
function corpsEncode(corps) {
    return Buffer.from(String(corps || ""), "utf8")
        .toString("base64")
        .replace(/(.{76})/g, "$1\r\n");
}

function base64url(texte) {
    return Buffer.from(texte, "utf8")
        .toString("base64")
        .replace(/\+/g, "-")
        .replace(/\//g, "_")
        .replace(/=+$/, "");
}

// ── LIRE UN MESSAGE EN ENTIER ────────────────────────────────────────────
//
// Le corps d'un message Gmail n'est pas à un endroit fixe : un message simple
// le porte dans payload.body, un message avec pièce jointe ou en HTML+texte le
// range dans payload.parts, parfois imbriqué sur plusieurs niveaux. On descend
// donc l'arbre en préférant le texte brut, et on retombe sur le HTML nettoyé
// s'il n'y a que ça — beaucoup d'expéditeurs n'envoient plus que du HTML.
function extraireCorps(payload) {
    if (!payload) return "";

    const decoder = (donnees) =>
        Buffer.from(String(donnees).replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");

    const trouver = (noeud, type) => {
        if (!noeud) return "";
        if (noeud.mimeType === type && noeud.body?.data) return decoder(noeud.body.data);
        for (const enfant of noeud.parts || []) {
            const trouve = trouver(enfant, type);
            if (trouve) return trouve;
        }
        return "";
    };

    const brut = trouver(payload, "text/plain");
    if (brut) return brut.trim();

    const html = trouver(payload, "text/html");
    if (html) {
        return html
            .replace(/<style[\s\S]*?<\/style>/gi, " ")
            .replace(/<script[\s\S]*?<\/script>/gi, " ")
            .replace(/<br\s*\/?>/gi, "\n")
            .replace(/<\/p>/gi, "\n")
            .replace(/<[^>]+>/g, " ")
            .replace(/&nbsp;/g, " ")
            .replace(/&amp;/g, "&")
            .replace(/&lt;/g, "<")
            .replace(/&gt;/g, ">")
            .replace(/&quot;/g, '"')
            .replace(/&#39;/g, "'")
            .replace(/[ \t]+/g, " ")
            .replace(/\n{3,}/g, "\n\n")
            .trim();
    }
    return "";
}

// Un en-tête From vaut "Jean Dupont <jean@exemple.com>" ou juste l'adresse.
// On a besoin de l'adresse seule pour répondre, et du nom pour s'adresser à
// quelqu'un par son prénom.
function analyserExpediteur(from) {
    const texte = String(from || "");
    const avecNom = texte.match(/^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/);
    if (avecNom) {
        return { nom: avecNom[1].trim(), email: avecNom[2].trim().toLowerCase() };
    }
    const nue = texte.trim().toLowerCase();
    return { nom: "", email: nue };
}

// Renvoie les messages de la boîte avec tout ce qu'il faut pour en rédiger
// une réponse qui se range au bon endroit.
//
// `requete` est la syntaxe de recherche Gmail. Par défaut : non lus, et pas
// ceux qu'on s'est envoyés à soi-même — sans ce second filtre, le secrétaire
// propose de répondre aux messages qu'il vient lui-même d'envoyer.
async function messagesAttendus(workspaceId, { max = 10, requete = "is:unread -from:me" } = {}) {
    const token = await google.getValidAccessToken(workspaceId);
    if (!token) return { connecte: false, messages: [] };

    const entetes = { Authorization: `Bearer ${token}` };

    try {
        const liste = await axios.get(`${API}/messages`, {
            headers: entetes,
            params: { maxResults: max, labelIds: "INBOX", q: requete },
        });

        const messages = [];
        for (const { id } of liste.data.messages || []) {
            const detail = await axios.get(`${API}/messages/${id}`, {
                headers: entetes,
                params: { format: "full" },
            });

            const brutes = detail.data.payload?.headers || [];
            const entete = (nom) =>
                brutes.find((h) => h.name.toLowerCase() === nom.toLowerCase())?.value || "";

            const expediteur = analyserExpediteur(entete("From"));
            messages.push({
                id,
                threadId    : detail.data.threadId,
                messageIdRfc: entete("Message-ID"),
                references  : entete("References"),
                de          : entete("From"),
                deNom       : expediteur.nom,
                deEmail     : expediteur.email,
                sujet       : entete("Subject"),
                date        : entete("Date"),
                extrait     : detail.data.snippet || "",
                corps       : extraireCorps(detail.data.payload),
            });
        }
        return { connecte: true, messages };
    } catch (err) {
        console.error("❌ gmailFil.messagesAttendus :", err.response?.data || err.message);
        return { connecte: true, messages: [], erreur: true };
    }
}

// Relit un seul message. Sert au moment de la validation : le clic ne
// transporte que l'identifiant du message, et c'est ici qu'on retrouve à qui
// répondre et dans quel fil. On ne fait jamais confiance au clic pour ça.
async function unMessage(workspaceId, messageId) {
    const token = await google.getValidAccessToken(workspaceId);
    if (!token) return null;
    try {
        const detail = await axios.get(`${API}/messages/${messageId}`, {
            headers: { Authorization: `Bearer ${token}` },
            params : { format: "full" },
        });
        const brutes = detail.data.payload?.headers || [];
        const entete = (nom) =>
            brutes.find((h) => h.name.toLowerCase() === nom.toLowerCase())?.value || "";
        const expediteur = analyserExpediteur(entete("From"));
        return {
            id          : messageId,
            threadId    : detail.data.threadId,
            messageIdRfc: entete("Message-ID"),
            references  : entete("References"),
            de          : entete("From"),
            deNom       : expediteur.nom,
            deEmail     : expediteur.email,
            sujet       : entete("Subject"),
            corps       : extraireCorps(detail.data.payload),
        };
    } catch (err) {
        console.error("❌ gmailFil.unMessage :", err.response?.data || err.message);
        return null;
    }
}

// ── RÉPONDRE DANS LE FIL ─────────────────────────────────────────────────
//
// Trois choses font qu'une réponse se range sous la question au lieu d'ouvrir
// un fil parallèle, et il faut les TROIS :
//
//   In-Reply-To / References  ce que lisent les clients mail (Outlook, Apple
//                             Mail, Thunderbird) pour rattacher le message.
//   threadId dans l'appel     ce que lit Gmail lui-même.
//   un objet qui commence     convention universelle ; sans "Re:", certains
//   par "Re:"                 clients refusent de regrouper.
//
// N'en poser que deux sur trois donne un rattachement qui marche chez
// l'expéditeur et pas chez le destinataire — le genre de panne qu'on ne voit
// jamais depuis sa propre boîte.
// La CONSTRUCTION est séparée de l'ENVOI, et exportée. C'est tout ce qui
// décide si la réponse se rangera au bon endroit et arrivera lisible ; une
// fonction pure se met à l'épreuve sans réseau, sans jeton et sans toucher à
// une vraie boîte mail. Un test qui devrait appeler Gmail pour vérifier un
// en-tête ne serait jamais lancé.
function construireReponse(message, corps) {
    const sujetOrigine = String(message.sujet || "").trim();
    const sujet = /^re\s*:/i.test(sujetOrigine) ? sujetOrigine : `Re: ${sujetOrigine}`;

    // References accumule toute la chaîne : celle d'avant, puis le message
    // auquel on répond. C'est ce qui garde un fil de dix échanges d'un seul
    // bloc au lieu de le voir se scinder au bout de trois réponses.
    const chaine = [message.references, message.messageIdRfc].filter(Boolean).join(" ");

    const lignes = [
        `To: ${message.deEmail}`,
        `Subject: ${objetEncode(sujet)}`,
    ];
    if (message.messageIdRfc) lignes.push(`In-Reply-To: ${message.messageIdRfc}`);
    if (chaine)               lignes.push(`References: ${chaine}`);
    lignes.push('Content-Type: text/plain; charset="UTF-8"');
    lignes.push("Content-Transfer-Encoding: base64");
    lignes.push("MIME-Version: 1.0");

    const rfc2822 = lignes.join("\r\n") + "\r\n\r\n" + corpsEncode(corps);

    return {
        rfc2822,
        charge: {
            raw: base64url(rfc2822),
            ...(message.threadId ? { threadId: message.threadId } : {}),
        },
    };
}

async function repondre(workspaceId, message, corps) {
    const token = await google.getValidAccessToken(workspaceId);
    if (!token) return { succes: false, erreur: "Google non connecté." };

    if (!message?.deEmail) return { succes: false, erreur: "Destinataire inconnu." };
    if (!String(corps || "").trim()) return { succes: false, erreur: "Réponse vide." };

    const { charge } = construireReponse(message, corps);

    try {
        const envoi = await axios.post(
            `${API}/messages/send`,
            charge,
            { headers: { Authorization: `Bearer ${token}` } },
        );
        return { succes: true, id: envoi.data?.id, threadId: envoi.data?.threadId };
    } catch (err) {
        const detail = err.response?.data?.error?.message || err.message;
        console.error("❌ gmailFil.repondre :", err.response?.data || err.message);
        return { succes: false, erreur: detail };
    }
}

module.exports = {
    messagesAttendus,
    unMessage,
    repondre,
    // exportés pour que les tests puissent les éprouver sans réseau
    construireReponse,
    objetEncode,
    corpsEncode,
    extraireCorps,
    analyserExpediteur,
};
