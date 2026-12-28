// ======================================================
// SAMII OS — API V5 — PostgreSQL + Universel (produit / rendez-vous)
// ======================================================
const express = require("express");
const axios = require("axios");
const multer = require("multer");
const router = express.Router();
const planner = require("../brain/planner");
const db = require("../services/db");
const journalService = require("../services/journalService");
const samiiQuota = require("../services/samiiQuota");
const creditsSamii = require("../services/creditsSamii");
const niveauAuto = require("../services/niveauAuto");
// Le registre des niveaux, pour l'escalade (`monter`). Le niveau lui-même
// vient toujours de `niveauAuto.choisir()` — on ne décide rien ici.
const NIVEAUX = require("../config/niveaux");
const CREDITS = require("../config/credits");
const confirmationsQuota = require("../services/confirmationsQuota");
const samiiMemoire = require("../services/samiiMemoire");
const projetsService = require("../services/projetsService");
const memoireUtilisateur = require("../services/memoireUtilisateur");
const transcription = require("../services/transcription");
const connaissances = require("../services/connaissances");
const geminiService = require("../services/geminiService");
const connectorService = require("../services/connectorService");
const google = require("../services/google");
const metiers = require("../services/metiers");
const competences = require("../services/competences");
// Ce qu'un outil a produit, en objet affichable par le fil du chat. Voir
// services/resultats.js : il ne rend une carte que pour les outils qu'il connaît,
// et la structure brute de l'outil ne quitte jamais ce processus.
const resultats = require("../services/resultats");
const evenements = require("../services/evenements");

// Notes vocales du chat QG : jamais plus de ~2 minutes d'audio en usage
// normal, 10 Mo est très large pour ça (webm/opus compresse énormément).
const uploadAudio = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });

// Télécharge une pièce jointe déjà hébergée (Cloudinary) pour la repasser à
// Gemini en base64 — le payload JSON du chat reste petit (une URL, pas les
// octets), et Gemini n'a pas besoin d'un accès public particulier à l'URL.
async function chargerPieceJointe(url) {
    if (!url || typeof url !== "string" || !url.startsWith("https://")) return null;
    try {
        const res = await axios.get(url, { responseType: "arraybuffer", maxContentLength: 15 * 1024 * 1024 });
        const mimeType = res.headers["content-type"] || "application/octet-stream";
        return { base64: Buffer.from(res.data).toString("base64"), mimeType };
    } catch (err) {
        console.warn("⚠️ chargerPieceJointe :", err.message);
        return null;
    }
}

// Les métiers "rendez-vous" sont définis une seule fois dans
// services/metiers.js. Cette liste vivait ici en double et avait déjà
// divergé (elle contenait des métiers absents de la liste d'inscription,
// et inversement) : un QG pouvait afficher des commandes à un cabinet.
// Les métiers libres saisis à l'onboarding restent traités en "produit",
// comportement inchangé.
function typeParcours(metier) {
    return metiers.estRdv(metier) ? "rdv" : "produit";
}

function requireAuth(req, res, next) {
    if (!req.session?.loggedIn) return res.status(401).json({ error: "Non connecté" });
    next();
}

function getMontant(c) {
    return parseFloat(c.montant || 0) || 0;
}

