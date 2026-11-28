// ==========================================================================
// SAMII OS — LE SECRÉTAIRE DU MATIN, ET CE QUI PART VRAIMENT
// ==========================================================================
//
// CE QUE CETTE SUITE SURVEILLE, ET POURQUOI C'EST CELUI-LÀ
//
// Le secrétaire envoie un email depuis la vraie adresse de quelqu'un. Il y a
// donc exactement deux fautes qui ne se pardonnent pas :
//
//   1. ENVOYER AUTRE CHOSE QUE CE QUI A ÉTÉ VALIDÉ.
//   2. ENVOYER UN MESSAGE ILLISIBLE OU HORS DU FIL.
//
// Tout ce qui suit mesure ces deux-là, et rien d'autre.
//
// ── POURQUOI AUCUN APPEL RÉSEAU ──────────────────────────────────────────
//
// Les deux fautes se décident AVANT l'envoi : dans le texte relu depuis la
// fiche, et dans les en-têtes construits. C'est pour ça que la construction
// du message est une fonction pure, exportée. Une suite qui devrait joindre
// Gmail pour vérifier un en-tête ne serait jamais lancée — et une suite qu'on
// ne lance pas ne protège rien.
//
// AGENTS.md le dit autrement : « tester le comportement, pas le texte du
// code ». On ne relit donc jamais la source ici. On fabrique une fiche, on la
// relit comme Telegram la renverra, on construit un vrai message RFC 2822, et
// on le DÉCODE pour regarder ce qu'un destinataire recevrait.
// ==========================================================================
const path = require("path");
const RACINE = path.join(__dirname, "..");

let verifs = 0;
const echecs = [];
const verifier = (ok, message) => { verifs++; if (!ok) echecs.push(message); };

const gmailFil   = require(path.join(RACINE, "services/gmailFil.js"));
const secretaire = require(path.join(RACINE, "services/secretaire.js"));
const gemini     = require(path.join(RACINE, "services/geminiService.js"));

// Décode un en-tête RFC 2047 pour vérifier qu'il redonne bien l'original.
//
// ⚠️ LA PREMIÈRE VERSION DE CETTE SUITE A CRIÉ À TORT, ET VOICI POURQUOI —
// parce que le prochain qui lit ce fichier tombera dans le même trou.
//
// Un objet accentué un peu long produit PLUSIEURS mots encodés, et un en-tête
// long se replie légitimement sur plusieurs lignes (RFC 5322 : une ligne de
// continuation commence par une espace). La lecture naïve « je cherche la
// ligne qui commence par Subject: » ne voyait donc que le premier morceau et
// accusait l'encodeur d'avoir perdu la fin de l'objet.
//
// Un vrai client mail DÉPLIE d'abord. C'est ce que fait deplier() ci-dessous.
// Et deux mots encodés voisins séparés par une espace se recollent sans cette
// espace — c'est la règle de RFC 2047, sans quoi « très urgent » reviendrait
// avec un blanc en trop au milieu d'un mot.
function deplier(entetes) {
    return String(entetes).replace(/\r\n[ \t]+/g, " ");
}

function decoderEntete(valeur) {
    return String(valeur)
        .replace(/\?=\s+=\?/g, "?==?")
        .replace(/=\?UTF-8\?B\?([^?]*)\?=/gi,
            (_, b64) => Buffer.from(b64, "base64").toString("utf8"));
}

