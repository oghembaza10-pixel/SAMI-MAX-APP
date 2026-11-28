// ==========================================================================
// SAMII OS — UPLOAD YOUTUBE (marchand connecté via Google OAuth)
// Route séparée du chat de Sami : une vidéo est un vrai fichier binaire,
// impossible à "décrire" en langage — le marchand la dépose ici directement.
// ==========================================================================
const express = require("express");
const multer = require("multer");
const router = express.Router();
const connectorService = require("../services/connectorService");
const google = require("../services/google");
const atelier = require("../services/atelierVideo");

const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 50 * 1024 * 1024 },
});

function requireAuth(req, res, next) {
    if (!req.session?.loggedIn) return res.redirect("/login");
    next();
}

router.get("/upload", requireAuth, async (req, res) => {
    try {
        const workspaceId = req.session?.workspaceId || "";
        const connecteur = workspaceId ? await connectorService.getOne(workspaceId, "google") : null;
        res.render("youtube-upload", {
            connected: !!connecteur?.actif,
            error: null,
            success: false,
        });
    } catch (err) {
        console.error("❌ GET /youtube/upload :", err.message);
        res.status(500).send("Erreur serveur.");
    }
});

// Multer rejette un fichier trop lourd en levant une erreur *avant* le
// handler ci-dessous — sans ce filet, Express affichait une page
// "Internal Server Error" brute au lieu du message clair habituel.
function uploadMiddleware(req, res, next) {
    upload.single("video")(req, res, (err) => {
        if (err) {
            const message = err.code === "LIMIT_FILE_SIZE"
                ? "Vidéo trop lourde — 50 Mo maximum."
                : "Erreur lors de la lecture du fichier.";
            return res.render("youtube-upload", { connected: true, error: message, success: false });
        }
        next();
    });
}

router.post("/upload", requireAuth, uploadMiddleware, async (req, res) => {
    try {
        const workspaceId = req.session?.workspaceId;
        if (!workspaceId) return res.redirect("/hub");

        const connecteur = await connectorService.getOne(workspaceId, "google");
        if (!connecteur?.actif) {
            return res.render("youtube-upload", { connected: false, error: null, success: false });
        }
        if (!req.file) {
            return res.render("youtube-upload", { connected: true, error: "Choisis un fichier vidéo.", success: false });
        }

        const { titre, description } = req.body;
        const result = await google.uploadYoutubeVideo(workspaceId, {
            buffer: req.file.buffer,
            mimeType: req.file.mimetype,
            title: titre || "Vidéo SAMII",
            description: description || "",
        });

        if (!result.success) {
            return res.render("youtube-upload", { connected: true, error: result.error, success: false });
        }
        res.render("youtube-upload", { connected: true, error: null, success: true, link: result.link });
    } catch (err) {
        console.error("❌ POST /youtube/upload :", err.message);
        res.render("youtube-upload", { connected: true, error: "Erreur serveur lors de l'upload.", success: false });
    }
});