// ── CHAT SAMII ──────────────────────────────────────────
// requireAuth ajouté : cette route lance le planner complet (prompt SAMII
// entier + outils + audience "souverain") et le quota de messages ne
// s'applique que s'il y a un userId — un visiteur anonyme pouvait donc
// consommer des tokens payants sans aucune limite de quota. Ses deux seuls
// appelants (public/js/hub.js et public/js/samii-page.js) sont servis par
// des pages déjà protégées par requireAuth : personne de légitime ne
// l'appelle sans session. Le chat public de la page d'accueil a sa propre
// porte, volontairement bridée (routes/vitrine.js).
// ══════════════════════════════════════════════════════════════════════
// UN SEUL TOUR DE CONVERSATION, DEUX TRANSPORTS
// ══════════════════════════════════════════════════════════════════════
//
// Quota, crédits, projets, mémoire, choix du niveau, facturation : tout ce
// qui suit vaut AUTANT pour la réponse d'un bloc que pour la réponse au fil.
// Écrire deux fois cette conduite aurait garanti qu'un jour l'une des deux
// oublie de facturer, ou de vérifier le quota, ou d'enregistrer la mémoire —
// et que personne ne le voie, parce que les deux continueraient de répondre.
//
// `onMorceau` est le SEUL paramètre qui distingue les deux chemins. Quand il
// est fourni, la réponse arrive au fil ; sinon elle arrive d'un bloc. Le
// nombre d'appels d'IA est identique dans les deux cas.
//
// Rend toujours `{ charge }` — jamais une réponse HTTP. C'est l'appelant qui
// décide comment l'envoyer.
async function conduireLeTour(req, res, onMorceau = null, onReprise = null) {
    try {
        const message = req.body.message;
        const imageUrl = req.body.imageUrl;
        const documentUrl = req.body.documentUrl;
        const documentName = req.body.documentName;
        if (!message && !imageUrl && !documentUrl) return { charge: { success: false, reply: "Écris un message." } };

        const userId = req.session?.userId;
        // Vrai quand le quota gratuit est épuisé et qu'on avance sur des
        // crédits achetés : le débit a lieu plus bas, une fois la réponse
        // obtenue.
        let surCredits = false;

        // Projet (à la Claude Projects) : fil de conversation isolé. On
        // vérifie l'appartenance avant de lire/écrire dedans — un ID de
        // projet fourni par le client ne suffit jamais seul.
        let projetId = null;
        if (req.body.projetId && userId) {
            const appartient = await projetsService.appartientA(userId, req.body.projetId);
            if (appartient) projetId = req.body.projetId;
        }

        // Le quota (gratuit = 30 messages/7h glissantes, payant = illimité) est le
        // seul levier commercial — la mémoire, elle, ne dépend jamais du palier
        // (voir samiiMemoire) : un client gratuit qui revient plus tard doit
        // retrouver SAMII qui se souvient de tout, sinon aucune raison de
        // vouloir passer payant.
        // Le palier sert deux fois : au quota ci-dessous, et au PLAFOND du
        // niveau de réflexion juste après. On le lit une seule fois.
        let palier = "free";

        if (userId) {
            const quota = await samiiQuota.getEtatQuota(userId, req.session?.workspaceId);
            palier = quota.palier || "free";
            if (!quota.illimite && quota.restant <= 0) {
                if (quota.depassementFacturable) {
                    // Workspace payant (moyen de paiement déjà lié) : jamais bloqué,
                    // le dépassement s'accumule et se règle au renouvellement —
                    // voir services/samiiQuota.js et engines/abonnementEngine.js.
                    await samiiQuota.enregistrerMessageDepassement(req.session.workspaceId);
                } else if (await creditsSamii.peutPayer(userId)) {
                    // ── LA RECHARGE PREND LE RELAIS DU GRATUIT ───────────
                    //
                    // Le quota est épuisé mais il reste des crédits achetés :
                    // on continue, et on débitera APRÈS la réponse. C'est
                    // volontairement dans cet ordre — débiter d'abord paraît
                    // plus prudent comptablement, et c'est un très mauvais
                    // marché : le jour où l'IA tombe, on facture un message
                    // sans réponse. La personne paie pour une panne qui est
                    // chez nous, et elle ne revient pas.
                    surCredits = true;
                } else {
                    return { charge: {
                        success: true,
                        quotaExceeded: true,
                        // On propose la RECHARGE, pas l'abonnement : elle ne
                        // demande pas de confiance à l'avance, et ce qui est
                        // payé ne s'efface pas à la fin du mois.
                        rechargeUrl: "/recharge",
                        reply:
                            `Tu as atteint tes ${quota.total} messages gratuits pour les ${quota.fenetreHeures || 7} prochaines heures — ` +
                            `je garde tout ce qu'on s'est dit, on reprend bientôt. ` +
                            `Si tu ne veux pas attendre : recharge à partir de ${CREDITS.MINIMUM_RECHARGE_USD} $ (${CREDITS.messagesPour(CREDITS.MINIMUM_RECHARGE_USD)} messages), ` +
                            `ton solde ne s'efface jamais.`,
                    } };
                }
            }
        }

        // ── QUEL NIVEAU DE RÉFLEXION POUR CE MESSAGE ────────────────────
        //
        // Par défaut, SAMII choisit lui-même : « l'utilisateur ne devrait pas
        // forcément avoir à choisir ». Le classement est local et gratuit
        // (services/niveauAuto.js) — aucun appel d'IA, aucune attente ajoutée
        // sur les questions simples.
        //
        // `req.body.niveau` n'est qu'une DEMANDE. Elle est toujours bornée
        // par le palier : le plafond est une question d'argent, pas de goût,
        // et il vaut aussi pour un choix explicite.
        const choixNiveau = niveauAuto.choisir({
            message: message || "",
            demande: req.body.niveau || null,
            palier,
            piece: imageUrl || documentUrl || null,
        });

        const grade = await getGrade(userId);
        const memoireActuelle = userId ? await memoireUtilisateur.get(userId) : null;
        const connaissancesTexte = userId ? await connaissances.texteAgrege(userId) : "";
        // ── CE QUI VIENT DU NAVIGATEUR EST ENCADRÉ ───────────────────────
        //
        // `client`, `commande`, `page` et `lastAction` sont lus dans
        // `req.body` : ils viennent de la page, donc de dehors. Une boutique
        // dont un client a écrit son nom, un libellé de commande recopié —
        // tout ça part ensuite dans le prompt par le `JSON.stringify(context)`
        // de brain/prompts/index.js, au milieu de nos propres consignes.
        //
        // On les marque à la source. Les champs qui viennent de NOTRE serveur
        // — niveau, palier, identité, métier, mémoire — ne sont pas touchés :
        // ce sont nos données, et les encadrer diluerait la règle jusqu'à ce
        // qu'elle ne veuille plus rien dire.
        const contenuExterne = require("../services/contenuExterne");
        const duNavigateur = contenuExterne.encadrerChamps(
            {
                client: req.body.client || "",
                commande: req.body.commande || "",
                page: req.body.page || "",
                lastAction: req.body.lastAction || "",
            },
            ["client", "commande", "page", "lastAction"],
            { source: "envoyé par la page" },
        );
        // ── L'IDENTIFIANT DE CE TOUR ─────────────────────────────────────
        //
        // Posé ICI, avant que quoi que ce soit ne parte, et transporté par le
        // contexte. C'est le fil qui relie, plus tard :
        //
        //     le Chat  →  la mission  →  l'activité  →  le résultat  →  le Chat
        //
        // Il ne peut pas être `messageId` : celui-là n'existe qu'APRÈS la
        // réponse (`enregistrerTour` plus bas), alors que les outils, eux,
        // s'exécutent AVANT. Un identifiant qui n'existe pas encore ne relie
        // rien. On en pose donc un au début, et les trois bouts écrivent la
        // MÊME valeur : `journal.conversation_id`,
        // `missions_longues.conversation_id`, `samii_conversations.tour_id`.
        //
        // Aléatoire et jamais deviné depuis le corps de la requête : un
        // identifiant de tour accepté depuis la page permettrait de coudre ses
        // propres lignes au fil de quelqu'un d'autre.
        const tourId = require("crypto").randomUUID();

        const context = {
            user: { lang: req.body.lang || "" },
            workspaceId: req.session?.workspaceId || req.body.workspaceId || "",
            conversationId: tourId,
            ...duNavigateur,
            grade: grade.actuel,
            prenom: grade.prenom,
            connaissances: connaissancesTexte,
            audience: "souverain",
            // Lu par geminiService : décide des outils portés et de la
            // profondeur de réflexion pour CE tour.
            niveau: choixNiveau.niveau,
            // ── UNE TRACE, PAS UNE DÉCISION ──────────────────────────────
            //
            // `choixNiveau.niveau` dit QUEL niveau a été retenu ; il ne dit
            // pas QUI l'a choisi. Or Auto n'est pas un niveau : c'est une
            // délégation. Quelqu'un qui choisit « Pro » achète une profondeur
            // bornée ; quelqu'un qui laisse Auto délègue la décision, et son
            // tour peut coûter d'un appel à sept sans qu'il l'ait demandé.
            //
            // Sans ce champ, les deux étaient indiscernables dans les
            // comptes — vérifié : la colonne `auto` de consommation_ia
            // restait fausse même sur un tour lancé en Auto.
            //
            // Ce champ n'est lu QUE par services/compteurIA.js. Il ne change
            // ni les outils, ni le modèle, ni les permissions, ni le prix.
            auto: choixNiveau.auto === true,
            // ── CE QUE LA COUCHE AGENTS A BESOIN DE SAVOIR ──────────────
            //
            // `brain/agents.js` ouvre une chaîne de spécialistes quand SAMII
            // appelle un outil de la famille « agents ». Sa porte croise le
            // niveau, le palier et la posture d'autonomie.
            //
            // Le palier est déjà lu plus haut pour le quota : on le repose
            // ici plutôt que d'interroger la base une seconde fois.
            //
            // La posture (`mode`) n'est PAS lue à chaque tour : aucune
            // mission d'aujourd'hui ne publie pour de vrai, et ce serait une
            // requête de plus sur chaque message. Son absence fait
            // échouer FERMÉ — `canActAutonomously(undefined, …)` rend faux,
            // donc une mission qui publierait serait refusée tant que
            // personne n'aura posé la posture ici. C'est le bon défaut : on
            // ne publie pas parce qu'on a oublié de demander.
            palier,

            // ── LE MÉTIER, ENFIN UTILISÉ ────────────────────────────────
            //
            // CHANTIER 9. Les 34 métiers portaient chacun trois phrases
            // écrites à la main — ce que le métier fait PERDRE, ce qui
            // CLOCHE d'habitude, ce qui MARCHE. Mesuré : elles n'atteignaient
            // jamais SAMII. Elles servaient à des pages SEO, à une liste
            // déroulante et à des filtres SQL. Dans le QG, seul l'identifiant
            // brut passait, noyé dans le `JSON.stringify(context)` du prompt.
            //
            // La session porte déjà le métier du QG actif (posée à la
            // connexion, au changement de QG, à l'inscription) : on ne va pas
            // le rechercher en base. La mémoire de l'utilisateur sert de
            // repli pour les comptes sans QG.
            metier: req.session?.metier || memoireActuelle?.profil?.metier || "",
            competence: competences.pourLePrompt({
                metier: req.session?.metier || memoireActuelle?.profil?.metier || "",
                message: message || "",
                // À QUI ON PARLE, ET AVEC QUELLE PROFONDEUR PAYÉE.
                //
                // Les deux décident de ce que le bloc métier ANNONCE savoir
                // faire. `audience` retire la famille commerce (elle agit sur
                // le carnet d'un client, pas sur celui du marchand) ;
                // `niveau` retire ce que ce tour-ci n'a pas payé — un tour
                // « Rapide » ne porte aucun outil, il ne doit donc en
                // promettre aucun.
                //
                // C'est LE MÊME `choixNiveau.niveau` que celui posé plus haut
                // dans ce contexte : le prompt et la charge d'outils parlent
                // donc du même tour, jamais de deux.
                audience: "souverain",
                niveau: choixNiveau.niveau,
            }),
            memoireUtilisateur: memoireActuelle,
            // ── L'IDENTITÉ, RECOPIÉE DE LA SESSION ──────────────────────
            //
            // `resume_journee` lit l'activité d'un compte : commandes,
            // paiements, boîte mail. Il lui faut donc savoir DE QUI on
            // parle — et cette réponse ne peut venir que d'ici.
            //
            // `req.body` est juste au-dessus, avec workspaceId lisible
            // depuis la page. On ne s'en sert pas : ce serait « donne-moi
            // le bilan du workspace du voisin » en une ligne de console.
            identite: {
                userId: req.session?.userId || null,
                workspaceId: req.session?.workspaceId || null,
                isAdmin: req.session?.isAdmin === true,
            },
            // LE SLUG, PAS TOUTE LA FICHE. `brain/prompts/index.js` sérialise
            // le contexte entier dans le prompt (JSON.stringify, ligne 82) :
            // y poser l'objet communauté injectait ses couleurs, ses modules
            // et sa commission dans CHAQUE message. Le briefing n'a besoin
            // que du slug pour cloisonner.
            communaute: res.locals?.COM?.slug || null,
        };

        // Pièce jointe : uploadée sur Cloudinary côté client, on ne reçoit
        // que l'URL ici (payload JSON léger), puis on télécharge les octets
        // pour les repasser à Gemini en base64.
        let pieceLabel = "";
        if (imageUrl) {
            context.piece = await chargerPieceJointe(imageUrl);
            pieceLabel = "[Photo jointe] ";
        } else if (documentUrl) {
            context.piece = await chargerPieceJointe(documentUrl);
            pieceLabel = `[Document joint : ${documentName || "fichier"}] `;
        }

        const goal = message || (imageUrl ? "Que vois-tu sur cette image ?" : "Voici un document, analyse-le.");
        const history = await samiiMemoire.getHistorique(userId, projetId);

        // LA SEULE DIFFÉRENCE ENTRE LES DEUX CHEMINS. Même contexte, mêmes
        // outils, même profondeur, même nombre d'appels d'IA.
        const conduire = () => (onMorceau
            ? planner.buildFlux({ goal }, context, history, onMorceau, onReprise)
            : planner.build({ goal }, context, history));

        let result = await conduire();

        // ══════════════════════════════════════════════════════════════════
        // UNE PANNE TOTALE D'IA N'EST NI UNE RÉPONSE, NI UNE VENTE
        // ══════════════════════════════════════════════════════════════════
        //
        // `brain/planner.js` pose `degrade: true` quand AUCUN moteur de la
        // chaîne de secours n'a répondu. Il rend quand même une phrase —
        // « SAMII réfléchit un peu plus longtemps que prévu, réessaie dans
        // une minute » — parce qu'une phrase honnête vaut mieux qu'une page
        // d'erreur pour la personne qui lit.
        //
        // MAIS CETTE PHRASE EST UN `reply` COMME UN AUTRE POUR CE CODE. Et
        // trois choses en découlaient, mesurées dans ce fichier :
        //
        //   1. `if (surCredits && result.reply)` facturait le tour. Le
        //      commentaire juste au-dessus du débit promet pourtant « on ne
        //      facture QUE si SAMII a réellement répondu […] facturer une
        //      panne qui est chez nous est le plus court chemin pour qu'une
        //      personne ne recharge jamais plus ». La promesse était écrite ;
        //      le test ne pouvait pas la tenir.
        //   2. `samiiMemoire.enregistrerTour(…, result.reply, …)` écrivait la
        //      phrase d'attente dans la conversation comme étant la réponse
        //      de SAMII — et `memoireUtilisateur` en tirait des « faits »
        //      sur le marchand.
        //   3. `niveauAuto.doitMonter({ reponse: result.reply })` pouvait
        //      lire cette phrase comme un aveu d'insuffisance et relancer un
        //      SECOND appel — vers la même chaîne morte.
        //
        // `panne` est donc calculée ici, avant tout le reste, et les trois
        // gardes ci-dessous la lisent. On ne change pas la phrase affichée :
        // on cesse de la prendre pour une réponse.
        const panne = result?.degrade === true;
        if (panne) {
            // La vraie raison va au journal, pas à l'écran. C'est là que
            // SAMII ira la lire quand on lui demandera ce qui s'est passé —
            // et c'est le défaut d'origine qui a fait naître ce drapeau : le
            // journal accusait le modèle d'avoir mal écrit alors qu'aucun
            // fournisseur n'avait répondu.
            console.error(`❌ chat : aucun moteur n'a répondu — ${result.motifPanne || "cause inconnue"}`);
            try {
                require("../services/journalService").log({
                    action: "chat.panne_ia",
                    details: `aucun moteur n'a répondu : ${result.motifPanne || "cause inconnue"}`,
                    workspaceId: req.session?.workspaceId || null,
                    userId: req.session?.userId || null,
                });
            } catch { /* le journal ne doit jamais aggraver une panne */ }
        }

        // ══════════════════════════════════════════════════════════════════
        // L'ESCALADE — SAMII MONTE D'UN CRAN, UNE FOIS, ET LE DIT
        // ══════════════════════════════════════════════════════════════════
        //
        // `niveauAuto.doitMonter()` existait, exportée, testée — et n'était
        // APPELÉE NULLE PART. `config/economie.js` le déclarait franchement
        // (`escaladeActive: false`) et un garde de `tests/economie.test.js`
        // vérifiait que la table et le code disaient la même chose. Elle est
        // branchée ici, et la table est mise à jour avec elle.
        //
        // CE QUE ÇA RÉPARE. La pesée se trompe parfois vers le bas — c'est
        // voulu, « en cas de doute on descend ». Sans escalade, cette erreur
        // était définitive : SAMII répondait « il me faudrait accès à… » et le
        // tour s'arrêtait là, facturé, sans réponse utile.
        //
        // LES QUATRE VERROUS, tous dans `doitMonter` et aucun ici :
        //   • une seule fois — une escalade qui se répète est une facture qui
        //     s'emballe, et c'est le pire mode de panne d'un agent ;
        //   • seulement depuis un choix AUTOMATIQUE — qui a demandé « Rapide »
        //     veut du rapide, pas qu'on décide à sa place de dépenser plus ;
        //   • jamais quand le plafond a déjà mordu — il n'y a rien au-dessus
        //     à quoi ce compte ait droit ;
        //   • seulement sur un AVEU du modèle (« je n'ai pas accès à… »), pas
        //     sur une réponse courte : une réponse brève peut être la bonne.
        //
        // ── LE TOUR RATÉ N'EST PAS FACTURÉ, ET C'EST STRUCTUREL ───────────
        //
        // Le débit est plus bas, une seule fois, sur `result`. En remplaçant
        // `result` par celui du second essai, le premier ne traverse jamais la
        // facturation — ni le message, ni ses actes. On ne fait pas payer une
        // réponse qu'on a nous-mêmes jugée insuffisante. Aucune ligne de
        // facturation n'est ajoutée : c'est le même `debiterTour` qu'avant.
        //
        // ── ET L'ÉCRAN NE GARDE PAS LA PREMIÈRE PHRASE ────────────────────
        //
        // En flux, l'aveu a déjà été écrit à l'écran. `onReprise()` est le
        // mécanisme qui existe déjà pour ça (le préambule effacé quand un
        // outil arrive) : la page vide la bulle, et la vraie réponse s'écrit
        // par-dessus. Sans cet appel, le marchand lirait « je n'ai pas accès »
        // suivi de la bonne réponse, et croirait SAMII en train de se
        // contredire.
        let escalade = null;
        // `!panne` : monter d'un cran relance un appel vers la MÊME chaîne de
        // secours, celle qui vient de ne rien rendre. On paierait un second
        // échec pour arriver à la même phrase.
        if (!panne && niveauAuto.doitMonter({ choix: choixNiveau, reponse: result?.reply, palier })) {
            const monte = NIVEAUX.monter(choixNiveau.niveau, palier);
            escalade = { de: choixNiveau.niveau, vers: monte.id };
            console.log(`⬆️  Escalade ${escalade.de} → ${escalade.vers} (aveu d'insuffisance)`);
            context.niveau = monte.id;
            choixNiveau.niveau = monte.id;
            if (typeof onReprise === "function") onReprise();
            result = await conduire();
        }

        let messageId = null;
        // `!panne` : la phrase d'attente ne doit pas entrer dans la
        // conversation comme étant la réponse de SAMII. Elle y resterait, et
        // `memoireUtilisateur` en tirerait des « faits » sur le marchand à
        // partir d'un tour où personne n'a parlé. La QUESTION du marchand
        // n'est pas perdue pour autant : il la voit à l'écran, et il la
        // reposera — ce que la phrase l'invite justement à faire.
        if (userId && !panne) {
            messageId = await samiiMemoire.enregistrerTour(userId, pieceLabel + goal, result.reply, "web", projetId, tourId);
            if (projetId) await projetsService.toucher(projetId);
            // Fire-and-forget : n'attend jamais la réponse, ne casse jamais
            // le chat si ça échoue (voir memoireUtilisateur.js).
            memoireUtilisateur.extraireEtMemoriser(userId, goal, result.reply);
        }

        // ── LE DÉBIT, APRÈS LA RÉPONSE ──────────────────────────────────
        //
        // On ne facture QUE si SAMII a réellement répondu. Un message sans
        // réponse ne se paie pas : facturer une panne qui est chez nous est
        // le plus court chemin pour qu'une personne ne recharge jamais plus.
        //
        // `messageId` sert de référence : le même message rejoué — navigateur
        // qui réessaie, double clic — ne sera pas débité deux fois.
        //
        // ── ET ON FACTURE CE QUE SAMII A FAIT, PAS SEULEMENT CE QU'IL A DIT ─
        //
        // `result.actes` dit si SAMII a enregistré une commande, posé un
        // rendez-vous, envoyé une facture. Sans ça, une commande coûtait
        // exactement le prix d'un « bonjour » — alors que c'est précisément
        // ce pour quoi un marchand recharge. Seuls les actes RÉUSSIS sont
        // comptés, et ce qui ne fait que LIRE ses propres données reste
        // compris dans le message (voir config/credits.js).
        let credits = null;
        // `!panne` est ce qui rend tenable la promesse écrite juste au-dessus.
        // `result.reply` seul ne pouvait pas : la phrase d'attente d'une panne
        // totale EST un `reply`.
        if (surCredits && result.reply && !panne) {
            const debit = await creditsSamii.debiterTour(userId, {
                actes: result.actes || [],
                ref: messageId ? `msg:${messageId}` : null,
                motif: "SAMII (quota gratuit épuisé)",
            });
            // `solde` est ce que le registre rend APRÈS le débit. Il était
            // calculé puis jeté ici : la page savait combien ce tour avait
            // coûté, jamais combien il restait. Une dépense sans solde, c'est
            // un ticket de caisse sans total.
            if (debit.ok) {
                credits = { messages: debit.messages, montant: debit.montant, lignes: debit.lignes };
                if (typeof debit.solde === "number") credits.solde = debit.solde;
            }
        }

        // ── LES CARTES ──────────────────────────────────────────────────
        //
        // Ce qu'un outil a produit, en objet affichable. Construites ICI,
        // après le débit, parce qu'une carte porte le prix du geste et le
        // solde qui reste — deux choses qui n'existent qu'une fois le débit
        // passé.
        //
        // ⚠️ `result.actes` porte la structure brute de l'outil. Elle NE PART
        // PAS : `resultats.depuisLesActes` en tire des champs choisis, et c'est
        // ce résultat-là qui rejoint la charge. La charge ci-dessous fait
        // `...result` — donc `actes` en ferait partie. On le remplace par sa
        // version sans données (voir plus bas), sinon tout ce qu'un outil lit
        // partirait au navigateur sans que personne l'ait décidé.
        const resultatsDuTour = resultats.depuisLesActes(result.actes, {
            audience: "souverain",
            niveau: choixNiveau.niveau,
            credits,
        });

        // Le niveau part avec la réponse. Sans ça, impossible d'afficher
        // « SAMII réfléchit plus profondément… », impossible de vérifier un
        // choix qui paraît absurde, et impossible de proposer l'abonnement au
        // bon moment — `borne` dit précisément quand le plafond a mordu.
        return { charge: {
            ...result, messageId, surCredits, credits,
            // ── LE MOTIF DE LA PANNE NE PART PAS ────────────────────────
            //
            // `...result` ci-dessus emporte tout le bilan du planner, et
            // `motifPanne` peut contenir le message d'une exception — un nom
            // de table, une URL interne, le texte d'un fournisseur. Même
            // raison que pour `actes` juste en dessous : un champ qu'on
            // n'envoie pas est un champ qu'on n'aura pas à retirer en
            // urgence. `degrade`, lui, part : c'est un booléen, et la page
            // en a besoin pour cesser d'afficher une panne comme une
            // réponse. Le motif, il est au journal.
            motifPanne: undefined,
            resultats: resultatsDuTour,
            // ── `actes` REPART SANS SES DONNÉES ─────────────────────────
            //
            // `...result` ci-dessus emporte `actes`, et depuis ce chantier
            // chaque acte porte ce que l'outil a lu — des aperçus de boîte
            // mail, des prospects entiers. La page n'a besoin que du nom et
            // de l'issue ; la carte, elle, porte déjà ce qui doit s'afficher.
            //
            // On recompose donc la liste au lieu de la laisser passer. Un
            // champ qu'on n'envoie pas est un champ qu'on n'aura pas à
            // retirer en urgence le jour où il contiendra autre chose.
            actes: Array.isArray(result.actes)
                ? result.actes.map((a) => (a && typeof a === "object"
                    ? { nom: a.nom, reussi: a.reussi }
                    : a))
                : result.actes,
            niveau: {
                id: choixNiveau.niveau,
                auto: choixNiveau.auto,
                borne: choixNiveau.borne,
                raisons: choixNiveau.raisons,
                // Le cran que la demande EXIGEAIT, avant le plafond du palier.
                // Quand `borne` est vrai, c'est lui qui manquait : le dire
                // vaut mieux qu'un « passe à un abonnement » sans motif.
                exige: choixNiveau.exige || choixNiveau.niveau,
                // Renseigné seulement quand SAMII a monté d'un cran en cours
                // de tour. La page l'affiche ; sans ça, une montée serait
                // invisible et le niveau annoncé au départ deviendrait faux.
                escalade,
            },
        } };
    } catch (err) {
        // ── NE PAS NOMMER UNE CAUSE QU'ON NE CONNAÎT PAS ────────────────
        //
        // Ce message disait « SAMII démarre. Réessaie dans quelques
        // instants. » quoi qu'il arrive. Or ce `catch` attrape TOUT : une
        // table absente, une requête refusée, un moteur sans clé. Pendant
        // la vérification, la vraie cause était
        // `relation "samii_connaissances" does not exist` — une panne
        // permanente. On invitait donc à réessayer une chose qui ne
        // marcherait jamais, et personne ne pouvait le savoir depuis
        // l'écran.
        //
        // On dit maintenant ce qu'on sait (SAMII n'a pas pu répondre), on
        // ne dit pas ce qu'on ignore (pourquoi), et on écrit la vraie
        // raison au journal — c'est là que SAMII va la lire quand on lui
        // demande ce qui s'est passé.
        console.error("❌ API chat :", err.message);
        try {
            require("../services/journalService").log({
                action: "erreur.chat",
                details: err.message,
                workspaceId: req.session?.workspaceId || null,
                userId: req.session?.userId || null,
            });
        } catch { /* le journal ne doit jamais aggraver une erreur */ }
        return { charge: {
            success: false,
            reply: "Je n'ai pas pu répondre à ce message. Réessaie ; si ça se répète, "
                 + "c'est de mon côté et c'est écrit dans le journal.",
        } };
    }
}

