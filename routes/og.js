// ==========================================================================
// SAMII OS — OG MARKETPLACE : L'ACCUEIL, LES CATÉGORIES, LA FICHE
// ==========================================================================
//
// POURQUOI CE FICHIER EXISTE.
//
// /marketplace est une page unique : un catalogue trié par date, avec des
// filtres. On y arrive et on ne sait pas où aller. Pas de porte pour
// vendre, pas d'entrée par catégorie, pas de recherche mise en avant.
//
// Celui-ci donne les trois chemins qu'on attend d'une place de marché :
//
//     /og              chercher, parcourir par catégorie, VENDRE
//     /og/c/:categorie une catégorie
//     /og/a/:id        une annonce, et un bouton pour écrire au vendeur
//
// FICHIER NEUF, RIEN DE TOUCHÉ. /marketplace continue de servir ce qu'il
// sert. Les deux cohabitent pendant qu'on déplace les gens, et l'ancien
// s'éteint quand plus personne ne l'appelle.
//
// ── LE JOUR OÙ OG MARKETPLACE AURA SON DOMAINE ───────────────────────────
//
// Ces pages vivront à la RACINE de ce domaine, pas sous /og. Rien à
// réécrire : il suffira d'ajouter une entrée dans le registre des
// communautés et de monter ce routeur sur "/" pour elle. Les liens
// internes passent tous par `lien()`, qui lit le préfixe de montage —
// c'est la seule chose à changer, et elle est à un endroit.
//
// ── CE QUI N'EST PAS ICI, ET C'EST VOLONTAIRE ────────────────────────────
//
// Pas de panier, pas de commande, pas de paiement. Tant que `prix` est une
// colonne de TEXTE, aucune commission n'est calculable — c'est le verrou
// de la phase suivante. Cet écran fait ce qu'il peut faire honnêtement
// aujourd'hui : montrer, chercher, et mettre en relation.
//
// Écrire au vendeur passe par /messages/envoyer, qui existe déjà et qui
// vérifie que le destinataire est bien de cette communauté. On ne récrit
// pas un second chemin d'écriture : c'est comme ça qu'on finit avec deux
// règles de sécurité qui divergent.
// ==========================================================================
const express = require("express");
const router = express.Router();

const db = require("../services/db");
const communautes = require("../config/communautes");
const { CATEGORIES, MARKETPLACE_NAME, categoryLabel } = require("../config/marketplace-catalog");
const { ETATS } = require("../services/annonceIA");

const PAR_PAGE = 24;

function echapper(valeur) {
    return String(valeur ?? "").replace(/[&<>"']/g, (c) => ({
        "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
    }[c]));
}

// ── UNE VALEUR QUI ENTRE DANS UN BLOC <script> ──────────────────────────
//
// `JSON.stringify` produit du JavaScript valide, mais il N'ÉCHAPPE PAS le
// HTML. Un titre d'annonce contenant la fermeture d'une balise script
// sortirait donc du bloc et ferait exécuter ce qui suit — et un titre
// d'annonce est écrit par un inconnu. Trouvé par le test de cette route,
// pas en relisant le code.
//
// `echapper()` ne convient pas ici : il produit des entités HTML, que le
// moteur JavaScript lirait littéralement. On neutralise les trois
// caractères qui peuvent fermer une balise, en échappement Unicode — le
// JSON reste valide et la chaîne garde exactement sa valeur.
function pourScript(valeur) {
    return JSON.stringify(String(valeur ?? ""))
        .replace(/</g, "\\u003c")
        .replace(/>/g, "\\u003e")
        .replace(/&/g, "\\u0026")
        .replace(/\u2028/g, "\\u2028")
        .replace(/\u2029/g, "\\u2029");
}

function communauteDe(res) {
    return res.locals?.COM || communautes.get(communautes.DEFAUT);
}

// Le préfixe sous lequel ce routeur est monté. Aujourd'hui "/og" ; le jour
// où OG Marketplace a son domaine, ce sera "" et tous les liens suivent
// sans qu'on en réécrive un seul.
function lien(req, chemin = "") {
    const base = String(req.baseUrl || "").replace(/\/$/, "");
    // `|| "/"` couvre le seul cas où les deux sont vides : le routeur monté
    // à la racine, et l'accueil. Sans lui, un href vide recharge la page
    // courante au lieu de ramener à l'accueil.
    return (base + chemin) || "/";
}

