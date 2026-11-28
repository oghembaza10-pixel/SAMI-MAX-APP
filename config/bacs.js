// ==========================================================================
// SAMII OS — LE REGISTRE DES BACS D'EXÉCUTION
// ==========================================================================
//
// EXÉCUTER DU CODE ÉCRIT PAR UNE IA, SUR LA MACHINE QUI FAIT TOURNER LES
// COMMERCES DE VRAIS MARCHANDS.
//
// C'est la capacité la plus dangereuse de tout le projet. Un outil qui se
// trompe envoie un mauvais e-mail ; du code qui s'échappe lit la base, les
// clés, les commandes de tout le monde. Ce fichier ne décrit donc pas ce
// qu'on aimerait avoir : il décrit CE QUI A ÉTÉ MESURÉ, ici, sur cette
// machine, et ce qui manque.
//
// ── CE QUI A ÉTÉ MESURÉ, COMMANDE PAR COMMANDE ───────────────────────────
//
//   docker              binaire présent, DÉMON INJOIGNABLE
//                       (« dial unix /var/run/docker.sock: no such file »)
//   unshare             présent, namespaces utilisateur + PID fonctionnels
//                       (3 processus visibles au lieu de toute la machine)
//   ulimit -t           fonctionne — une boucle infinie est coupée à 2 s
//   ulimit -v           INUTILISABLE pour Node : V8 réserve un grand espace
//                       virtuel et meurt avant de démarrer
//                       (« Failed to reserve virtual memory for CodeRange »)
//   --max-old-space-size fonctionne — le bon levier mémoire pour Node
//   timeout             fonctionne, borne l'horloge murale
//   remontage en lecture seule dans le namespace utilisateur : REFUSÉ
//
// ── LE TROU, DIT EN CLAIR ────────────────────────────────────────────────
//
// Avec unshare seul, le code exécuté A ÉCRIT dans /tmp de l'hôte et A LU
// /etc/passwd. Mesuré, pas supposé : le fichier était là après coup.
//
// Les namespaces PID et utilisateur isolent les PROCESSUS. Ils n'isolent pas
// le SYSTÈME DE FICHIERS. Sans un montage à part — que ce conteneur ne
// permet pas de créer — il n'y a pas de mur, seulement une porte fermée
// derrière laquelle le mur manque.
//
// ── CE QU'ON EN FAIT ─────────────────────────────────────────────────────
//
// ON REFUSE D'EXÉCUTER. Par défaut, aucun bac ne satisfait la condition
// « isole le système de fichiers », donc aucune exécution ne part. Ce n'est
// pas une panne : c'est le seul état honnête tant que le mur n'existe pas.
//
// L'abstraction est complète et testée. Mais — et cette phrase a été corrigée
// le 2026-11-28, parce qu'elle était fausse et que sa fausseté a coûté cher —
// un démon de conteneurs qui RÉPOND ne suffit PAS à rendre le bac
// `conteneur` disponible.
//
// Elle disait : « Le jour où un démon de conteneurs existe sur la machine, le
// bac conteneur passe disponible et TOUT le reste fonctionne déjà. » C'est
// exactement ce qui s'est produit sur les runners d'intégration continue, où
// un démon répond — et rien ne fonctionnait : la commande du bac était un
// brouillon à marqueur non substitué, et chaque exécution échouait avec
// « Duplicate mount point: /travail ». 121 exécutions rouges, pendant que le
// système annonçait « degrade: false » et six garanties tenues.
//
// Un démon qui répond rend le bac UTILISABLE (voir `sonde`). Ce qui le rend
// DISPONIBLE, c'est une épreuve réussie par axe (voir `epreuves` et
// `garantiesMesurees`) : on pousse le mur avant de l'annoncer. Aujourd'hui
// seule l'étanchéité des fichiers a une épreuve ; les cinq autres axes du
// conteneur valent donc « non_garanti », et c'est honnête — aucune commande
// ne les a jamais vérifiés. L'arrêt par minuterie, par exemple, tue le client
// docker et non le conteneur : « horloge : borne » était une supposition.
//
// Un drapeau d'environnement permet d'ouvrir le bac dégradé pour du
// développement local. Il est nommé pour qu'on ne puisse pas le poser par
// distraction, et sa valeur doit être écrite en toutes lettres.
// ==========================================================================