// ── LA RÉPONSE D'UN BLOC ─────────────────────────────────────────────────
router.post("/chat", requireAuth, async (req, res) => {
    const { charge } = await conduireLeTour(req, res);
    res.json(charge);
});

// ── LA RÉPONSE AU FIL ────────────────────────────────────────────────────
//
// Exactement la même conduite, transportée en SSE. Le chat public l'avait
// déjà (routes/vitrine.js) ; le QG attendait la réponse entière en silence,
// alors que le code pour l'afficher au fil existait depuis des semaines.
//
// LE COÛT NE CHANGE PAS. Sans outil : un appel d'IA, comme avant. Avec
// outil : deux — décider, puis formuler — exactement comme le chemin d'un
// bloc le fait déjà. On ne paie rien de plus pour voir la réponse s'écrire.
router.post("/chat/flux", requireAuth, async (req, res) => {
    // Content-Type SSE + désactivation explicite de la mise en tampon. Sans
    // X-Accel-Buffering, un proxy garde la réponse jusqu'à la fin et la
    // renvoie d'un coup : on aurait fait tout ce travail pour rien, et en
    // production seulement, là où le proxy existe.
    res.set({
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        "Connection": "keep-alive",
        "X-Accel-Buffering": "no",
    });
    res.flushHeaders?.();

    const envoyer = (evenement, donnees) => {
        res.write(`event: ${evenement}\ndata: ${JSON.stringify(donnees)}\n\n`);
    };

    // La personne peut fermer l'onglet en plein milieu. On arrête alors
    // d'écrire — sinon Node accumule des écritures sur une socket morte.
    // Mais on NE COUPE PAS le tour : la mémoire et la facturation doivent
    // aller au bout, sans quoi un message payé disparaîtrait sans trace.
    let vivant = true;
    req.on("close", () => { vivant = false; });

    try {
        const { charge } = await conduireLeTour(
            req, res,
            (morceau) => { if (vivant) envoyer("morceau", { t: morceau }); },
            // SAMII a commencé une phrase puis a décidé d'appeler un outil :
            // ce début n'était pas la réponse. On demande à la page de
            // l'effacer tout de suite, plutôt que de la laisser à l'écran
            // pendant tout le temps de l'outil.
            () => { if (vivant) envoyer("reprise", {}); },
        );

        if (!vivant) return res.end();

        // La charge complète part en dernier : elle porte le niveau retenu,
        // l'état des crédits et l'identifiant du message. La page l'utilise
        // pour remplacer proprement ce qu'elle a affiché au fil.
        envoyer("fin", charge);
        res.end();
    } catch (err) {
        console.error("❌ API chat/flux :", err.message);
        if (vivant) {
            envoyer("fin", {
                success: false,
                reply: "Je n'ai pas pu répondre à ce message. Réessaie ; si ça se répète, "
                     + "c'est de mon côté et c'est écrit dans le journal.",
            });
        }
        res.end();
    }
});

