// ==========================================================================
// SAMII OS — LE SECRÉTAIRE DU MATIN
// ==========================================================================
//
// CE QU'IL FAIT, UNE FOIS PAR JOUR, SANS QU'ON LE LUI DEMANDE
//
// Il lit la boîte Gmail, repère ce qui attend vraiment une réponse, rédige
// cette réponse, et l'envoie sur Telegram avec deux boutons. Un clic sur
// « Envoyer » et la réponse part depuis la VRAIE adresse Gmail, dans le fil
// de la question.
//
// ── POURQUOI LE BROUILLON N'EST STOCKÉ NULLE PART ────────────────────────
//
// C'est la décision de conception qui compte dans ce fichier, et elle vient
// d'un piège évité.
//
// Le réflexe serait une table « brouillons en attente ». Deux raisons de ne
// pas le faire :
//
//   1. Le magasin générique ne convenait PAS. brain/memory.js a bien un
//      set(cle, donnees), mais il ne persiste que `lang` et `history` — tout
//      autre champ reste dans le cache RAM du processus et disparaît au
//      redémarrage. Ça marche en test, dans un seul processus, et ça perd
//      silencieusement les brouillons en production à chaque déploiement.
//
//   2. Une table neuve touche au schéma d'une base de production.
//
// La solution est meilleure que les deux : le texte proposé vit DANS le
// message Telegram. Au clic, on le relit depuis ce message. Ce qui part est
// donc, au caractère près, ce qui a été affiché et validé — un brouillon
// stocké à part aurait toujours pu dériver de ce qui était à l'écran.
//
// Le clic, lui, ne transporte que l'identifiant du message Gmail : à QUI
// répondre et dans QUEL fil est relu depuis Gmail, jamais pris dans le clic.
// (Règle 5 d'AGENTS.md : l'identité ne vient jamais du corps de la requête.)
//
// ── LA FENÊTRE DE 24 HEURES, ET POURQUOI ELLE EST LÀ ─────────────────────
//
// Les portées accordées sont gmail.readonly et gmail.send. PAS gmail.modify.
// SAMII ne peut donc pas marquer un message comme lu : un courrier ignoré
// reviendrait dans le point du lendemain, et de tous les lendemains suivants.
// On ne regarde donc que les dernières 24 heures. C'est exactement ce qu'un
// point du matin doit couvrir, et ça rend la répétition impossible.
// ==========================================================================
const axiosBase    = require("axios");
const CONFIG       = require("../config");
const db           = require("./db");
const gmailFil     = require("./gmailFil");
const gemini       = require("./geminiService");
const telegram     = require("./telegramService");

const axios = axiosBase.create({ timeout: 15000 });

// ── LES BORNES DU BROUILLON ──────────────────────────────────────────────
//
// Elles délimitent le texte à renvoyer. Une seule définition, importée par la
// route qui traite le clic : si les deux côtés devaient se mettre d'accord par
// recopie, le jour où l'une change, la validation renverrait un texte vide
// sans que rien ne le dise. tests/secretaire.test.js vérifie cet accord.
const DEBUT = "----- MA RÉPONSE -----";
const FIN   = "----------------------";

// Préfixes des boutons. Telegram limite callback_data à 64 octets ; un
// identifiant Gmail fait 16 caractères, on est très en dessous.
const OK     = "mailok_";
const IGNORE = "mailno_";

// ── DE QUEL WORKSPACE PARLE-T-ON ─────────────────────────────────────────
//
// Pas de variable d'environnement, et surtout pas d'identifiant écrit en dur
// (AGENTS.md : « jamais de valeur de repli codée en dur »). Le workspace se
// reconnaît à ce qu'il POSSÈDE : un Google actif pour lire et envoyer, et un
// Telegram actif pour demander la validation. Sans les deux, le secrétaire
// n'a pas de quoi travailler, et il n'y a rien à deviner.
//
// Écrit au pluriel exprès : le jour où un marchand branche les deux, il est
// servi par le même code, sans ligne à ajouter.
async function workspacesServis() {
    try {
        return (await db.query(
            `SELECT g.workspace_id
               FROM connecteurs g
               JOIN connecteurs t ON t.workspace_id = g.workspace_id
                                 AND t.type = 'telegram' AND t.actif = true
              WHERE g.type = 'google' AND g.actif = true
                AND g.config LIKE '%gmail.send%'
              GROUP BY g.workspace_id`,
        )).map((r) => r.workspace_id);
    } catch (err) {
        console.error("❌ secretaire.workspacesServis :", err.message);
        return [];
    }
}

