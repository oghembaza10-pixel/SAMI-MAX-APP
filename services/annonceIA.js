// ==========================================================================
// SAMII OS — UNE PHOTO DEVIENT UNE ANNONCE
// ==========================================================================
//
// POURQUOI CE FICHIER EXISTE.
//
// Sur Ouedkniss et dans les groupes Facebook, la plupart des annonces sont
// mauvaises : trois mots de titre, pas de description, pas de catégorie, et
// un prix posé au hasard. Ce n'est pas de la paresse — écrire une annonce
// correcte est un vrai travail, et la personne qui vend un manteau n'a pas
// envie de le faire.
//
// C'est exactement le genre de travail qu'on peut retirer des mains de
// quelqu'un. Le vendeur prend une photo ; SAMII propose le titre, la
// description, la catégorie, l'état et une fourchette de prix ; le vendeur
// corrige ce qui ne va pas et publie.
//
// CE SERVICE NE PUBLIE RIEN. Il propose, et c'est tout. L'écriture en base
// reste dans la route, avec l'identité qui vient de la session — jamais du
// corps de la requête. C'est la règle qui a été violée quatre fois dans ce
// dépôt, et on ne la rouvre pas pour une fonctionnalité de confort.
//
// ── UNE SEULE PHOTO EST LUE, ET C'EST DÉLIBÉRÉ ───────────────────────────
//
// `gemini.chatLibre()` accepte UNE image. En faire accepter plusieurs
// demanderait de modifier geminiService.js, qui marche et dont chaque
// bizarrerie a une raison écrite au-dessus. Une photo principale suffit à
// reconnaître un objet, son type et son état apparent ; la marque et la
// taille, le vendeur les lit sur l'étiquette en trois secondes et les
// confirme dans le formulaire. On ne paie pas un deuxième appel d'IA pour
// une information que la personne a déjà sous les yeux.
//
// ── DEUX NIVEAUX DE CONFIANCE SUR LE PRIX, JAMAIS MÉLANGÉS ───────────────
//
// Un prix inventé par un modèle est une supposition, et une supposition
// affichée comme un fait fait perdre de l'argent à quelqu'un. Ce service
// rend donc DEUX choses séparées :
//
//   `prix` ............ ce que le modèle imagine, avec son propre aveu de
//                       confiance, et `null` quand il ne sait pas ;
//   `comparables` ..... ce qui est RÉELLEMENT en vente dans la même
//                       catégorie, lu en base. Des faits, pas une opinion.
//
// L'écran les montre séparément et les nomme différemment. Au démarrage il
// n'y a aucun comparable — c'est normal, et il vaut mieux l'écrire que
// fabriquer un chiffre pour remplir la case.
// ==========================================================================
const gemini = require("./geminiService");
const db = require("./db");
const { CATEGORIES } = require("../config/marketplace-catalog");

// Les états possibles. Volontairement courts et en français courant : c'est
// le vendeur qui les relit, pas un développeur.
const ETATS = [
    { id: "neuf",       label: "Neuf, jamais utilisé" },
    { id: "tres_bon",   label: "Très bon état" },
    { id: "bon",        label: "Bon état" },
    { id: "correct",    label: "État correct" },
    { id: "a_reparer",  label: "À réparer" },
];