// `photos_urls` est du TEXTE qui contient du JSON. Une ligne abîmée ne doit
// pas vider toute la page : on retombe sur la photo principale.
function premierePhoto(ligne) {
    try {
        const liste = JSON.parse(ligne.photos_urls || "[]");
        if (Array.isArray(liste) && liste[0]) return String(liste[0]);
    } catch { /* on retombe plus bas */ }
    return String(ligne.photo_url || "");
}

// ── LE PRIX, AFFICHÉ TEL QU'IL EST ÉCRIT ────────────────────────────────
//
// La colonne est en TEXTE : elle contient « 2500 » pour ce que publie
// /vendre, mais aussi « 12.90 EUR » pour les produits importés. On met en
// forme ce qui est un nombre et on laisse le reste intact plutôt que de
// deviner. Un prix mal converti est pire qu'un prix brut.
function prixAffiche(ligne) {
    const brut = String(ligne.prix || "").trim();
    if (!brut) return "Prix à demander";
    const nombre = Number(brut.replace(/\s/g, "").replace(",", "."));
    if (Number.isFinite(nombre) && /^[\d\s.,]+$/.test(brut)) {
        return nombre.toLocaleString("fr-FR") + " " + (ligne.devise || "DZD");
    }
    return brut;
}

function etatLabel(ligne) {
    try {
        const c = JSON.parse(ligne.caracteristiques || "{}");
        const trouve = ETATS.find((e) => e.id === c.etat);
        return trouve ? trouve.label : "";
    } catch { return ""; }
}

