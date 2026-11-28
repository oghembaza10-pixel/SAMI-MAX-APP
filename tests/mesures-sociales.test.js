// ==========================================================================
// SAMII OS — LES MESURES NE MENTENT PAS VERS LE HAUT
// ==========================================================================
//
// L'ERREUR QUE CETTE SUITE REND IMPOSSIBLE À REFAIRE
//
// `social_analytics` porte une ligne par RELEVÉ, et c'est voulu. En
// production, cela faisait 1766 lignes pour 101 publications — environ 17,5
// relevés chacune.
//
// Additionner la colonne `likes` sur ces lignes compte donc chaque like
// autant de fois qu'il a été relevé. C'est l'erreur que j'ai commise dans un
// rapport : 90 likes annoncés, 7 en réalité. Le propriétaire l'a vue avant
// moi, et il n'avait aucun écran pour la vérifier.
//
// ── POURQUOI UN VRAI POSTGRES ────────────────────────────────────────────
//
// AGENTS.md : « les doublures de base de données n'exécutent pas le SQL.
// Elles prouvent qu'on demande la bonne chose, jamais que la base saurait
// répondre. » Toute la déduplication EST du SQL — array_agg ordonné, FILTER,
// GROUP BY. Une doublure déciderait elle-même du résultat et prouverait
// l'inverse de ce qu'on croit vérifier.
//
// ── CE QUI EST MESURÉ ────────────────────────────────────────────────────
//
// 1. la déduplication, comparée à la somme naïve sur la même base ;
// 2. le cloisonnement par communauté, dans les DEUX sens ;
// 3. le dernier relevé NON VIDE par métrique — un collecteur en panne écrit
//    null et ne doit pas effacer un chiffre qu'on avait ;
// 4. le dernier et non le MAXIMUM — un like retiré fait baisser le compte, et
//    le maximum mentirait vers le haut, exactement le sens dans lequel on ne
//    veut plus se tromper ;
// 5. « jamais mesuré » se distingue de « zéro ».
// ==========================================================================
const path = require("path");
const RACINE = path.join(__dirname, "..");

let verifs = 0;
const echecs = [];
const verifier = (ok, message) => { verifs++; if (!ok) echecs.push(message); };

const MARQUE = `ms-${process.pid}`;