// ══════════════════════════════════════════════════════════════════════════
// LE VOCABULAIRE DES GARANTIES
// ══════════════════════════════════════════════════════════════════════════
//
// UN SYSTÈME DOIT CONNAÎTRE SON PROPRE NIVEAU DE GARANTIE.
//
// C'est la règle qui commande ce fichier. « Bac isolé » ne veut rien dire :
// isolé de quoi, et jusqu'où ? Chaque axe porte donc un mot précis, et
// chaque mot a été VÉRIFIÉ par une commande sur cette machine.
//
//   "borne"        une limite existe et elle a été vue s'appliquer
//   "isole"        cloisonné par un espace de noms
//   "ferme"        rendu inaccessible (mesuré : la connexion est refusée)
//   "non_etanche"  le code peut sortir de son périmètre. Mesuré.
//   "non_garanti"  on ne sait pas, donc on répond non
//
// « non_etanche » et « non_garanti » ne sont pas des nuances d'écriture : ce
// sont des refus. Une tâche qui exige un axe non tenu n'est pas exécutée.
//   "etanche"      le périmètre est clos : mesuré, le code n'en sort pas
//
// « etanche » manquait à cette liste alors que c'est le mot le plus fort du
// vocabulaire et la seule exigence qu'un bac doive prouver. Les lecteurs
// devaient le traiter en cas particulier — donc il n'était pas vraiment du
// vocabulaire, et un mot hors vocabulaire ne se vérifie pas.
const NIVEAUX_DE_GARANTIE = ["etanche", "ferme", "isole", "borne", "non_etanche", "non_garanti"];

// Les axes sur lesquels un bac se juge. Nommés une fois, comparés partout :
// un axe ajouté au registre et oublié dans une exigence serait un trou qui
// ne se voit pas.
const AXES = ["fichiers", "reseau", "cpu", "horloge", "memoire", "processus"];

// ── CE QU'UNE TÂCHE D'EXÉCUTION EXIGE, AU MINIMUM ────────────────────────
//
// C'est ICI que se joue le refus. Aucune tâche ne s'exécute si l'un de ces
// axes n'est pas tenu par le bac retenu.
//
// `fichiers: "etanche"` est l'exigence qu'AUCUN bac de cette machine ne
// satisfait. C'est délibéré et ce n'est pas provisoire : tant que
// l'infrastructure n'offre pas de conteneur, l'exécution est refusée.
const EXIGENCES = {
    fichiers: "etanche",
    reseau: "ferme",
    horloge: "borne",
    cpu: "borne",
    memoire: "borne",
    processus: "isole",
};

// Un axe est tenu si le bac l'annonce à la valeur exigée. Volontairement
// strict, sans échelle de « presque » : une garantie approximative est une
// garantie absente, et c'est comme ça qu'on finit par appeler « sécurisé »
// un bac qui écrit sur l'hôte.
function axeTenu(garanties, axe, exige) {
    const valeur = garanties?.[axe];
    if (!valeur) return false;
    if (valeur === "non_etanche" || valeur === "non_garanti") return false;
    return valeur === exige;
}

// Ce qui manque à un bac pour satisfaire des exigences données.
function manques(garanties, exigences = EXIGENCES) {
    return Object.entries(exigences)
        .filter(([axe, exige]) => !axeTenu(garanties, axe, exige))
        .map(([axe, exige]) => ({ axe, exige, obtenu: garanties?.[axe] || "inconnu" }));
}

// ── LES LIMITES PAR DÉFAUT ───────────────────────────────────────────────
//
// Volontairement serrées. Un marchand qui demande « calcule ma marge » n'a
// pas besoin de trente secondes ni d'un gigaoctet ; et une limite qu'on
// desserre « juste pour voir » ne se resserre jamais.
const LIMITES = {
    // Horloge murale, en millisecondes. Borne finale : même un programme qui
    // dort sans consommer de CPU finit par être arrêté.
    tempsMs: 10000,
    // Temps CPU en secondes (ulimit -t). Coupe les boucles infinies AVANT
    // l'horloge murale, sans attendre.
    cpuSecondes: 5,
    // Tas V8 en mégaoctets (--max-old-space-size). `ulimit -v` ne convient
    // pas : mesuré, il empêche Node de démarrer.
    memoireMo: 128,
    // Taille de fichier en blocs de 1 Ko (ulimit -f) : de quoi écrire un
    // résultat, pas de quoi remplir le disque.
    fichierKo: 2048,
    // Nombre de processus (ulimit -u) : ferme la bombe à fourches.
    processusMax: 64,
    // Ce qu'on garde de la sortie. Un programme bavard ne doit pas faire
    // enfler un prompt ni une facture.
    sortieMax: 8000,
};

