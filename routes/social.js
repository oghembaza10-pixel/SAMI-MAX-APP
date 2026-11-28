// ==========================================================================
// L'ÉCRAN ET L'API INTERNE DES AGENTS SOCIAUX
// ==========================================================================
//
// ── RÉSERVÉ AU FONDATEUR, POUR L'INSTANT ─────────────────────────────────
//
// Ces agents écrivent au nom d'OG Technology et peuvent, une fois la
// simulation levée, publier sur de vrais comptes. Tant que rien n'a été
// éprouvé en conditions réelles, la porte est celle du fondateur —
// `session.isAdmin`, posée par `/admin/login`, comme `/jarvis/moteur`.
//
// Ouvrir ça aux marchands viendra quand le système aura fait ses preuves,
// et ce sera une décision, pas un oubli.
//
// ── L'API INTERNE ─────────────────────────────────────────────────────────
//
// Elle est faite pour être appelée par SAMII elle-même (un outil du
// planificateur, plus tard) autant que par cet écran. D'où le JSON partout
// et l'absence de logique dans les vues.

const express = require("express");
const router = express.Router();

const social = require("../engines/social");
const store = require("../services/socialStore");
const plateformes = require("../config/plateformes-sociales");

// ── LA PORTE ──────────────────────────────────────────────────────────────
//
// 404 et non 403 : une page dont on ignore l'existence ne se cherche pas.
// Même geste que `/jarvis/moteur`.
function requireFondateur(req, res, next) {
    if (req.session?.isAdmin !== true) return res.status(404).send("Not found");
    next();
}
router.use(requireFondateur);

