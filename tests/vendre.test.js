// ==========================================================================
// SAMII OS — UNE PHOTO DEVIENT UNE ANNONCE, ET PERSONNE N'EST BLOQUÉ
// ==========================================================================
//
// CE QUE CETTE SUITE GARDE.
//
// La porte /vendre fait deux promesses, et l'une est plus importante que
// l'autre :
//
//   1. SAMII remplit l'annonce à partir d'une photo ;
//   2. quand SAMII ne répond pas, le vendeur publie QUAND MÊME.
//
// La seconde est celle qui compte. Une place de marché dont la mise en
// vente dépend d'une IA s'arrête le jour où l'IA tombe — et on a mesuré
// dans ce dépôt que la chaîne d'IA tombe pour de vrai.
//
// ELLE PILOTE LA VRAIE ROUTE PAR HTTP, avec des doublures qui enregistrent
// ce qu'on leur demande. Pas de lecture de source : une garde écrite
// `if (false && …)` passerait un test de source et ne garderait rien.
//
// ELLE PORTE SON CONTRE-EXEMPLE, ET IL VIENT EN PREMIER : un tour normal
// doit produire une annonce complète et correcte. Sans lui, « ne jamais
// rien écrire en base » satisferait toutes les assertions de panne.
// ==========================================================================
const path = require("path");
const http = require("http");
const RACINE = path.join(__dirname, "..");

let verifs = 0;
const echecs = [];
function verifier(condition, message) {
    verifs++;
    if (!condition) echecs.push(message);
}

function remplacer(chemin, exports) {
    const r = require.resolve(path.join(RACINE, chemin));
    require.cache[r] = { id: r, filename: r, loaded: true, exports };
}

const CLOUDINARY = require(path.join(RACINE, "config", "cloudinary"));
const BONNE_PHOTO = "https://res.cloudinary.com/" + CLOUDINARY.CLOUD_NAME + "/image/upload/v1/essai.jpg";

// ── CE QUE LES DOUBLURES ENREGISTRENT ───────────────────────────────────
const vu = { inserts: [], appelsIA: [] };

// La réponse que la doublure de Gemini rendra. Chaque cas la réécrit.
let reponseGemini = null;

remplacer("services/geminiService", {
    chatLibre: async ({ imageUrl, message, systemPrompt }) => {
        vu.appelsIA.push({ imageUrl, message, systemPrompt });
        return reponseGemini;
    },
});

remplacer("services/db", {
    query: async (sql, params) => {
        if (/INSERT INTO annonces/i.test(sql)) {
            vu.inserts.push({ sql, params });
            return [{ id: "ann-essai" }];
        }
        // Les comparables.
        if (/FROM annonces/i.test(sql)) return [];
        return [];
    },
});

const express = require(path.join(RACINE, "node_modules", "express"));
const routeurVendre = require(path.join(RACINE, "routes", "vendre"));
const communautes = require(path.join(RACINE, "config", "communautes"));

const app = express();
app.use(express.json());
app.use((req, res, next) => {
    req.session = { loggedIn: true, userId: "u-vendeur", nom: "Amine B." };
    res.locals.COM = communautes.get("samii");
    next();
});
app.use("/vendre", routeurVendre);

const serveur = app.listen(0, "127.0.0.1");
const ecoute = new Promise((ok, ko) => {
    serveur.once("listening", ok);
    serveur.once("error", ko);
});

function appeler(chemin, corps, methode = "POST") {
    return new Promise((ok, ko) => {
        const charge = corps ? JSON.stringify(corps) : null;
        const req = http.request({
            host: "127.0.0.1", port: serveur.address().port, path: chemin, method: methode,
            headers: charge
                ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(charge) }
                : {},
        }, (rep) => {
            let brut = "";
            rep.on("data", (m) => { brut += m; });
            rep.on("end", () => {
                let json = null;
                try { json = JSON.parse(brut); } catch { /* une page HTML */ }
                ok({ statut: rep.statusCode, json, brut });
            });
        });
        req.on("error", ko);
        if (charge) req.write(charge);
        req.end();
    });
}