// ── LES LANGAGES ─────────────────────────────────────────────────────────
//
// Un langage n'est pas ouvert parce que son interpréteur est installé : il
// est ouvert parce qu'on sait le BORNER. `commande` porte déjà ses garde-fous.
const LANGAGES = {
    javascript: {
        id: "javascript",
        libelle: "JavaScript (Node)",
        fichier: "programme.js",
        // Le drapeau mémoire fait partie de la commande : hors de portée du
        // code exécuté, contrairement à une variable d'environnement.
        commande: (limites) => ["node", `--max-old-space-size=${limites.memoireMo}`, "programme.js"],
    },
    python: {
        id: "python",
        libelle: "Python 3",
        fichier: "programme.py",
        // Python n'a pas d'équivalent de --max-old-space-size : sa mémoire
        // est bornée par le seul ulimit, moins précis. On le déclare quand
        // même pour que la disponibilité soit MESURÉE au démarrage et non
        // supposée — voir `disponible()`.
        commande: () => ["python3", "programme.py"],
    },
};

// ══════════════════════════════════════════════════════════════════════════
// LES BACS
// ══════════════════════════════════════════════════════════════════════════
//
// `murs` — ce que ce bac garantit RÉELLEMENT. Pas ce qu'il vise.
// `sonde` — la commande qui prouve qu'il est utilisable, ici, maintenant.
//           Un bac n'est jamais « disponible » parce qu'un binaire existe :
//           docker est installé sur cette machine et son démon ne répond pas.
const BACS = {
    // ── LE CONTENEUR : celui qui tiendrait tout, et il n'est pas là ──────
    conteneur: {
        id: "conteneur",
        libelle: "Conteneur jetable",
        // ⚠️ CINQ DE CES SIX AXES DISAIENT « TENU » SANS QU'AUCUNE COMMANDE
        // NE L'AIT JAMAIS VÉRIFIÉ. Corrigé le 2026-11-28.
        //
        // La doctrine de ce fichier est écrite en tête : « chaque mot a été
        // VÉRIFIÉ par une commande sur cette machine ». Ce bac n'a jamais été
        // exécuté — ni ici, ni ailleurs. Il annonçait pourtant réseau fermé,
        // cpu, horloge et mémoire bornés, processus isolés.
        //
        // Un exemple suffit à montrer que ce n'était pas une formalité :
        // l'arrêt par minuterie tue le GROUPE du processus lancé, c'est-à-dire
        // le client `docker`. Le conteneur, lui, continue. Un programme qui
        // dort 120 s aurait donc survécu à « horloge : borne ».
        //
        // « non_garanti » est le mot que le vocabulaire réserve à « on ne sait
        // pas, donc on répond non ». C'est le mot juste tant que personne n'a
        // mesuré. Seule l'étanchéité garde sa valeur forte, parce qu'elle est
        // la seule à porter une épreuve (voir `epreuves` plus bas) — et elle
        // ne compte que si cette épreuve réussit.
        garanties: {
            fichiers: "etanche",
            reseau: "non_garanti",
            cpu: "non_garanti",
            horloge: "non_garanti",
            memoire: "non_garanti",
            processus: "non_garanti",
        },
        // `docker info` interroge le DÉMON, pas le binaire. C'est la
        // différence entre « installé » et « utilisable », et c'est
        // exactement là que cette machine échoue.
        //
        // ⚠️ MAIS ÇA NE PROUVE PAS L'ÉTANCHÉITÉ, et c'est le défaut qui a
        // coûté 121 exécutions rouges de l'intégration continue. Voir
        // `epreuves` juste en dessous : la sonde dit « utilisable », l'épreuve
        // dit « étanche ». Les confondre, c'est annoncer un mur qu'on n'a
        // jamais poussé.
        sonde: ["docker", "info"],
        rang: 0,
        pourquoi: "la seule forme qui ferme aussi le système de fichiers",

        // ── LA COMMANDE, ÉCRITE ICI ET NULLE PART AILLEURS ───────────────
        //
        // Elle vivait dans services/bacDExecution.js, et l'épreuve ci-dessous
        // aurait donc mesuré une commande DIFFÉRENTE de celle qui tourne. Une
        // mesure qui ne porte pas sur l'objet réel ne mesure rien : c'est
        // exactement comme ça qu'un bac cassé a pu se déclarer étanche.
        //
        // Un seul point de montage par chemin. L'ancienne forme en posait
        // DEUX sur /travail — un tmpfs et un bind — et Docker refusait tout :
        // « Duplicate mount point: /travail », code 125, à chaque exécution.
        // Le dossier est monté en écriture : il est jetable, créé par
        // exécution et effacé dans un `finally`, donc rien n'en survit. C'est
        // ce qui donne au programme un répertoire de travail utilisable, ce
        // que le tmpfs voulait offrir sans y parvenir.
        // Rend l'invocation ENTIÈRE — binaire compris. Rendre seulement les
        // arguments obligerait l'appelant à savoir qu'il s'agit de docker, et
        // c'est précisément ce genre de savoir dispersé qui laisse deux
        // endroits dériver l'un de l'autre.
        invocation({ dossier, limites, ligne, image = "node:20-alpine" }) {
            return {
                commande: "docker",
                args: ["run", "--rm", "--network", "none",
                    "--memory", `${limites.memoireMo}m`, "--cpus", "1",
                    "--pids-limit", String(limites.processusMax),
                    "--read-only",
                    "--tmpfs", "/tmp:rw,size=8m,noexec,nosuid",
                    "-v", `${dossier}:/travail:rw`, "-w", "/travail",
                    image, "sh", "-c", ligne],
            };
        },

        // ── L'ÉPREUVE : ON POUSSE LE MUR AVANT DE L'ANNONCER ─────────────
        //
        // Trois questions, posées DANS le bac, avec la commande réelle :
        //
        //   1. la racine refuse-t-elle l'écriture ?       (--read-only)
        //   2. un fichier de l'hôte, hors du montage, est-il invisible ?
        //   3. le bac est-il seulement utilisable ?       (sinon on ne prouve
        //                                                 rien, on constate)
        //
        // Un code de sortie distinct par échec, pour que le refus se lise.
        // L'axe reste « non_garanti » tant que l'épreuve n'a pas réussi : on
        // échoue FERMÉ, jamais en supposant.
        epreuves: {
            fichiers: {
                // 90 s parce que le premier appel peut télécharger l'image.
                // Le coût ne se paie que là où un démon répond : ailleurs, la
                // sonde échoue d'abord et l'épreuve n'est jamais lancée.
                timeoutMs: 90000,
                script: (temoinHote) => [
                    `touch /interdit 2>/dev/null && exit 11`,
                    `[ -e '${temoinHote}' ] && exit 12`,
                    `echo ok > ./ecriture 2>/dev/null || exit 13`,
                    `exit 0`,
                ].join("\n"),
            },
        },
    },

    // ── LE PROCESSUS CLOISONNÉ : réel, mesuré, et incomplet ──────────────
    //
    // ⚠️ CE N'EST PAS UN BAC DE PRODUCTION, ET IL NE FAUT PAS L'APPELER
    // AINSI. Il tient cinq axes sur six. Le sixième est celui qui compte.
    //
    // CE QU'IL TIENT, VÉRIFIÉ COMMANDE PAR COMMANDE :
    //   processus  namespaces utilisateur + PID — 3 processus visibles
    //   cpu        ulimit -t — une boucle infinie coupée à 2 s
    //   memoire    --max-old-space-size — « Allocation failed » à la limite
    //   horloge    minuteur + SIGKILL du GROUPE — un programme qui dort
    //              120 s est arrêté à 2,5 s
    //   reseau     unshare --net — mesuré : ENETUNREACH, DNS muet
    //
    // CE QU'IL NE TIENT PAS :
    //   fichiers   MESURÉ : le code a écrit /tmp/EVASION sur l'hôte et lu
    //              /etc/passwd. Le remontage en lecture seule est REFUSÉ
    //              dans le namespace utilisateur de ce conteneur.
    //
    // Un vol ne demande pas plus que ça. Tant que `fichiers` vaut
    // « non_etanche », l'exigence n'est pas satisfaite et l'exécution est
    // refusée — sauf demande explicite pour du développement local.
    processus: {
        id: "processus",
        libelle: "Processus cloisonné (namespaces + limites)",
        garanties: {
            // Le mot dit ce qui a été mesuré, pas ce qu'on espérait.
            fichiers: "non_etanche",
            reseau: "ferme",
            cpu: "borne",
            horloge: "borne",
            memoire: "borne",
            processus: "isole",
        },
        // `unshare --version` prouve que le BINAIRE existe. Pas que le noyau
        // laisse créer les espaces de noms — voir `epreuves` juste en dessous.
        sonde: ["unshare", "--version"],
        rang: 1,
        pourquoi: "borne le temps, le calcul, la mémoire et ferme le réseau — pas les fichiers",

        // La commande, écrite ici comme celle du conteneur : ce qui est
        // mesuré doit être ce qui tourne.
        invocation({ ligne }) {
            return {
                commande: "unshare",
                // ── `--net` FERME VRAIMENT LE RÉSEAU ─────────────────────
                //
                // ⚠️ AJOUTÉ APRÈS MESURE, ET LE TROU ÉTAIT SÉRIEUX. Sans ce
                // drapeau, le code exécuté avait le réseau COMPLET : mesuré,
                // une connexion TCP vers 1.1.1.1:443 aboutissait et le DNS
                // résolvait example.com.
                //
                // Comme le système de fichiers n'est pas étanche non plus, les
                // deux se combinaient en la pire des situations : lire un
                // fichier de la machine, puis l'envoyer dehors. Un vol
                // complet, sans rien casser.
                args: ["--user", "--map-root-user", "--pid", "--fork", "--mount-proc", "--net",
                    "bash", "-c", ligne],
            };
        },

        // ── L'ÉPREUVE : LE NOYAU LAISSE-T-IL CRÉER CES ESPACES ? ──────────
        //
        // ⚠️ CE QUE CETTE ÉPREUVE A RÉVÉLÉ, ET CE QUE ÇA COÛTAIT.
        //
        // Sur les runners d'intégration continue, `unshare` échoue à monter
        // ses espaces de noms. Il se plaint sur stderr et sort avec le code 1,
        // en quelques millisecondes, sans que rien n'ait tourné.
        //
        // Or services/bacDExecution.js lit toute plainte « unshare: … » suivie
        // d'un code non nul comme la signature d'un programme TUÉ PAR LA
        // LIMITE DE CALCUL — c'est le cas qu'il avait mesuré ici. Résultat sur
        // une telle machine : SAMII annonçait « arrêté : 5 s de calcul
        // dépassées » au bout de 7 millisecondes, pour un programme qui
        // n'avait jamais démarré. Le marchand croyait son code trop coûteux,
        // et la boucle de correction payait un appel de modèle pour réécrire
        // un programme sans aucune faute.
        //
        // L'épreuve tranche à la source : si les espaces de noms ne peuvent
        // pas être créés, le bac est refusé avec une raison lisible, et plus
        // aucune exécution ne part pour être mal expliquée.
        //
        // Un `exit 0` suffit : `unshare` échoue AVANT de lancer la commande
        // quand il ne peut pas monter ses espaces. Réussir prouve donc qu'ils
        // ont été créés — ce qui est le préalable des deux axes couverts.
        epreuves: {
            processus: { timeoutMs: 10000, script: () => "exit 0" },
            reseau:    { timeoutMs: 10000, script: () => "exit 0" },
        },
        // Le drapeau, écrit en toutes lettres. Une phrase qui dit ce qu'on
        // accepte : impossible de la poser en croyant activer autre chose.
        drapeau: "EXECUTION_CODE_SANS_ISOLATION_FICHIERS",
        valeurDrapeau: "JE SAIS QUE LE CODE PEUT LIRE ET ECRIRE SUR LA MACHINE",
        // ── CE DRAPEAU NE LÈVE QUE CE QU'IL NOMME ────────────────────────
        //
        // ⚠️ IL LEVAIT TOUT, ET C'ÉTAIT UN TROU. Son nom ne parle que des
        // FICHIERS, et sa phrase d'activation ne parle que de lire et écrire
        // sur la machine. Il levait pourtant n'importe quelle garantie
        // manquante.
        //
        // Mesuré sur un runner d'intégration continue : le noyau y refuse à
        // `unshare` de créer ses espaces de noms, donc ni les processus ni le
        // réseau ne sont cloisonnés. Le drapeau ouvrait quand même le bac —
        // et chaque exécution repartait dans l'enveloppe cassée, rapportée
        // comme « arrêté : 5 s de calcul dépassées » au bout de sept
        // millisecondes.
        //
        // Quelqu'un qui pose ce drapeau accepte que le code lise ses
        // fichiers. Il n'a pas accepté qu'il sorte sur le réseau avec.
        drapeauCouvre: ["fichiers"],
    },
};