// Directives permanentes : réglage fiable (pas une supposition de l'IA),
// appliqué à CHAQUE conversation avec SAMII (voir brain/prompts/index.js).
router.get("/directives", requireAuth, async (req, res) => {
    try {
        const rows = await db.query(`SELECT directives_permanentes FROM utilisateurs WHERE id = $1`, [req.session.userId]);
        res.json({ success: true, directives: rows[0]?.directives_permanentes || "" });
    } catch (err) {
        console.error("❌ GET /api/directives :", err.message);
        res.json({ success: false, directives: "" });
    }
});

router.post("/directives", requireAuth, async (req, res) => {
    const ok = await memoireUtilisateur.setDirectives(req.session.userId, req.body.directives || "");
    res.json({ success: ok });
});

// Base de connaissances permanente : le fichier (PDF/image) part sur
// Cloudinary côté client (même flux que les pièces jointes du chat), on ne
// reçoit ici que l'URL — SAMII (multimodal) lit le fichier une seule fois
// pour en extraire un résumé, qui seul sera relu à chaque conversation
// future (voir brain/prompts/index.js).
router.get("/connaissances", requireAuth, async (req, res) => {
    try {
        const rows = await connaissances.lister(req.session.userId);
        res.json({ success: true, connaissances: rows });
    } catch (err) {
        console.error("❌ GET /api/connaissances :", err.message);
        res.json({ success: false, connaissances: [] });
    }
});

