// ==========================================================================
// SAMII OS — OG MARKETPLACE : L'ESPACE DU VENDEUR
// ==========================================================================
//
// CE QU'IL MONTRE, ET CE QU'IL NE MONTRE PAS.
//
// Une fois son annonce publiée, le vendeur n'avait plus d'écran à lui : il
// ne savait pas si quelqu'un l'avait vue, ni comment la corriger. Cet
// écran lui rend ses annonces, et trois chiffres qui sont VRAIS.
//
// ── CE QUI MANQUE EST DIT, PAS SIMULÉ ────────────────────────────────────
//
// Une place de marché complète montrerait ici les ventes, les colis à
// expédier et le solde à recevoir. Rien de tout ça n'existe : tant que
// `annonces.prix` est une colonne de TEXTE, aucune commande ne peut être
// passée ni aucune commission calculée. Des onglets « Ventes » et
// « Solde » vides en permanence ne seraient pas une avance, ce serait un
// mensonge à l'écran — on les écrit le jour où ils auront quelque chose à
// dire. En attendant, la page le NOMME.
//
// ── LES TROIS CHIFFRES, ET D'OÙ ILS VIENNENT ─────────────────────────────
//
//   annonces en ligne  `annonces.actif` — direct.
//   vues               `annonces.vues`, incrémenté par /og/a/:id. Cette
//                      colonne existait depuis le début et n'était
//                      incrémentée NULLE PART : elle valait zéro partout.
//                      Elle compte depuis que la fiche OG la branche, donc
//                      les annonces plus anciennes repartent de zéro — et
//                      c'est exact, personne ne comptait.
//   messages reçus     `messages_prives.annonce_id`. Le champ existait
//                      déjà : « à propos de cette annonce ».
//
// On ne lit NI `favoris` NI `avis` : mesuré, ces deux tables ne sont pas
// créées par services/schema.js — seulement par des scripts lancés à la
// main. Sur une base neuve elles n'existent pas, et la page tomberait.
//
// ── CE QUI EST À MOI, ET RIEN D'AUTRE ────────────────────────────────────
//
// Chaque lecture et chaque écriture porte DEUX conditions : la communauté,
// et `vendeur_id = la session`. La seconde n'est pas redondante : sans
// elle, un identifiant d'annonce tapé à la main laisserait modifier
// l'annonce de quelqu'un d'autre. L'identité vient de la session, jamais
// du corps de la requête — règle écrite après quatre incidents.
// ==========================================================================
const express = require("express");
const router = express.Router();

const db = require("../services/db");
const communautes = require("../config/communautes");
const { CATEGORIES } = require("../config/marketplace-catalog");
const og = require("./og");

const gabarit = og.gabarit;
const prixAffiche = og.prixAffiche;
const echapper = og.echapper;

const ACCUEIL = "/og";

function requireAuth(req, res, next) {
    if (!req.session?.loggedIn) {
        if (req.path.startsWith("/api/")) return res.status(401).json({ error: "Non connecté" });
        return res.redirect("/login?suite=/mon-espace");
    }
    next();
}

function communauteDe(res) {
    return res.locals?.COM || communautes.get(communautes.DEFAUT);
}

function premierePhoto(ligne) {
    try {
        const liste = JSON.parse(ligne.photos_urls || "[]");
        if (Array.isArray(liste) && liste[0]) return String(liste[0]);
    } catch { /* on retombe plus bas */ }
    return String(ligne.photo_url || "");
}