// ══════════════════════════════════════════════════════════════════════════
// LE GABARIT COMMUN
// ══════════════════════════════════════════════════════════════════════════
//
// ⚠️ AUCUN BACKTICK DANS LES COMMENTAIRES DES BLOCS CI-DESSOUS. Ces pages
// sont construites avec des template literals : un backtick dans un
// commentaire CSS ou JS à l'intérieur ferme le gabarit, et Node signale
// l'erreur des centaines de lignes plus loin. Le piège a coûté huit fois
// dans ce dépôt.
//
// `accueil` est passé explicitement plutôt que déduit de `req` : l'espace
// vendeur est un autre routeur, monté ailleurs, et son en-tête doit quand
// même ramener à l'accueil d'OG Marketplace. Un gabarit qui devine son
// propre lien de retour se trompe dès qu'on le réutilise.
function page({ req, titre, corps, recherche = "", accueil = null }) {
    const marque = echapper(MARKETPLACE_NAME);
    const versAccueil = accueil || lien(req);
    return `<!DOCTYPE html>
<html lang="fr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${echapper(titre)} — ${marque}</title>
<style>
:root {
  --fond: #f6f5f2; --carte: #ffffff; --encre: #161c24; --doux: #5c6775;
  --trait: #e3dfd8; --accent: #0f6d7a; --accent-fonce: #0b545e;
  --accent-pale: #e2eff0; --or: #b8812a;
}
@media (prefers-color-scheme: dark) {
  :root:not([data-theme="light"]) {
    color-scheme: dark;
    --fond: #10141a; --carte: #181e26; --encre: #e9e7e3; --doux: #97a1af;
    --trait: #2a313c; --accent: #4cc0cf; --accent-fonce: #6fd3e0;
    --accent-pale: #132d32; --or: #d9a84a;
  }
}
:root[data-theme="dark"] {
  color-scheme: dark;
  --fond: #10141a; --carte: #181e26; --encre: #e9e7e3; --doux: #97a1af;
  --trait: #2a313c; --accent: #4cc0cf; --accent-fonce: #6fd3e0;
  --accent-pale: #132d32; --or: #d9a84a;
}
* { box-sizing: border-box; }
body {
  margin: 0; background: var(--fond); color: var(--encre);
  font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
  font-size: 16px; line-height: 1.55;
}
a { color: inherit; text-decoration: none; }
.bandeau {
  position: sticky; top: 0; z-index: 10;
  background: var(--carte); border-bottom: 1px solid var(--trait);
}
.bandeau-dedans {
  max-width: 1080px; margin: 0 auto; padding: 12px 16px;
  display: flex; align-items: center; gap: 12px; flex-wrap: wrap;
}
.logo { font-weight: 800; font-size: 1.12rem; letter-spacing: -.02em; white-space: nowrap; }
.logo span { color: var(--accent); }
form.chercher { flex: 1 1 220px; display: flex; gap: 8px; min-width: 0; }
form.chercher input {
  flex: 1; min-width: 0; padding: 10px 13px; font: inherit; font-size: 15px;
  color: var(--encre); background: var(--fond);
  border: 1px solid var(--trait); border-radius: 9px;
}
.bouton {
  display: inline-flex; align-items: center; justify-content: center;
  padding: 10px 18px; font: inherit; font-weight: 650; font-size: 15px;
  color: #fff; background: var(--accent); border: none; border-radius: 9px;
  cursor: pointer; white-space: nowrap;
}
.bouton:hover { background: var(--accent-fonce); }
.bouton.vendre { background: var(--or); color: #1a1205; }
.bouton.fantome { background: transparent; color: var(--accent); border: 1px solid var(--accent); }
main { max-width: 1080px; margin: 0 auto; padding: 22px 16px 70px; }
h1 { font-size: 1.5rem; margin: 0 0 4px; letter-spacing: -.012em; text-wrap: balance; }
h2 { font-size: 1.1rem; margin: 30px 0 12px; }
.sous { color: var(--doux); margin: 0 0 22px; }
.fil { font-size: 14px; color: var(--doux); margin-bottom: 14px; }
.fil a { color: var(--accent); }
.categories { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 10px; }
.cat {
  background: var(--carte); border: 1px solid var(--trait); border-radius: 10px;
  padding: 13px 14px; display: block;
}
.cat:hover { border-color: var(--accent); }
.cat .nom { font-weight: 600; font-size: 14.5px; }
.cat .n { font-size: 12.5px; color: var(--doux); font-variant-numeric: tabular-nums; }
.grille { display: grid; grid-template-columns: repeat(auto-fill, minmax(165px, 1fr)); gap: 14px; }
.article {
  background: var(--carte); border: 1px solid var(--trait); border-radius: 11px;
  overflow: hidden; display: flex; flex-direction: column;
}
.article:hover { border-color: var(--accent); }
.article .vignette { aspect-ratio: 1 / 1; background: var(--fond); overflow: hidden; }
.article .vignette img { width: 100%; height: 100%; object-fit: cover; display: block; }
.article .vide { width: 100%; height: 100%; display: grid; place-items: center; color: var(--doux); font-size: 13px; }
.article .texte { padding: 10px 12px 13px; display: flex; flex-direction: column; gap: 3px; }
.article .t { font-size: 14.5px; font-weight: 550; line-height: 1.35; }
.article .p { font-weight: 700; color: var(--accent); font-variant-numeric: tabular-nums; }
.article .m { font-size: 12.5px; color: var(--doux); }
.puce {
  display: inline-block; font-size: 11.5px; font-weight: 600; padding: 2px 8px;
  border-radius: 20px; background: var(--accent-pale); color: var(--accent);
}
.vide-liste {
  background: var(--carte); border: 1px dashed var(--trait); border-radius: 11px;
  padding: 34px 20px; text-align: center; color: var(--doux);
}
.fiche { display: grid; grid-template-columns: minmax(0, 1.1fr) minmax(0, 1fr); gap: 26px; }
.fiche .photos img { width: 100%; border-radius: 12px; border: 1px solid var(--trait); margin-bottom: 10px; display: block; }
.fiche .prix { font-size: 1.7rem; font-weight: 800; color: var(--accent); font-variant-numeric: tabular-nums; }
.bloc { background: var(--carte); border: 1px solid var(--trait); border-radius: 11px; padding: 16px 18px; margin-top: 16px; }
.ligne { display: flex; justify-content: space-between; gap: 14px; padding: 6px 0; font-size: 14.5px; }
.ligne span:first-child { color: var(--doux); }
textarea {
  width: 100%; min-height: 92px; padding: 11px 12px; font: inherit; font-size: 15px;
  color: var(--encre); background: var(--fond); border: 1px solid var(--trait);
  border-radius: 9px; resize: vertical;
}
.repli { margin-top: 14px; }
.repli summary {
  cursor: pointer; font-weight: 600; font-size: 14.5px; color: var(--accent);
  padding: 10px 0; list-style-position: inside;
}
.repli summary:hover { color: var(--accent-fonce); }
.repli .categories { margin-top: 10px; }
.pagination { display: flex; gap: 10px; justify-content: center; margin-top: 26px; }
.avis { border-radius: 9px; padding: 12px 14px; font-size: 14.5px; margin-top: 12px; background: var(--accent-pale); }
:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
@media (max-width: 720px) { .fiche { grid-template-columns: 1fr; gap: 18px; } }
</style>
</head>
<body>

<header class="bandeau">
  <div class="bandeau-dedans">
    <a class="logo" href="${versAccueil}">OG <span>Marketplace</span></a>
    <form class="chercher" method="get" action="${versAccueil}">
      <input type="search" name="q" placeholder="Chercher un article" value="${echapper(recherche)}" aria-label="Chercher">
      <button class="bouton" type="submit">Chercher</button>
    </form>
    ${req?.session?.loggedIn ? '<a class="bouton fantome" href="/mon-espace">Mes annonces</a>' : ""}
    <a class="bouton vendre" href="/vendre">Vendre</a>
  </div>
</header>

<main>
${corps}
</main>

</body>
</html>`;
}