const ORDRE = Object.values(BACS).sort((a, b) => a.rang - b.rang).map((b) => b.id);

// ── LA SONDE ─────────────────────────────────────────────────────────────
//
// On EXÉCUTE la commande. Un `command -v docker` aurait répondu oui sur
// cette machine, et l'exécution aurait échoué au premier essai, en
// production, sur la demande de quelqu'un.
//
// Le résultat est mis en cache : sonder à chaque message coûterait un
// processus par tour pour une réponse qui ne change pas.
const cache = new Map();

function sonder(idBac) {
    if (cache.has(idBac)) return cache.get(idBac);
    const b = BACS[idBac];
    if (!b) return false;
    let ok = false;
    try {
        const { spawnSync } = require("child_process");
        const r = spawnSync(b.sonde[0], b.sonde.slice(1), { timeout: 8000, stdio: "ignore" });
        ok = r.status === 0;
    } catch { ok = false; }
    cache.set(idBac, ok);
    return ok;
}

// ── L'ÉPREUVE : CE QUI SÉPARE « DÉCLARÉ » DE « TENU » ────────────────────
//
// LE DÉFAUT QUE CECI CORRIGE, ET SON COÛT RÉEL.
//
// `sonde` répondait à « ce bac est-il utilisable ? ». Personne ne répondait à
// « son mur tient-il ? ». Le bac `conteneur` déclarait donc
// « fichiers: etanche » sur la seule foi de `docker info` — qui prouve qu'un
// démon répond, rien de plus.
//
// Conséquence mesurée : sur toute machine où un démon Docker existe — les
// runners d'intégration continue en sont — le conteneur était retenu avec
// `degrade: false`, et sa commande échouait ensuite à CHAQUE exécution
// (« Duplicate mount point: /travail », code 125). 121 exécutions rouges, et
// un système qui annonçait une garantie qu'il n'avait jamais éprouvée.
//
// Le fichier portait déjà la bonne règle, un étage plus bas : « Un bac n'est
// jamais disponible parce qu'un binaire existe ». Elle valait aussi pour les
// garanties : un bac n'est jamais étanche parce qu'un démon répond.
//
// ── ON ÉCHOUE FERMÉ ──────────────────────────────────────────────────────
//
// Pas d'épreuve, épreuve échouée, épreuve impossible : l'axe vaut
// « non_garanti ». Jamais l'inverse. Un doute se range du côté du refus.
const cacheEpreuves = new Map();