router.post("/connaissances", requireAuth, async (req, res) => {
    try {
        const { titre, fichierUrl, fichierNom, texte } = req.body;
        if (!fichierUrl && !texte) {
            return res.json({ success: false, error: "Fournis un fichier ou du texte." });
        }

        let contenuResume;
        if (texte) {
            contenuResume = texte.trim();
        } else {
            const piece = await chargerPieceJointe(fichierUrl);
            if (!piece) return res.json({ success: false, error: "Impossible de lire ce fichier." });
            const result = await geminiService.chat({
                message: "Résume le contenu utile de ce document pour qu'une IA (SAMII) puisse s'en souvenir durablement et le réutiliser dans de futures conversations avec son auteur. Garde tous les faits, chiffres et décisions concrets, retire le superflu. Réponds uniquement avec le résumé, sans préambule.",
                context: { source: "connaissances", audience: "souverain", piece },
                useTools: false,
            });
            if (result.type !== "text" || !result.text) {
                return res.json({ success: false, error: "SAMII n'a pas réussi à lire ce document." });
            }
            contenuResume = result.text.trim();
        }

        const ligne = await connaissances.ajouter(req.session.userId, {
            titre: titre || fichierNom || "Sans titre",
            contenu_resume: contenuResume,
            fichier_url: fichierUrl || null,
            fichier_nom: fichierNom || null,
        });
        res.json({ success: true, connaissance: ligne });
    } catch (err) {
        console.error("❌ POST /api/connaissances :", err.message);
        res.json({ success: false, error: "Erreur serveur." });
    }
});

router.delete("/connaissances/:id", requireAuth, async (req, res) => {
    const ok = await connaissances.retirer(req.session.userId, parseInt(req.params.id, 10));
    res.json({ success: ok });
});

// 👍/👎 sur une réponse de SAMII — construit un historique de ce qui
// marche/marche pas pendant qu'on entraîne SAMII, sans attendre le vrai
// volume de clients.
// ══════════════════════════════════════════════════════════════════════
// LES MISSIONS LONGUES — les suivre, et pouvoir les arrêter
// ══════════════════════════════════════════════════════════════════════
//
// Une mission qui dure n'a d'intérêt que si on peut savoir OÙ elle en est et
// l'ARRÊTER. Sans ces deux routes, SAMII dirait « je m'y mets » et la
// personne n'aurait plus jamais de nouvelles — c'est pire que de ne rien
// lancer du tout.
//
// ── LE PROPRIÉTAIRE EST LU DANS LA SESSION, JAMAIS DANS LE CORPS ──────
//
// Même règle que `resume_journee` : un identifiant accepté depuis la page,
// et n'importe qui lit — ou annule — les missions de n'importe qui.
router.get("/missions", requireAuth, async (req, res) => {
    try {
        const longues = require("../services/missionsLongues");
        const lignes = await longues.lister({
            userId: req.session.userId,
            workspaceId: req.session.workspaceId || null,
        });
        res.json({ success: true, missions: lignes });
    } catch (err) {
        console.error("❌ GET /api/missions :", err.message);
        res.status(500).json({ success: false, error: "Impossible de lire tes missions." });
    }
});

router.get("/missions/:id", requireAuth, async (req, res) => {
    try {
        const longues = require("../services/missionsLongues");
        const ligne = await longues.lire(req.params.id);
        // ── ON RÉPOND 404, PAS 403 ───────────────────────────────────────
        //
        // Pour quelqu'un qui n'en est pas propriétaire, cette mission
        // n'existe pas. Un « accès refusé » confirmerait qu'elle existe, et
        // suffirait à savoir combien de missions tourne le voisin.
        if (!ligne || String(ligne.user_id || "") !== String(req.session.userId)) {
            return res.status(404).json({ success: false, error: "Mission introuvable." });
        }
        res.json({
            success: true,
            mission: {
                id: ligne.id, nom: ligne.mission, etat: ligne.etat,
                etape: ligne.etape, etapes: ligne.etapes_total,
                essais: ligne.essais, erreur: ligne.erreur,
                // Le résultat n'est rendu QUE si la mission est terminée. Un
                // résultat partiel ressemble à un résultat, et quelqu'un
                // agirait dessus.
                resultat: ligne.etat === "terminee" ? ligne.resultat : null,
                creeLe: ligne.created_at, finLe: ligne.fin_le,
            },
        });
    } catch (err) {
        console.error("❌ GET /api/missions/:id :", err.message);
        res.status(500).json({ success: false, error: "Impossible de lire cette mission." });
    }
});

router.post("/missions/:id/annuler", requireAuth, async (req, res) => {
    try {
        const longues = require("../services/missionsLongues");
        // Le propriétaire est passé au SQL, pas comparé après coup : la
        // condition est dans le WHERE, donc un appelant qui oublierait la
        // vérification ne peut pas annuler la mission d'un autre.
        const arretee = await longues.annuler(req.params.id, { userId: req.session.userId });
        if (!arretee) {
            return res.status(404).json({
                success: false,
                error: "Mission introuvable, ou déjà terminée — une mission faite ne s'annule pas.",
            });
        }
        res.json({ success: true, mission: { id: arretee.id, etat: arretee.etat } });
    } catch (err) {
        console.error("❌ POST /api/missions/:id/annuler :", err.message);
        res.status(500).json({ success: false, error: "Impossible d'arrêter cette mission." });
    }
});

router.post("/chat/feedback", requireAuth, async (req, res) => {
    try {
        const { messageId, feedback } = req.body;
        if (!messageId || !["up", "down"].includes(feedback)) {
            return res.json({ success: false, error: "Paramètres invalides." });
        }
        const ok = await samiiMemoire.setFeedback(messageId, req.session.userId, feedback);
        res.json({ success: ok });
    } catch (err) {
        console.error("❌ POST /api/chat/feedback :", err.message);
        res.json({ success: false, error: "Erreur serveur." });
    }
});

// Transcrit une note vocale enregistrée dans le navigateur (chat QG) — même
// moteur (Groq Whisper, gratuit) que pour WhatsApp/Telegram, plutôt que la
// reconnaissance vocale native du navigateur (absente sur Firefox, qualité
// très inégale en darija).
router.post("/chat/transcribe", requireAuth, uploadAudio.single("audio"), async (req, res) => {
    try {
        if (!req.file) return res.json({ success: false, error: "Aucun audio reçu." });
        const text = await transcription.transcribeBuffer(req.file.buffer, req.file.originalname || "audio.webm");
        if (!text) return res.json({ success: false, error: "Transcription impossible, réessaie." });
        res.json({ success: true, text });
    } catch (err) {
        console.error("❌ POST /api/chat/transcribe :", err.message);
        res.json({ success: false, error: "Erreur serveur." });
    }
});