function carte(req, ligne) {
    const photo = premierePhoto(ligne);
    const vignette = photo
        ? '<img src="' + echapper(photo) + '" alt="" loading="lazy">'
        : '<div class="vide">Sans photo</div>';
    const lieu = [ligne.ville, etatLabel(ligne)].filter(Boolean).join(" · ");
    return `<a class="article" href="${lien(req, "/a/" + encodeURIComponent(ligne.id))}">
  <div class="vignette">${vignette}</div>
  <div class="texte">
    <span class="t">${echapper(ligne.titre)}</span>
    <span class="p">${echapper(prixAffiche(ligne))}</span>
    ${lieu ? '<span class="m">' + echapper(lieu) + "</span>" : ""}
  </div>
</a>`;
}

// ── TOUTE LECTURE EST CLOISONNÉE PAR COMMUNAUTÉ ─────────────────────────
//
// Une table sans filtre est globale par défaut, et cette fuite est revenue
// cinq fois dans ce dépôt : le fil, les discussions, le classement, la
// marketplace, les vitrines. Le COALESCE range les lignes antérieures à la
// colonne chez nous, ce qui est exact : tout ce qui existait avant a été
// créé chez nous.
function clauseCommunaute(params, slug) {
    params.push(slug);
    return `COALESCE(communaute, 'samii') = $${params.length}`;
}