// ══════════════════════════════════════════════════════════════════════════
// L'ÉCRAN
// ══════════════════════════════════════════════════════════════════════════
//
// ⚠️ AUCUN BACKTICK DANS LES COMMENTAIRES DU GABARIT. Le piège a coûté huit
// fois ici : il ferme le template et Node signale l'erreur ailleurs. Le
// JavaScript de la page assemble ses chaînes avec des +, pour la même
// raison.
router.get("/", requireAuth, async (req, res) => {
    const COM = communauteDe(res);
    const slug = COM.slug || "samii";
    const moi = req.session.userId;

    let annonces = [];
    try {
        // Les messages sont comptés dans la même requête : une seconde
        // requête par annonce ferait trente allers-retours sur une page.
        // `annonce_id` est du TEXTE dans messages_prives et `annonces.id`
        // un entier, d'où la conversion explicite.
        annonces = await db.query(
            `SELECT a.id, a.titre, a.prix, a.devise, a.ville, a.categorie, a.description,
                    a.photo_url, a.photos_urls, a.actif, COALESCE(a.vues, 0) AS vues,
                    a.created_at,
                    (SELECT COUNT(*)::int FROM messages_prives m
                      WHERE m.annonce_id = a.id::text AND m.destinataire_id = $1) AS messages
               FROM annonces a
              WHERE a.vendeur_id = $1 AND COALESCE(a.communaute, 'samii') = $2
              ORDER BY a.created_at DESC
              LIMIT 100`,
            [moi, slug],
        );
    } catch (err) {
        console.error("❌ GET /mon-espace :", err.message);
    }

    const enLigne = annonces.filter((a) => a.actif).length;
    const vues = annonces.reduce((s, a) => s + (Number(a.vues) || 0), 0);
    const messages = annonces.reduce((s, a) => s + (Number(a.messages) || 0), 0);

    const options = (choisie) => CATEGORIES
        .map((c) => '<option value="' + echapper(c.id) + '"'
            + (c.id === choisie ? " selected" : "") + ">" + echapper(c.label) + "</option>")
        .join("");

    const rang = (a) => `
<article class="rang${a.actif ? "" : " eteinte"}" data-id="${echapper(a.id)}">
  <div class="vignette">${premierePhoto(a)
      ? '<img src="' + echapper(premierePhoto(a)) + '" alt="" loading="lazy">'
      : '<div class="sans">—</div>'}</div>
  <div class="corps">
    <div class="haut">
      <a class="titre" href="${ACCUEIL}/a/${encodeURIComponent(a.id)}">${echapper(a.titre)}</a>
      ${a.actif ? "" : '<span class="puce eteinte">Hors ligne</span>'}
    </div>
    <div class="prix">${echapper(prixAffiche(a))}</div>
    <div class="mesures">
      <span><strong>${Number(a.vues) || 0}</strong> vue${(Number(a.vues) || 0) > 1 ? "s" : ""}</span>
      <span><strong>${Number(a.messages) || 0}</strong> message${(Number(a.messages) || 0) > 1 ? "s" : ""}</span>
      ${a.ville ? "<span>" + echapper(a.ville) + "</span>" : ""}
    </div>
    <div class="actions">
      <button class="lien-action" data-geste="modifier">Modifier</button>
      <button class="lien-action" data-geste="basculer">${a.actif ? "Mettre hors ligne" : "Remettre en ligne"}</button>
    </div>
    <div class="edition" hidden>
      <label>Titre<input type="text" data-champ="titre" value="${echapper(a.titre)}" maxlength="120"></label>
      <div class="duo">
        <label>Prix en dinars<input type="number" data-champ="prix" min="1" step="1" value="${echapper(String(a.prix || "").replace(/[^\d]/g, ""))}"></label>
        <label>Ville<input type="text" data-champ="ville" value="${echapper(a.ville || "")}" maxlength="60"></label>
      </div>
      <label>Catégorie<select data-champ="categorie">${options(a.categorie)}</select></label>
      <label>Description<textarea data-champ="description" maxlength="2000">${echapper(a.description || "")}</textarea></label>
      <button class="bouton" data-geste="enregistrer">Enregistrer</button>
      <div class="retour"></div>
    </div>
  </div>
</article>`;

    const corps = `
<h1>Mes annonces</h1>
<p class="sous">Ce que tu vends, et ce que ça fait.</p>

<div class="tuiles">
  <div class="tuile"><div class="n">${enLigne}</div><div class="l">en ligne</div></div>
  <div class="tuile"><div class="n">${vues}</div><div class="l">vue${vues > 1 ? "s" : ""}</div></div>
  <div class="tuile"><div class="n">${messages}</div><div class="l">message${messages > 1 ? "s" : ""}</div></div>
</div>

${annonces.length
    ? annonces.map(rang).join("")
    : `<div class="vide-liste">
         <p><strong>Tu n'as pas encore d'annonce.</strong></p>
         <a class="bouton vendre" href="/vendre">Vendre un article</a>
       </div>`}

<div class="bientot">
  <strong>Ce qui n'est pas encore là</strong>
  <p>Tes ventes, tes colis à expédier et ton solde apparaîtront ici quand
  les commandes seront ouvertes. Aujourd'hui un acheteur peut te trouver et
  t'écrire&nbsp;; il ne peut pas encore commander. On préfère te le dire
  plutôt que de t'afficher des onglets vides.</p>
  <p><a href="/messages">Voir mes messages</a></p>
</div>

<style>
.tuiles { display: flex; gap: 12px; flex-wrap: wrap; margin: 0 0 22px; }
.tuile {
  flex: 1 1 110px; background: var(--carte); border: 1px solid var(--trait);
  border-radius: 11px; padding: 14px 16px;
}
.tuile .n { font-size: 1.7rem; font-weight: 800; line-height: 1.1; font-variant-numeric: tabular-nums; }
.tuile .l { font-size: 13px; color: var(--doux); }
.rang {
  display: flex; gap: 14px; background: var(--carte); border: 1px solid var(--trait);
  border-radius: 11px; padding: 13px; margin-bottom: 12px;
}
.rang.eteinte { opacity: .62; }
.rang .vignette { flex: 0 0 84px; width: 84px; height: 84px; border-radius: 8px; overflow: hidden; background: var(--fond); }
.rang .vignette img { width: 100%; height: 100%; object-fit: cover; display: block; }
.rang .vignette .sans { width: 100%; height: 100%; display: grid; place-items: center; color: var(--doux); }
.rang .corps { flex: 1; min-width: 0; }
.rang .haut { display: flex; gap: 10px; align-items: baseline; flex-wrap: wrap; }
.rang .titre { font-weight: 600; font-size: 15.5px; }
.rang .titre:hover { color: var(--accent); }
.puce.eteinte { background: var(--trait); color: var(--doux); }
.rang .prix { font-weight: 700; color: var(--accent); font-variant-numeric: tabular-nums; }
.rang .mesures { display: flex; gap: 14px; flex-wrap: wrap; font-size: 13.5px; color: var(--doux); margin-top: 2px; }
.rang .mesures strong { color: var(--encre); font-variant-numeric: tabular-nums; }
.rang .actions { display: flex; gap: 14px; margin-top: 8px; }
.lien-action {
  background: none; border: none; padding: 0; font: inherit; font-size: 14px;
  font-weight: 600; color: var(--accent); cursor: pointer;
}
.lien-action:hover { text-decoration: underline; }
.edition { margin-top: 12px; padding-top: 12px; border-top: 1px solid var(--trait); }
.edition[hidden] { display: none; }
.edition label { display: block; font-size: 13.5px; font-weight: 600; margin-bottom: 10px; }
.edition input, .edition select, .edition textarea {
  width: 100%; margin-top: 4px; padding: 9px 11px; font: inherit; font-size: 14.5px;
  font-weight: 400; color: var(--encre); background: var(--fond);
  border: 1px solid var(--trait); border-radius: 8px;
}
.edition textarea { min-height: 80px; resize: vertical; }
.edition .duo { display: flex; gap: 10px; flex-wrap: wrap; }
.edition .duo label { flex: 1 1 130px; }
.edition .retour { font-size: 14px; margin-top: 8px; color: var(--doux); }
.bientot {
  background: var(--carte); border: 1px dashed var(--trait); border-radius: 11px;
  padding: 16px 18px; margin-top: 26px; color: var(--doux); font-size: 14.5px;
}
.bientot strong { color: var(--encre); }
.bientot a { color: var(--accent); font-weight: 600; }
@media (max-width: 520px) {
  .rang { flex-direction: column; }
  .rang .vignette { width: 100%; height: 150px; flex: none; }
}
</style>

<script>
(function () {
  "use strict";
  function dire(bloc, texte) {
    bloc.querySelector(".retour").textContent = texte || "";
  }

  document.querySelectorAll(".rang").forEach(function (rang) {
    var id = rang.getAttribute("data-id");
    var edition = rang.querySelector(".edition");

    rang.querySelector('[data-geste="modifier"]').addEventListener("click", function () {
      edition.hidden = !edition.hidden;
    });

    rang.querySelector('[data-geste="basculer"]').addEventListener("click", async function (e) {
      e.target.disabled = true;
      try {
        var r = await fetch("/mon-espace/api/annonce/" + encodeURIComponent(id) + "/etat", { method: "POST" });
        var j = await r.json();
        if (j && j.ok) { location.reload(); return; }
        dire(edition, (j && j.motif) || "Le changement n'a pas pris.");
      } catch (err) {
        dire(edition, "Le serveur n'a pas répondu.");
      }
      e.target.disabled = false;
    });

    edition.querySelector('[data-geste="enregistrer"]').addEventListener("click", async function (e) {
      e.target.disabled = true;
      dire(edition, "");
      var charge = {};
      edition.querySelectorAll("[data-champ]").forEach(function (champ) {
        charge[champ.getAttribute("data-champ")] = champ.value;
      });
      var j;
      try {
        var r = await fetch("/mon-espace/api/annonce/" + encodeURIComponent(id), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(charge)
        });
        j = await r.json();
      } catch (err) {
        j = { ok: false, motif: "Le serveur n'a pas répondu." };
      }
      e.target.disabled = false;
      if (j && j.ok) { location.reload(); return; }
      dire(edition, (j && j.motif) || "L'enregistrement a échoué.");
    });
  });
})();
</script>
`;

    res.send(gabarit({ req, titre: "Mes annonces", corps, accueil: ACCUEIL }));
});