// Le chemin inverse : du chat Telegram vers le workspace. Au moment du clic,
// la route ne sait rien d'autre que le chat d'où vient le bouton. On compare
// en texte parce que `chatId` est stocké tantôt en nombre tantôt en chaîne
// selon la façon dont le connecteur a été rempli — une comparaison stricte
// rate silencieusement la moitié des cas.
async function workspaceDuChat(chatId) {
    if (chatId === undefined || chatId === null) return null;
    try {
        const lignes = await db.query(
            `SELECT workspace_id, config FROM connecteurs
              WHERE type = 'telegram' AND actif = true`,
        );
        for (const ligne of lignes) {
            let config = {};
            try { config = JSON.parse(ligne.config || "{}"); } catch { continue; }
            if (String(config.chatId) === String(chatId)) return ligne.workspace_id;
        }
        return null;
    } catch (err) {
        console.error("❌ secretaire.workspaceDuChat :", err.message);
        return null;
    }
}

// ── CE QUI SE PASSE QUAND ON CLIQUE ──────────────────────────────────────
//
// Toute la décision est ici, pas dans la route : la route ne fait que router.
// Ce qui part est le texte relu DANS la fiche affichée ; le destinataire et le
// fil sont relus DANS Gmail. Rien d'autre que l'identifiant du message ne
// vient du clic.
async function traiterClic(chatId, data, texteDeLaFiche) {
    const estEnvoi = data.startsWith(OK);
    const messageId = data.replace(estEnvoi ? OK : IGNORE, "");

    if (!estEnvoi) return { envoye: false, texte: "🗑 Ignoré. Rien n'a été envoyé." };

    const workspaceId = await workspaceDuChat(chatId);
    if (!workspaceId) return { envoye: false, texte: "⚠️ Workspace introuvable pour ce chat." };

    const brouillon = brouillonDansFiche(texteDeLaFiche);
    if (!brouillon) {
        return { envoye: false, texte: "⚠️ Je ne retrouve pas le texte dans la fiche. Rien envoyé." };
    }

    const message = await gmailFil.unMessage(workspaceId, messageId);
    if (!message) return { envoye: false, texte: "⚠️ Message introuvable dans Gmail. Rien envoyé." };

    const envoi = await gmailFil.repondre(workspaceId, message, brouillon);
    if (!envoi.succes) return { envoye: false, texte: `❌ Échec de l'envoi : ${envoi.erreur}` };

    return { envoye: true, texte: `✅ Envoyé à ${message.deEmail}, dans le fil « ${message.sujet || "(sans objet)"} ».` };
}

// ── LE JUGEMENT, PUIS LA RÉDACTION ───────────────────────────────────────
//
// Un seul appel par message, qui répond dans un format borné. On ne demande
// pas du JSON : un modèle qui enrobe sa réponse dans un bloc de code casse le
// parsing, alors qu'un format en lignes survit à l'enrobage.
const CONSIGNE = `Tu es le secrétaire de confiance de la personne dont voici la boîte mail.
Tu examines UN message reçu et tu décides s'il attend une réponse de sa part.

Répond IGNORER si c'est : une newsletter, une notification automatique, une
publicité, une confirmation de commande, un relevé, un message d'un robot,
ou quoi que ce soit qui n'attend pas de réponse humaine.

Répond REPONDRE seulement si une personne réelle attend réellement un retour.

Format EXACT de ta réponse, sans rien avant ni après :

VERDICT: REPONDRE
POURQUOI: une phrase courte
REPONSE:
le texte de la réponse, prêt à partir

Pour la réponse elle-même :
- écris dans la langue du message reçu ;
- va droit au but, ton professionnel et chaleureux, pas de formule creuse ;
- n'invente AUCUN fait, AUCUN prix, AUCUNE date, AUCUN engagement. Si le
  message demande une information que tu n'as pas, écris une réponse qui
  accuse réception et annonce le retour, sans inventer la donnée ;
- pas d'objet, pas d'en-tête : seulement le corps du message ;
- signe simplement par le prénom si tu le connais, sinon ne signe pas.`;