(async () => {
    const URL = process.env.PGTEST_URL;
    if (!URL) {
        console.log("⏭️  Aucune PGTEST_URL — déduplication des mesures non vérifiée (normal hors développement).");
        return;
    }
    // Le garde-fou des suites réelles : cette suite ÉCRIT dans social_posts,
    // social_post_variants, social_publications et social_analytics.
    if (!/localhost|127\.0\.0\.1|host=\//.test(URL) || !/test/i.test(URL)) {
        console.error("❌ PGTEST_URL doit être une base LOCALE dont le nom contient « test ». Suite refusée.");
        process.exit(1);
    }
    process.env.DATABASE_URL = URL;
    const db = require(path.join(RACINE, "services/db.js"));
    const schema = require(path.join(RACINE, "services/schema.js"));
    const mesures = require(path.join(RACINE, "services/mesuresSociales.js"));
    const communautes = require(path.join(RACINE, "config/communautes.js"));

    await schema.preparer();

    // ── LE MONTAGE ────────────────────────────────────────────────────────
    const nettoyer = async () => {
        await db.query(
            `DELETE FROM social_analytics WHERE publication_id IN (
                SELECT p.id FROM social_publications p
                  JOIN social_post_variants v ON v.id = p.variant_id
                  JOIN social_posts s ON s.id = v.post_id
                 WHERE s.titre LIKE $1)`, [`${MARQUE}%`]);
        await db.query(
            `DELETE FROM social_publications WHERE variant_id IN (
                SELECT v.id FROM social_post_variants v
                  JOIN social_posts s ON s.id = v.post_id WHERE s.titre LIKE $1)`, [`${MARQUE}%`]);
        await db.query(
            `DELETE FROM social_post_variants WHERE post_id IN (
                SELECT id FROM social_posts WHERE titre LIKE $1)`, [`${MARQUE}%`]);
        await db.query(`DELETE FROM social_posts WHERE titre LIKE $1`, [`${MARQUE}%`]);
    };
    await nettoyer();

    // Crée une publication et y empile des relevés. `releves` est une liste
    // du plus ANCIEN au plus RÉCENT, pour que l'ordre soit lisible ici.
    async function publier(communaute, nom, releves) {
        const post = (await db.query(
            `INSERT INTO social_posts (titre, contenu, communaute) VALUES ($1,'c',$2) RETURNING id`,
            [`${MARQUE} ${nom}`, communaute]))[0];
        const variante = (await db.query(
            `INSERT INTO social_post_variants (post_id, plateforme, texte) VALUES ($1,'telegram','t') RETURNING id`,
            [post.id]))[0];
        const pub = (await db.query(
            `INSERT INTO social_publications (variant_id, plateforme, statut) VALUES ($1,'telegram','publie') RETURNING id`,
            [variante.id]))[0];

        const total = releves.length;
        for (let i = 0; i < total; i++) {
            const r = releves[i];
            await db.query(
                `INSERT INTO social_analytics
                    (publication_id, plateforme, vues, likes, commentaires, releve_le)
                 VALUES ($1,'telegram',$2,$3,$4, now() - ($5 || ' hours')::interval)`,
                [pub.id, r.vues ?? null, r.likes ?? null, r.commentaires ?? null, String(total - i)]);
        }
        return pub.id;
    }

    // Deux publications chez nous, relevées DIX-HUIT fois chacune : le motif
    // réel de la production, pas un cas de laboratoire.
    const dixHuitFois = (likes, commentaires) =>
        Array.from({ length: 18 }, () => ({ vues: 10, likes, commentaires }));

    await publier(communautes.DEFAUT, "A", dixHuitFois(3, 2));
    await publier(communautes.DEFAUT, "B", dixHuitFois(4, 2));
    await publier("coindudigital", "chez elle", dixHuitFois(999, 999));

    // ── 1. LA DÉDUPLICATION, COMPARÉE À LA SOMME NAÏVE ────────────────────
    //
    // La somme naïve est CALCULÉE ICI, sur la même base, au lieu d'être un
    // nombre écrit à la main : si un jour le nombre de relevés change, la
    // comparaison reste vraie et le test continue de dire quelque chose.
    const naif = (await db.query(
        `SELECT sum(a.likes)::int AS likes, sum(a.commentaires)::int AS commentaires
           FROM social_analytics a
           JOIN social_publications p ON p.id = a.publication_id
           JOIN social_post_variants v ON v.id = p.variant_id
           JOIN social_posts s ON s.id = v.post_id
          WHERE s.titre LIKE $1 AND COALESCE(s.communaute,$2) = $2`,
        [`${MARQUE}%`, communautes.DEFAUT]))[0];

    const chezNous = await mesures.tableauDeBord(communautes.get(communautes.DEFAUT));
    const miennes = chezNous.publications.filter((p) => String(p.titre || "").startsWith(MARQUE));
    const sommeDe = (cle) => miennes.reduce((t, r) => t + (Number(r[cle]) || 0), 0);

    verifier(sommeDe("likes") === 7,
        `la déduplication rend ${sommeDe("likes")} likes au lieu de 7. C'est l'erreur du rapport ` +
        `du 2026-11-28 : la somme naïve sur la même base en annonce ${naif.likes}, soit ` +
        `${(naif.likes / 7).toFixed(0)} fois trop, parce que chaque publication est relevée 18 fois`);

    verifier(sommeDe("commentaires") === 4,
        `la déduplication rend ${sommeDe("commentaires")} commentaires au lieu de 4 ` +
        `(somme naïve : ${naif.commentaires})`);

    verifier(naif.likes > sommeDe("likes") * 10,
        "la somme naïve n'est PAS gonflée sur ce montage : le test ne reproduit donc pas le " +
        "problème qu'il prétend garder, et il se taira le jour où ça compte");

    verifier(sommeDe("vues") === 20,
        `les vues dédupliquées valent ${sommeDe("vues")} au lieu de 20`);

    const a = miennes.find((p) => String(p.titre).endsWith(" A"));
    verifier(a && Number(a.releves) === 18,
        `le nombre de relevés repliés n'est pas rendu (${a?.releves}) : c'est lui qui rend le ` +
        "chiffre vérifiable au lieu d'être seulement affirmé");

    // ── 2. LE CLOISONNEMENT, DANS LES DEUX SENS ───────────────────────────
    verifier(!miennes.some((p) => String(p.titre).includes("chez elle")),
        "une publication de la partenaire apparaît dans NOTRE tableau : social_analytics n'a pas " +
        "de colonne communaute, donc sans le filtre la table est GLOBALE par défaut — la fuite " +
        "revenue cinq fois dans ce projet");

    verifier(sommeDe("likes") < 999,
        "nos totaux incluent les chiffres de la partenaire : 999 likes se seraient invités dans " +
        "nos mesures et toute décision prise dessus serait fausse");

    const chezElle = await mesures.tableauDeBord(communautes.get("coindudigital"));
    const siennes = chezElle.publications.filter((p) => String(p.titre || "").startsWith(MARQUE));
    verifier(siennes.length === 1 && String(siennes[0].titre).includes("chez elle"),
        `le tableau de la partenaire contient ${siennes.length} de nos publications marquées : ` +
        "la fuite dans ce sens-là est la même faute vue de l'autre côté");

    // ── UNE LIGNE SANS COMMUNAUTÉ APPARTIENT À LA MAISON ──────────────────
    //
    // C'est ce que fait le COALESCE, et c'est EXACT : tout ce qui existait
    // avant la colonne a été créé chez nous. Mais un COALESCE écrit avec le
    // mauvais paramètre — COALESCE(s.communaute, $1) au lieu de $2 — range
    // ces lignes dans la maison de QUI DEMANDE. Elles apparaîtraient alors
    // aussi chez la partenaire, et rien ne le dirait.
    //
    // Sans ce montage, la mutation correspondante restait muette : le test ne
    // créait aucune ligne sans communauté, donc la différence entre les deux
    // écritures ne se voyait pas.
    await publier(null, "sans communaute", [{ vues: 7, likes: 1, commentaires: 0 }]);

    const orpheline = (p) => String(p.titre || "").endsWith("sans communaute");
    const chezNousApres = await mesures.tableauDeBord(communautes.get(communautes.DEFAUT));
    verifier(chezNousApres.publications.some(orpheline),
        "une publication sans communauté n'apparaît PAS chez nous : le COALESCE ne range plus " +
        "les lignes antérieures à la colonne dans la maison, et des publications réelles " +
        "disparaissent de tous les tableaux à la fois");

    const chezElleApres = await mesures.tableauDeBord(communautes.get("coindudigital"));
    verifier(!chezElleApres.publications.some(orpheline),
        "une publication sans communauté apparaît CHEZ LA PARTENAIRE : le COALESCE la range " +
        "dans la maison de qui demande au lieu de la nôtre, donc nos anciennes publications " +
        "s'affichent chez elle");

    // ── 3. UN COLLECTEUR EN PANNE N'EFFACE PAS CE QU'ON SAVAIT ────────────
    //
    // engines/social/collecteurs.js écrit null quand il ne peut pas mesurer.
    // Prendre la dernière LIGNE perdrait alors le dernier vrai chiffre.
    await publier(communautes.DEFAUT, "panne", [
        { vues: 50, likes: 5, commentaires: 1 },
        { vues: null, likes: null, commentaires: null },
    ]);
    const apresPanne = (await mesures.tableauDeBord(communautes.get(communautes.DEFAUT)))
        .publications.find((p) => String(p.titre).endsWith("panne"));
    verifier(Number(apresPanne?.likes) === 5 && Number(apresPanne?.vues) === 50,
        `après un relevé vide, la publication rend likes=${apresPanne?.likes} vues=${apresPanne?.vues} ` +
        "au lieu de 5 et 50 : un collecteur tombé en panne efface un chiffre qu'on avait, et le " +
        "tableau se vide tout seul sans que rien ne l'explique");

    // ── 4. LE DERNIER, ET SURTOUT PAS LE MAXIMUM ──────────────────────────
    //
    // Un like peut être retiré, un commentaire supprimé. Le maximum mentirait
    // vers le HAUT — exactement le sens dans lequel on s'est déjà trompé.
    await publier(communautes.DEFAUT, "baisse", [
        { vues: 100, likes: 9, commentaires: 3 },
        { vues: 100, likes: 2, commentaires: 1 },
    ]);
    const apresBaisse = (await mesures.tableauDeBord(communautes.get(communautes.DEFAUT)))
        .publications.find((p) => String(p.titre).endsWith("baisse"));
    verifier(Number(apresBaisse?.likes) === 2,
        `une publication dont les likes sont passés de 9 à 2 est rendue à ${apresBaisse?.likes} : ` +
        "le calcul prend le maximum au lieu du dernier relevé, donc il mentira toujours vers le " +
        "haut — la faute précise qu'on vient de corriger");

    // ── 5. « JAMAIS MESURÉ » N'EST PAS « ZÉRO » ───────────────────────────
    //
    // L'un est une absence d'outil, l'autre est un résultat. Les confondre
    // ferait conclure qu'une plateforme ne marche pas alors qu'on ne l'a
    // jamais regardée.
    await publier(communautes.DEFAUT, "jamais", []);
    const tableau = await mesures.tableauDeBord(communautes.get(communautes.DEFAUT));
    const jamais = tableau.publications.find((p) => String(p.titre).endsWith("jamais"));
    verifier(jamais && Number(jamais.releves) === 0,
        `une publication sans aucun relevé rend releves=${jamais?.releves} au lieu de 0`);
    verifier(jamais && jamais.likes === null,
        `une publication jamais mesurée rend likes=${JSON.stringify(jamais?.likes)} au lieu de null : ` +
        "l'écran afficherait un zéro, et un zéro se lit comme « ça n'a pas marché » alors que la " +
        "vérité est « on ne sait pas »");
    verifier(tableau.total.jamaisMesurees >= 1,
        "le total ne compte pas les publications jamais mesurées : l'écran laisserait croire que " +
        "tout a été regardé");

    // ── 6. L'ÉTAT DE LA BOUCLE D'APPRENTISSAGE ────────────────────────────
    //
    // La question « est-ce qu'il apprend ? » a une réponse mesurable. Deux
    // agents existent et aucune tâche planifiée ne les appelle.
    const boucle = await mesures.etatDeLaBoucle();
    verifier(Array.isArray(boucle.muets) && boucle.muets.length === 2,
        "l'état de la boucle ne nomme plus les deux agents jamais appelés : l'écran ne pourrait " +
        "plus expliquer POURQUOI SAMII ne devient pas meilleur en publiant");
    verifier(boucle.boucleFermee === false,
        "la boucle est déclarée fermée alors que learning et strategist n'ont aucun passage : " +
        "l'écran affirmerait un apprentissage qui n'a pas lieu");

    await nettoyer();
})().then(() => {
    if (echecs.length) {
        console.log(`\n❌ mesures sociales : ${echecs.length} problème(s) sur ${verifs} vérifications\n`);
        for (const e of echecs) console.log(`   • ${e}`);
        console.log("");
        process.exit(1);
    }
    console.log(`✅ mesures sociales : ${verifs} vérifications passées`);
}).catch((err) => {
    console.log(`\n❌ mesures sociales : la suite n'a pas pu s'exécuter — ${err.message}\n${err.stack}\n`);
    process.exit(1);
});