// ══════════════════════════════════════════════════════════════════════════
// L'ACCUEIL
// ══════════════════════════════════════════════════════════════════════════
router.get("/", async (req, res) => {
    const COM = communauteDe(res);
    const slug = COM.slug || "samii";
    const q = String(req.query.q || "").trim().slice(0, 80);

    let annonces = [];
    let comptes = new Map();
    try {
        const params = [];
        const ou = ["actif = true", clauseCommunaute(params, slug)];
        if (q) {
            params.push("%" + q + "%");
            ou.push(`(titre ILIKE $${params.length} OR description ILIKE $${params.length})`);
        }
        params.push(PAR_PAGE);
        annonces = await db.query(
            `SELECT id, titre, prix, devise, ville, photo_url, photos_urls, caracteristiques
               FROM annonces WHERE ${ou.join(" AND ")}
              ORDER BY created_at DESC LIMIT $${params.length}`,
            params,
        );

        // Les compteurs par catégorie : c'est ce qui dit à quelqu'un où il
        // vaut la peine d'aller. Une catégorie vide affichée comme les
        // autres fait cliquer dans le vide.
        const pc = [];
        const lignes = await db.query(
            `SELECT categorie, COUNT(*)::int AS n FROM annonces
              WHERE actif = true AND ${clauseCommunaute(pc, slug)}
              GROUP BY categorie`,
            pc,
        );
        comptes = new Map(lignes.map((l) => [l.categorie, l.n]));
    } catch (err) {
        console.error("❌ GET /og :", err.message);
    }

    // ── CE QUI SE VEND PASSE AVANT LE RANGEMENT ─────────────────────────
    //
    // Première version : les 33 catégories en haut, les annonces en
    // dessous. Vu à l'écran en 1180 px, la grille de catégories occupait
    // tout l'écran et « Dernières annonces » tombait sous la ligne de
    // flottaison — sur une place de marché, on arrive pour voir ce qui est
    // à vendre, pas une table des matières.
    //
    // Les annonces passent donc en premier. Les catégories qui ont quelque
    // chose restent visibles juste après ; les vides, qui sont la majorité
    // au démarrage, se replient. Elles ne disparaissent pas — elles
    // cessent juste de pousser le contenu dehors.
    const avecQuelqueChose = CATEGORIES
        .map((c) => ({ ...c, n: comptes.get(c.id) || 0 }))
        .filter((c) => c.n > 0)
        .sort((a, b) => b.n - a.n || a.label.localeCompare(b.label));
    const vides = CATEGORIES
        .filter((c) => !(comptes.get(c.id) > 0))
        .sort((a, b) => a.label.localeCompare(b.label));

    const carteCat = (c, n) => `<a class="cat" href="${lien(req, "/c/" + encodeURIComponent(c.id))}">
  <div class="nom">${echapper(c.label)}</div>
  <div class="n">${n ? n + (n > 1 ? " annonces" : " annonce") : "rien encore"}</div>
</a>`;

    const corps = `
${q ? `<p class="fil"><a href="${lien(req)}">Accueil</a> · résultats pour « ${echapper(q)} »</p>` : ""}
<h1>${q ? echapper(q) : "Acheter et vendre en Algérie"}</h1>
<p class="sous">${q
    ? annonces.length + (annonces.length > 1 ? " annonces trouvées" : " annonce trouvée")
    : "Prends une photo, SAMII écrit ton annonce, tu publies en une minute."}</p>

<h2>${q ? "Résultats" : "Dernières annonces"}</h2>
${annonces.length
    ? `<div class="grille">${annonces.map((a) => carte(req, a)).join("")}</div>`
    : `<div class="vide-liste">
         <p><strong>${q ? "Rien ne correspond à cette recherche." : "Aucune annonce pour le moment."}</strong></p>
         <p>Sois le premier : prends une photo de ce que tu veux vendre.</p>
         <a class="bouton vendre" href="/vendre">Vendre un article</a>
       </div>`}

${q ? "" : `<h2>Parcourir par catégorie</h2>
${avecQuelqueChose.length
    ? `<div class="categories">${avecQuelqueChose.map((c) => carteCat(c, c.n)).join("")}</div>`
    : ""}
${vides.length
    ? `<details class="repli"${avecQuelqueChose.length ? "" : " open"}>
         <summary>${avecQuelqueChose.length ? "Les " + vides.length + " autres catégories" : "Toutes les catégories"}</summary>
         <div class="categories">${vides.map((c) => carteCat(c, 0)).join("")}</div>
       </details>`
    : ""}`}
`;

    res.send(page({ req, titre: q ? q : "Acheter et vendre en Algérie", corps, recherche: q }));
});