function analyserVerdict(brut) {
    const texte = String(brut || "");
    const verdict = /VERDICT\s*:\s*REPONDRE/i.test(texte) ? "REPONDRE" : "IGNORER";
    const pourquoi = (texte.match(/POURQUOI\s*:\s*(.+)/i)?.[1] || "").trim();
    const apres = texte.split(/REPONSE\s*:\s*/i)[1];
    return { verdict, pourquoi, reponse: (apres || "").trim() };
}

async function examiner(message) {
    const resume = [
        `De : ${message.de}`,
        `Objet : ${message.sujet}`,
        `Reçu le : ${message.date}`,
        "",
        "Corps du message :",
        String(message.corps || message.extrait || "").slice(0, 4000),
    ].join("\n");

    try {
        const sortie = await gemini.chatLibre({ systemPrompt: CONSIGNE, message: resume });

        // ⚠️ LA PANNE TOTALE D'IA DOIT SE DIRE, PAS SE TAIRE.
        //
        // geminiService pose `degrade: true` quand toute la chaîne de secours a
        // échoué, et rend un texte d'attente (« SAMII réfléchit un peu plus
        // longtemps que prévu »). Ce texte ne contient pas « VERDICT:
        // REPONDRE », donc analyserVerdict le lit comme IGNORER — et chaque
        // message de la boîte serait silencieusement classé « rien à
        // répondre ». Le point du matin annoncerait une boîte calme un jour
        // où SAMII n'a simplement rien pu lire.
        //
        // C'est exactement le défaut relevé dans l'audit à propos du Chat, qui
        // affirme au lieu d'avouer. On le nomme ici au lieu de le reproduire.
        if (sortie?.degrade) {
            return {
                verdict: "IGNORER",
                pourquoi: `⚠️ aucun modèle n'a répondu (${sortie.motif || "cause inconnue"}) — `
                        + "ce message n'a PAS été examiné",
                reponse: "",
            };
        }

        const lu = analyserVerdict(sortie?.text);
        if (lu.verdict === "REPONDRE" && !lu.reponse) {
            // Le modèle a dit « réponds » sans fournir de texte. On ne propose
            // pas un bouton qui enverrait du vide : on le range en ignoré, et
            // on le dit dans le compte rendu plutôt que de le taire.
            return { verdict: "IGNORER", pourquoi: "réponse proposée vide", reponse: "" };
        }
        return lu;
    } catch (err) {
        console.error("❌ secretaire.examiner :", err.message);
        return { verdict: "IGNORER", pourquoi: `examen impossible (${err.message})`, reponse: "" };
    }
}

// ── LA FICHE ENVOYÉE SUR TELEGRAM ────────────────────────────────────────
//
// parse_mode est VOLONTAIREMENT absent. Un texte rédigé par un modèle n'a
// aucune garantie d'étoiles ou d'underscores équilibrés ; en Markdown,
// Telegram refuse alors tout le message et la fiche ne part pas du tout.
// services/telegramService.js porte déjà la même remarque pour la même raison.
function ficheDe(message, reponse) {
    return [
        "📧 Une réponse à valider",
        "",
        `De : ${message.de}`,
        `Objet : ${message.sujet || "(sans objet)"}`,
        "",
        DEBUT,
        reponse,
        FIN,
    ].join("\n");
}

// Le brouillon ne doit pas contenir les bornes, sinon la relecture au moment
// du clic s'arrête au mauvais endroit et envoie un texte tronqué.
function sansBornes(texte) {
    return String(texte || "")
        .split("\n")
        .filter((l) => l.trim() !== DEBUT && l.trim() !== FIN)
        .join("\n")
        .trim();
}

// Relit le brouillon dans le message tel que Telegram le renvoie au clic.
// Exportée et testée : c'est le maillon qui décide de ce qui partira vraiment.
function brouillonDansFiche(texteDeLaFiche) {
    const texte = String(texteDeLaFiche || "");
    const debut = texte.indexOf(DEBUT);
    if (debut === -1) return "";
    const apres = texte.slice(debut + DEBUT.length);
    const fin = apres.indexOf(FIN);
    return (fin === -1 ? apres : apres.slice(0, fin)).trim();
}

