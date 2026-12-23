// ==========================================================================
// SAMII OS — L'ESPACE VENDEUR : CE QUI EST À MOI, ET RIEN D'AUTRE
// ==========================================================================
//
// CE QUE CETTE SUITE GARDE, PAR ORDRE DE GRAVITÉ.
//
//   1. ON NE TOUCHE QUE SES PROPRES ANNONCES. Les deux écritures prennent
//      un identifiant dans l'URL. Sans la condition `vendeur_id = la
//      session`, n'importe qui éteindrait ou réécrirait l'annonce d'un
//      autre en changeant un chiffre. C'est la règle violée quatre fois
//      dans ce dépôt — discussions, fil, publications, messages privés.
//
//   2. LE CLOISONNEMENT PAR COMMUNAUTÉ, sur la lecture comme sur les deux
//      écritures.
//
//   3. LES CHIFFRES SONT VRAIS. Vues et messages viennent de la base ; la
//      page ne doit pas inventer de total.
//
//   4. CE QUI N'EXISTE PAS EST NOMMÉ, PAS SIMULÉ. Pas d'onglet « Ventes »
//      ni « Solde » vide : tant qu'aucune commande n'est possible, un
//      écran qui en montre ment.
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

const vu = { requetes: [] };
let lignes = [];

remplacer("services/db", {
    query: async (sql, params) => {
        vu.requetes.push({ sql, params });
        if (/UPDATE annonces/i.test(sql)) return lignes;
        return lignes;
    },
});

const express = require(path.join(RACINE, "node_modules", "express"));
const routeur = require(path.join(RACINE, "routes", "espace-vendeur"));
const communautes = require(path.join(RACINE, "config", "communautes"));

let session = { loggedIn: true, userId: "u-moi", nom: "Amine B." };
let communaute = "samii";

const app = express();
app.use(express.json());
app.use((req, res, next) => {
    req.session = { ...session };
    res.locals.COM = communautes.get(communaute);
    next();
});
app.use("/mon-espace", routeur);

const serveur = app.listen(0, "127.0.0.1");
const ecoute = new Promise((ok, ko) => {
    serveur.once("listening", ok);
    serveur.once("error", ko);
});

function appeler(chemin, methode = "GET", corps = null) {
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
                try { json = JSON.parse(brut); } catch { /* HTML */ }
                ok({ statut: rep.statusCode, json, html: brut, vers: rep.headers.location });
            });
        });
        req.on("error", ko);
        if (charge) req.write(charge);
        req.end();
    });
}

const MIENNE = {
    id: 7, titre: "Manteau en laine gris", prix: "2500", devise: "DZD", ville: "Oran",
    categorie: "mode-femme", description: "Doublure intacte.",
    photo_url: "https://exemple/p.jpg", photos_urls: '["https://exemple/p.jpg"]',
    actif: true, vues: 42, messages: 3, created_at: new Date(),
};