// ══════════════════════════════════════════════════════════════════════════
// UNE CATÉGORIE
// ══════════════════════════════════════════════════════════════════════════
router.get("/c/:categorie", async (req, res) => {
    const COM = communauteDe(res);
    const slug = COM.slug || "samii";

    // Un identifiant qui arrive de l'URL n'est jamais digne de confiance :
    // on ne garde que ceux du catalogue.
    const cat = CATEGORIES.find((c) => c.id === req.params.categorie);
    if (!cat) return res.redirect(lien(req));

    const p = Math.max(1, parseInt(req.query.p, 10) || 1);

    let annonces = [];
    try {
        const params = [];
        const filtre = clauseCommunaute(params, slug);
        params.push(cat.id);
        const iCat = params.length;
        params.push(PAR_PAGE, (p - 1) * PAR_PAGE);
        annonces = await db.query(
            `SELECT id, titre, prix, devise, ville, photo_url, photos_urls, caracteristiques
               FROM annonces
              WHERE actif = true AND ${filtre} AND categorie = $${iCat}
              ORDER BY created_at DESC
              LIMIT $${params.length - 1} OFFSET $${params.length}`,
            params,
        );
    } catch (err) {
        console.error("❌ GET /og/c :", err.message);
    }

    const corps = `
<p class="fil"><a href="${lien(req)}">Accueil</a> · ${echapper(cat.label)}</p>
<h1>${echapper(cat.label)}</h1>
<p class="sous">${annonces.length ? annonces.length + " annonce" + (annonces.length > 1 ? "s" : "") + " sur cette page" : ""}</p>
${annonces.length
    ? `<div class="grille">${annonces.map((a) => carte(req, a)).join("")}</div>
       <div class="pagination">
         ${p > 1 ? `<a class="bouton fantome" href="${lien(req, "/c/" + encodeURIComponent(cat.id))}?p=${p - 1}">Page précédente</a>` : ""}
         ${annonces.length === PAR_PAGE ? `<a class="bouton fantome" href="${lien(req, "/c/" + encodeURIComponent(cat.id))}?p=${p + 1}">Page suivante</a>` : ""}
       </div>`
    : `<div class="vide-liste">
         <p><strong>Rien dans cette catégorie pour l'instant.</strong></p>
         <a class="bouton vendre" href="/vendre">Vendre un article</a>
       </div>`}
`;

    res.send(page({ req, titre: cat.label, corps }));
});