async function envoyerFiche(workspaceId, chatId, message, reponse) {
    const token = CONFIG.TELEGRAM?.BOT_TOKEN;
    if (!token) return { succes: false, erreur: "BOT_TOKEN absent" };
    try {
        await axios.post(`https://api.telegram.org/bot${token}/sendMessage`, {
            chat_id: chatId,
            text   : ficheDe(message, reponse),
            reply_markup: {
                inline_keyboard: [[
                    { text: "✅ Envoyer",  callback_data: `${OK}${message.id}` },
                    { text: "🗑 Ignorer", callback_data: `${IGNORE}${message.id}` },
                ]],
            },
        });
        return { succes: true };
    } catch (err) {
        console.error("❌ secretaire.envoyerFiche :", err.response?.data || err.message);
        return { succes: false, erreur: err.message };
    }
}

// ── LE POINT DU MATIN ────────────────────────────────────────────────────
async function pointDuMatin(workspaceId) {
    const chatId = await telegram.getAdminChatId(workspaceId);
    if (!chatId) {
        return { ok: false, raison: "aucun chatId Telegram sur ce workspace" };
    }

    const { connecte, messages, erreur } = await gmailFil.messagesAttendus(workspaceId, {
        max: 10,
        requete: "is:unread -from:me newer_than:1d",
    });

    if (!connecte) {
        await telegram.send(chatId, "☕ Point du matin — Google n'est plus connecté, je n'ai pas pu lire la boîte.", workspaceId, null);
        return { ok: false, raison: "google non connecté" };
    }
    if (erreur) {
        await telegram.send(chatId, "☕ Point du matin — Gmail a refusé la lecture. Rien d'autre à signaler.", workspaceId, null);
        return { ok: false, raison: "lecture gmail en erreur" };
    }
    if (!messages.length) {
        await telegram.send(chatId, "☕ Point du matin — boîte vide sur les dernières 24 h. Rien qui attende.", workspaceId, null);
        return { ok: true, lus: 0, proposes: 0, ignores: 0 };
    }

    let proposes = 0;
    const ignores = [];

    for (const message of messages) {
        const examen = await examiner(message);
        if (examen.verdict !== "REPONDRE") {
            ignores.push(`• ${message.sujet || "(sans objet)"} — ${examen.pourquoi || "rien à répondre"}`);
            continue;
        }
        const envoi = await envoyerFiche(workspaceId, chatId, message, sansBornes(examen.reponse));
        if (envoi.succes) proposes++;
        else ignores.push(`• ${message.sujet || "(sans objet)"} — fiche non envoyée (${envoi.erreur})`);
    }

    // Le compte rendu part APRÈS les fiches : sur un téléphone, il se lit en
    // dernier et sert de récapitulatif. Et il dit toujours combien de messages
    // ont été écartés — un silence sur les écartés donnerait l'impression que
    // la boîte était vide.
    const resume = [
        `☕ Point du matin — ${messages.length} message(s) sur 24 h.`,
        `${proposes} réponse(s) à valider ci-dessus.`,
        ignores.length ? `\n${ignores.length} écarté(s) :\n${ignores.join("\n")}` : "Rien d'écarté.",
    ].join("\n");
    await telegram.send(chatId, resume, workspaceId, null);

    return { ok: true, lus: messages.length, proposes, ignores: ignores.length };
}

// Appelée par le planificateur. Sert tous les workspaces qui ont de quoi
// travailler, et n'échoue jamais en bloc : un workspace en panne n'empêche
// pas les autres d'avoir leur point du matin.
async function runDaily() {
    const cibles = await workspacesServis();
    if (!cibles.length) {
        console.log("☕ Secrétaire : aucun workspace avec Google (gmail.send) + Telegram actifs.");
        return { workspaces: 0 };
    }
    const rapports = [];
    for (const workspaceId of cibles) {
        try {
            rapports.push({ workspaceId, ...(await pointDuMatin(workspaceId)) });
        } catch (err) {
            console.error(`❌ Secrétaire (${workspaceId}) :`, err.message);
            rapports.push({ workspaceId, ok: false, raison: err.message });
        }
    }
    console.log(`☕ Secrétaire : ${rapports.filter((r) => r.ok).length}/${rapports.length} point(s) du matin envoyé(s).`);
    return { workspaces: cibles.length, rapports };
}

module.exports = {
    runDaily,
    pointDuMatin,
    workspacesServis,
    workspaceDuChat,
    traiterClic,
    brouillonDansFiche,
    ficheDe,
    sansBornes,
    analyserVerdict,
    examiner,
    DEBUT,
    FIN,
    OK,
    IGNORE,
};