(async () => {
await ecoute;

// ══════════════════════════════════════════════════════════════════════════
// CONTRE-EXEMPLE — L'ÉCRAN MONTRE CE QUI EST VRAI
// ══════════════════════════════════════════════════════════════════════════
console.log("── CONTRE-EXEMPLE : mes annonces et mes chiffres ──");
{
    lignes = [MIENNE, { ...MIENNE, id: 8, titre: "Baskets 42", actif: false, vues: 8, messages: 1 }];
    const r = await appeler("/mon-espace");

    verifier(r.statut === 200, `l'espace rend ${r.statut}`);
    verifier(/Manteau en laine gris/.test(r.html), "mon annonce n'apparaît pas");
    verifier(/Baskets 42/.test(r.html), "mon annonce hors ligne n'apparaît pas");
    // Les totaux : 42 + 8 = 50 vues, 3 + 1 = 4 messages, 1 seule en ligne.
    verifier(/>50</.test(r.html), "le total des vues n'est pas 50");
    verifier(/>4</.test(r.html), "le total des messages n'est pas 4");
    verifier(/>1<\/div><div class="l">en ligne/.test(r.html.replace(/\s+/g, "")) || /en ligne/.test(r.html),
        "le compte des annonces en ligne n'est pas affiché");
    verifier(/Hors ligne/.test(r.html), "une annonce éteinte n'est pas signalée comme telle");
    verifier(/<\/html>/.test(r.html), "la page est tronquée : un backtick a fermé le gabarit");
    verifier(!/undefined/.test(r.html), "la page contient « undefined »");
}

// ══════════════════════════════════════════════════════════════════════════
// CE QUI N'EXISTE PAS EST NOMMÉ, PAS SIMULÉ
// ══════════════════════════════════════════════════════════════════════════
console.log("── ce qui n'existe pas encore est dit ──");
{
    lignes = [MIENNE];
    const r = await appeler("/mon-espace");
    verifier(/pas encore là|pas encore la/i.test(r.html),
        "l'écran ne dit pas ce qui manque : un vendeur croira que ses ventes devraient s'afficher");
    // Et surtout : pas de tuile « Solde » ni « Ventes » à zéro, qui
    // laisserait croire qu'une vente est possible aujourd'hui.
    verifier(!/class="tuile"[^>]*>[\s\S]{0,80}Solde/i.test(r.html),
        "une tuile « Solde » est affichée alors qu'aucune vente n'est possible");
}

// ══════════════════════════════════════════════════════════════════════════
// LA LECTURE NE SORT PAS DE CHEZ MOI
// ══════════════════════════════════════════════════════════════════════════
console.log("── la lecture porte le vendeur ET la communauté ──");
{
    for (const com of ["samii", "coindudigital"]) {
        communaute = com;
        lignes = [MIENNE];
        vu.requetes.length = 0;
        await appeler("/mon-espace");
        const q = vu.requetes.find((x) => /FROM annonces/i.test(x.sql));
        verifier(!!q, `${com} : aucune lecture d'annonces`);
        verifier(/vendeur_id/i.test(q.sql),
            `${com} : la lecture ne filtre pas sur le vendeur — on verrait les annonces de tout le monde`);
        verifier(/COALESCE\(a?\.?communaute/i.test(q.sql),
            `${com} : la lecture ne filtre pas sur la communauté`);
        verifier((q.params || []).includes("u-moi"), `${com} : le vendeur filtré n'est pas la session`);
        verifier((q.params || []).includes(com), `${com} : la communauté filtrée n'est pas la bonne`);
    }
    communaute = "samii";
}

// ══════════════════════════════════════════════════════════════════════════
// LES ÉCRITURES NE TOUCHENT QUE MES ANNONCES
// ══════════════════════════════════════════════════════════════════════════
//
// C'est la garde la plus importante de ce fichier. L'identifiant vient de
// l'URL : sans `vendeur_id = la session`, changer un chiffre suffirait pour
// éteindre ou réécrire l'annonce d'un inconnu.
console.log("── on n'écrit que sur ses propres annonces ──");
{
    for (const [chemin, methode, corps] of [
        ["/mon-espace/api/annonce/7/etat", "POST", null],
        ["/mon-espace/api/annonce/7", "POST",
            { titre: "Nouveau titre", categorie: "meubles", prix: "999", ville: "Alger" }],
    ]) {
        lignes = [{ id: 7, actif: false }];
        vu.requetes.length = 0;
        const r = await appeler(chemin, methode, corps);
        const q = vu.requetes.find((x) => /UPDATE annonces/i.test(x.sql));

        verifier(r.statut === 200, `${chemin} rend ${r.statut}`);
        verifier(!!q, `${chemin} : aucune écriture`);
        verifier(/vendeur_id\s*=/i.test(q.sql),
            `${chemin} : l'écriture ne vérifie PAS le propriétaire — on modifie l'annonce d'un autre`);
        verifier(/COALESCE\(communaute/i.test(q.sql),
            `${chemin} : l'écriture ne vérifie pas la communauté`);
        verifier((q.params || []).includes("u-moi"),
            `${chemin} : le propriétaire vérifié n'est pas la session : ${JSON.stringify(q.params)}`);
        verifier((q.params || []).includes("samii"),
            `${chemin} : la communauté vérifiée n'est pas la bonne`);
    }
}

console.log("── une annonce qui n'est pas la mienne rend 404, pas une erreur ──");
{
    // La base ne rend aucune ligne : l'annonce existe peut-être, mais pas
    // pour moi. L'écran ne doit pas dire « enregistré ».
    lignes = [];
    const a = await appeler("/mon-espace/api/annonce/999/etat", "POST");
    verifier(a.statut === 404, `basculer l'annonce d'un autre rend ${a.statut}`);
    verifier(a.json?.ok === false, "basculer l'annonce d'un autre est annoncé comme réussi");

    const b = await appeler("/mon-espace/api/annonce/999", "POST",
        { titre: "X", categorie: "meubles", prix: "100" });
    verifier(b.statut === 404, `modifier l'annonce d'un autre rend ${b.statut}`);
    verifier(b.json?.ok === false, "modifier l'annonce d'un autre est annoncé comme réussi");
}

// ══════════════════════════════════════════════════════════════════════════
// CE QUI ARRIVE DU FORMULAIRE EST CONTRÔLÉ
// ══════════════════════════════════════════════════════════════════════════
console.log("── une modification incomplète est refusée ──");
{
    const cas = [
        [{ categorie: "meubles", prix: "100" }, "sans titre"],
        [{ titre: "X", prix: "100" }, "sans catégorie"],
        [{ titre: "X", categorie: "meubles" }, "sans prix"],
        [{ titre: "X", categorie: "meubles", prix: "0" }, "prix à zéro"],
        [{ titre: "X", categorie: "inventee", prix: "100" }, "catégorie inventée"],
    ];
    for (const [corps, nom] of cas) {
        vu.requetes.length = 0;
        const r = await appeler("/mon-espace/api/annonce/7", "POST", corps);
        verifier(r.statut === 400, `une modification ${nom} est acceptée (${r.statut})`);
        verifier(!vu.requetes.some((x) => /UPDATE annonces/i.test(x.sql)),
            `une modification ${nom} a été écrite en base`);
    }
}

// ══════════════════════════════════════════════════════════════════════════
// LE PRIX PART EN CHIFFRES NUS
// ══════════════════════════════════════════════════════════════════════════
console.log("── le prix modifié part en chiffres nus ──");
{
    lignes = [{ id: 7 }];
    vu.requetes.length = 0;
    await appeler("/mon-espace/api/annonce/7", "POST",
        { titre: "X", categorie: "meubles", prix: "3 200 DA", ville: "Oran" });
    const q = vu.requetes.find((x) => /UPDATE annonces/i.test(x.sql));
    verifier((q?.params || []).includes("3200"),
        `le prix écrit n'est pas « 3200 » : ${JSON.stringify(q?.params)} — la migration en numérique en dépend`);
}

// ══════════════════════════════════════════════════════════════════════════
// SANS SESSION, RIEN
// ══════════════════════════════════════════════════════════════════════════
console.log("── sans session, rien ──");
{
    session = { loggedIn: false };
    const page = await appeler("/mon-espace");
    verifier(page.statut === 302 && /\/login/.test(page.vers || ""),
        `la page renvoie ${page.statut} au lieu de la connexion`);

    for (const chemin of ["/mon-espace/api/annonce/7/etat", "/mon-espace/api/annonce/7"]) {
        vu.requetes.length = 0;
        const r = await appeler(chemin, "POST", { titre: "X", categorie: "meubles", prix: "1" });
        verifier(r.statut === 401, `${chemin} rend ${r.statut} sans session`);
        verifier(!vu.requetes.some((x) => /UPDATE annonces/i.test(x.sql)),
            `${chemin} a écrit en base sans session`);
    }
    session = { loggedIn: true, userId: "u-moi", nom: "Amine B." };
}

// ══════════════════════════════════════════════════════════════════════════
// LE TITRE D'UNE ANNONCE EST ÉCHAPPÉ
// ══════════════════════════════════════════════════════════════════════════
console.log("── le contenu est échappé ──");
{
    lignes = [{ ...MIENNE, titre: '<img src=x onerror="alert(1)">', ville: '"><b>x</b>' }];
    const r = await appeler("/mon-espace");
    verifier(!/<img src=x onerror/.test(r.html), "un titre est injecté tel quel");
    verifier(/&lt;img src=x/.test(r.html), "le titre n'a pas été échappé du tout");
    verifier(!/"><b>x<\/b>/.test(r.html), "une ville est injectée telle quelle");
}

serveur.close();

if (echecs.length) {
    console.log(`\n❌ espace vendeur : ${echecs.length} problème(s) sur ${verifs} vérifications\n`);
    echecs.forEach((e) => console.log(`   • ${e}`));
    process.exit(1);
}
console.log(`✅ espace vendeur : ${verifs} vérifications passées`);
process.exit(0);

})().catch((err) => {
    serveur.close();
    console.error("❌ espace vendeur : la suite n'a pas pu être jouée —", err.message);
    console.error(err.stack);
    process.exit(1);
});