// ══════════════════════════════════════════════════════════════════════════
// UNE ANNONCE
// ══════════════════════════════════════════════════════════════════════════
router.get("/a/:id", async (req, res) => {
    const COM = communauteDe(res);
    const slug = COM.slug || "samii";

    let a = null;
    try {
        // Le filtre de communauté est ici AUSSI, et il n'est pas redondant :
        // sans lui, une annonce de chez nous s'ouvrirait sur le domaine
        // d'une partenaire pour qui connaît son identifiant.
        const params = [];
        const filtre = clauseCommunaute(params, slug);
        params.push(String(req.params.id).slice(0, 64));
        const lignes = await db.query(
            `SELECT * FROM annonces
              WHERE actif = true AND ${filtre} AND id::text = $${params.length} LIMIT 1`,
            params,
        );
        a = lignes[0] || null;
    } catch (err) {
        console.error("❌ GET /og/a :", err.message);
    }

    if (!a) {
        return res.status(404).send(page({
            req, titre: "Annonce introuvable",
            corps: `<h1>Cette annonce n'existe plus</h1>
<p class="sous">Elle a peut-être été vendue ou retirée.</p>
<a class="bouton" href="${lien(req)}">Retour à l'accueil</a>`,
        }));
    }

    // ── LE COMPTEUR DE VUES, QUI N'AVAIT JAMAIS ÉTÉ BRANCHÉ ─────────────
    //
    // La colonne `annonces.vues` existe depuis le début. Mesuré : AUCUN
    // endroit du code ne l'incrémente. Elle vaut donc zéro partout, et
    // l'espace vendeur afficherait « 0 vue » sur une annonce que trente
    // personnes ont ouverte.
    //
    // On compte ici, et seulement ici. Deux bornes :
    //   — la vue du vendeur sur sa propre annonce ne compte pas, sinon le
    //     chiffre dit surtout combien de fois il est venu la regarder ;
    //   — l'écriture est détachée et ne lève jamais : personne ne doit
    //     voir une page d'erreur parce qu'un compteur a échoué.
    //
    // Les annonces publiées avant aujourd'hui repartent donc de zéro. C'est
    // exact : personne ne comptait.
    if (!req.session?.loggedIn || String(req.session.userId) !== String(a.vendeur_id)) {
        db.query(`UPDATE annonces SET vues = COALESCE(vues, 0) + 1 WHERE id = $1`, [a.id])
            .catch((err) => console.error("❌ compteur de vues :", err.message));
    }

    let photos = [];
    try { photos = JSON.parse(a.photos_urls || "[]"); } catch { photos = []; }
    if (!Array.isArray(photos) || !photos.length) photos = a.photo_url ? [a.photo_url] : [];

    let carac = {};
    try { carac = JSON.parse(a.caracteristiques || "{}"); } catch { carac = {}; }
    const etat = ETATS.find((e) => e.id === carac.etat);

    const detail = (nom, valeur) => valeur
        ? `<div class="ligne"><span>${echapper(nom)}</span><span>${echapper(valeur)}</span></div>` : "";

    // `moi` sert à ne pas proposer à quelqu'un de s'écrire à lui-même —
    // /messages/envoyer le refuse déjà, mais afficher un bouton qui ne peut
    // que rater est une façon de mentir à l'écran.
    const connecte = !!req.session?.loggedIn;
    const sonAnnonce = connecte && String(req.session.userId) === String(a.vendeur_id);

    const corps = `
<p class="fil"><a href="${lien(req)}">Accueil</a> · <a href="${lien(req, "/c/" + encodeURIComponent(a.categorie || ""))}">${echapper(categoryLabel(a.categorie))}</a></p>
<div class="fiche">
  <div class="photos">
    ${photos.length
        ? photos.slice(0, 3).map((u) => '<img src="' + echapper(u) + '" alt="">').join("")
        : '<div class="vide-liste">Sans photo</div>'}
  </div>
  <div>
    <h1>${echapper(a.titre)}</h1>
    <p class="prix">${echapper(prixAffiche(a))}</p>
    ${etat ? '<p><span class="puce">' + echapper(etat.label) + "</span></p>" : ""}
    ${a.description ? "<p>" + echapper(a.description).replace(/\n/g, "<br>") + "</p>" : ""}

    <div class="bloc">
      ${detail("Vendeur", a.vendeur_nom)}
      ${detail("Ville", a.ville)}
      ${detail("Marque", carac.marque)}
      ${detail("Taille", carac.taille)}
      ${detail("Catégorie", categoryLabel(a.categorie))}
    </div>

    ${sonAnnonce
        ? '<div class="avis">C\'est ton annonce.</div>'
        : connecte
            ? `<div class="bloc">
                 <strong>Écrire au vendeur</strong>
                 <p class="sous" style="margin:6px 0 10px">Il recevra ton message avec le titre de l'annonce.</p>
                 <textarea id="message" maxlength="2000" placeholder="Bonjour, est-ce toujours disponible ?"></textarea>
                 <button class="bouton" id="envoyer" style="margin-top:10px;width:100%">Envoyer</button>
                 <div id="retour"></div>
               </div>`
            : `<div class="bloc">
                 <strong>Écrire au vendeur</strong>
                 <p class="sous" style="margin:6px 0 10px">Connecte-toi pour envoyer un message.</p>
                 <a class="bouton" href="/login?suite=${encodeURIComponent(lien(req, "/a/" + a.id))}">Se connecter</a>
               </div>`}
  </div>
</div>

${connecte && !sonAnnonce ? `<script>
(function () {
  "use strict";
  var DEST = ${pourScript(a.vendeur_id)};
  var ANNONCE = ${pourScript(a.id)};
  var TITRE = ${pourScript(a.titre)};
  var bouton = document.getElementById("envoyer");
  var zone = document.getElementById("retour");

  function dire(texte) {
    zone.innerHTML = texte ? '<div class="avis">' + texte + "</div>" : "";
  }

  bouton.addEventListener("click", async function () {
    var contenu = document.getElementById("message").value.trim();
    if (!contenu) { dire("Écris ton message d'abord."); return; }
    bouton.disabled = true;
    var j;
    try {
      var r = await fetch("/messages/envoyer", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          destinataire: DEST,
          annonce: ANNONCE,
          contenu: "À propos de : " + TITRE + "\\n\\n" + contenu
        })
      });
      j = await r.json();
    } catch (err) {
      j = { success: false, error: "Le serveur n'a pas répondu." };
    }
    bouton.disabled = false;
    if (j && j.success) {
      document.getElementById("message").value = "";
      dire("Message envoyé. Tu le retrouveras dans tes messages.");
    } else {
      dire((j && j.error) || "Le message n'est pas parti.");
    }
  });
})();
</script>` : ""}
`;

    res.send(page({ req, titre: a.titre, corps }));
});

module.exports = router;

// Partagés avec l'espace vendeur, qui est un autre routeur : une seule
// feuille de style et une seule façon d'afficher un prix. Deux copies
// finiraient par ne plus dire la même chose, et c'est toujours celle qu'on
// ne regarde pas qui se trompe.
module.exports.gabarit = page;
module.exports.prixAffiche = prixAffiche;
module.exports.echapper = echapper;
