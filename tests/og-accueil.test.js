// ==========================================================================
// SAMII OS — OG MARKETPLACE : L'ACCUEIL, LES CATÉGORIES, LA FICHE
// ==========================================================================
//
// CE QUE CETTE SUITE GARDE, ET DANS QUEL ORDRE D'IMPORTANCE.
//
//   1. LE CLOISONNEMENT. Une table sans filtre de communauté est globale
//      par défaut, et cette fuite est revenue CINQ fois dans ce dépôt : le
//      fil, les discussions, le classement, la marketplace, les vitrines.
//      Trois lectures neuves arrivent ici d'un coup — accueil, catégorie,
//      fiche — et chacune est une occasion de la refaire.
//
//   2. CE QUI VIENT DE L'URL N'EST PAS DIGNE DE CONFIANCE. Une catégorie
//      inventée, un identifiant d'annonce qui n'existe pas, une recherche
//      qui contient du HTML.
//
//   3. LA PAGE EST ENTIÈRE. Le piège du backtick dans un commentaire à
//      l'intérieur d'un template literal a coûté huit fois ici : la page
//      part tronquée et l'erreur se signale ailleurs.
//
// ELLE PILOTE LES VRAIES ROUTES PAR HTTP, avec une doublure de base qui
// enregistre CE QU'ON LUI DEMANDE. C'est ce qui permet de vérifier que le
// filtre de communauté part bien dans les paramètres — une requête
// assemblée par `join(" AND ")` ne montre pas ses filtres à la lecture.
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

// ── LA BASE DOUBLÉE ─────────────────────────────────────────────────────
const vu = { requetes: [] };
let lignes = [];
let comptages = [];

remplacer("services/db", {
    query: async (sql, params) => {
        vu.requetes.push({ sql, params });
        if (/COUNT\(\*\)/i.test(sql)) return comptages;
        return lignes;
    },
});

const express = require(path.join(RACINE, "node_modules", "express"));
const routeurOg = require(path.join(RACINE, "routes", "og"));
const communautes = require(path.join(RACINE, "config", "communautes"));

// Deux services, comme en production : le nôtre et celui d'une partenaire.
let sessionCourante = { loggedIn: true, userId: "u-visiteur", nom: "Visiteur" };
let communauteCourante = "samii";

const app = express();
app.use(express.json());
app.use((req, res, next) => {
    req.session = { ...sessionCourante };
    res.locals.COM = communautes.get(communauteCourante);
    next();
});
app.use("/og", routeurOg);

const serveur = app.listen(0, "127.0.0.1");
const ecoute = new Promise((ok, ko) => {
    serveur.once("listening", ok);
    serveur.once("error", ko);
});

function ouvrir(chemin) {
    return new Promise((ok, ko) => {
        const req = http.request({
            host: "127.0.0.1", port: serveur.address().port, path: chemin, method: "GET",
        }, (rep) => {
            let brut = "";
            rep.on("data", (m) => { brut += m; });
            rep.on("end", () => ok({ statut: rep.statusCode, html: brut, vers: rep.headers.location }));
        });
        req.on("error", ko);
        req.end();
    });
}

const ANNONCE = {
    id: 7, titre: "Manteau en laine gris", prix: "2500", devise: "DZD",
    ville: "Oran", photo_url: "https://exemple/p.jpg", photos_urls: '["https://exemple/p.jpg"]',
    caracteristiques: '{"etat":"tres_bon","marque":"Zara","taille":"M"}',
    categorie: "mode-femme", description: "Doublure intacte.",
    vendeur_id: "u-vendeur", vendeur_nom: "Amine B.",
};