// ══════════════════════════════════════════════════════════════════════════
// L'ATELIER — D'UNE IDÉE À UNE VIDÉO FILMABLE
// ══════════════════════════════════════════════════════════════════════════
//
// SAMII écrit le titre, la description, les hashtags et le découpage plan par
// plan. Il ne FILME pas, et il ne fabrique pas d'images : cela demanderait une
// API vidéo payante, et aucune n'est branchée. Le partage est donc : SAMII
// écrit et publie, l'humain filme. La page le dit, au lieu de le laisser
// découvrir.
//
// Tout le calcul est dans services/atelierVideo.js.
//
// ── POURQUOI DU HTML DIRECT ET PAS UNE VUE EJS ────────────────────────────
//
// GET /connect/shopify répond 500 dans ce dépôt pour une raison précise : sa
// vue attend des variables que la route ne lui passe pas, et une vue EJS ne
// pardonne pas une variable absente. Une page rendue ici ne peut pas tomber
// dans ce piège. tests/coquille.test.js garde les vues existantes ; en
// ajouter une aurait demandé de l'inscrire là-bas aussi.
//
// ⚠️ AUCUN BACKTICK DANS LES COMMENTAIRES SOUS CE POINT : la page est
// construite avec un gabarit, et un backtick dans un commentaire à
// l'intérieur le fermerait — Node signalerait alors l'erreur des centaines de
// lignes plus loin. C'est le piège qui a coûté huit fois ici.
function ech(s) {
    return String(s ?? "").replace(/[&<>"']/g, (c) =>
        ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

const STYLE = `
 body{background:#06080f;color:#e8e6df;font-family:system-ui,Arial,sans-serif;margin:0;padding:16px;line-height:1.55}
 h1{font-size:1.25rem;margin:0 0 4px} h2{font-size:1rem;margin:24px 0 10px;color:#5ad4ff}
 .sous{color:#8a8f9e;font-size:.85rem;margin-bottom:18px}
 .bandeau{background:#0e1320;border:1px solid #1c2436;border-radius:10px;padding:14px 16px;margin-bottom:16px}
 .alerte{border-color:#e0b341;background:#1d1707}
 textarea,input[type=text],input[type=file]{width:100%;box-sizing:border-box;background:#0b0f1a;
   color:#e8e6df;border:1px solid #1c2436;border-radius:8px;padding:10px;font:inherit}
 textarea{min-height:90px;resize:vertical}
 button{background:#5ad4ff;color:#06080f;border:0;border-radius:8px;padding:11px 18px;
   font:inherit;font-weight:600;cursor:pointer;margin-top:10px}
 label{display:block;color:#8a8f9e;font-size:.8rem;margin:12px 0 4px}
 table{width:100%;border-collapse:collapse;font-size:.88rem}
 th{text-align:left;color:#8a8f9e;font-weight:600;padding:8px 10px;border-bottom:1px solid #1c2436}
 td{padding:9px 10px;border-bottom:1px solid #141a28;vertical-align:top}
 td.d{color:#8a8f9e;white-space:nowrap;font-variant-numeric:tabular-nums}
 .puce{display:inline-block;padding:2px 8px;border-radius:10px;font-size:.78rem;background:#1c2436;margin:0 4px 4px 0}
 a{color:#5ad4ff}
`;

function pageAtelier({ idee = "", brief = null, erreur = "", envoi }) {
    const champs = brief ? `
<h2>Prêt à publier</h2>
<form method="post" action="/youtube/upload" enctype="multipart/form-data" class="bandeau">
  <label>Titre</label>
  <input type="text" name="titre" value="${ech(brief.titre)}">
  <label>Description (hashtags inclus — YouTube les lit ici)</label>
  <textarea name="description" style="min-height:140px">${ech(brief.descriptionYoutube)}</textarea>
  <label>La vidéo que tu viens de filmer (50 Mo maximum)</label>
  <input type="file" name="video" accept="video/*">
  ${envoi.peutPublier
      ? `<button type="submit">Publier sur YouTube</button>`
      : `<div class="bandeau alerte" style="margin:12px 0 0">
           ⚠️ <b>L'envoi n'est pas possible depuis cet espace.</b> ${ech(envoi.raison)}
           <div style="margin-top:6px;color:#8a8f9e">Le brief ci-dessus reste utilisable : copie le
           titre et la description, et publie à la main en attendant.</div></div>`}
</form>` : "";

    return `<!DOCTYPE html><html lang="fr"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Atelier vidéo SAMII</title><style>${STYLE}</style></head><body>

<h1>Atelier vidéo</h1>
<div class="sous">Tu donnes l'idée. SAMII écrit le titre, la description, les hashtags et le
découpage plan par plan. <b>Il ne filme pas</b> — fabriquer des images demanderait une API vidéo
payante, et il n'y en a aucune de branchée.</div>

${erreur ? `<div class="bandeau alerte">${ech(erreur)}</div>` : ""}

<form method="post" action="/youtube/atelier" class="bandeau">
  <label>De quoi parle la vidéo ? Une phrase suffit.</label>
  <textarea name="idee" placeholder="Comment un commerçant de Douala peut encaisser par Mobile Money sans terminal">${ech(idee)}</textarea>
  <button type="submit">Préparer la vidéo</button>
</form>

${brief ? `
<h2>${ech(brief.titre)}</h2>
<div class="bandeau">
  <b>Les trois premières secondes :</b> ${ech(brief.accroche) || "(non proposée)"}
  <div style="margin-top:10px;white-space:pre-wrap">${ech(brief.description)}</div>
  <div style="margin-top:12px">${brief.hashtags.map((h) => `<span class="puce">${ech(h)}</span>`).join("")}</div>
</div>

<h2>Le tournage, plan par plan</h2>
${brief.plans.length ? `<table>
<tr><th>Durée</th><th>Ce qu'on voit</th><th>Ce qu'on dit</th></tr>
${brief.plans.map((p) => `<tr>
  <td class="d">${ech(p.duree) || "—"}</td>
  <td>${ech(p.voit)}</td>
  <td>${ech(p.dit)}</td></tr>`).join("")}
</table>
<p class="sous" style="margin-top:10px">${brief.plans.length} plans. Filme-les dans l'ordre, au
téléphone, là où tu es.</p>` : `<div class="sous">Aucun plan n'a été proposé — reformule l'idée.</div>`}
${champs}` : ""}

</body></html>`;
}

router.get("/atelier", requireAuth, async (req, res) => {
    const envoi = await atelier.etatEnvoi(req.session?.workspaceId);
    res.send(pageAtelier({ envoi }));
});

router.post("/atelier", requireAuth, async (req, res) => {
    const idee = String(req.body?.idee || "");
    const envoi = await atelier.etatEnvoi(req.session?.workspaceId);
    const resultat = await atelier.preparer(idee);

    if (!resultat.ok) {
        return res.send(pageAtelier({ idee, envoi, erreur: resultat.raison }));
    }
    res.send(pageAtelier({ idee, envoi, brief: resultat }));
});

module.exports = router;