// Historique affichable (contrairement à samiiMemoire.getHistorique, pensé
// pour Gemini) — sert à réafficher le fil au chargement de la page ou après
// un changement de projet, pour que ce qu'on VOIT corresponde à ce que
// SAMII SAIT.
router.get("/chat/historique", requireAuth, async (req, res) => {
    try {
        const projetId = req.query.projetId ? parseInt(req.query.projetId, 10) : null;
        if (projetId && !(await projetsService.appartientA(req.session.userId, projetId))) {
            return res.json({ success: false, historique: [] });
        }
        const historique = await samiiMemoire.getHistorique(req.session.userId, projetId);
        res.json({ success: true, historique });
    } catch (err) {
        console.error("❌ GET /api/chat/historique :", err.message);
        res.json({ success: false, historique: [] });
    }
});

// ── PROJETS SAMII (fils de conversation séparés, à la Claude Projects) ──
router.get("/projets", requireAuth, async (req, res) => {
    try {
        const projets = await projetsService.lister(req.session.userId);
        res.json({ success: true, projets });
    } catch (err) {
        console.error("❌ GET /api/projets :", err.message);
        res.json({ success: false, projets: [] });
    }
});

router.post("/projets", requireAuth, async (req, res) => {
    try {
        const nom = (req.body.nom || "").trim();
        if (!nom) return res.json({ success: false, error: "Nom du projet manquant." });
        const projet = await projetsService.creer(req.session.userId, nom);
        res.json({ success: true, projet });
    } catch (err) {
        console.error("❌ POST /api/projets :", err.message);
        res.json({ success: false, error: "Erreur serveur." });
    }
});

router.post("/projets/:id/archiver", requireAuth, async (req, res) => {
    try {
        const ok = await projetsService.archiver(req.session.userId, req.params.id);
        res.json({ success: ok });
    } catch (err) {
        console.error("❌ POST /api/projets/:id/archiver :", err.message);
        res.json({ success: false });
    }
});

// ── Résumé de la semaine — un condensé que l'utilisateur peut coller en
// tête d'une nouvelle conversation pour donner du contexte supplémentaire
// à SAMII (la mémoire elle-même est déjà complète, voir samiiMemoire) ──
router.post("/samii-resume", requireAuth, async (req, res) => {
    try {
        const userId = req.session.userId;
        const rows = await db.query(
            `SELECT role, contenu AS message FROM samii_conversations
             WHERE user_id = $1 AND created_at > now() - interval '7 days'
             ORDER BY created_at ASC`,
            [userId]
        );
        if (!rows.length) {
            return res.json({ success: false, resume: "", message: "Pas encore d'historique cette semaine." });
        }
        const transcript = rows.map(r => `${r.role === "user" ? "Toi" : "SAMII"} : ${r.message}`).join("\n");
        const gemini = require("../services/geminiService");
        const resume = await gemini.summarize(transcript);
        res.json({ success: !!resume, resume });
    } catch (err) {
        console.error("❌ API samii-resume :", err.message);
        res.status(500).json({ success: false, resume: "" });
    }
});

// `requireAuth` : cette route était ouverte à tout Internet, seule de son
// espèce parmi les routes de chat. Sans clé ElevenLabs c'était inoffensif —
// elle répondait `fallback: true` à tout le monde. Le jour où une clé est
// posée, c'est une facture à l'air libre : n'importe qui peut envoyer du
// texte en boucle et le faire lire à nos frais.
//
// Une porte qu'on n'a jamais fermée parce qu'il n'y avait rien derrière est
// une porte qu'on oublie le jour où on range quelque chose dans la pièce.
router.post("/speak", requireAuth, async (req, res) => {
    try {
        const elevenlabs = require("../services/elevenlabs");
        const texte = String(req.body?.text || "");
        // Une réponse de SAMII fait quelques centaines de caractères. Sans
        // borne, un seul appel peut demander la lecture d'un livre.
        if (texte.length > 5000) {
            return res.json({ success: false, error: "Texte trop long." });
        }
        if (!elevenlabs.isEnabled()) return res.json({ success: false, fallback: true });
        const result = await elevenlabs.textToSpeech(texte);
        res.json(result);
    } catch (err) {
        console.error("❌ POST /api/speak :", err.message);
        res.json({ success: false, error: "Erreur serveur." });
    }
});

// ── PIPER : LA VOIX D'HOMME QUAND LE TÉLÉPHONE N'EN A PAS ────────────────
//
// Sur Android, aucune voix d'homme française n'existe — mesuré dans un vrai
// navigateur. `voix-sortie.js` descendait alors la hauteur de la voix
// disponible à 0,72 : plus grave, mais pas un homme. Cette route synthétise
// la phrase sur le serveur, avec un vrai modèle masculin, et renvoie un
// fichier audio que n'importe quel téléphone sait jouer.
//
// `requireAuth`, pour la même raison que /api/speak juste au-dessus : une
// route de synthèse ouverte à Internet, c'est notre processeur offert à
// qui veut. Ici il n'y a pas de facture à la clé — le coût est en temps de
// calcul, ce qui sur Render revient au même.
router.post("/voix/piper", requireAuth, async (req, res) => {
    const piper = require("../services/piper");
    // Le texte arrive sous `text` : même nom que /api/speak, pour que le
    // navigateur n'ait pas deux conventions à retenir.
    const texte = String(req.body?.text || "");
    if (texte.length > piper.MAX_CARACTERES) {
        return res.json({ success: false, error: "Texte trop long." });
    }
    const audio = await piper.synthetiser(texte);
    // `fallback: true` est le mot que `voix-sortie.js` comprend déjà pour
    // « ce fournisseur ne peut pas, passe au suivant » — même convention
    // qu'ElevenLabs, pas une deuxième à apprendre.
    if (!audio) return res.json({ success: false, fallback: true });
    res.set("Content-Type", "audio/wav");
    // Deux fois la même phrase (« Je t'écoute. ») revient souvent : autant
    // que le téléphone la garde une minute plutôt que de refaire calculer
    // le serveur. `private` : ce n'est pas une réponse à mettre en cache
    // partagé, elle contient ce que SAMII a dit à cette personne-là.
    res.set("Cache-Control", "private, max-age=60");
    res.send(audio);
});

// L'état, pour le fondateur seulement : dit précisément POURQUOI Piper est
// éteint. « PIPER_MODELE n'est pas posée » et « le fichier pointé n'existe
// pas » se réparent différemment, et depuis Render on ne voit ni l'un ni
// l'autre sans cette route.
router.get("/voix/piper/etat", (req, res) => {
    if (req.session?.isAdmin !== true) return res.status(404).send("Not found");
    res.json(require("../services/piper").etat());
});

// ── CONNECTEURS (PostgreSQL) ─────────────────────────────
router.get("/connecteurs", requireAuth, async (req, res) => {
    const workspaceId = req.session.workspaceId;
    if (!workspaceId) return res.status(403).json({ error: "Workspace introuvable." });
    try {
        const rows = await db.query(
            `SELECT * FROM connecteurs WHERE workspace_id = $1 ORDER BY created_at DESC`,
            [workspaceId]
        );

        const connecteurs = {};
        rows.forEach(r => {
            const type = (r.type || "").toLowerCase();
            const actif = r.actif === true;
            if (connecteurs[type] && connecteurs[type].actif && !actif) return;

            let config = {};
            try { config = r.config ? JSON.parse(r.config) : {}; } catch { config = {}; }

            connecteurs[type] = { actif, identifiant: config.chatId || "", ...config };
        });

        res.json({ success: true, connecteurs });
    } catch (err) {
        console.error("❌ API connecteurs :", err.message);
        res.status(500).json({ error: "Erreur chargement connecteurs." });
    }
});

// ── QG DATA — universel (produit ou rendez-vous selon métier) ──
router.get("/qg-data", requireAuth, async (req, res) => {
    const workspaceId = req.session.workspaceId;
    if (!workspaceId) return res.status(403).json({ error: "Workspace introuvable." });

    try {
        const wsRows = await db.query(`SELECT * FROM workspaces WHERE id = $1`, [workspaceId]);
        const workspace = wsRows[0];
        if (!workspace) return res.status(404).json({ error: "Workspace introuvable." });

        // Tâche de fond, non-bloquante : prévient le marchand quand son
        // dépannage WhatsApp approche de la fin ou vient d'expirer — pas de
        // cron dans cette appli, le QG est visité assez souvent pour un
        // délai de 3 jours (voir services/whatsapp.js).
        require("../services/whatsapp").verifierEtNotifierDepannage(workspaceId).catch(() => {});

        const parcours = typeParcours(workspace.metier);

        if (parcours === "rdv") {
            return await buildRdvResponse(res, workspace, workspaceId, req.session.userId);
        }
        return await buildProduitResponse(res, workspace, workspaceId, req.session.userId);
    } catch (err) {
        console.error("❌ API qg-data :", err.message);
        res.status(500).json({ error: "Erreur chargement données." });
    }
});

