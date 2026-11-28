// ==========================================================================
// SAMII OS — L'ATELIER VIDÉO
// ==========================================================================
//
// CE QUE CET ATELIER FAIT, ET CE QU'IL NE FAIT PAS
//
// Il fait : d'une idée en une phrase, il sort de quoi tourner — un titre, une
// description prête pour YouTube, des hashtags, et un découpage plan par plan
// filmable au téléphone.
//
// Il ne fait PAS la vidéo. Fabriquer des images à partir d'un texte demande
// une API vidéo payante, et il n'y en a aucune de branchée ici. Le dire est
// le minimum : un atelier qui laisserait croire qu'il tourne à votre place
// serait une promesse fausse, et AGENTS.md interdit d'écrire dans les
// commentaires ce qu'on aimerait avoir fait.
//
// Le partage du travail est donc celui-là : SAMII écrit et publie, l'humain
// filme. C'est ce qui est faisable aujourd'hui sans dépenser un centime.
//
// ── POURQUOI UN FORMAT BORNÉ PLUTÔT QUE DU JSON ──────────────────────────
//
// Même raison que pour le secrétaire du matin : un modèle qui enrobe sa
// réponse dans un bloc de code casse un parseur JSON, alors qu'un format en
// lignes survit à l'enrobage. Et quand une section manque, on la rend vide au
// lieu de tout jeter — un titre utilisable vaut mieux qu'une erreur parce que
// les hashtags n'ont pas été produits.
//
// ── LA PORTÉE QUI MANQUE, ET POURQUOI ON LA VÉRIFIE AVANT ────────────────
//
// Mesuré le 2026-11-28 : les deux connecteurs Google de ce compte n'ont pas
// les mêmes autorisations. Celui dont le jeton est VIVANT porte gmail.send,
// calendar, spreadsheets — mais AUCUNE portée YouTube. Celui qui porte
// youtube.upload n'a pas été rafraîchi depuis le 25 août.
//
// Sans la vérification ci-dessous, l'atelier laisserait écrire un script,
// filmer, puis échouerait à l'envoi avec une erreur Google illisible. On
// regarde donc les portées AVANT, et on le dit.
// ==========================================================================
const db     = require("./db");
const gemini = require("./geminiService");
const coffre = require("./coffre");

const PORTEE_ENVOI = "youtube.upload";

// ── PEUT-ON VRAIMENT PUBLIER DEPUIS CE WORKSPACE ? ───────────────────────
//
// On lit les portées STOCKÉES, pas une liste écrite en dur : c'est Google qui
// décide de ce qui a été accordé, et la seule trace fiable est celle que
// routes/auth-google.js a enregistrée au moment du consentement.
async function etatEnvoi(workspaceId) {
    if (!workspaceId) return { peutPublier: false, raison: "aucun espace de travail dans la session" };
    try {
        const lignes = await db.query(
            `SELECT config FROM connecteurs
              WHERE type = 'google' AND actif = true AND workspace_id = $1`,
            [workspaceId]);

        if (!lignes.length) return { peutPublier: false, raison: "Google n'est pas connecté sur cet espace" };

        let config = {};
        // On ouvre le coffre : `refreshToken` est chiffré en base, et c'est sa
        // PRÉSENCE qu'on vérifie plus bas. `scope`, lui, reste en clair —
        // c'est un champ de routage, pas un secret.
        try {
            config = coffre.ouvrirConfig(JSON.parse(lignes[0].config || "{}"));
        } catch { /* config illisible */ }

        const portees = String(config.scope || "");
        if (!config.refreshToken) {
            return { peutPublier: false, raison: "le connecteur Google n'a pas de jeton renouvelable" };
        }
        if (!portees.includes(PORTEE_ENVOI)) {
            return {
                peutPublier: false,
                raison: "ce compte Google n'a pas accordé l'autorisation d'envoyer sur YouTube "
                      + "(portée youtube.upload). Il faut reconnecter Google en la demandant.",
            };
        }
        return { peutPublier: true, raison: "" };
    } catch (err) {
        console.error("❌ atelierVideo.etatEnvoi :", err.message);
        return { peutPublier: false, raison: `vérification impossible (${err.message})` };
    }
}

// ── LA CONSIGNE ──────────────────────────────────────────────────────────
const CONSIGNE = `Tu prépares une vidéo courte, filmable au téléphone, par une seule
personne, sans équipe et sans budget. Ton public : des commerçants et
entrepreneurs d'Afrique francophone.

Réponds EXACTEMENT dans ce format, sans rien avant ni après :

TITRE: un titre court, concret, qui donne envie de cliquer sans mentir
ACCROCHE: la première phrase à dire, celle des trois premières secondes
DESCRIPTION:
le texte de description, 3 à 5 lignes, utile même sans la vidéo
HASHTAGS: cinq à huit mots-dièse séparés par des espaces
PLANS:
1. (durée) ce qu'on VOIT | ce qu'on DIT
2. (durée) ce qu'on VOIT | ce qu'on DIT
3. ...

Règles pour les plans :
- entre 4 et 8 plans, pour une vidéo de 30 à 90 secondes au total ;
- chaque plan doit être filmable avec un téléphone, là où la personne se
  trouve : pas de drone, pas de studio, pas de figurants ;
- « ce qu'on DIT » est la phrase exacte à prononcer, pas une intention ;
- le dernier plan dit quoi faire ensuite, une seule action.

N'invente aucun chiffre, aucun prix, aucune statistique. Si un chiffre
rendrait la vidéo plus convaincante, écris plutôt une formulation qui n'en
a pas besoin.`;

