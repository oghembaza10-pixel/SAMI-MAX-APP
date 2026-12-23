// ==========================================================================
// SAMII OS — LA PORTE « VENDRE » D'OG MARKETPLACE
// ==========================================================================
//
// POURQUOI UNE PORTE SÉPARÉE.
//
// routes/marketplace.js fait 6 862 lignes et contient tout : le catalogue,
// la fiche produit, le formulaire de publication, les favoris, les avis et
// les commandes. Tout au même endroit, et aucun chemin évident pour qui
// veut simplement vendre quelque chose.
//
// Ce fichier est NEUF et ne touche à rien. L'ancien continue de servir
// /marketplace exactement comme avant ; celui-ci ouvre /vendre à côté. Rien
// de ce qui marche aujourd'hui ne change, et le jour où plus personne
// n'appelle l'ancien formulaire, il s'éteint tout seul.
//
// ── CE QUE CETTE PORTE FAIT DE DIFFÉRENT ─────────────────────────────────
//
// Trois écrans, et le deuxième est la raison d'être de la chose :
//
//   1. la photo
//   2. SAMII propose titre, description, catégorie, état, prix
//   3. le vendeur corrige et publie
//
// L'IA ne publie rien. Elle remplit un formulaire que quelqu'un relit. La
// différence n'est pas théorique : un titre inventé reste un titre inventé,
// et c'est le vendeur qui en répond, pas nous.
//
// ── SI SAMII NE RÉPOND PAS, ON PUBLIE QUAND MÊME ─────────────────────────
//
// Une panne d'IA ne doit jamais empêcher quelqu'un de vendre. Quand
// `annonceIA.proposer()` rend `degrade`, l'écran le dit en une phrase et
// montre le formulaire vide. Le vendeur perd l'aide, pas la vente.
//
// ── CE QUI EST STOCKÉ, ET OÙ ─────────────────────────────────────────────
//
// On écrit dans la table `annonces` existante, sans y ajouter la moindre
// colonne : la base est en production. L'état, la marque et la taille vont
// dans `caracteristiques`, qui existe déjà et qui est faite pour ça.
//
// `type_vendeur` vaut 'particulier' ici — l'ancien formulaire écrit
// 'marchand'. C'est ce qui distinguera les trois espaces d'OG Marketplace
// sans ajouter une table.
// ==========================================================================
const express = require("express");
const router = express.Router();

const db = require("../services/db");
const communautes = require("../config/communautes");
const CLOUDINARY = require("../config/cloudinary");
const annonceIA = require("../services/annonceIA");
const { CATEGORIES } = require("../config/marketplace-catalog");
const { ETATS } = require("../services/annonceIA");

// L'identité vient de la session, jamais du corps de la requête. Cette
// règle a été violée quatre fois dans ce dépôt — discussions, fil,
// publications, messages privés — et chaque fois quelqu'un a pu écrire à la
// place de quelqu'un d'autre.
function requireAuth(req, res, next) {
    if (!req.session?.loggedIn) {
        if (req.path.startsWith("/api/")) return res.status(401).json({ error: "Non connecté" });
        return res.redirect("/login?suite=/vendre");
    }
    next();
}

function echapper(valeur) {
    return String(valeur ?? "").replace(/[&<>"']/g, (c) => ({
        "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
    }[c]));
}

function communauteDe(res) {
    return res.locals?.COM || communautes.get(communautes.DEFAUT);
}

// ══════════════════════════════════════════════════════════════════════════
// 1. SAMII REGARDE LA PHOTO
// ══════════════════════════════════════════════════════════════════════════
//
// Appelée en JSON par la page, une fois la photo déposée sur Cloudinary par
// le navigateur. On ne reçoit donc qu'une URL — jamais des octets, qui
// feraient passer plusieurs mégaoctets par notre serveur pour rien.
router.post("/api/analyser", requireAuth, async (req, res) => {
    const COM = communauteDe(res);
    const { imageUrl, indice } = req.body || {};

    // Une URL qui n'est pas la nôtre n'a rien à faire ici : sans ce garde,
    // n'importe qui ferait télécharger n'importe quoi par notre serveur.
    const nuage = CLOUDINARY.CLOUD_NAME;
    const attendu = new RegExp("^https://res\\.cloudinary\\.com/" + nuage + "/", "i");
    if (!attendu.test(String(imageUrl || ""))) {
        return res.status(400).json({ ok: false, motif: "photo non reconnue" });
    }

    try {
        const r = await annonceIA.proposer({
            imageUrl: String(imageUrl),
            indice: String(indice || ""),
            communaute: COM.slug || "samii",
        });
        return res.json(r);
    } catch (err) {
        console.error("❌ POST /vendre/api/analyser :", err.message);
        return res.status(200).json({ ok: false, degrade: true, motif: "erreur interne" });
    }
});