// ── Grade réel du compte (utilisateurs.grade_actuel/score_grade) — le QG
// affichait avant un grade recalculé localement à partir du nombre de
// commandes de la boutique, déconnecté du vrai grade (Arsenal, thèmes...).
async function getGrade(userId) {
    if (!userId) return { actuel: "Soldat", score: 0, prenom: "" };
    try {
        const rows = await db.query(`SELECT grade_actuel, score_grade, prenom FROM utilisateurs WHERE id = $1`, [userId]);
        return { actuel: rows[0]?.grade_actuel || "Soldat", score: rows[0]?.score_grade || 0, prenom: rows[0]?.prenom || "" };
    } catch (err) {
        console.error("❌ getGrade :", err.message);
        return { actuel: "Soldat", score: 0, prenom: "" };
    }
}

// ── Derniers emails Gmail — le bouton "Gmail" du QG ne filtrait jusqu'ici
// que les commandes par source (toujours vide, une commande n'arrive
// jamais par email) : aucune vraie boîte de réception n'était affichée,
// malgré la connexion Google active. Vérifie d'abord que Google est bien
// connecté pour ce workspace avant de faire un vrai appel Gmail (évite un
// aller-retour API inutile à chaque chargement du QG pour un marchand qui
// n'a pas connecté Google).
async function getEmails(workspaceId) {
    try {
        const connecteur = await connectorService.getOne(workspaceId, "google");
        if (!connecteur?.actif) return [];
        const result = await google.listRecentEmails(workspaceId, 8);
        return result.emails || [];
    } catch (err) {
        console.error("❌ getEmails :", err.message);
        return [];
    }
}

// ── YouTube (stats chaîne, dernières vidéos, derniers commentaires) ──
// Même principe que getEmails : ne fait un vrai appel Google que si le
// marchand a réellement connecté Google pour ce workspace.
async function getYoutube(workspaceId) {
    try {
        const connecteur = await connectorService.getOne(workspaceId, "google");
        if (!connecteur?.actif) return { stats: null, videos: [], comments: [] };

        // Les autorisations YouTube ont été retirées de la demande OAuth en
        // attendant la vérification Google. Sans elles, chaque chargement du
        // QG lançait trois appels YouTube qui échouaient en 403 : inutile et
        // bruyant dans les journaux. On s'appuie sur les autorisations
        // réellement accordées, telles que Google les a renvoyées à la
        // connexion — ainsi, le jour où elles reviennent, le bloc se
        // réactive tout seul, sans toucher au code.
        const accordees = String(connecteur.config?.scope || "");
        if (!accordees.includes("youtube")) return { stats: null, videos: [], comments: [] };

        const [statsRes, videosRes, commentsRes] = await Promise.all([
            google.getYoutubeStats(workspaceId),
            google.listMyVideos(workspaceId, 6),
            google.listRecentComments(workspaceId, 6),
        ]);
        return {
            stats: statsRes.stats || null,
            videos: videosRes.videos || [],
            comments: commentsRes.comments || [],
        };
    } catch (err) {
        console.error("❌ getYoutube :", err.message);
        return { stats: null, videos: [], comments: [] };
    }
}

// ── Activité récente (journal) — alimente le panneau temps réel du QG ──
async function getJournal(workspaceId) {
    try {
        const rows = await db.query(
            `SELECT action, details, created_at FROM journal WHERE workspace_id = $1 ORDER BY created_at DESC LIMIT 15`,
            [workspaceId]
        );
        return rows;
    } catch (err) {
        console.error("❌ getJournal :", err.message);
        return [];
    }
}

// ── Réponse QG — métiers produit (e-commerce, restaurant...) ──
async function buildProduitResponse(res, workspace, workspaceId, userId) {
    const commandesRows = await db.query(
        `SELECT * FROM commandes WHERE workspace_id = $1 ORDER BY date_commande DESC LIMIT 100`,
        [workspaceId]
    );
    const commandes = commandesRows.map(c => ({
        "ID Commande": c.id,
        "Nom Client": c.nom_client,
        "Téléphone": c.telephone,
        "Produit": c.produit,
        "montant": c.montant,
        "Devise": c.devise || "DZD",
        "Statut": c.statut,
        "Source": c.source,
        "Date Commande": c.date_commande,
        airtableId: c.id,
    }));

    const clientsRows = await db.query(
        `SELECT * FROM clients WHERE workspace_id = $1 ORDER BY total_depense DESC LIMIT 50`,
        [workspaceId]
    );
    const clients = clientsRows.map(c => ({
        "Nom": c.nom,
        "Téléphone": c.telephone,
        "Total Dépensé": c.total_depense,
        "VIP": c.statut === "vip",
        "Blacklist": c.statut === "blacklist",
    }));

    const total_commandes = commandes.length;
    const total_revenus = commandes.reduce((s, c) => s + getMontant(c), 0);
    const en_attente = commandes.filter(c => c.Statut === "en attente").length;
    const confirmees = commandes.filter(c => c.Statut === "confirmée").length;
    const annulees = commandes.filter(c => c.Statut === "annulée").length;
    const vip = clients.filter(c => c.VIP === true).length;
    const blacklist = clients.filter(c => c.Blacklist === true).length;

    const livrees = commandes.filter(c => c.Statut === "livrée").length;
    const en_cours = commandes.filter(c => c.Statut === "en cours").length;
    const echecs = commandes.filter(c => c.Statut === "échoué").length;

    const aujourd = new Date().toISOString().split("T")[0];
    const cmd_aujourd = commandes.filter(c => {
        const d = c["Date Commande"] ? new Date(c["Date Commande"]).toISOString().slice(0, 10) : "";
        return d === aujourd;
    });
    const rev_aujourd = cmd_aujourd.reduce((s, c) => s + getMontant(c), 0);

    const moisActuel = aujourd.slice(0, 7);
    const moisPrec = new Date(new Date().setMonth(new Date().getMonth() - 1)).toISOString().slice(0, 7);
    const cmd_mois = commandes.filter(c => {
        const d = c["Date Commande"] ? new Date(c["Date Commande"]).toISOString().slice(0, 7) : "";
        return d === moisActuel;
    });
    const cmd_moisP = commandes.filter(c => {
        const d = c["Date Commande"] ? new Date(c["Date Commande"]).toISOString().slice(0, 7) : "";
        return d === moisPrec;
    });
    const rev_mois = cmd_mois.reduce((s, c) => s + getMontant(c), 0);
    const rev_moisP = cmd_moisP.reduce((s, c) => s + getMontant(c), 0);
    const evolution = rev_moisP > 0 ? (((rev_mois - rev_moisP) / rev_moisP) * 100).toFixed(1) + "%" : "—";
    const journal = await getJournal(workspaceId);
    const grade = await getGrade(userId);
    const emails = await getEmails(workspaceId);
    const youtube = await getYoutube(workspaceId);

    // Un métier "produit" (e-commerce...) peut quand même recevoir des
    // rendez-vous (consultation, retrait en boutique...) via le chat SAMII —
    // on ne les cache pas juste parce que le workspace n'est pas classé
    // "métier RDV" (dentiste, avocat...). Le calendrier ne s'affiche côté
    // frontend que s'il y a au moins un rendez-vous.
    const rdvRows = await db.query(
        `SELECT * FROM rendez_vous WHERE workspace_id = $1 ORDER BY created_at DESC LIMIT 100`,
        [workspaceId]
    );
    const rendezVous = rdvRows.map(r => ({
        "ID Commande": r.id,
        "Nom Client": r.client_nom,
        "Téléphone": r.client_telephone,
        "Produit": r.motif,
        "DateRdv": r.date_rdv,
        "Statut": r.statut,
        "Source": r.source,
        "Date Commande": r.created_at,
        airtableId: r.id,
    }));

    res.json({
        success: true,
        parcours: "produit",
        workspace: { nom: workspace.nom || "", metier: workspace.metier || "" },
        stats: { total_commandes, total_revenus: total_revenus.toFixed(2), en_attente, confirmees, annulees, vip, blacklist },
        livraison: { livrees, en_cours, echecs },
        mission: { date: aujourd, commandes: cmd_aujourd.length, revenus: rev_aujourd.toFixed(2) },
        performance: { revenus_mois: rev_mois.toFixed(2), commandes_mois: cmd_mois.length, evolution },
        commandes,
        clients,
        journal,
        grade,
        rendezVous,
        emails,
        youtube,
    });
}