// ── LE PARSEUR ───────────────────────────────────────────────────────────
//
// Exporté et testé : c'est lui qui décide si le brief arrive utilisable à
// l'écran ou en bouillie. Une section absente devient vide, jamais une
// exception — on garde ce qui a été produit.
function analyserBrief(brut) {
    const texte = String(brut || "").replace(/\r/g, "");

    const section = (nom, suivantes) => {
        const debut = new RegExp(`^${nom}\\s*:\\s*`, "im").exec(texte);
        if (!debut) return "";
        const depuis = texte.slice(debut.index + debut[0].length);
        const fin = suivantes
            .map((s) => depuis.search(new RegExp(`^${s}\\s*:`, "im")))
            .filter((i) => i >= 0);
        return (fin.length ? depuis.slice(0, Math.min(...fin)) : depuis).trim();
    };

    const APRES = ["ACCROCHE", "DESCRIPTION", "HASHTAGS", "PLANS"];
    const titre     = section("TITRE", APRES).split("\n")[0].trim();
    const accroche  = section("ACCROCHE", APRES).split("\n")[0].trim();
    const description = section("DESCRIPTION", APRES);
    const hashtagsBruts = section("HASHTAGS", APRES);
    const plansBruts  = section("PLANS", []);

    // Un modèle écrit tantôt « #vente » tantôt « vente » : on normalise, et on
    // dédoublonne sans perdre l'ordre — l'ordre porte l'importance.
    const vus = new Set();
    const hashtags = hashtagsBruts
        .split(/[\s,]+/)
        .map((h) => h.trim().replace(/^#+/, ""))
        .filter((h) => h && /^[\p{L}\p{N}_]+$/u.test(h))
        .map((h) => "#" + h)
        .filter((h) => { const k = h.toLowerCase(); if (vus.has(k)) return false; vus.add(k); return true; });

    const plans = plansBruts
        .split("\n")
        .map((l) => l.trim())
        .filter((l) => /^\d+[.)]/.test(l))
        .map((l) => {
            const sansNumero = l.replace(/^\d+[.)]\s*/, "");
            const duree = (sansNumero.match(/^\(([^)]*)\)\s*/) || [])[1] || "";
            const reste = sansNumero.replace(/^\([^)]*\)\s*/, "");
            const [voit, dit] = reste.split("|");
            return {
                duree: duree.trim(),
                voit : (voit || "").trim(),
                dit  : (dit || "").trim(),
            };
        })
        .filter((p) => p.voit || p.dit);

    return { titre, accroche, description, hashtags, plans };
}

// Ce qui part dans la description YouTube : la description rédigée, puis les
// hashtags. YouTube les prend dans la description, pas dans un champ à part.
function descriptionPourYoutube(brief) {
    return [brief.description, brief.hashtags.join(" ")]
        .filter((bloc) => String(bloc || "").trim())
        .join("\n\n");
}

// ── PRÉPARER UN BRIEF ────────────────────────────────────────────────────
async function preparer(idee, { niveau = null } = {}) {
    const demande = String(idee || "").trim();
    if (!demande) return { ok: false, raison: "Dis-moi en une phrase de quoi parle la vidéo." };

    try {
        const sortie = await gemini.chatLibre({
            systemPrompt: CONSIGNE,
            message: `Idée de vidéo : ${demande}`,
            niveau,
        });

        // geminiService POSE UN DRAPEAU quand toute la chaîne de secours a
        // échoué (voir sansReponse : degrade: true). Sans le lire, on
        // accuserait le modèle d'avoir mal répondu alors qu'il n'a pas répondu
        // du tout — et on enverrait l'utilisateur reformuler son idée pour
        // rien. La cause et le remède ne sont pas les mêmes.
        if (sortie?.degrade) {
            return {
                ok: false,
                raison: `Aucun modèle n'a répondu (${sortie.motif || "cause inconnue"}). `
                      + "Ce n'est pas ton idée qui est en cause — réessaie dans une minute.",
            };
        }

        const brief = analyserBrief(sortie?.text);

        // Un brief sans titre ni plans n'est pas utilisable. On refuse
        // explicitement plutôt que d'afficher un écran vide où l'utilisateur
        // chercherait son erreur.
        if (!brief.titre && !brief.plans.length) {
            return { ok: false, raison: "Le modèle n'a pas répondu dans le format attendu. Réessaie.", brut: sortie?.text || "" };
        }
        return { ok: true, idee: demande, ...brief, descriptionYoutube: descriptionPourYoutube(brief) };
    } catch (err) {
        console.error("❌ atelierVideo.preparer :", err.message);
        return { ok: false, raison: `Préparation impossible : ${err.message}` };
    }
}

module.exports = {
    preparer,
    analyserBrief,
    descriptionPourYoutube,
    etatEnvoi,
    PORTEE_ENVOI,
    CONSIGNE,
};