// ── LIRE DU JSON QUE L'IA A ÉCRIT ────────────────────────────────────────
//
// Les modèles enrobent régulièrement leur JSON dans des clôtures de code
// malgré la consigne, ou glissent une phrase avant. Le même geste existe
// déjà dans engines/social/agents/base.js et dans autopostEngine ; on le
// refait ici de trois lignes plutôt que d'importer un moteur entier pour
// une fonction.
//
// Rend `null` si rien n'est lisible — JAMAIS un objet vide, qui laisserait
// croire que l'IA a répondu quelque chose.
function lireJson(texte) {
    if (!texte) return null;
    const nettoye = String(texte).replace(/```json/gi, "").replace(/```/g, "").trim();
    try { return JSON.parse(nettoye); } catch { /* on tente plus loin */ }
    const debut = nettoye.search(/[[{]/);
    if (debut < 0) return null;
    const fin = Math.max(nettoye.lastIndexOf("}"), nettoye.lastIndexOf("]"));
    if (fin <= debut) return null;
    try { return JSON.parse(nettoye.slice(debut, fin + 1)); } catch { return null; }
}

function texteDesCategories() {
    return CATEGORIES.map((c) => `${c.id} = ${c.label}`).join("\n");
}

const CONSIGNE = `Tu es SAMII, l'assistant d'OG Marketplace, une place de marché algérienne.

Une personne veut vendre un objet et t'envoie UNE photo. Rédige sa petite annonce à sa place.

Réponds UNIQUEMENT par un objet JSON, sans texte autour, avec exactement ces clés :

{
  "titre": "maximum 70 caractères, ce que c'est, en français simple",
  "description": "3 à 5 phrases. Ce qu'on voit sur la photo, la matière, la couleur, l'état apparent. N'invente aucun détail absent de l'image.",
  "categorie": "un identifiant de la liste ci-dessous, ou null",
  "etat": "neuf | tres_bon | bon | correct | a_reparer, ou null",
  "marque": "la marque SEULEMENT si elle est lisible sur la photo, sinon null",
  "prix_min": nombre en dinars algériens ou null,
  "prix_max": nombre en dinars algériens ou null,
  "confiance_prix": "aucune | faible | moyenne",
  "a_verifier": ["ce que le vendeur doit confirmer parce que la photo ne le dit pas"]
}

LES CATÉGORIES POSSIBLES, n'en invente aucune autre :
__CATEGORIES__

RÈGLES, ET ELLES COMPTENT :
- Si la photo ne montre pas clairement l'objet, mets null partout et écris pourquoi dans "a_verifier".
- N'affirme JAMAIS une marque que tu ne lis pas sur l'image. Une marque inventée fait vendre un faux.
- Le prix est en DINARS ALGÉRIENS, pour le marché algérien, pas européen. Si tu n'as pas d'idée fiable, mets prix_min et prix_max à null et confiance_prix à "aucune". Un prix inventé fait perdre de l'argent à quelqu'un : ne pas savoir est une réponse acceptable.
- Écris en français, simplement, comme parle un vendeur algérien. Pas de superlatifs publicitaires.`;

// ── LES COMPARABLES : DES FAITS, LUS EN BASE ─────────────────────────────
//
// `prix` est en TEXTE libre dans la table `annonces` (c'est le défaut relevé
// à l'audit). On ne peut donc pas faire de moyenne en SQL : on remonte les
// annonces actives de la catégorie et on laisse l'écran montrer les prix
// tels qu'ils sont écrits. C'est moins joli qu'une moyenne, et c'est vrai.
//
// Le filtre `communaute` n'est pas décoratif : sans lui, une partenaire
// verrait nos annonces comme points de comparaison.
async function comparables(categorie, communaute, limite = 6) {
    if (!categorie) return [];
    try {
        return await db.query(
            `SELECT titre, prix, devise, ville
               FROM annonces
              WHERE actif = true
                AND categorie = $1
                AND COALESCE(communaute, 'samii') = $2
                AND prix IS NOT NULL AND prix <> ''
              ORDER BY created_at DESC
              LIMIT $3`,
            [categorie, communaute, limite],
        );
    } catch (err) {
        // Un comparable manquant ne doit jamais empêcher de publier.
        console.error("❌ annonceIA comparables :", err.message);
        return [];
    }
}

// Ne garde que ce qu'on attend, aux bons types. Un modèle qui rend
// "prix_min": "environ 2000" ne doit pas faire planter l'écran.
function nettoyer(brut) {
    const nombre = (v) => {
        const n = Number(String(v ?? "").replace(/[^\d.]/g, ""));
        return Number.isFinite(n) && n > 0 ? Math.round(n) : null;
    };
    const categorie = CATEGORIES.some((c) => c.id === brut?.categorie) ? brut.categorie : null;
    const etat = ETATS.some((e) => e.id === brut?.etat) ? brut.etat : null;
    const min = nombre(brut?.prix_min);
    const max = nombre(brut?.prix_max);
    return {
        titre: String(brut?.titre || "").trim().slice(0, 70),
        description: String(brut?.description || "").trim().slice(0, 1200),
        categorie,
        etat,
        // On coupe AVANT de tester, pas après : une marque faite d'espaces
        // est truthy, et serait passée comme chaîne vide plutôt que comme
        // « pas de marque ». L'écran aurait alors affiché un champ marque
        // rempli de rien, que le vendeur aurait cru validé.
        marque: String(brut?.marque ?? "").trim().slice(0, 40) || null,
        // Une fourchette à l'envers est une erreur de modèle, pas une
        // information : on la remet à l'endroit plutôt que de l'afficher.
        prix_min: min && max && min > max ? max : min,
        prix_max: min && max && min > max ? min : max,
        confiance_prix: ["aucune", "faible", "moyenne"].includes(brut?.confiance_prix)
            ? brut.confiance_prix : "aucune",
        a_verifier: Array.isArray(brut?.a_verifier)
            ? brut.a_verifier.map((s) => String(s).slice(0, 120)).slice(0, 4) : [],
    };
}

// ── LA FONCTION PRINCIPALE ───────────────────────────────────────────────
//
// Rend TOUJOURS un objet, jamais une exception. Une panne d'IA ne doit pas
// empêcher quelqu'un de vendre : l'écran bascule sur un formulaire vide et
// le dit clairement. C'est la leçon du chantier « panne IA » — une phrase
// honnête vaut mieux qu'une page d'erreur, et mieux encore qu'une réponse
// inventée.
async function proposer({ imageUrl, indice = "", communaute = "samii" } = {}) {
    if (!imageUrl || !/^https:\/\//i.test(String(imageUrl))) {
        return { ok: false, degrade: false, motif: "aucune photo exploitable" };
    }

    const message = indice
        ? `Voici la photo de ce que je veux vendre. Précision du vendeur : ${String(indice).slice(0, 200)}`
        : "Voici la photo de ce que je veux vendre.";

    let reponse;
    try {
        reponse = await gemini.chatLibre({
            systemPrompt: CONSIGNE.replace("__CATEGORIES__", texteDesCategories()),
            message,
            imageUrl: String(imageUrl),
            history: [],
        });
    } catch (err) {
        console.error("❌ annonceIA :", err.message);
        return { ok: false, degrade: true, motif: err.message };
    }

    // ── UNE PANNE TOTALE A DEUX FORMES, ET IL FAUT LIRE LES DEUX ────────
    //
    // `chat()` et `chatFlux()` rendent `sansReponse()` : une phrase
    // d'attente PLUS un drapeau `degrade` pour la machine. Si on prenait
    // cette phrase pour une réponse, le formulaire se remplirait avec
    // « SAMII réfléchit un peu plus longtemps que prévu ».
    //
    // MAIS `chatLibre()` NE FAIT PAS PAREIL. Mesuré en lançant la route
    // pour de vrai contre un serveur sans aucune clé d'IA : il rend
    // `{ text: null, provider: null }`, sans drapeau. Le premier jet de ce
    // fichier ne lisait que `degrade`, et rapportait donc une panne totale
    // comme « réponse illisible du modèle » — c'est-à-dire en accusant le
    // modèle d'avoir mal écrit alors que personne n'avait parlé. C'est
    // exactement le défaut que le chantier « panne IA » a corrigé côté
    // chat, et aucune doublure ne pouvait le montrer : il a fallu ouvrir.
    //
    // On ne touche pas à `chatLibre` pour autant — c'est du code qui marche
    // et que la vitrine publique utilise. On lit les deux formes ici.
    if (reponse?.degrade === true || !reponse?.text) {
        return {
            ok: false, degrade: true,
            motif: reponse?.motif || "aucun moteur n'a répondu",
        };
    }

    const brut = lireJson(reponse?.text);
    if (!brut || typeof brut !== "object") {
        return { ok: false, degrade: false, motif: "réponse illisible du modèle" };
    }

    const proposition = nettoyer(brut);
    return {
        ok: true,
        degrade: false,
        proposition,
        comparables: await comparables(proposition.categorie, communaute),
    };
}

module.exports = { proposer, ETATS, CATEGORIES, __test_lireJson: lireJson, __test_nettoyer: nettoyer };