// ══════════════════════════════════════════════════════════════════════════
// 2. LA PUBLICATION
// ══════════════════════════════════════════════════════════════════════════
router.post("/api/publier", requireAuth, async (req, res) => {
    const COM = communauteDe(res);
    const b = req.body || {};

    const titre = String(b.titre || "").trim().slice(0, 120);
    const description = String(b.description || "").trim().slice(0, 2000);
    const ville = String(b.ville || "").trim().slice(0, 60);
    const categorie = CATEGORIES.some((c) => c.id === b.categorie) ? b.categorie : null;
    const etat = ETATS.some((e) => e.id === b.etat) ? b.etat : null;
    const marque = String(b.marque || "").trim().slice(0, 40);
    const taille = String(b.taille || "").trim().slice(0, 20);

    // Le prix part en chiffres nus, la devise dans sa colonne. La colonne
    // `prix` est en TEXTE (défaut relevé à l'audit) ; écrire « 2500 » plutôt
    // que « 2500 DA » rendra la migration en numérique triviale, et évite
    // que la conversion EUR de la marketplace ne morde sur un prix algérien.
    const prixNombre = Math.round(Number(String(b.prix || "").replace(/[^\d.]/g, "")));
    if (!titre || !categorie || !Number.isFinite(prixNombre) || prixNombre <= 0) {
        return res.status(400).json({ ok: false, motif: "titre, catégorie et prix sont obligatoires" });
    }

    // Les photos : uniquement les nôtres, trois au maximum, comme l'ancien
    // formulaire.
    const nuage = CLOUDINARY.CLOUD_NAME;
    const attendu = new RegExp("^https://res\\.cloudinary\\.com/" + nuage + "/", "i");
    const photos = (Array.isArray(b.photos) ? b.photos : [])
        .map((p) => String(p || ""))
        .filter((p) => attendu.test(p))
        .slice(0, 3);
    if (!photos.length) {
        return res.status(400).json({ ok: false, motif: "au moins une photo est nécessaire" });
    }

    // Ce que la table ne sait pas encore nommer en colonnes propres. La
    // colonne existe déjà : on ne touche pas au schéma d'une base qui a de
    // vrais comptes dedans pour trois champs de confort.
    const caracteristiques = JSON.stringify({ etat, marque: marque || null, taille: taille || null });

    try {
        const lignes = await db.query(
            `INSERT INTO annonces
                (titre, categorie, prix, devise, pays, ville, description,
                 photo_url, photos_urls, caracteristiques,
                 vendeur_id, vendeur_nom, type_vendeur, actif, communaute)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 'particulier', true, $13)
             RETURNING id`,
            [
                titre,
                categorie,
                String(prixNombre),
                "DZD",
                "DZ",
                ville,
                description,
                photos[0],
                JSON.stringify(photos),
                caracteristiques,
                req.session.userId,
                String(req.session.nom || "Vendeur").trim(),
                COM.slug || "samii",
            ],
        );
        return res.json({ ok: true, id: lignes[0]?.id });
    } catch (err) {
        console.error("❌ POST /vendre/api/publier :", err.message);
        return res.status(500).json({ ok: false, motif: "l'annonce n'a pas pu être enregistrée" });
    }
});