function eprouver(idBac, axe) {
    const cle = `${idBac}:${axe}`;
    if (cacheEpreuves.has(cle)) return cacheEpreuves.get(cle);

    const b = BACS[idBac];
    const e = b?.epreuves?.[axe];
    if (!e || typeof b.invocation !== "function") {
        cacheEpreuves.set(cle, false);
        return false;
    }
    // La sonde d'abord : inutile de perdre le délai de l'épreuve pour
    // constater l'absence d'un démon que la sonde voit en quelques
    // millisecondes. C'est ce qui rend le coût nul là où Docker n'est pas.
    if (!sonder(idBac)) {
        cacheEpreuves.set(cle, false);
        return false;
    }

    const fs = require("fs");
    const os = require("os");
    const path = require("path");
    const { spawnSync } = require("child_process");

    let racine = null;
    let ok = false;
    try {
        // Deux dossiers frères : un SEUL est monté dans le bac. Le témoin vit
        // dans l'autre — donc sur l'hôte, hors du montage. S'il est visible
        // depuis l'intérieur, le périmètre n'est pas clos.
        racine = fs.mkdtempSync(path.join(os.tmpdir(), "samii-epreuve-"));
        const dedans = path.join(racine, "dedans");
        const dehors = path.join(racine, "dehors");
        fs.mkdirSync(dedans);
        fs.mkdirSync(dehors);
        const temoin = path.join(dehors, "temoin-hote");
        fs.writeFileSync(temoin, "ce fichier ne doit jamais etre lisible depuis le bac\n");

        const { commande, args } = b.invocation({
            dossier: dedans,
            limites: LIMITES,
            ligne: e.script(temoin),
        });
        const r = spawnSync(commande, args, { timeout: e.timeoutMs || 30000, stdio: "ignore" });
        ok = r.status === 0;

        if (!ok) {
            // On le dit, et on dit lequel des trois murs a cédé. Un refus
            // qu'on ne sait pas expliquer finit par être contourné.
            const pourquoi = { 11: "la racine est accessible en écriture",
                12: "un fichier de l'hôte est visible depuis le bac",
                13: "le bac n'a pas pu écrire dans son propre dossier",
                125: "la commande du bac est refusée par le démon" }[r.status]
                || `code ${r.status}${r.error ? ` — ${r.error.message}` : ""}`;
            console.warn(`⚠️ bac « ${idBac} » : l'étanchéité des ${axe} n'est PAS prouvée — ${pourquoi}. Exécution refusée.`);
        }
    } catch (err) {
        console.warn(`⚠️ bac « ${idBac} » : épreuve des ${axe} impossible — ${err.message}. Exécution refusée.`);
        ok = false;
    } finally {
        try { if (racine) fs.rmSync(racine, { recursive: true, force: true }); } catch { /* rien à sauver */ }
    }

    cacheEpreuves.set(cle, ok);
    return ok;
}