// ══════════════════════════════════════════════════════════════════════════
// METTRE HORS LIGNE / REMETTRE EN LIGNE
// ══════════════════════════════════════════════════════════════════════════
router.post("/api/annonce/:id/etat", requireAuth, async (req, res) => {
    const COM = communauteDe(res);
    try {
        // `vendeur_id = $2` est la garde : sans elle, un identifiant tapé à
        // la main éteindrait l'annonce de quelqu'un d'autre. Et le filtre de
        // communauté interdit d'agir d'un domaine sur l'autre.
        const lignes = await db.query(
            `UPDATE annonces SET actif = NOT COALESCE(actif, false)
              WHERE id::text = $1 AND vendeur_id = $2 AND COALESCE(communaute, 'samii') = $3
              RETURNING actif`,
            [String(req.params.id).slice(0, 64), req.session.userId, COM.slug || "samii"],
        );
        if (!lignes.length) return res.status(404).json({ ok: false, motif: "Annonce introuvable." });
        return res.json({ ok: true, actif: lignes[0].actif });
    } catch (err) {
        console.error("❌ POST /mon-espace/api/annonce/:id/etat :", err.message);
        return res.status(500).json({ ok: false, motif: "Le changement n'a pas pu être enregistré." });
    }
});

// ══════════════════════════════════════════════════════════════════════════
// MODIFIER UNE ANNONCE
// ══════════════════════════════════════════════════════════════════════════
router.post("/api/annonce/:id", requireAuth, async (req, res) => {
    const COM = communauteDe(res);
    const b = req.body || {};

    const titre = String(b.titre || "").trim().slice(0, 120);
    const description = String(b.description || "").trim().slice(0, 2000);
    const ville = String(b.ville || "").trim().slice(0, 60);
    const categorie = CATEGORIES.some((c) => c.id === b.categorie) ? b.categorie : null;
    const prixNombre = Math.round(Number(String(b.prix || "").replace(/[^\d.]/g, "")));

    if (!titre || !categorie || !Number.isFinite(prixNombre) || prixNombre <= 0) {
        return res.status(400).json({ ok: false, motif: "Titre, catégorie et prix sont obligatoires." });
    }

    try {
        const lignes = await db.query(
            `UPDATE annonces
                SET titre = $1, description = $2, ville = $3, categorie = $4,
                    prix = $5, devise = 'DZD'
              WHERE id::text = $6 AND vendeur_id = $7 AND COALESCE(communaute, 'samii') = $8
              RETURNING id`,
            [
                titre, description, ville, categorie, String(prixNombre),
                String(req.params.id).slice(0, 64), req.session.userId, COM.slug || "samii",
            ],
        );
        if (!lignes.length) return res.status(404).json({ ok: false, motif: "Annonce introuvable." });
        return res.json({ ok: true });
    } catch (err) {
        console.error("❌ POST /mon-espace/api/annonce/:id :", err.message);
        return res.status(500).json({ ok: false, motif: "L'enregistrement a échoué." });
    }
});

module.exports = router;