// ══════════════════════════════════════════════════════════════════════════
// 3. L'ÉCRAN
// ══════════════════════════════════════════════════════════════════════════
//
// ⚠️ AUCUN BACKTICK DANS LES COMMENTAIRES CI-DESSOUS. Cette page est
// construite avec res.send et un template literal : un backtick dans un
// commentaire CSS ou JS à l'intérieur ferme le template, et Node signale
// alors l'erreur des centaines de lignes plus loin. Le piège a coûté huit
// fois dans ce dépôt. Le JavaScript de la page assemble donc ses chaînes
// avec des +, sans gabarits, pour la même raison.
router.get("/", requireAuth, (req, res) => {
    const COM = communauteDe(res);
    const marque = echapper(COM.nom || "OG Marketplace");

    const optionsCategories = CATEGORIES
        .map((c) => '<option value="' + echapper(c.id) + '">' + echapper(c.label) + "</option>")
        .join("");
    const optionsEtats = ETATS
        .map((e) => '<option value="' + echapper(e.id) + '">' + echapper(e.label) + "</option>")
        .join("");

    res.send(`<!DOCTYPE html>
<html lang="fr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Vendre — ${marque}</title>
<style>
:root {
  --fond: #faf9f7; --carte: #ffffff; --encre: #1b2129; --doux: #5b6675;
  --trait: #e2ded7; --accent: #0f6d7a; --accent-pale: #e4f0f1;
  --ok: #2f6b43; --alerte: #8a5a10; --alerte-pale: #f7efdd;
}
@media (prefers-color-scheme: dark) {
  :root:not([data-theme="light"]) {
    color-scheme: dark;
    --fond: #11151b; --carte: #191f27; --encre: #e9e7e3; --doux: #98a2b0;
    --trait: #2b323d; --accent: #4cc0cf; --accent-pale: #142e33;
    --ok: #6cc389; --alerte: #d9a84a; --alerte-pale: #2b2415;
  }
}
:root[data-theme="dark"] {
  color-scheme: dark;
  --fond: #11151b; --carte: #191f27; --encre: #e9e7e3; --doux: #98a2b0;
  --trait: #2b323d; --accent: #4cc0cf; --accent-pale: #142e33;
  --ok: #6cc389; --alerte: #d9a84a; --alerte-pale: #2b2415;
}
* { box-sizing: border-box; }
body {
  margin: 0; background: var(--fond); color: var(--encre);
  font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
  font-size: 16px; line-height: 1.6;
}
.enveloppe { max-width: 680px; margin: 0 auto; padding: 28px 16px 80px; }
h1 { font-size: 1.6rem; margin: 0 0 6px; letter-spacing: -.01em; }
.sous { color: var(--doux); margin: 0 0 26px; }
.etape { background: var(--carte); border: 1px solid var(--trait); border-radius: 12px; padding: 20px; margin-bottom: 18px; }
.etape[hidden] { display: none; }
.numero {
  display: inline-block; font-size: 12px; font-weight: 700; letter-spacing: .08em;
  text-transform: uppercase; color: var(--accent); margin-bottom: 10px;
}
label { display: block; font-weight: 600; font-size: 14px; margin: 16px 0 6px; }
input[type="text"], input[type="number"], textarea, select {
  width: 100%; padding: 11px 12px; font: inherit; font-size: 15px;
  color: var(--encre); background: var(--fond);
  border: 1px solid var(--trait); border-radius: 8px;
}
textarea { min-height: 120px; resize: vertical; }
.bouton {
  display: inline-flex; align-items: center; justify-content: center; gap: 8px;
  padding: 13px 22px; font: inherit; font-weight: 600; font-size: 15px;
  color: #fff; background: var(--accent); border: none; border-radius: 9px;
  cursor: pointer; width: 100%;
}
.bouton:disabled { opacity: .55; cursor: default; }
.bouton.secondaire { background: transparent; color: var(--accent); border: 1px solid var(--accent); }
.photos { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 12px; }
.photos img { width: 92px; height: 92px; object-fit: cover; border-radius: 8px; border: 1px solid var(--trait); }
.depot {
  border: 2px dashed var(--trait); border-radius: 10px; padding: 26px 16px;
  text-align: center; color: var(--doux); cursor: pointer; background: var(--fond);
}
.avis { border-radius: 9px; padding: 13px 15px; font-size: 14.5px; margin: 14px 0; }
.avis.info { background: var(--accent-pale); }
.avis.alerte { background: var(--alerte-pale); color: var(--alerte); }
.comparables { margin-top: 14px; font-size: 14px; }
.comparables li { margin-bottom: 4px; color: var(--doux); }
.duo { display: flex; gap: 12px; flex-wrap: wrap; }
.duo > div { flex: 1 1 150px; min-width: 0; }
.aide { font-size: 13px; color: var(--doux); margin-top: 5px; }
:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
</style>
</head>
<body>
<main class="enveloppe">

  <h1>Vendre un article</h1>
  <p class="sous">Prends une photo. SAMII écrit l'annonce, tu corriges ce qui ne va pas.</p>

  <section class="etape" id="etape-photo">
    <span class="numero">Étape 1 — la photo</span>
    <div class="depot" id="depot">
      <strong>Choisir une photo</strong>
      <div class="aide">Trois au maximum. La première est celle que SAMII regarde.</div>
    </div>
    <input type="file" id="fichier" accept="image/*" multiple hidden>
    <div class="photos" id="apercu"></div>
    <label for="indice">Une précision, si tu veux (facultatif)</label>
    <input type="text" id="indice" placeholder="Taille M, porté deux fois">
    <div id="avis-photo"></div>
    <button class="bouton" id="analyser" disabled style="margin-top:16px">Demander à SAMII</button>
  </section>

  <section class="etape" id="etape-form" hidden>
    <span class="numero">Étape 2 — ce que SAMII propose</span>
    <div id="avis-ia"></div>

    <label for="titre">Titre</label>
    <input type="text" id="titre" maxlength="120">

    <label for="description">Description</label>
    <textarea id="description" maxlength="2000"></textarea>

    <label for="categorie">Catégorie</label>
    <select id="categorie"><option value="">— choisir —</option>${optionsCategories}</select>

    <div class="duo">
      <div>
        <label for="etat">État</label>
        <select id="etat"><option value="">— choisir —</option>${optionsEtats}</select>
      </div>
      <div>
        <label for="marque">Marque</label>
        <input type="text" id="marque" maxlength="40">
      </div>
      <div>
        <label for="taille">Taille</label>
        <input type="text" id="taille" maxlength="20">
      </div>
    </div>

    <div class="duo">
      <div>
        <label for="prix">Prix en dinars</label>
        <input type="number" id="prix" min="1" step="1" inputmode="numeric">
        <div class="aide" id="aide-prix"></div>
      </div>
      <div>
        <label for="ville">Ville</label>
        <input type="text" id="ville" maxlength="60" placeholder="Oran">
      </div>
    </div>

    <div id="zone-comparables"></div>
    <div id="avis-publication"></div>
    <button class="bouton" id="publier" style="margin-top:20px">Publier l'annonce</button>
    <button class="bouton secondaire" id="recommencer" style="margin-top:10px">Changer de photo</button>
  </section>

  <section class="etape" id="etape-fin" hidden>
    <span class="numero">C'est en ligne</span>
    <p id="texte-fin"></p>
    <a class="bouton" id="voir" href="/marketplace">Voir sur la place de marché</a>
  </section>

</main>

<script>
(function () {
  "use strict";
  var NUAGE = ${JSON.stringify(CLOUDINARY.CLOUD_NAME)};
  var PRESET = ${JSON.stringify(CLOUDINARY.UPLOAD_PRESET)};
  var photos = [];

  function $(id) { return document.getElementById(id); }
  function avis(cible, texte, genre) {
    $(cible).innerHTML = texte
      ? '<div class="avis ' + (genre || "info") + '">' + texte + "</div>"
      : "";
  }
  function echapper(s) {
    var d = document.createElement("div");
    d.textContent = s == null ? "" : String(s);
    return d.innerHTML;
  }

  $("depot").addEventListener("click", function () { $("fichier").click(); });

  $("fichier").addEventListener("change", async function (e) {
    var liste = Array.prototype.slice.call(e.target.files || []).slice(0, 3 - photos.length);
    if (!liste.length) return;
    avis("avis-photo", "Envoi de la photo...", "info");
    for (var i = 0; i < liste.length; i++) {
      try {
        var corps = new FormData();
        corps.append("file", liste[i]);
        corps.append("upload_preset", PRESET);
        var r = await fetch("https://api.cloudinary.com/v1_1/" + NUAGE + "/image/upload",
                            { method: "POST", body: corps });
        var j = await r.json();
        if (j && j.secure_url) photos.push(j.secure_url);
      } catch (err) {
        avis("avis-photo", "Une photo n'a pas pu être envoyée. Réessaie.", "alerte");
      }
    }
    $("apercu").innerHTML = photos.map(function (u) {
      return '<img src="' + echapper(u) + '" alt="">';
    }).join("");
    avis("avis-photo", "");
    $("analyser").disabled = photos.length === 0;
  });

  $("analyser").addEventListener("click", async function () {
    if (!photos.length) return;
    $("analyser").disabled = true;
    $("analyser").textContent = "SAMII regarde ta photo...";
    var r, j;
    try {
      r = await fetch("/vendre/api/analyser", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ imageUrl: photos[0], indice: $("indice").value })
      });
      j = await r.json();
    } catch (err) {
      j = { ok: false, degrade: true };
    }
    $("analyser").disabled = false;
    $("analyser").textContent = "Demander à SAMII";

    $("etape-photo").hidden = true;
    $("etape-form").hidden = false;

    if (!j || !j.ok) {
      // On ne bloque jamais la vente sur une panne d'IA : formulaire vide,
      // et on le dit en une phrase plutôt que de faire semblant.
      avis("avis-ia",
        "SAMII n'a pas pu lire ta photo cette fois. Remplis les champs toi-même, "
        + "ton annonce sera publiée pareil.", "alerte");
      return;
    }

    var p = j.proposition || {};
    $("titre").value = p.titre || "";
    $("description").value = p.description || "";
    if (p.categorie) $("categorie").value = p.categorie;
    if (p.etat) $("etat").value = p.etat;
    if (p.marque) $("marque").value = p.marque;

    if (p.prix_min && p.confiance_prix !== "aucune") {
      $("prix").value = p.prix_min;
      $("aide-prix").textContent = "SAMII estime entre " + p.prix_min + " et "
        + (p.prix_max || p.prix_min) + " DA. C'est une supposition, pas une mesure.";
    } else {
      $("aide-prix").textContent = "SAMII n'a pas su estimer le prix. À toi de le fixer.";
    }

    var notes = (p.a_verifier || []).map(function (x) { return echapper(x); });
    avis("avis-ia", notes.length
      ? "SAMII a rempli ce qu'il a pu voir. À vérifier&nbsp;: " + notes.join(" &middot; ")
      : "SAMII a rempli ce qu'il a pu voir. Relis avant de publier.", "info");

    var comps = j.comparables || [];
    if (comps.length) {
      $("zone-comparables").innerHTML =
        '<div class="comparables"><strong>Ce qui est en vente dans cette catégorie</strong><ul>'
        + comps.map(function (c) {
            return "<li>" + echapper(c.titre) + " — " + echapper(c.prix) + " "
                 + echapper(c.devise || "DZD") + (c.ville ? " (" + echapper(c.ville) + ")" : "") + "</li>";
          }).join("")
        + "</ul></div>";
    }
  });

  $("recommencer").addEventListener("click", function () {
    photos = [];
    $("apercu").innerHTML = "";
    $("fichier").value = "";
    $("analyser").disabled = true;
    $("etape-form").hidden = true;
    $("etape-photo").hidden = false;
  });

  $("publier").addEventListener("click", async function () {
    $("publier").disabled = true;
    avis("avis-publication", "");
    var charge = {
      titre: $("titre").value,
      description: $("description").value,
      categorie: $("categorie").value,
      etat: $("etat").value,
      marque: $("marque").value,
      taille: $("taille").value,
      prix: $("prix").value,
      ville: $("ville").value,
      photos: photos
    };
    var j;
    try {
      var r = await fetch("/vendre/api/publier", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(charge)
      });
      j = await r.json();
    } catch (err) {
      j = { ok: false, motif: "le serveur n'a pas répondu" };
    }
    $("publier").disabled = false;
    if (!j || !j.ok) {
      avis("avis-publication", echapper((j && j.motif) || "la publication a échoué"), "alerte");
      return;
    }
    $("etape-form").hidden = true;
    $("etape-fin").hidden = false;
    $("texte-fin").textContent = "Ton annonce est en ligne. Les acheteurs peuvent te contacter par message.";
  });
})();
</script>
</body>
</html>`);
});

module.exports = router;