(async () => {
    // ══════════════════════════════════════════════════════════════════════
    // 1. CE QUI PART EST CE QUI A ÉTÉ VALIDÉ
    // ══════════════════════════════════════════════════════════════════════
    //
    // Le brouillon n'est stocké nulle part : il vit dans la fiche Telegram et
    // il est relu au clic. Ce couple de fonctions est donc le seul garant de
    // ce qui sortira. S'il dérive, on envoie à un client un texte que
    // personne n'a lu.
    const message = {
        id: "18f2c9a1b4d5e6f7",
        threadId: "18f2c9a1b4d5e600",
        messageIdRfc: "<CAF=abc123@mail.gmail.com>",
        references: "<ancien-1@mail.com> <ancien-2@mail.com>",
        de: "Inès Mbarga <ines@coindudigital.cm>",
        deNom: "Inès Mbarga",
        deEmail: "ines@coindudigital.cm",
        sujet: "Devis pour 50 cartons — très urgent",
        corps: "Bonjour, j'aurais besoin d'un devis rapidement. Merci !",
    };

    const brouillon = [
        "Bonjour Inès,",
        "",
        "Merci pour votre message. Je prépare le devis et je reviens vers vous",
        "d'ici demain midi.",
        "",
        "Très cordialement,",
    ].join("\n");

    const relu = secretaire.brouillonDansFiche(secretaire.ficheDe(message, brouillon));
    verifier(relu === brouillon,
        "le texte relu dans la fiche n'est pas celui qui y a été mis. C'est la faute la plus " +
        "grave possible ici : on enverrait à un client un message que personne n'a validé.\n" +
        `       attendu : ${JSON.stringify(brouillon)}\n       relu    : ${JSON.stringify(relu)}`);

    // Les accents et les retours à la ligne traversent, eux aussi : un
    // brouillon aplati en une seule ligne arrive illisible.
    verifier(relu.includes("\n") && relu.includes("Inès"),
        "la relecture a perdu les retours à la ligne ou les accents du brouillon");

    // Une fiche sans bornes ne doit RIEN rendre. C'est ce qui empêche un
    // message quelconque du chat de devenir un email si son identifiant
    // ressemblait à un bouton.
    verifier(secretaire.brouillonDansFiche("un message ordinaire, sans bornes") === "",
        "un texte sans bornes rend quelque chose au lieu de rien : n'importe quel message du " +
        "chat pourrait alors partir par email");
    verifier(secretaire.brouillonDansFiche("") === "",
        "une fiche vide rend quelque chose au lieu de rien");

    // Et un brouillon qui CONTIENT les bornes ne doit pas tronquer le reste.
    // Sans ce nettoyage, un modèle qui recopie la borne coupe la réponse en
    // deux et on envoie une phrase à moitié.
    const piege = `Bonjour,\n${secretaire.FIN}\nla suite compte aussi.`;
    const releve = secretaire.brouillonDansFiche(
        secretaire.ficheDe(message, secretaire.sansBornes(piege)));
    verifier(releve.includes("la suite compte aussi"),
        "un brouillon contenant une borne est tronqué : la fin de la réponse est perdue, et " +
        "le client reçoit une phrase coupée");

    // ══════════════════════════════════════════════════════════════════════
    // 2. LE MESSAGE CONSTRUIT EST LISIBLE ET DANS LE FIL
    // ══════════════════════════════════════════════════════════════════════
    const { rfc2822, charge } = gmailFil.construireReponse(message, brouillon);
    const entetes = rfc2822.split("\r\n\r\n")[0];
    const corpsEncode64 = rfc2822.split("\r\n\r\n").slice(1).join("\r\n\r\n");
    const ligne = (nom) =>
        deplier(entetes).split("\r\n")
            .find((l) => l.toLowerCase().startsWith(nom.toLowerCase() + ":")) || "";

    // ── L'OBJET SURVIT AUX ACCENTS ────────────────────────────────────────
    //
    // Un en-tête MIME ne transporte que de l'ASCII. L'objet de ce test en
    // contient trois (« très urgent » et le tiret long) : écrit en clair, il
    // arriverait en mojibake — et c'est la première chose que voit le client.
    const objetLu = decoderEntete(ligne("Subject").replace(/^Subject:\s*/i, ""));
    verifier(objetLu === `Re: ${message.sujet}`,
        `l'objet reconstruit est « ${objetLu} » au lieu de « Re: ${message.sujet} » : ` +
        "l'encodage RFC 2047 est faux, le destinataire verra des caractères cassés");

    verifier(!/[^\x00-\x7F]/.test(entetes),
        "les en-têtes contiennent des caractères non-ASCII écrits en clair : c'est exactement " +
        "ce que RFC 2047 interdit, et ce qui produit le mojibake chez le destinataire");

    // ── AUCUN MOT ENCODÉ NE DÉPASSE 75 CARACTÈRES (RFC 2047) ──────────────
    //
    // ⚠️ MESURÉ SUR UN OBJET LONG, ET C'EST TOUT L'INTÉRÊT. La première
    // version de cette suite n'éprouvait cette règle que sur l'objet ci-dessus
    // (39 caractères) : encodé d'un seul bloc il faisait 70 caractères, donc
    // il PASSAIT même sans découpe. Supprimer la découpe ne faisait rien
    // crier — la mutation était muette, et la règle n'était pas gardée.
    //
    // Un objet accentué de cette longueur-là est banal : « Re: » plus le sujet
    // d'un client qui s'explique un peu.
    const objetLong = "Devis détaillé pour cinquante cartons à livrer à Douala très rapidement";
    const long = gmailFil.construireReponse({ ...message, sujet: objetLong }, "ok");
    const entetesLongs = long.rfc2822.split("\r\n\r\n")[0];
    const motsEncodes = entetesLongs.match(/=\?UTF-8\?B\?[^?]*\?=/gi) || [];

    verifier(motsEncodes.length >= 2,
        `un objet de ${objetLong.length} caractères accentués tient en ${motsEncodes.length} ` +
        "mot(s) encodé(s) : la découpe ne se déclenche pas, donc la limite de 75 n'est " +
        "garantie que par chance sur les objets courts");

    for (const mot of [...motsEncodes, ...(entetes.match(/=\?UTF-8\?B\?[^?]*\?=/gi) || [])]) {
        verifier(mot.length <= 75,
            `un mot encodé fait ${mot.length} caractères (maximum 75 selon RFC 2047) : ` +
            "certains serveurs le replieront au mauvais endroit et l'objet arrivera cassé");
    }

    // Et l'objet long se relit quand même en entier : une découpe qui perd un
    // morceau serait pire que pas de découpe du tout.
    const objetLongLu = decoderEntete(
        deplier(entetesLongs).split("\r\n")
            .find((l) => /^Subject:/i.test(l)).replace(/^Subject:\s*/i, ""));
    verifier(objetLongLu === `Re: ${objetLong}`,
        `l'objet long se relit « ${objetLongLu} » : la découpe en plusieurs mots encodés perd ` +
        "ou altère une partie du sujet");

    // ── « Re: » N'EST PAS DOUBLÉ ──────────────────────────────────────────
    const dejaRe = gmailFil.construireReponse({ ...message, sujet: "Re: Devis" }, "ok");
    const objetDejaRe = decoderEntete(
        deplier(dejaRe.rfc2822).split("\r\n")
            .find((l) => /^Subject:/i.test(l)).replace(/^Subject:\s*/i, ""));
    verifier(objetDejaRe === "Re: Devis",
        `répondre à un message déjà préfixé donne « ${objetDejaRe} » : les « Re: » s'empilent ` +
        "à chaque échange et l'objet devient illisible au bout de trois réponses");

    // ── LE RATTACHEMENT AU FIL, LES TROIS CONDITIONS ──────────────────────
    //
    // Il en faut TROIS, et n'en poser que deux donne un rattachement qui
    // marche dans sa propre boîte et pas chez le destinataire — donc une
    // panne qu'on ne voit jamais soi-même.
    verifier(ligne("In-Reply-To").includes(message.messageIdRfc),
        "In-Reply-To ne porte pas le Message-ID d'origine : la réponse ouvrira un fil " +
        "parallèle chez le destinataire au lieu de se ranger sous sa question");

    const references = ligne("References");
    verifier(references.includes("<ancien-1@mail.com>") && references.includes(message.messageIdRfc),
        "References ne cumule pas la chaîne existante ET le message auquel on répond : un fil " +
        "de plusieurs échanges se scindera en morceaux");

    verifier(charge.threadId === message.threadId,
        "threadId n'est pas transmis à l'API : Gmail lui-même ne rangera pas la réponse dans " +
        "le fil, même si les en-têtes sont bons");

    // ── LE CORPS ARRIVE INTACT ────────────────────────────────────────────
    const corpsRecu = Buffer.from(corpsEncode64.replace(/\r\n/g, ""), "base64").toString("utf8");
    verifier(corpsRecu === brouillon,
        "le corps décodé n'est pas le brouillon validé : ce que le destinataire lira diffère " +
        `de ce qui a été approuvé.\n       reçu : ${JSON.stringify(corpsRecu)}`);

    verifier(/charset="UTF-8"/i.test(entetes) && /Content-Transfer-Encoding:\s*base64/i.test(entetes),
        "le jeu de caractères ou l'encodage n'est pas annoncé : un accent dans la réponse " +
        "arrivera cassé même si le corps est correct");

    // RFC 2045 : lignes d'au plus 76 caractères dans un corps base64.
    verifier(corpsEncode64.split("\r\n").every((l) => l.length <= 76),
        "une ligne du corps base64 dépasse 76 caractères (RFC 2045) : des serveurs stricts " +
        "replient ou rejettent le message");

    // ── L'ADRESSE DU DESTINATAIRE ─────────────────────────────────────────
    verifier(ligne("To").includes(message.deEmail) && !ligne("To").includes("<Inès"),
        "To ne contient pas l'adresse seule : répondre à « Nom <adresse> » recopié tel quel " +
        "échoue dès que le nom porte un accent");

    // base64url, sinon l'API refuse la charge.
    verifier(!/[+/=]/.test(charge.raw),
        "le message encodé contient +, / ou = : ce n'est pas du base64url et l'API Gmail " +
        "rejettera l'envoi");

    // ══════════════════════════════════════════════════════════════════════
    // 3. ON NE RÉPOND PAS N'IMPORTE QUOI, NI À N'IMPORTE QUI
    // ══════════════════════════════════════════════════════════════════════
    //
    // Les garde-fous de l'envoi, éprouvés sans réseau : on remplace le jeton
    // par une doublure, et chaque refus se déclenche AVANT le moindre appel.
    const google = require(path.join(RACINE, "services/google.js"));
    const vraiJeton = google.getValidAccessToken;

    google.getValidAccessToken = async () => null;
    const sansGoogle = await gmailFil.repondre("WS-test", message, "texte");
    // ⚠️ ON VÉRIFIE LA RAISON, PAS SEULEMENT L'ÉCHEC. La première version se
    // contentait de « succes === false » — et cette assertion était CREUSE :
    // la garde retirée, l'envoi partait pour de vrai, Gmail le refusait, et le
    // catch rendait succes:false. Même verdict, tout autre chemin, mutation
    // muette. Un refus avant tout appel ne se distingue d'un appel raté que
    // par ce qu'il DIT.
    verifier(sansGoogle.succes === false && /non connect/i.test(sansGoogle.erreur || ""),
        "sans jeton Google, l'envoi n'est pas refusé AVANT l'appel : la réponse rendue est " +
        `« ${sansGoogle.erreur} », ce qui veut dire qu'un appel a été tenté à vide`);

    google.getValidAccessToken = async () => "jeton-de-doublure";
    const sansDestinataire = await gmailFil.repondre("WS-test", { ...message, deEmail: "" }, "texte");
    verifier(sansDestinataire.succes === false && /destinataire/i.test(sansDestinataire.erreur),
        "un message sans adresse d'expéditeur part quand même : l'appel serait fait à vide");

    const videBlanc = await gmailFil.repondre("WS-test", message, "   \n  ");
    verifier(videBlanc.succes === false && /vide/i.test(videBlanc.erreur),
        "une réponse composée d'espaces est envoyée : le client reçoit un email vide signé " +
        "de la part de quelqu'un qui ne l'a pas écrit");

    google.getValidAccessToken = vraiJeton;

    // ══════════════════════════════════════════════════════════════════════
    // 4. LE TRI : CE QUI ATTEND UNE RÉPONSE, ET CE QUI N'EN ATTEND PAS
    // ══════════════════════════════════════════════════════════════════════
    const repondre = secretaire.analyserVerdict(
        "VERDICT: REPONDRE\nPOURQUOI: un client demande un devis\nREPONSE:\nBonjour,\nvoici.");
    verifier(repondre.verdict === "REPONDRE" && repondre.reponse === "Bonjour,\nvoici.",
        "le verdict REPONDRE ou son texte n'est pas correctement relu : soit on perd des " +
        "réponses à proposer, soit on propose un bouton qui enverrait du vide");
    verifier(repondre.pourquoi === "un client demande un devis",
        "la raison du verdict n'est pas relue : le compte rendu du matin n'expliquera rien");

    const ignorer = secretaire.analyserVerdict("VERDICT: IGNORER\nPOURQUOI: newsletter");
    verifier(ignorer.verdict === "IGNORER" && ignorer.reponse === "",
        "une newsletter est classée comme à répondre : chaque matin se remplit de boutons " +
        "inutiles et le signal se noie");

    // ── UNE PANNE TOTALE D'IA NE DOIT PAS PASSER POUR UNE BOÎTE CALME ─────
    //
    // geminiService pose `degrade: true` quand toute la chaîne de secours a
    // échoué, et rend un texte d'attente. Ce texte ne contient pas
    // « VERDICT: REPONDRE » : sans lecture du drapeau, CHAQUE message serait
    // classé « rien à répondre », et le point du matin annoncerait une boîte
    // calme un jour où SAMII n'a rien pu lire du tout.
    //
    // C'est le défaut relevé dans l'audit à propos du Chat — affirmer au lieu
    // d'avouer. On vérifie ici qu'il n'est pas reproduit.
    const geminiReel = gemini.chatLibre;
    gemini.chatLibre = async () => ({
        degrade: true, motif: "quota épuisé sur toutes les clés",
        text: "SAMII réfléchit un peu plus longtemps que prévu, réessaie dans une minute.",
    });
    const enPanne = await secretaire.examiner({ de: "Client <c@x.com>", sujet: "Devis", corps: "Bonjour" });
    gemini.chatLibre = geminiReel;

    verifier(enPanne.verdict === "IGNORER" && enPanne.reponse === "",
        "en panne totale d'IA, une réponse est quand même proposée : elle serait rédigée à partir " +
        "du texte d'attente de SAMII et envoyée à un client");

    verifier(/pas été examiné/i.test(enPanne.pourquoi) && /quota épuisé/.test(enPanne.pourquoi),
        `en panne totale d'IA, la raison annoncée est « ${enPanne.pourquoi} » : elle doit dire que ` +
        "le message n'a PAS été examiné, et pourquoi. Sinon le point du matin range le courrier " +
        "en « rien à répondre » et on croit sa boîte calme alors que rien n'a été lu");

    // Un modèle qui n'obéit pas au format ne doit PAS produire un envoi.
    // Le défaut penche du côté sûr : en cas de doute, on ne répond pas.
    const horsFormat = secretaire.analyserVerdict("Je pense qu'il faudrait répondre à ce monsieur.");
    verifier(horsFormat.verdict === "IGNORER",
        "une sortie hors format est comprise comme « répondre » : le défaut doit tomber du " +
        "côté sûr, sinon un modèle bavard déclenche des envois");

    // ══════════════════════════════════════════════════════════════════════
    // 5. LIRE UN MESSAGE : LE CORPS N'EST JAMAIS AU MÊME ENDROIT
    // ══════════════════════════════════════════════════════════════════════
    const b64 = (t) => Buffer.from(t, "utf8").toString("base64")
        .replace(/\+/g, "-").replace(/\//g, "_");

    verifier(gmailFil.extraireCorps({ mimeType: "text/plain", body: { data: b64("Texte simple é") } })
             === "Texte simple é",
        "un message simple n'est pas lu : le secrétaire rédigerait sur un extrait de 100 " +
        "caractères au lieu du message entier");

    // Le cas réel le plus courant : multipart/alternative imbriqué.
    verifier(gmailFil.extraireCorps({
        mimeType: "multipart/mixed",
        parts: [{
            mimeType: "multipart/alternative",
            parts: [
                { mimeType: "text/html",  body: { data: b64("<p>version html</p>") } },
                { mimeType: "text/plain", body: { data: b64("version texte") } },
            ],
        }],
    }) === "version texte",
        "le texte brut imbriqué n'est pas trouvé, ou le HTML lui est préféré : on rédigerait " +
        "une réponse à partir de balises");

    // Beaucoup d'expéditeurs n'envoient QUE du HTML : sans ce repli, leur
    // message est vu comme vide et aucune réponse n'est proposée.
    const seulementHtml = gmailFil.extraireCorps({
        mimeType: "text/html",
        body: { data: b64("<style>p{color:red}</style><p>Bonjour<br>Jean</p>") },
    });
    verifier(seulementHtml.includes("Bonjour") && seulementHtml.includes("Jean")
             && !/[<>]/.test(seulementHtml) && !seulementHtml.includes("color"),
        `un message HTML seul est mal nettoyé (« ${seulementHtml} ») : soit il passe pour vide, ` +
        "soit des balises ou du CSS finissent dans le prompt de rédaction");

    // ── L'ADRESSE SE LIT DANS LES DEUX FORMES ─────────────────────────────
    // L'adresse est écrite en MAJUSCULES à dessein : avec un exemple déjà en
    // minuscules, retirer la normalisation ne changeait rien et la mutation
    // restait muette. Or une adresse non normalisée empêche de reconnaître
    // deux fois le même correspondant.
    const avecNom = gmailFil.analyserExpediteur("Inès Mbarga <Ines@Exemple.CM>");
    verifier(avecNom.email === "ines@exemple.cm" && avecNom.nom === "Inès Mbarga",
        `un expéditeur « Nom <adresse> » est mal découpé (adresse lue : « ${avecNom.email} », ` +
        `nom : « ${avecNom.nom} ») : on répondrait à une adresse invalide, ou on perdrait le ` +
        "prénom pour s'adresser à la personne");

    verifier(gmailFil.analyserExpediteur("Jean@Exemple.COM").email === "jean@exemple.com",
        "une adresse nue n'est pas reconnue ou pas normalisée en minuscules");

    verifier(gmailFil.analyserExpediteur('"Dupont, Jean" <jd@exemple.fr>').email === "jd@exemple.fr",
        "un nom entre guillemets contenant une virgule casse la lecture de l'adresse — c'est " +
        "la forme qu'envoie Outlook");
})().then(() => {
    if (echecs.length) {
        console.log(`\n❌ secrétaire du matin : ${echecs.length} problème(s) sur ${verifs} vérifications\n`);
        for (const e of echecs) console.log(`   • ${e}`);
        console.log("");
        process.exit(1);
    }
    console.log(`✅ secrétaire du matin : ${verifs} vérifications passées`);
}).catch((err) => {
    console.log(`\n❌ secrétaire du matin : la suite n'a pas pu s'exécuter — ${err.message}\n${err.stack}\n`);
    process.exit(1);
});