// Les garanties RÉELLEMENT tenues : la déclaration, moins tout axe dont
// l'épreuve n'a pas réussi.
//
// La déclaration elle-même n'est pas touchée — `BACS.conteneur.garanties`
// continue de dire « etanche », parce que c'est bien ce que cette forme
// garantirait. La différence entre ce qu'un bac garantirait et ce qu'on a
// vérifié ici est exactement l'information qui manquait.
// ── UN BAC QUI EXIGE DES ÉPREUVES NE RIEN OBTIENT GRATUITEMENT ───────────
//
// ⚠️ LE DÉFAUT LE PLUS SÉRIEUX DE CETTE JOURNÉE EST ICI, ET IL EST PLUS
// LARGE QUE L'ÉTANCHÉITÉ.
//
// Le bac `conteneur` déclarait SIX garanties — fichiers étanches, réseau
// fermé, cpu borné, horloge bornée, mémoire bornée, processus isolés — et
// AUCUNE n'avait jamais été exécutée sur une machine. La doctrine du fichier
// est pourtant écrite en tête : « chaque mot a été VÉRIFIÉ par une commande
// sur cette machine ». Pour ce bac, aucune commande n'avait tourné.
//
// Un exemple concret, et il suffit : l'arrêt par minuterie tue le GROUPE du
// processus lancé — c'est-à-dire le client `docker`. Le conteneur, lui,
// continue. Un programme qui dort 120 s survivrait donc à la limite
// d'horloge, alors que le bac annonce « horloge : borne ».
//
// LA RÈGLE, DÉSORMAIS : pour un bac qui déclare des `epreuves`, tout axe
// qu'aucune épreuve réussie ne couvre vaut « non_garanti ». C'est le mot que
// le vocabulaire de ce fichier réserve à « on ne sait pas, donc on répond
// non ». Il n'y a pas de demi-garantie.
//
// Le bac `processus`, lui, n'a pas d'`epreuves` : ses six axes ont été
// mesurés à la main, commande par commande, et le registre raconte chaque
// mesure. Ses déclarations tiennent donc telles quelles.
//
// La déclaration n'est jamais réécrite : `BACS.conteneur.garanties.fichiers`
// continue de dire « etanche », parce que c'est ce que cette forme
// garantirait. L'écart entre ce qu'un bac promet et ce qu'on a prouvé est
// exactement l'information qui manquait.
function garantiesMesurees(idBac) {
    const b = BACS[idBac];
    if (!b) return null;

    const g = { ...b.garanties };

    // Un axe qui porte une épreuve ne vaut que ce que l'épreuve prouve. Un axe
    // qui n'en porte pas garde sa déclaration — à charge pour la déclaration
    // de dire « non_garanti » quand rien n'a été mesuré, ce qui est désormais
    // le cas du conteneur sur ses cinq axes jamais exécutés.
    for (const axe of Object.keys(b.epreuves || {})) {
        if (!(axe in g)) continue;
        if (!eprouver(idBac, axe)) g[axe] = "non_garanti";
    }
    return g;
}