// Une réponse de modèle bien formée, telle qu'elle arrive vraiment :
// enrobée dans une clôture de code malgré la consigne.
function reponseModele(objet) {
    return { text: "```json\n" + JSON.stringify(objet) + "\n```", provider: "gemini" };
}

(async () => {
await ecoute;

// ══════════════════════════════════════════════════════════════════════════
// CONTRE-EXEMPLE — UN TOUR NORMAL REMPLIT L'ANNONCE
// ══════════════════════════════════════════════════════════════════════════
console.log("── CONTRE-EXEMPLE : SAMII lit la photo et propose ──");
{
    vu.appelsIA.length = 0;
    reponseGemini = reponseModele({
        titre: "Manteau en laine gris, taille M",
        description: "Manteau long en laine grise. Doublure intacte, boutons complets.",
        categorie: "mode-femme",
        etat: "tres_bon",
        marque: "Zara",
        prix_min: 2500,
        prix_max: 3500,
        confiance_prix: "moyenne",
        a_verifier: ["la taille exacte", "la présence de la ceinture"],
    });

    const r = await appeler("/vendre/api/analyser", { imageUrl: BONNE_PHOTO, indice: "porté deux fois" });
    const p = r.json?.proposition || {};

    verifier(r.statut === 200, `analyser rend ${r.statut} au lieu de 200`);
    verifier(r.json?.ok === true, "un tour normal n'est pas marqué comme réussi");
    verifier(r.json?.degrade === false, "un tour qui a répondu est marqué en panne");
    verifier(p.titre === "Manteau en laine gris, taille M", `titre « ${p.titre} »`);
    verifier(p.categorie === "mode-femme", `catégorie « ${p.categorie} »`);
    verifier(p.etat === "tres_bon", `état « ${p.etat} »`);
    verifier(p.marque === "Zara", `marque « ${p.marque} »`);
    verifier(p.prix_min === 2500 && p.prix_max === 3500, `fourchette ${p.prix_min}–${p.prix_max}`);
    verifier(Array.isArray(p.a_verifier) && p.a_verifier.length === 2,
        "les points à vérifier ne remontent pas au vendeur");
    verifier(vu.appelsIA.length === 1, `${vu.appelsIA.length} appels d'IA pour une photo`);
    verifier(vu.appelsIA[0]?.imageUrl === BONNE_PHOTO, "ce n'est pas la photo du vendeur qui a été envoyée");
    verifier(/porté deux fois/.test(vu.appelsIA[0]?.message || ""),
        "la précision du vendeur n'est pas transmise au modèle");
    // La consigne doit porter les vraies catégories, sinon le modèle en invente.
    verifier(/mode-femme = Mode Femme/.test(vu.appelsIA[0]?.systemPrompt || ""),
        "les catégories réelles ne sont pas données au modèle : il va en inventer");
}

// ══════════════════════════════════════════════════════════════════════════
// CONTRE-EXEMPLE — UNE ANNONCE NORMALE S'ENREGISTRE CORRECTEMENT
// ══════════════════════════════════════════════════════════════════════════
console.log("── CONTRE-EXEMPLE : la publication écrit les bons champs ──");
{
    vu.inserts.length = 0;
    const r = await appeler("/vendre/api/publier", {
        titre: "Manteau en laine gris",
        description: "Doublure intacte.",
        categorie: "mode-femme",
        etat: "tres_bon",
        marque: "Zara",
        taille: "M",
        prix: "2500",
        ville: "Oran",
        photos: [BONNE_PHOTO],
    });

    verifier(r.statut === 200 && r.json?.ok === true, `publier rend ${r.statut}`);
    verifier(vu.inserts.length === 1, `${vu.inserts.length} écritures en base`);

    const p = vu.inserts[0]?.params || [];
    const sql = vu.inserts[0]?.sql || "";
    verifier(p[0] === "Manteau en laine gris", `titre écrit « ${p[0]} »`);
    verifier(p[1] === "mode-femme", `catégorie écrite « ${p[1]} »`);
    // Le prix part en chiffres nus : c'est ce qui rendra la migration en
    // numérique triviale, et ce qui évite que la conversion EUR de la
    // marketplace ne morde sur un prix algérien.
    verifier(p[2] === "2500", `prix écrit « ${p[2] }» au lieu de chiffres nus`);
    verifier(p[3] === "DZD", `devise écrite « ${p[3]} »`);
    verifier(/'particulier'/.test(sql),
        "type_vendeur n'est pas 'particulier' : les trois espaces ne se distingueront pas");
    const carac = JSON.parse(p[9] || "{}");
    verifier(carac.etat === "tres_bon" && carac.marque === "Zara" && carac.taille === "M",
        `caractéristiques écrites ${p[9]}`);
}

// ══════════════════════════════════════════════════════════════════════════
// LA PROMESSE QUI COMPTE — UNE PANNE D'IA NE BLOQUE PAS LA VENTE
// ══════════════════════════════════════════════════════════════════════════
console.log("── une panne d'IA ne bloque pas la vente ──");
{
    // Ce que `chatLibre` rend VRAIMENT quand aucun moteur ne répond :
    // une phrase d'attente, plus un drapeau pour la machine.
    reponseGemini = {
        type: "text", provider: "gemini", degrade: true,
        motif: "les 4 fournisseurs ont échoué",
        text: "SAMII réfléchit un peu plus longtemps que prévu, réessaie dans une minute.",
    };

    const r = await appeler("/vendre/api/analyser", { imageUrl: BONNE_PHOTO });
    verifier(r.statut === 200, `une panne d'IA rend ${r.statut} : l'écran casserait`);
    verifier(r.json?.ok === false, "une panne est annoncée comme une réussite");
    verifier(r.json?.degrade === true, "le drapeau de panne ne remonte pas à l'écran");
    // LE POINT CENTRAL : la phrase d'attente ne doit JAMAIS devenir un titre.
    const serialise = JSON.stringify(r.json || {});
    verifier(!/réfléchit un peu plus longtemps/.test(serialise),
        "la phrase d'attente de SAMII est remontée comme une proposition d'annonce");

    // ── LA FORME QU'AUCUNE DOUBLURE N'AVAIT MONTRÉE ─────────────────────
    //
    // Celle du dessus est ce que rendent `chat()` et `chatFlux()`. Mais la
    // route passe par `chatLibre()`, qui ne pose PAS de drapeau : en panne
    // totale il rend `{ text: null, provider: null }`. Mesuré en ouvrant la
    // route pour de vrai, sans aucune clé d'IA — le premier jet rapportait
    // alors « réponse illisible du modèle », c'est-à-dire en accusant le
    // modèle d'avoir mal écrit alors que personne n'avait répondu.
    reponseGemini = { text: null, provider: null };
    const nu = await appeler("/vendre/api/analyser", { imageUrl: BONNE_PHOTO });
    verifier(nu.json?.ok === false, "une chaîne morte est annoncée comme une réussite");
    verifier(nu.json?.degrade === true,
        `une panne sans drapeau est rapportée comme « ${nu.json?.motif} » : on accuse le modèle à tort`);

    // Et la vente passe quand même.
    vu.inserts.length = 0;
    const pub = await appeler("/vendre/api/publier", {
        titre: "Table basse en bois", categorie: "meubles",
        prix: "4000", ville: "Tlemcen", photos: [BONNE_PHOTO],
    });
    verifier(pub.json?.ok === true, "l'IA est en panne et le vendeur ne peut plus publier");
    verifier(vu.inserts.length === 1, "l'annonce n'a pas été écrite alors que l'IA seule était tombée");
}

// ══════════════════════════════════════════════════════════════════════════
// LE MODÈLE N'INVENTE NI CATÉGORIE NI ÉTAT
// ══════════════════════════════════════════════════════════════════════════
console.log("── ce que le modèle invente est jeté ──");
{
    reponseGemini = reponseModele({
        titre: "Objet",
        description: "Description.",
        categorie: "fripe-vintage-tendance",   // n'existe pas
        etat: "comme-neuf",                     // n'existe pas
        marque: "   ",
        prix_min: 9000, prix_max: 3000,         // à l'envers
        confiance_prix: "certaine",             // pas une valeur admise
    });

    const r = await appeler("/vendre/api/analyser", { imageUrl: BONNE_PHOTO });
    const p = r.json?.proposition || {};
    verifier(p.categorie === null,
        `une catégorie inventée est passée : « ${p.categorie} » — elle casserait les filtres`);
    verifier(p.etat === null, `un état inventé est passé : « ${p.etat} »`);
    verifier(p.marque === null, `une marque vide est passée : « ${p.marque} »`);
    verifier(p.prix_min === 3000 && p.prix_max === 9000,
        `fourchette à l'envers non corrigée : ${p.prix_min}–${p.prix_max}`);
    verifier(p.confiance_prix === "aucune",
        `une confiance inventée est passée : « ${p.confiance_prix} » — l'écran afficherait un prix comme un fait`);
}

// ══════════════════════════════════════════════════════════════════════════
// UNE PHOTO QUI N'EST PAS LA NÔTRE EST REFUSÉE
// ══════════════════════════════════════════════════════════════════════════
//
// Sans ce garde, n'importe qui ferait télécharger n'importe quelle URL par
// notre serveur — y compris une adresse interne.
console.log("── seules nos photos sont lues ──");
{
    vu.appelsIA.length = 0;
    for (const mauvaise of [
        "http://169.254.169.254/latest/meta-data/",
        "https://res.cloudinary.com/AUTRE-NUAGE/image/upload/v1/x.jpg",
        "https://evil.example/photo.jpg",
        "file:///etc/passwd",
        "",
    ]) {
        const r = await appeler("/vendre/api/analyser", { imageUrl: mauvaise });
        verifier(r.statut === 400, `« ${mauvaise.slice(0, 40)} » acceptée avec ${r.statut}`);
    }
    verifier(vu.appelsIA.length === 0,
        `${vu.appelsIA.length} appel(s) partis malgré une URL refusée`);
}

// ══════════════════════════════════════════════════════════════════════════
// L'IDENTITÉ VIENT DE LA SESSION, JAMAIS DU CORPS
// ══════════════════════════════════════════════════════════════════════════
console.log("── l'identité vient de la session ──");
{
    vu.inserts.length = 0;
    await appeler("/vendre/api/publier", {
        titre: "Vélo", categorie: "velos-mobilite-electrique", prix: "15000",
        photos: [BONNE_PHOTO],
        vendeur_id: "u-quelquun-dautre",
        vendeur_nom: "Usurpateur",
        communaute: "coindudigital",
        type_vendeur: "marchand",
    });
    const p = vu.inserts[0]?.params || [];
    verifier(p[10] === "u-vendeur",
        `le vendeur écrit est « ${p[10]} » : on publie à la place de quelqu'un d'autre`);
    verifier(p[11] === "Amine B.", `le nom écrit est « ${p[11] }»`);
    verifier(p[12] === "samii",
        `la communauté écrite est « ${p[12]} » : l'annonce atterrirait chez une partenaire`);
    verifier(/'particulier'/.test(vu.inserts[0]?.sql || ""),
        "type_vendeur a pu être forcé depuis le corps de la requête");
}

// ══════════════════════════════════════════════════════════════════════════
// CE QUI MANQUE EST REFUSÉ, ET LE DIT
// ══════════════════════════════════════════════════════════════════════════
console.log("── une annonce incomplète est refusée ──");
{
    const cas = [
        [{ categorie: "meubles", prix: "100", photos: [BONNE_PHOTO] }, "sans titre"],
        [{ titre: "X", prix: "100", photos: [BONNE_PHOTO] }, "sans catégorie"],
        [{ titre: "X", categorie: "meubles", photos: [BONNE_PHOTO] }, "sans prix"],
        [{ titre: "X", categorie: "meubles", prix: "0", photos: [BONNE_PHOTO] }, "prix à zéro"],
        [{ titre: "X", categorie: "meubles", prix: "100", photos: [] }, "sans photo"],
        [{ titre: "X", categorie: "inventee", prix: "100", photos: [BONNE_PHOTO] }, "catégorie inventée"],
        [{ titre: "X", categorie: "meubles", prix: "100", photos: ["https://evil.example/p.jpg"] },
            "photo venue d'ailleurs"],
    ];
    for (const [corps, nom] of cas) {
        vu.inserts.length = 0;
        const r = await appeler("/vendre/api/publier", corps);
        verifier(r.statut === 400, `une annonce ${nom} est acceptée (${r.statut})`);
        verifier(vu.inserts.length === 0, `une annonce ${nom} a été écrite en base`);
    }
}

// ══════════════════════════════════════════════════════════════════════════
// LA PAGE S'OUVRE ET PORTE LES VRAIES CATÉGORIES
// ══════════════════════════════════════════════════════════════════════════
console.log("── la page s'ouvre ──");
{
    const r = await appeler("/vendre", null, "GET");
    verifier(r.statut === 200, `la page rend ${r.statut}`);
    verifier(/Vendre un article/.test(r.brut), "la page ne porte pas son titre");
    verifier(/mode-femme/.test(r.brut) && /telephones-accessoires/.test(r.brut),
        "les catégories réelles ne sont pas dans le formulaire");
    verifier(/tres_bon/.test(r.brut), "les états ne sont pas dans le formulaire");
    // Le piège qui a coûté huit fois : un backtick dans un commentaire à
    // l'intérieur du template. S'il y en avait un, la page serait tronquée.
    verifier(/<\/html>/.test(r.brut), "la page est tronquée : un backtick a fermé le template");
    verifier(!/undefined/.test(r.brut), "la page contient « undefined »");
}

// ══════════════════════════════════════════════════════════════════════════
// LIRE DU JSON QUE L'IA A ÉCRIT
// ══════════════════════════════════════════════════════════════════════════
console.log("── le JSON du modèle est lu, quelle que soit son enveloppe ──");
{
    const lire = require(path.join(RACINE, "services", "annonceIA")).__test_lireJson;
    verifier(lire('{"a":1}')?.a === 1, "un JSON nu n'est pas lu");
    verifier(lire('```json\n{"a":2}\n```')?.a === 2, "un JSON en clôture de code n'est pas lu");
    verifier(lire('Voici :\n{"a":3}\nvoilà')?.a === 3, "un JSON entouré de texte n'est pas lu");
    verifier(lire("pas de json du tout") === null, "du texte sans JSON ne rend pas null");
    verifier(lire("") === null, "une chaîne vide ne rend pas null");
}

serveur.close();

if (echecs.length) {
    console.log(`\n❌ vendre : ${echecs.length} problème(s) sur ${verifs} vérifications\n`);
    echecs.forEach((e) => console.log(`   • ${e}`));
    process.exit(1);
}
console.log(`✅ vendre : ${verifs} vérifications passées`);
process.exit(0);

})().catch((err) => {
    serveur.close();
    console.error("❌ vendre : la suite n'a pas pu être jouée —", err.message);
    console.error(err.stack);
    process.exit(1);
});