(async () => {
await ecoute;

// ══════════════════════════════════════════════════════════════════════════
// CONTRE-EXEMPLE — L'ACCUEIL MONTRE CE QU'IL DOIT MONTRER
// ══════════════════════════════════════════════════════════════════════════
console.log("── CONTRE-EXEMPLE : l'accueil montre les annonces et les catégories ──");
{
    lignes = [ANNONCE];
    comptages = [{ categorie: "mode-femme", n: 4 }, { categorie: "chaussures", n: 1 }];
    const r = await ouvrir("/og");

    verifier(r.statut === 200, `l'accueil rend ${r.statut}`);
    verifier(/Manteau en laine gris/.test(r.html), "l'annonce n'apparaît pas sur l'accueil");
    verifier(/Mode Femme/.test(r.html), "les catégories n'apparaissent pas");
    // Le compteur est ce qui dit où il vaut la peine d'aller : sans lui, on
    // clique dans le vide.
    verifier(/4 annonces/.test(r.html), "le compteur de la catégorie n'est pas affiché");
    verifier(/rien encore/.test(r.html), "une catégorie vide n'est pas signalée comme telle");
    // Le bouton Vendre est la raison d'être de cet écran.
    verifier(/href="\/vendre"/.test(r.html), "le bouton Vendre est absent de l'accueil");
    verifier(/<\/html>/.test(r.html), "la page est tronquée : un backtick a fermé le gabarit");
    verifier(!/undefined/.test(r.html), "la page contient « undefined »");
}

// ══════════════════════════════════════════════════════════════════════════
// LE PRIX EST AFFICHÉ TEL QU'IL EST, JAMAIS DEVINÉ
// ══════════════════════════════════════════════════════════════════════════
console.log("── le prix est mis en forme, pas converti ──");
{
    lignes = [
        { ...ANNONCE, id: 1, titre: "A", prix: "2500", devise: "DZD" },
        { ...ANNONCE, id: 2, titre: "B", prix: "12.90 EUR", devise: "EUR" },
        { ...ANNONCE, id: 3, titre: "C", prix: "", devise: "DZD" },
    ];
    comptages = [];
    const r = await ouvrir("/og");
    verifier(/2\s*500 DZD/.test(r.html.replace(/&nbsp;|\u202f|\u00a0/g, " ")),
        "un prix numérique n'est pas mis en forme avec sa devise");
    // Un prix importé reste tel quel : mal convertir est pire que ne pas
    // convertir.
    verifier(/12\.90 EUR/.test(r.html), "un prix en texte libre a été transformé");
    verifier(/Prix à demander/.test(r.html), "une annonce sans prix n'affiche rien");

    // ── CE QUE `Number()` LIT TROP BIEN ─────────────────────────────────
    //
    // `Number("1e3")` rend 1000 et `Number("0x10")` rend 16. Sans un
    // contrôle de la FORME de la chaîne, un prix écrit « 1e3 » dans une
    // annonce importée s'afficherait « 1 000 DZD » — un chiffre que
    // personne n'a écrit. Le test ne le voyait pas : « 12.90 EUR » rend
    // déjà NaN, donc il n'éprouvait pas le contrôle de forme.
    lignes = [
        { ...ANNONCE, id: 4, titre: "D", prix: "1e3", devise: "DZD" },
        { ...ANNONCE, id: 5, titre: "E", prix: "0x10", devise: "DZD" },
    ];
    const bizarre = await ouvrir("/og");
    verifier(/1e3/.test(bizarre.html) && !/1[\s\u00a0\u202f]*000 DZD/.test(bizarre.html),
        "« 1e3 » a été lu comme 1000 : un prix que personne n'a écrit s'affiche");
    verifier(/0x10/.test(bizarre.html) && !/16 DZD/.test(bizarre.html),
        "« 0x10 » a été lu comme 16 : un prix que personne n'a écrit s'affiche");
}

// ══════════════════════════════════════════════════════════════════════════
// LE CLOISONNEMENT — LA LECTURE PORTE TOUJOURS SA COMMUNAUTÉ
// ══════════════════════════════════════════════════════════════════════════
console.log("── chaque lecture porte sa communauté ──");
{
    for (const [com, chemin] of [
        ["samii", "/og"], ["samii", "/og/c/mode-femme"], ["samii", "/og/a/7"],
        ["coindudigital", "/og"], ["coindudigital", "/og/c/mode-femme"], ["coindudigital", "/og/a/7"],
    ]) {
        communauteCourante = com;
        lignes = [ANNONCE];
        comptages = [];
        vu.requetes.length = 0;
        await ouvrir(chemin);
        const toutes = vu.requetes.filter((q) => /FROM annonces/i.test(q.sql));
        verifier(toutes.length > 0, `${chemin} chez ${com} : aucune lecture d'annonces`);
        for (const q of toutes) {
            verifier(/COALESCE\(communaute/i.test(q.sql),
                `${chemin} chez ${com} : une lecture SANS filtre de communauté — la table est globale par défaut`);
            verifier((q.params || []).includes(com),
                `${chemin} chez ${com} : le filtre ne porte pas « ${com} » mais ${JSON.stringify(q.params)}`);
        }
    }
    communauteCourante = "samii";
}

// ══════════════════════════════════════════════════════════════════════════
// CE QUI VIENT DE L'URL N'EST PAS DIGNE DE CONFIANCE
// ══════════════════════════════════════════════════════════════════════════
console.log("── une catégorie inventée ne crée pas de page ──");
{
    lignes = []; comptages = [];
    for (const fausse of ["inventee", "../../etc", "mode-femme'; DROP TABLE annonces;--", ""]) {
        const r = await ouvrir("/og/c/" + encodeURIComponent(fausse));
        verifier(r.statut === 302 || r.statut === 404,
            `la catégorie « ${fausse.slice(0, 30)} » a produit une page (${r.statut})`);
    }
    // Et une vraie catégorie, elle, s'ouvre.
    const bonne = await ouvrir("/og/c/mode-femme");
    verifier(bonne.statut === 200, `une vraie catégorie rend ${bonne.statut}`);
    verifier(/Mode Femme/.test(bonne.html), "le nom de la catégorie n'est pas affiché");
}

console.log("── une annonce absente rend une page honnête, pas une erreur ──");
{
    lignes = [];
    const r = await ouvrir("/og/a/999999");
    verifier(r.statut === 404, `une annonce absente rend ${r.statut}`);
    verifier(/n'existe plus/.test(r.html), "la page d'absence ne dit pas ce qui s'est passé");
    verifier(/<\/html>/.test(r.html), "la page d'absence est tronquée");
}

// ══════════════════════════════════════════════════════════════════════════
// RIEN DE CE QUI VIENT DE LA BASE N'EST INJECTÉ TEL QUEL
// ══════════════════════════════════════════════════════════════════════════
//
// Le titre et la description d'une annonce sont écrits par un inconnu.
console.log("── le contenu d'une annonce est échappé, sur la liste aussi ──");
{
    // La carte de l'accueil porte le titre elle aussi, et le premier jet du
    // test ne regardait que la fiche : une mutation retirant l'échappement
    // de la carte passait sans bruit. C'est la liste que tout le monde voit
    // en premier.
    lignes = [{ ...ANNONCE, titre: '<img src=x onerror="alert(9)">' }];
    comptages = [];
    for (const chemin of ["/og", "/og/c/mode-femme"]) {
        const r = await ouvrir(chemin);
        verifier(!/<img src=x onerror/.test(r.html),
            `${chemin} : un titre d'annonce est injecté tel quel dans la liste`);
        verifier(/&lt;img src=x/.test(r.html),
            `${chemin} : le titre n'a pas été échappé du tout`);
    }
}

console.log("── le contenu d'une annonce est échappé ──");
{
    lignes = [{
        ...ANNONCE,
        titre: '<img src=x onerror="alert(1)">',
        description: "<script>alert(2)</script>",
        vendeur_nom: '"><script>alert(3)</script>',
    }];
    const r = await ouvrir("/og/a/7");
    verifier(!/<img src=x onerror/.test(r.html), "un titre d'annonce est injecté tel quel");
    verifier(!/<script>alert\(2\)/.test(r.html), "une description est injectée telle quelle");
    verifier(!/<script>alert\(3\)/.test(r.html), "un nom de vendeur est injecté tel quel");
    verifier(/&lt;img src=x/.test(r.html), "le titre n'a pas été échappé du tout");
}

// ── LE CAS QUI SORT DU BLOC <script> ────────────────────────────────────
//
// La fiche met le titre et l'identifiant du vendeur DANS un bloc script,
// pour que le bouton d'envoi sache à qui écrire. `JSON.stringify` produit
// du JavaScript valide mais n'échappe PAS le HTML : un titre qui ferme la
// balise sortirait du bloc. C'est le cas dangereux, et le premier jet de
// cette route l'avait — le test ne le voyait pas parce qu'il n'essayait
// qu'une balise image.
console.log("── un titre ne peut pas sortir du bloc script ──");
{
    const sortie = '</script><script>alert(5)</script>';
    lignes = [{ ...ANNONCE, titre: sortie, vendeur_id: sortie }];
    sessionCourante = { loggedIn: true, userId: "u-visiteur", nom: "Visiteur" };
    const r = await ouvrir("/og/a/7");

    verifier(!/<\/script><script>alert\(5\)/.test(r.html),
        "un titre ferme la balise script : tout ce qui suit s'exécuterait");
    // La valeur doit quand même être transmise, en échappement Unicode.
    verifier(/\\u003c\\\/script|\\u003c\/script/.test(r.html),
        "le titre n'est pas passé en échappement Unicode dans le script");
    // Et le bloc reste du JavaScript valide : une seule balise ouvrante.
    const ouvrantes = (r.html.match(/<script/g) || []).length;
    const fermantes = (r.html.match(/<\/script>/g) || []).length;
    verifier(ouvrantes === fermantes,
        `${ouvrantes} balises script ouvertes pour ${fermantes} fermées : le bloc est cassé`);
}

console.log("── une recherche qui contient du HTML est échappée ──");
{
    lignes = []; comptages = [];
    const r = await ouvrir("/og?q=" + encodeURIComponent('"><script>alert(4)</script>'));
    verifier(!/<script>alert\(4\)/.test(r.html), "le texte cherché est réinjecté tel quel");
    verifier(r.statut === 200, `une recherche étrange rend ${r.statut}`);
}

// ══════════════════════════════════════════════════════════════════════════
// LA RECHERCHE CHERCHE VRAIMENT
// ══════════════════════════════════════════════════════════════════════════
console.log("── la recherche part jusqu'à la base ──");
{
    lignes = [ANNONCE]; comptages = []; vu.requetes.length = 0;
    await ouvrir("/og?q=manteau");
    const q = vu.requetes.find((x) => /ILIKE/i.test(x.sql));
    verifier(!!q, "la recherche n'est pas transmise à la base : l'écran filtrerait dans le vide");
    verifier((q?.params || []).includes("%manteau%"),
        `le motif cherché n'est pas celui tapé : ${JSON.stringify(q?.params)}`);
}

// ══════════════════════════════════════════════════════════════════════════
// ÉCRIRE AU VENDEUR : LE BOUTON NE MENT PAS
// ══════════════════════════════════════════════════════════════════════════
//
// /messages/envoyer refuse déjà qu'on s'écrive à soi-même. Afficher un
// bouton qui ne peut que rater est une façon de mentir à l'écran.
console.log("── le bouton d'écriture ne ment pas ──");
{
    lignes = [ANNONCE];

    sessionCourante = { loggedIn: true, userId: "u-visiteur", nom: "Visiteur" };
    const autre = await ouvrir("/og/a/7");
    verifier(/Envoyer/.test(autre.html), "un visiteur connecté ne peut pas écrire au vendeur");
    verifier(/\/messages\/envoyer/.test(autre.html),
        "le formulaire n'appelle pas le chemin d'écriture existant");

    sessionCourante = { loggedIn: true, userId: "u-vendeur", nom: "Amine B." };
    const sienne = await ouvrir("/og/a/7");
    verifier(/C'est ton annonce|C&#39;est ton annonce/.test(sienne.html),
        "le vendeur se voit proposer de s'écrire à lui-même");
    verifier(!/id="envoyer"/.test(sienne.html), "le bouton d'envoi est affiché sur sa propre annonce");

    sessionCourante = { loggedIn: false };
    const dehors = await ouvrir("/og/a/7");
    verifier(/Se connecter/.test(dehors.html), "un visiteur non connecté n'est pas invité à se connecter");
    verifier(!/id="envoyer"/.test(dehors.html), "le bouton d'envoi est affiché à quelqu'un de non connecté");

    sessionCourante = { loggedIn: true, userId: "u-visiteur", nom: "Visiteur" };
}

// ══════════════════════════════════════════════════════════════════════════
// LES LIENS SUIVENT LE PRÉFIXE DE MONTAGE
// ══════════════════════════════════════════════════════════════════════════
//
// Le jour où OG Marketplace a son domaine, ce routeur sera monté sur "/".
// Les liens internes doivent suivre tout seuls, sinon il faudra tous les
// réécrire — et on en oubliera un.
console.log("── les liens internes suivent le préfixe ──");
{
    lignes = [ANNONCE]; comptages = [{ categorie: "mode-femme", n: 1 }];
    const r = await ouvrir("/og");
    verifier(/href="\/og\/c\/mode-femme"/.test(r.html),
        "un lien de catégorie ne porte pas le préfixe de montage");
    verifier(/href="\/og\/a\/7"/.test(r.html),
        "un lien d'annonce ne porte pas le préfixe de montage");
    verifier(/class="logo" href="\/og"/.test(r.html),
        "le logo ne ramène pas à l'accueil du préfixe");
}

serveur.close();

if (echecs.length) {
    console.log(`\n❌ accueil OG : ${echecs.length} problème(s) sur ${verifs} vérifications\n`);
    echecs.forEach((e) => console.log(`   • ${e}`));
    process.exit(1);
}
console.log(`✅ accueil OG : ${verifs} vérifications passées`);
process.exit(0);

})().catch((err) => {
    serveur.close();
    console.error("❌ accueil OG : la suite n'a pas pu être jouée —", err.message);
    console.error(err.stack);
    process.exit(1);
});