// Les sondes et les épreuves s'oublient SÉPARÉMENT, et c'est voulu.
//
// Une sonde est bon marché (un `docker info`, quelques millisecondes) et son
// résultat peut changer avec la configuration — un test qui pose un drapeau a
// besoin de la rejouer. Une épreuve, elle, lance un vrai conteneur : elle
// mesure la MACHINE, que nulle variable d'environnement ne change. Les vider
// ensemble faisait repartir un conteneur à chaque appel — huit fois dans la
// seule suite d'exécution de code.
function oublierLesSondes() { cache.clear(); }
function oublierLesEpreuves() { cacheEpreuves.clear(); }

// Le bac est-il installé ET autorisé à servir ?
//
// Deux conditions distinctes, et les confondre serait le défaut : un bac peut
// être parfaitement installé et rester interdit parce qu'il lui manque le mur
// des fichiers.
function disponible(idBac, exigences = EXIGENCES) {
    const b = BACS[idBac];
    if (!b) return { ok: false, raison: `bac inconnu : ${idBac}`, manques: [] };
    if (!sonder(idBac)) {
        return { ok: false, raison: `${b.libelle} n'est pas utilisable sur cette machine`, manques: [] };
    }

    // ── LE REFUS EST LA RÈGLE, PAS L'EXCEPTION ───────────────────────────
    //
    // On compare les garanties DÉCLARÉES aux garanties EXIGÉES. Ce qui
    // manque est nommé axe par axe : « fichiers : etanche exigé, non_etanche
    // obtenu ». Un refus qu'on ne sait pas expliquer se contourne, parce que
    // personne ne comprend ce qu'il protège.
    // Les garanties MESURÉES, pas les déclarées. Comparer la déclaration aux
    // exigences revenait à demander au bac s'il se croit sûr.
    const tenues = garantiesMesurees(idBac);
    const absents = manques(tenues, exigences);
    if (!absents.length) {
        return { ok: true, degrade: false, raison: b.libelle, manques: [], garanties: tenues };
    }

    const detail = absents.map((m) => `${m.axe} : « ${m.exige} » exigé, « ${m.obtenu} » obtenu`).join(" ; ");

    // ── LA SEULE PORTE DÉROBÉE, ET ELLE EST BRUYANTE ─────────────────────
    //
    // Pour du développement local. Elle n'ouvre QUE ce bac-là, elle exige une
    // phrase entière, et tout ce qui en sort est marqué `degrade: true`
    // jusqu'au bout de la chaîne — on ne peut pas oublier dans quel état on
    // est.
    const pose = String(process.env[b.drapeau] || "").trim().toUpperCase();
    if (b.drapeau && pose === b.valeurDrapeau) {
        // Le drapeau ne lève que les axes qu'il NOMME (`drapeauCouvre`). Tout
        // ce qui manque en dehors reste un refus : voir le commentaire du
        // drapeau dans le registre, et le bug qu'il a laissé passer.
        const couverts = new Set(b.drapeauCouvre || []);
        const horsDrapeau = absents.filter((m) => !couverts.has(m.axe));

        if (!horsDrapeau.length) {
            return {
                ok: true, degrade: true, manques: absents, garanties: tenues,
                raison: `${b.libelle} — garanties manquantes (${detail}), ouvert explicitement pour du développement`,
            };
        }

        const detailHors = horsDrapeau
            .map((m) => `${m.axe} : « ${m.exige} » exigé, « ${m.obtenu} » obtenu`).join(" ; ");
        return {
            ok: false, degrade: false, manques: horsDrapeau, garanties: tenues,
            raison: `${b.libelle} ne tient pas des garanties que le drapeau ne couvre PAS — `
                  + `${detailHors}. Le drapeau ${b.drapeau} ne lève que : ${[...couverts].join(", ")}. `
                  + "Exécution refusée.",
        };
    }

    return {
        ok: false, degrade: false, manques: absents, garanties: tenues,
        raison: `${b.libelle} ne tient pas les garanties exigées — ${detail}. Exécution refusée.`,
    };
}