// ── Réponse QG — métiers rendez-vous (dentiste, avocat...) ──
async function buildRdvResponse(res, workspace, workspaceId, userId) {
    const rdvRows = await db.query(
        `SELECT * FROM rendez_vous WHERE workspace_id = $1 ORDER BY created_at DESC LIMIT 100`,
        [workspaceId]
    );

    const commandes = rdvRows.map(r => ({
        "ID Commande": r.id,
        "Nom Client": r.client_nom,
        "Téléphone": r.client_telephone,
        "Produit": r.motif,
        "DateRdv": r.date_rdv,
        "montant": 0,
        "Devise": workspace.devise || "DZD",
        "Statut": r.statut,
        "Source": r.source,
        "Date Commande": r.created_at,
        airtableId: r.id,
    }));

    const total_rdv = commandes.length;
    const en_attente = commandes.filter(c => c.Statut === "en_attente").length;
    const confirmees = commandes.filter(c => c.Statut === "confirmé").length;
    const annulees = commandes.filter(c => c.Statut === "annulé").length;

    const aujourd = new Date().toISOString().split("T")[0];
    const rdv_aujourd = commandes.filter(c => {
        const d = c["Date Commande"] ? new Date(c["Date Commande"]).toISOString().slice(0, 10) : "";
        return d === aujourd;
    });

    const moisActuel = aujourd.slice(0, 7);
    const moisPrec = new Date(new Date().setMonth(new Date().getMonth() - 1)).toISOString().slice(0, 7);
    const rdv_mois = commandes.filter(c => {
        const d = c["Date Commande"] ? new Date(c["Date Commande"]).toISOString().slice(0, 7) : "";
        return d === moisActuel;
    });
    const rdv_moisP = commandes.filter(c => {
        const d = c["Date Commande"] ? new Date(c["Date Commande"]).toISOString().slice(0, 7) : "";
        return d === moisPrec;
    });
    const evolution = rdv_moisP.length > 0
        ? (((rdv_mois.length - rdv_moisP.length) / rdv_moisP.length) * 100).toFixed(1) + "%"
        : "—";
    const journal = await getJournal(workspaceId);
    const grade = await getGrade(userId);
    const emails = await getEmails(workspaceId);
    const youtube = await getYoutube(workspaceId);

    res.json({
        success: true,
        parcours: "rdv",
        workspace: { nom: workspace.nom || "", metier: workspace.metier || "" },
        stats: {
            total_commandes: total_rdv, total_revenus: "0.00",
            en_attente, confirmees, annulees, vip: 0, blacklist: 0,
        },
        livraison: { livrees: 0, en_cours: 0, echecs: 0 },
        mission: { date: aujourd, commandes: rdv_aujourd.length, revenus: "0.00" },
        performance: { revenus_mois: "0.00", commandes_mois: rdv_mois.length, evolution },
        commandes,
        clients: [],
        journal,
        grade,
        emails,
        youtube,
    });
}

// ── CONFIRMER (commande ou rendez-vous, détection automatique) ──
router.post("/commandes/:id/confirmer", requireAuth, async (req, res) => {
    try {
        const checkCmd = await db.query(
            `SELECT id FROM commandes WHERE id = $1 AND workspace_id = $2`,
            [req.params.id, req.session.workspaceId]
        );
        if (checkCmd.length) {
            await db.query(`UPDATE commandes SET statut = 'confirmée', confirme_le = now() WHERE id = $1`, [req.params.id]);
            confirmationsQuota.enregistrerSiDepassement(req.session.workspaceId, req.params.id).catch(() => {});
            evenements.publier(req.session.workspaceId, "commande.confirmee", { id: req.params.id, source: "qg" }, { silencieux: true });
            return res.json({ success: true });
        }

        const checkRdv = await db.query(
            `SELECT id FROM rendez_vous WHERE id = $1 AND workspace_id = $2`,
            [req.params.id, req.session.workspaceId]
        );
        if (checkRdv.length) {
            await db.query(`UPDATE rendez_vous SET statut = 'confirmé' WHERE id = $1`, [req.params.id]);
            evenements.publier(req.session.workspaceId, "rendezvous.confirme", { id: `RDV-${req.params.id}`, source: "qg" }, { silencieux: true });
            return res.json({ success: true });
        }

        res.status(403).json({ error: "Introuvable." });
    } catch (err) {
        console.error("❌ Confirmer :", err.message);
        res.status(500).json({ error: "Erreur confirmation." });
    }
});

// ── ANNULER (commande ou rendez-vous, détection automatique) ──
router.post("/commandes/:id/annuler", requireAuth, async (req, res) => {
    try {
        const checkCmd = await db.query(
            `SELECT id FROM commandes WHERE id = $1 AND workspace_id = $2`,
            [req.params.id, req.session.workspaceId]
        );
        if (checkCmd.length) {
            await db.query(`UPDATE commandes SET statut = 'annulée' WHERE id = $1`, [req.params.id]);
            evenements.publier(req.session.workspaceId, "commande.annulee", { id: req.params.id, source: "qg" }, { silencieux: true });
            return res.json({ success: true });
        }

        const checkRdv = await db.query(
            `SELECT id FROM rendez_vous WHERE id = $1 AND workspace_id = $2`,
            [req.params.id, req.session.workspaceId]
        );
        if (checkRdv.length) {
            await db.query(`UPDATE rendez_vous SET statut = 'annulé' WHERE id = $1`, [req.params.id]);
            evenements.publier(req.session.workspaceId, "rendezvous.annule", { id: `RDV-${req.params.id}`, source: "qg" }, { silencieux: true });
            return res.json({ success: true });
        }

        res.status(403).json({ error: "Introuvable." });
    } catch (err) {
        console.error("❌ Annuler :", err.message);
        res.status(500).json({ error: "Erreur annulation." });
    }
});

// ── FEEDBACK CLIENT ───────────────────────────────────────
router.post("/feedback", requireAuth, async (req, res) => {
    try {
        const { text } = req.body;
        if (!text || !text.trim()) return res.json({ success: false, error: "Message vide." });

        await journalService.log({ action: "feedback", details: text.trim(), workspaceId: req.session.workspaceId || null, userId: req.session.userId || null });

        res.json({ success: true });
    } catch (err) {
        console.error("❌ POST /api/feedback :", err.message);
        res.json({ success: false, error: "Erreur serveur." });
    }
});

// ── DEBUG SESSION ─────────────────────────────────────────
router.get("/debug-session", requireAuth, (req, res) => {
    res.json({
        workspaceId: req.session.workspaceId,
        userId: req.session.userId,
        email: req.session.email,
    });
});

// ── NOTIFICATIONS PUSH (PWA) ─────────────────────────────
router.get("/push/public-key", (req, res) => {
    const CONFIG = require("../config");
    res.json({ publicKey: CONFIG.VAPID?.PUBLIC_KEY || "" });
});

router.post("/push/subscribe", requireAuth, async (req, res) => {
    try {
        const { endpoint, keys } = req.body || {};
        if (!endpoint || !keys?.p256dh || !keys?.auth) {
            return res.status(400).json({ success: false, error: "Abonnement invalide." });
        }
        await db.query(
            `INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth)
             VALUES ($1,$2,$3,$4)
             ON CONFLICT (endpoint) DO UPDATE SET user_id = $1, p256dh = $3, auth = $4`,
            [req.session.userId, endpoint, keys.p256dh, keys.auth]
        );
        res.json({ success: true });
    } catch (err) {
        console.error("❌ POST /api/push/subscribe :", err.message);
        res.status(500).json({ success: false, error: "Erreur serveur." });
    }
});

router.post("/push/unsubscribe", requireAuth, async (req, res) => {
    try {
        const { endpoint } = req.body || {};
        if (endpoint) await db.query(`DELETE FROM push_subscriptions WHERE endpoint = $1`, [endpoint]);
        res.json({ success: true });
    } catch (err) {
        console.error("❌ POST /api/push/unsubscribe :", err.message);
        res.status(500).json({ success: false, error: "Erreur serveur." });
    }
});

// Desktop Bridge : enrôlement des appareils locaux et révocation des jetons.
router.use("/desktop", require("./desktop-bridge"));

module.exports = router;