function echapper(s) {
    return String(s ?? "").replace(/[&<>"']/g, (c) =>
        ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

// ══════════════════════════════════════════════════════════════════════════
// API INTERNE
// ══════════════════════════════════════════════════════════════════════════

// L'état complet : mode, agents coupés, plateformes, simulation.
router.get("/api/etat", (req, res) => res.json(social.etat()));

// Le stratège propose des sujets.
router.post("/api/strategie", async (req, res) => {
    const r = await social.strategist.planifier({
        workspaceId: req.body?.workspaceId || null,
        objectif: req.body?.objectif,
        contrainte: req.body?.contrainte,
        nbSujets: Math.min(Number(req.body?.nbSujets) || 3, 10),
    });
    res.status(r.ok ? 200 : 422).json(r);
});

// La chaîne complète : créer → adapter → relire. Ne publie jamais.
router.post("/api/preparer", async (req, res) => {
    const r = await social.preparer({
        workspaceId: req.body?.workspaceId || null,
        communaute: req.body?.communaute || res.locals?.COM?.slug || "samii",
        theme: req.body?.theme,
        objectif: req.body?.objectif,
        angle: req.body?.angle,
        cibles: req.body?.cibles,
        media: req.body?.media,
        mediaType: req.body?.mediaType,
        creePar: req.session?.adminEmail || "fondateur",
    });
    res.status(r.ok ? 200 : 422).json(r);
});

// Programmer les variantes approuvées. `force` = la validation humaine que
// le mode MANUAL exige : c'est le clic sur le bouton qui la porte.
router.post("/api/programmer", async (req, res) => {
    const r = await social.programmer({
        postId: Number(req.body?.postId),
        quand: req.body?.quand || null,
        workspaceId: req.body?.workspaceId || null,
        force: req.body?.force === true,
    });
    res.status(r.ok ? 200 : 422).json(r);
});

// Faire passer le publieur maintenant, à la main.
router.post("/api/publier-maintenant", async (req, res) => {
    res.json(await social.passer());
});

// Ce que l'analyste sait — et surtout ce qu'il ne sait pas.
router.get("/api/analyse", async (req, res) => {
    res.json(await social.analytics.comparer({
        workspaceId: req.query?.workspaceId || null,
        depuisJours: Math.min(Number(req.query?.jours) || 30, 365),
    }));
});

// Ce que l'apprentissage a le droit de conclure.
router.get("/api/apprentissage", async (req, res) => {
    res.json(await social.learning.apprendre({ workspaceId: req.query?.workspaceId || null }));
});

router.get("/api/posts", async (req, res) => {
    res.json(await store.listerPosts({
        workspaceId: req.query?.workspaceId || null,
        communaute: res.locals?.COM?.slug || "samii",
        statut: req.query?.statut || null,
    }));
});

router.get("/api/publications", async (req, res) => {
    res.json(await store.listerPublications({
        workspaceId: req.query?.workspaceId || null,
        communaute: res.locals?.COM?.slug || "samii",
    }));
});

router.get("/api/runs", async (req, res) => {
    res.json(await store.listerRuns({
        agent: req.query?.agent || null,
        postId: req.query?.postId ? Number(req.query.postId) : null,
    }));
});

// ══════════════════════════════════════════════════════════════════════════
// L'ÉCRAN
// ══════════════════════════════════════════════════════════════════════════
//
// CONTENU · PLATEFORME · STATUT · DATE · AGENT · RÉSULTAT, comme demandé.
// Volontairement une seule page sans dépendance : elle sert à VOIR ce que
// les agents ont fait, pas à être belle.

const COULEUR_STATUT = {
    draft: "#8a8f9e", review: "#e0b341", approved: "#5ad4ff",
    scheduled: "#7d5cff", publishing: "#7d5cff", published: "#3ddc84",
    failed: "#ff6b6b", cancelled: "#5a5a66",
};

router.get("/", async (req, res) => {
    const etat = social.etat();
    const communaute = res.locals?.COM?.slug || "samii";
    const [posts, publications, runs] = await Promise.all([
        store.listerPosts({ communaute, limite: 30 }).catch(() => []),
        store.listerPublications({ communaute, limite: 50 }).catch(() => []),
        store.listerRuns({ limite: 30 }).catch(() => []),
    ]);

    const pastille = (s) =>
        `<span style="background:${COULEUR_STATUT[s] || "#555"};color:#06080f;padding:2px 8px;border-radius:10px;font-size:.75rem;font-weight:600">${echapper(s)}</span>`;

    res.send(`<!DOCTYPE html><html lang="fr"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Agents sociaux SAMII</title>
<style>
 body{background:#06080f;color:#e8e6df;font-family:system-ui,Arial,sans-serif;margin:0;padding:24px;line-height:1.5}
 h1{font-size:1.3rem;margin:0 0 4px} h2{font-size:1rem;margin:28px 0 10px;color:#5ad4ff}
 .sous{color:#8a8f9e;font-size:.85rem;margin-bottom:20px}
 .bandeau{background:#0e1320;border:1px solid #1c2436;border-radius:10px;padding:14px 16px;margin-bottom:18px}
 .alerte{border-color:#e0b341;background:#1d1707}
 table{width:100%;border-collapse:collapse;font-size:.85rem}
 th{text-align:left;color:#8a8f9e;font-weight:600;padding:8px 10px;border-bottom:1px solid #1c2436}
 td{padding:8px 10px;border-bottom:1px solid #141a28;vertical-align:top}
 .vide{color:#8a8f9e;font-style:italic;padding:14px 0}
 .puce{display:inline-block;padding:2px 8px;border-radius:10px;font-size:.75rem;background:#1c2436;margin-right:4px}
 .coupe{background:#3a1d1d;color:#ff9b9b}
 .scroll{overflow-x:auto}
 code{background:#141a28;padding:1px 5px;border-radius:4px;font-size:.8rem}
</style></head><body>

<h1>Agents sociaux SAMII</h1>
<div class="sous">Ce que les agents ont préparé, programmé et publié.</div>

<div class="bandeau ${etat.publication.publicationReelle ? "alerte" : ""}">
  <b>Mode :</b> ${echapper(etat.mode)}
  ${etat.mode !== etat.modeDemande ? `<span class="puce">demandé : ${echapper(etat.modeDemande)} — AUTO exige SOCIAL_AUTO_CONFIRME=oui</span>` : ""}
  &nbsp;·&nbsp;
  <b>Publication :</b> ${etat.publication.publicationReelle
      ? "⚠️ RÉELLE — ce qui part atteint de vrais comptes"
      : "simulation (aucune publication réelle)"}
  <div style="margin-top:8px">
    <b>Agents :</b> ${etat.agents.map((a) => `<span class="puce ${a.coupe ? "coupe" : ""}">${echapper(a.nom)}${a.coupe ? " coupé" : ""}</span>`).join("")}
  </div>
  <div style="margin-top:6px">
    <b>Plateformes :</b> ${etat.publication.plateformes.map((p) =>
      // Aucun provider = rien ne partira sur cette plateforme. C'est
      // l'information la plus importante de cette ligne : elle ne peut pas
      // rester dans une infobulle qu'on ne survole jamais.
      `<span class="puce ${p.coupee || !p.providerUtilise ? "coupe" : ""}" title="${echapper(p.note || "")}">${
        echapper(p.slug)} → ${echapper(p.providerUtilise || "aucun chemin")}${
        (p.providersReels || []).length > 1
          ? " (" + p.providersReels.map((x) =>
              x.nom + (!x.configure ? "✗" : x.sert === false ? "⛔" : "")).join(" puis ") + ")"
          : ""}</span>`).join("")}
    ${etat.publication.plateformes.filter((p) => !p.providerUtilise && !p.coupee).map((p) =>
      `<div style="margin-top:6px;color:#e0b341">⚠️ <b>${echapper(p.slug)}</b> : ${echapper(p.note || "aucun provider")}</div>`).join("")}
  </div>
</div>

<h2>Publications</h2>
<div class="scroll">
${publications.length ? `<table>
<tr><th>Contenu</th><th>Plateforme</th><th>Statut</th><th>Date</th><th>Provider</th><th>Résultat</th></tr>
${publications.map((p) => `<tr>
  <td>${echapper((p.titre || p.texte || "").slice(0, 70))}</td>
  <td>${echapper(p.v_plateforme || p.plateforme)}</td>
  <td>${pastille(p.statut)}</td>
  <td>${echapper(new Date(p.publiee_le || p.programmee_le || p.created_at).toLocaleString("fr-FR"))}</td>
  <td>${echapper(p.provider || "—")}</td>
  <td>${p.erreur ? `<span style="color:#ff9b9b">${echapper(p.erreur.slice(0, 120))}</span>` : echapper(p.externe_id || "—")}${p.essais > 1 ? ` <span class="puce">${p.essais} essais</span>` : ""}</td>
</tr>`).join("")}
</table>` : `<div class="vide">Aucune publication. Prépare un contenu avec <code>POST /social/api/preparer</code>.</div>`}
</div>

<h2>Contenus préparés</h2>
<div class="scroll">
${posts.length ? `<table>
<tr><th>Titre</th><th>Thème</th><th>Statut</th><th>Mode</th><th>Créé</th></tr>
${posts.map((p) => `<tr>
  <td>${echapper((p.titre || "").slice(0, 70))}</td>
  <td>${echapper((p.theme || "—").slice(0, 40))}</td>
  <td>${pastille(p.statut)}</td>
  <td>${echapper(p.mode)}</td>
  <td>${echapper(new Date(p.created_at).toLocaleString("fr-FR"))}</td>
</tr>`).join("")}
</table>` : `<div class="vide">Aucun contenu préparé.</div>`}
</div>

<h2>Ce que les agents ont fait</h2>
<div class="scroll">
${runs.length ? `<table>
<tr><th>Agent</th><th>Post</th><th>Statut</th><th>Durée</th><th>Quand</th><th>Erreur</th></tr>
${runs.map((r) => `<tr>
  <td>${echapper(r.agent)}</td>
  <td>${r.post_id || "—"}</td>
  <td>${echapper(r.statut)}</td>
  <td>${r.duree_ms ? r.duree_ms + " ms" : "—"}</td>
  <td>${echapper(new Date(r.created_at).toLocaleString("fr-FR"))}</td>
  <td>${r.erreur ? `<span style="color:#ff9b9b">${echapper(r.erreur.slice(0, 100))}</span>` : "—"}</td>
</tr>`).join("")}
</table>` : `<div class="vide">Aucun agent n'a encore tourné.</div>`}
</div>

<h2>Buffer</h2>
<div class="bandeau">
${await (async () => {
    const b = require("../engines/social/providers/buffer");
    const e = await b.etat();
    if (!e.configure) return `<div>⚠️ ${echapper(e.raison)}</div>`;
    if (!e.joignable) return `<div style="color:#ff9b9b">❌ Buffer injoignable : ${echapper(e.raison)}</div>`;
    return `<div><b>Organisation :</b> ${echapper(e.organisation?.nom || "—")}</div>`
      + `<div style="margin-top:6px"><b>Chaînes connectées :</b> `
      + (e.chainesBuffer.length
          ? e.chainesBuffer.map((c) => `<span class="puce">${echapper(c.service)} · ${echapper(c.nom)}</span>`).join("")
          : "<i>aucune — connecte tes comptes dans Buffer d'abord</i>") + "</div>"
      // Ce que Buffer a le DROIT de servir. Sans cette ligne, le ⚠️ en face
      // de Facebook se lit comme une panne, alors que c'est une décision :
      // Facebook passe par Meta, WhatsApp par Green API, Telegram par SAMII.
      + `<div style="margin-top:6px"><b>Autorisé à servir :</b> `
      + `<span class="puce">${e.autorisees.map(echapper).join("</span><span class=\"puce\">")}</span>`
      + (process.env.BUFFER_PLATEFORMES ? "" : " <i>(BUFFER_PLATEFORMES non posée — couverture complète)</i>")
      + `</div>`
      + `<div style="margin-top:10px">`
      + Object.entries(e.parPlateforme).map(([slug, v]) => {
          // « Écarté exprès » n'est pas « en panne ». Le premier n'appelle
          // aucune action, le second si — l'écran doit les distinguer.
          const exprès = !v.pret && /volontairement hors de Buffer/.test(v.raison || "");
          return `<div>${v.pret ? "✅" : exprès ? "⛔" : "⚠️"} <b>${echapper(slug)}</b> : ${
            v.pret ? v.chaines.map((c) => echapper(c.nom)).join(", ")
                   : `<span style="color:${exprès ? "#8c93a8" : "#e0b341"}">${echapper(v.raison)}</span>`}</div>`;
        }).join("")
      + `</div>`;
})()}
</div>

<h2>Ce qu'on ne sait pas encore</h2>
<div class="bandeau">
${(await social.analytics.couverture()).map((c) =>
  `<div>${echapper(c.nom)} : ${c.collecteur ? "✅ statistiques collectables" : "— " + echapper(c.raison)}</div>`).join("")}
</div>

</body></html>`);
});

// ══════════════════════════════════════════════════════════════════════════
// L'ÉCRAN DES MESURES — CE QUE LES CHIFFRES DISENT VRAIMENT
// ══════════════════════════════════════════════════════════════════════════
//
// POURQUOI CET ÉCRAN N'EXISTAIT PAS, ET CE QUE ÇA A COÛTÉ
//
// Au 2026-11-28, AUCUN fichier de routes/, views/ ou public/ ne lisait
// `social_analytics`. 1766 relevés dormaient dans la base et personne ne
// pouvait les regarder. D'où la question du propriétaire — « c'est où tu
// vois, il y a des commentaires, il y a des likes ? Moi, je ne vois nulle
// part » — et d'où le fait qu'il ait découvert mon erreur avant moi : j'avais
// annoncé 90 likes en sommant une table qui relit 17,5 fois chaque
// publication. La vraie réponse était 7.
//
// Tout le calcul est dans services/mesuresSociales.js, qui explique la
// déduplication. Ici, on affiche — et on affiche AUSSI le nombre de relevés
// repliés, pour que le chiffre soit vérifiable et pas seulement affirmé.
//
// ── CETTE PAGE EST FERMÉE CHEZ LA PARTENAIRE, SANS RIEN AJOUTER ───────────
//
// Deux fermetures indépendantes, et c'est voulu. D'abord `requireFondateur`
// en tête de ce fichier. Ensuite la porte d'index.js : `cheminsAutorises`
// rend null pour la maison et laisse tout passer, mais chez une communauté
// qui déclare ses modules, un chemin non déclaré est fermé PAR DÉFAUT. Une
// route neuve tombe donc du côté sûr sans toucher config/modules-qg.js.
//
// ⚠️ AUCUN BACKTICK DANS LES COMMENTAIRES SOUS CE POINT : la page est
// construite avec res.send et un gabarit, et un backtick dans un commentaire
// à l'intérieur fermerait le gabarit — l'erreur serait alors signalée des
// centaines de lignes plus loin. C'est le piège qui a coûté huit fois ici.
router.get("/mesures", async (req, res) => {
    const COM = res.locals?.COM || require("../config/communautes").get("samii");
    const mesuresSociales = require("../services/mesuresSociales");

    const [tb, boucle] = await Promise.all([
        mesuresSociales.tableauDeBord(COM).catch((e) => ({ erreur: e.message })),
        mesuresSociales.etatDeLaBoucle().catch((e) => ({ erreur: e.message, parAgent: [], muets: [] })),
    ]);

    if (tb.erreur) {
        return res.status(500).send(`<!DOCTYPE html><html lang="fr"><head><meta charset="utf-8">
<title>Mesures</title></head><body style="background:#06080f;color:#e8e6df;font-family:system-ui;padding:24px">
<h1>Mesures indisponibles</h1><p>${echapper(tb.erreur)}</p></body></html>`);
    }

    const t = tb.total;
    const nb = (v) => Number(v || 0).toLocaleString("fr-FR");
    const extrait = (s, n = 90) => {
        const x = String(s || "").replace(/\s+/g, " ").trim();
        return x.length > n ? x.slice(0, n) + "…" : x || "(sans texte)";
    };

    res.send(`<!DOCTYPE html><html lang="fr"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Mesures SAMII</title>
<style>
 body{background:#06080f;color:#e8e6df;font-family:system-ui,Arial,sans-serif;margin:0;padding:16px;line-height:1.5}
 h1{font-size:1.25rem;margin:0 0 4px} h2{font-size:1rem;margin:26px 0 10px;color:#5ad4ff}
 .sous{color:#8a8f9e;font-size:.85rem;margin-bottom:18px}
 .bandeau{background:#0e1320;border:1px solid #1c2436;border-radius:10px;padding:14px 16px;margin-bottom:16px}
 .alerte{border-color:#e0b341;background:#1d1707}
 .grille{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:10px}
 .tuile{background:#0e1320;border:1px solid #1c2436;border-radius:10px;padding:12px 14px}
 .tuile b{display:block;font-size:1.7rem;line-height:1.1;color:#fff;font-variant-numeric:tabular-nums}
 .tuile span{color:#8a8f9e;font-size:.78rem}
 .zero b{color:#8a8f9e}
 table{width:100%;border-collapse:collapse;font-size:.85rem}
 th{text-align:left;color:#8a8f9e;font-weight:600;padding:8px 10px;border-bottom:1px solid #1c2436}
 td{padding:8px 10px;border-bottom:1px solid #141a28;vertical-align:top}
 td.n{text-align:right;font-variant-numeric:tabular-nums}
 .vide{color:#8a8f9e;font-style:italic;padding:14px 0}
 .scroll{overflow-x:auto}
 .puce{display:inline-block;padding:2px 8px;border-radius:10px;font-size:.75rem;background:#1c2436}
 .mort{background:#3a1d1d;color:#ff9b9b}
 a{color:#5ad4ff}
</style></head><body>

<h1>Mesures SAMII</h1>
<div class="sous">Communauté « ${echapper(tb.communaute)} ». Le dernier relevé de chaque publication, pas la somme des relevés.</div>

<div class="grille">
  <div class="tuile"><b>${nb(t.publications)}</b><span>publications</span></div>
  <div class="tuile ${t.vues ? "" : "zero"}"><b>${nb(t.vues)}</b><span>vues</span></div>
  <div class="tuile ${t.likes ? "" : "zero"}"><b>${nb(t.likes)}</b><span>likes</span></div>
  <div class="tuile ${t.commentaires ? "" : "zero"}"><b>${nb(t.commentaires)}</b><span>commentaires</span></div>
  <div class="tuile ${t.partages ? "" : "zero"}"><b>${nb(t.partages)}</b><span>partages</span></div>
  <div class="tuile ${t.avecReaction ? "" : "zero"}"><b>${nb(t.avecReaction)}</b><span>ont eu une réaction</span></div>
</div>

<div class="bandeau" style="margin-top:16px">
  <b>Comment ce chiffre est obtenu.</b>
  ${nb(t.releves)} relevés en base pour ${nb(t.publications)} publications, soit
  <b>${t.relevesParPublication}</b> relevés par publication : les chiffres d'un post bougent
  pendant des jours, et chaque passage du collecteur écrit une ligne de plus.
  Additionner la colonne compterait donc chaque like autant de fois qu'il a été relevé.
  Cette page prend le <b>dernier relevé non vide de chaque métrique</b>, publication par publication.
  ${t.jamaisMesurees
    ? `<div style="margin-top:8px;color:#e0b341">⚠️ ${nb(t.jamaisMesurees)} publication(s) n'ont
       <b>jamais</b> été mesurées : aucun collecteur ne sait lire leur plateforme. Leur silence
       ne veut pas dire qu'elles n'ont rien fait — il veut dire qu'on ne sait pas.</div>`
    : ""}
</div>

<h2>L'apprentissage</h2>
<div class="bandeau ${boucle.boucleFermee ? "" : "alerte"}">
  ${boucle.erreur ? `<div>Indisponible : ${echapper(boucle.erreur)}</div>` : `
  <div><b>${nb(boucle.total)}</b> passages d'agents enregistrés.</div>
  <div style="margin-top:8px">${boucle.parAgent.map((a) =>
    `<span class="puce" style="margin-right:4px">${echapper(a.agent)} : ${nb(a.passages)}${
      a.echecs ? " (" + nb(a.echecs) + " en échec)" : ""}</span>`).join("")}</div>
  ${boucle.boucleFermee ? "" : `<div style="margin-top:10px;color:#e0b341">
    ⚠️ <b>La boucle n'est pas fermée.</b>
    ${boucle.muets.map((m) => `<span class="puce mort">${echapper(m.nom)} : ${nb(m.passages)} passage(s)</span>`).join(" ")}
    <div style="margin-top:6px">Ces deux agents existent dans le code et <b>aucune tâche planifiée
    ne les appelle</b>. SAMII publie et mesure, mais rien ne relit les mesures pour décider de la
    suite. C'est la raison concrète pour laquelle il ne devient pas meilleur en publiant.</div>
    <div style="margin-top:6px;color:#8a8f9e">À brancher quand il y aura du volume : avec
    ${nb(t.likes)} like(s) sur ${nb(t.publications)} publications, un apprentissage conclurait
    sur du bruit.</div></div>`}`}
</div>

<h2>Par plateforme</h2>
<div class="scroll">
${tb.parPlateforme.length ? `<table>
<tr><th>Plateforme</th><th class="n">Publications</th><th class="n">Relevés</th><th class="n">Vues</th><th class="n">Likes</th><th class="n">Comm.</th><th class="n">Partages</th></tr>
${tb.parPlateforme.map((p) => `<tr>
  <td>${echapper(p.plateforme)}${p.releves ? "" : ` <span class="puce mort">jamais mesurée</span>`}</td>
  <td class="n">${nb(p.publications)}</td><td class="n">${nb(p.releves)}</td>
  <td class="n">${nb(p.vues)}</td><td class="n">${nb(p.likes)}</td>
  <td class="n">${nb(p.commentaires)}</td><td class="n">${nb(p.partages)}</td></tr>`).join("")}
</table>` : `<div class="vide">Aucune publication pour cette communauté.</div>`}
</div>

<h2>Ce qui a marché</h2>
<div class="scroll">
${tb.quiOntMarche.length ? `<table>
<tr><th>Publication</th><th>Plateforme</th><th class="n">Vues</th><th class="n">Likes</th><th class="n">Comm.</th><th>Quand</th></tr>
${tb.quiOntMarche.map((p) => `<tr>
  <td>${echapper(p.titre || extrait(p.texte))}${p.externe_url
      ? ` <a href="${echapper(p.externe_url)}" target="_blank" rel="noopener">voir</a>` : ""}</td>
  <td>${echapper(p.plateforme)}</td>
  <td class="n">${nb(p.vues)}</td><td class="n">${nb(p.likes)}</td><td class="n">${nb(p.commentaires)}</td>
  <td>${p.created_at ? echapper(new Date(p.created_at).toLocaleDateString("fr-FR")) : "—"}</td></tr>`).join("")}
</table>` : `<div class="vide">Aucune publication n'a encore reçu de like, de commentaire ou de partage.
Sur ${nb(t.publications)} publications, c'est le fait le plus important de cette page.</div>`}
</div>

<h2>Toutes les publications</h2>
<div class="scroll">
${tb.publications.length ? `<table>
<tr><th>Publication</th><th>Plateforme</th><th>Statut</th><th class="n">Relevés</th><th class="n">Vues</th><th class="n">Likes</th><th class="n">Comm.</th></tr>
${tb.publications.map((p) => `<tr>
  <td>${echapper(p.titre || extrait(p.texte))}</td>
  <td>${echapper(p.plateforme)}</td>
  <td>${echapper(p.statut || "—")}</td>
  <td class="n">${p.releves ? nb(p.releves) : `<span class="puce mort">0</span>`}</td>
  <td class="n">${p.vues === null || p.vues === undefined ? "—" : nb(p.vues)}</td>
  <td class="n">${p.likes === null || p.likes === undefined ? "—" : nb(p.likes)}</td>
  <td class="n">${p.commentaires === null || p.commentaires === undefined ? "—" : nb(p.commentaires)}</td></tr>`).join("")}
</table>` : `<div class="vide">Rien à afficher.</div>`}
</div>

<p class="sous" style="margin-top:24px">Un tiret veut dire « jamais mesuré », et pas « zéro ».
La différence compte : l'un est une absence d'outil, l'autre est un résultat.</p>

</body></html>`);
});

module.exports = router;