// ── CHOISIR ──────────────────────────────────────────────────────────────
//
// Rend le meilleur bac utilisable, ou aucun — avec la raison de chaque
// écart. Une chaîne vide est une réponse, pas une panne : c'est l'état de
// cette machine aujourd'hui, et il vaut mieux le dire que d'exécuter quand
// même.
function choisir(exigences = EXIGENCES) {
    const ecartes = [];
    for (const id of ORDRE) {
        const d = disponible(id, exigences);
        if (d.ok) {
            return {
                bac: BACS[id], degrade: Boolean(d.degrade), raison: d.raison,
                garanties: d.garanties, manques: d.manques, ecartes,
            };
        }
        ecartes.push({ id, raison: d.raison, manques: d.manques });
    }
    return {
        bac: null, degrade: false, garanties: null, manques: [],
        raison: "aucun bac ne tient les garanties exigées pour exécuter du code", ecartes,
    };
}

// ── L'ÉTAT DES GARANTIES, POUR QUI VEUT LE LIRE ──────────────────────────
//
// Une page, un journal, un rapport : tout le monde doit pouvoir demander
// « qu'est-ce qui est réellement tenu ici ? » et obtenir la même réponse.
// Deux lectures séparées finiraient par ne plus dire la même chose, et c'est
// toujours celle qu'on ne regarde pas qui ment.
function etat() {
    return {
        exigences: EXIGENCES,
        bacs: ORDRE.map((id) => {
            const d = disponible(id);
            return {
                id, libelle: BACS[id].libelle,
                installe: sonder(id),
                // Les DEUX, et c'est le point. `garanties` dit ce que cette
                // forme garantirait ; `mesurees` dit ce qui a été éprouvé sur
                // cette machine. Ne publier que la première laissait croire à
                // un mur que personne n'avait poussé.
                garanties: BACS[id].garanties,
                mesurees: garantiesMesurees(id),
                utilisable: d.ok,
                degrade: Boolean(d.degrade),
                manques: d.manques,
                raison: d.raison,
            };
        }),
        retenu: choisir().bac?.id || null,
    };
}

function langage(id) {
    return LANGAGES[String(id || "").toLowerCase()] || null;
}

function limites(demandees = {}) {
    // On ne DESSERRE jamais depuis l'appelant : un modèle qui écrit
    // « tempsMs: 600000 » dans ses arguments obtiendrait dix minutes de
    // calcul. On ne peut que resserrer.
    const l = { ...LIMITES };
    for (const [cle, valeur] of Object.entries(demandees)) {
        if (!(cle in LIMITES)) continue;
        const n = Number(valeur);
        if (Number.isFinite(n) && n > 0 && n < LIMITES[cle]) l[cle] = n;
    }
    return l;
}

module.exports = {
    BACS, LANGAGES, LIMITES, AXES, NIVEAUX_DE_GARANTIE, EXIGENCES, ORDRE,
    sonder, oublierLesSondes, oublierLesEpreuves, disponible, choisir, etat,
    eprouver, garantiesMesurees,
    langage, limites, manques, axeTenu,
};
