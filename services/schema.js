// ==========================================================================
// SAMII OS — LE SCHÉMA SE MET EN PLACE TOUT SEUL
//
// LE PROBLÈME, VÉCU. Une fonctionnalité était livrée, poussée, déployée — et
// la page restait morte. Pas parce que le code était faux : parce qu'un script
// de création de tables n'avait pas été lancé à la main sur le serveur. La
// page tombait alors en « Erreur de chargement », sans dire lequel des cinq
// scripts manquait. Vu de l'extérieur, le lien est simplement mort.
//
// C'est une classe entière de pannes, et elle ne se règle pas en se souvenant
// mieux : elle se règle en supprimant l'étape. Toutes les tables sont créées
// au démarrage, à chaque démarrage.
//
// POURQUOI C'EST SANS DANGER. Chaque instruction est en CREATE TABLE IF NOT
// EXISTS / CREATE INDEX IF NOT EXISTS / ADD COLUMN IF NOT EXISTS : relancée
// mille fois sur une base pleine, elle ne fait rien. Aucune donnée n'est
// touchée, aucune colonne supprimée, aucun type modifié.
//
// CE QU'ON N'AUTOMATISE PAS. Rien qui puisse détruire : pas de DROP, pas de
// renommage, pas de rétrécissement de type. Une migration destructrice reste un
// geste humain, lancé en connaissance de cause.
//
// L'EXCEPTION, ET POURQUOI ELLE EN EST UNE. Un ÉLARGISSEMENT de type
// (bigint → text) ne perd rien : toute valeur entière s'écrit en texte. On
// s'autorise ces migrations-là, une par une, listées et conditionnées à l'état
// réel de la base. La raison est arrivée en production : `apps.developpeur_id`
// était déclaré BIGINT alors que les identifiants d'utilisateur sont des UUID.
// Résultat, /apps répondait « invalid input syntax for type bigint » à tout le
// monde — la table n'avait jamais pu servir. CREATE TABLE IF NOT EXISTS ne
// corrige pas ça : la table existe déjà, donc l'instruction ne fait rien, et
// l'erreur survit à tous les déploiements. Sans ALTER, la seule issue était
// qu'un client clique et se cogne.
//
// ET ON VÉRIFIE CE QU'ON CROIT. Ce fichier a été écrit de mémoire, et la
// mémoire s'est déjà trompée deux fois (une colonne inventée, un type faux).
// `ATTENDUS` compare donc, à chaque démarrage, ce que le code suppose avec ce
// que la base contient vraiment. Une divergence devient une ligne de journal au
// démarrage au lieu d'une page morte découverte par un client.
//
// SI ÇA ÉCHOUE, L'APPLICATION DÉMARRE QUAND MÊME. Une base momentanément
// injoignable ne doit pas empêcher le site de répondre : les pages qui ne
// dépendent pas d'elle doivent continuer à vivre. On journalise fort et on
// continue.
// ==========================================================================
const db = require("./db");

// Chaque entrée : un nom lisible dans les journaux, et les instructions à
// jouer dans l'ordre. Ajouter une table ici, c'est garantir qu'elle existera
// partout — développement, essai, production — sans rien lancer à la main.
const BLOCS = [
    // ══════════════════════════════════════════════════════════════════════
    // LES FONDATIONS — ce bloc doit rester le PREMIER
    // ══════════════════════════════════════════════════════════════════════
    //
    // CE QU'IL CORRIGE, MESURÉ SUR UNE BASE VIERGE.
    //
    // Un démarrage sur base vide rendait **20 échecs de schéma** et créait
    // 29 tables. Toutes les erreurs disaient la même chose sous des noms
    // différents : « relation "utilisateurs" does not exist », « relation
    // "workspaces" does not exist », « relation "samii_conversations" does
    // not exist », « relation "publications" does not exist ».
    //
    // La cause était unique et bête : CE FICHIER ALTÉRAIT DES TABLES QU'IL NE
    // CRÉAIT JAMAIS. Les tables de base vivaient dans huit scripts séparés
    // (`init-utilisateurs`, `init-db`, `init-admin`, `init-memoire-samii`,
    // `init-community`, `init-all`, `init-rendezvous`,
    // `create-prospects-vitrine`) qu'il fallait lancer À LA MAIN, DANS UN
    // ORDRE QUI N'ÉTAIT ÉCRIT NULLE PART.
    //
    // ── L'ORDRE N'ÉTAIT PAS UN DÉTAIL ─────────────────────────────────────
    //
    // Mesuré : lancés par ordre alphabétique, `init-all.js` passe AVANT
    // `init-db.js`. Or `commandes` porte `REFERENCES workspaces(id)`, et
    // `init-all.js` tient toute sa fondation dans un seul try/catch. La
    // première erreur emportait les quinze tables suivantes — commandes,
    // clients, annonces, avis, abonnements, transactions, journal — SANS
    // qu'aucune trace ne dise ce qui venait d'être perdu.
    //
    // Résultat constaté : `commandes`, `clients`, `annonces`,
    // `publications` et `samii_conversations` n'étaient créées par RIEN.
    // Ni par le démarrage, ni par les scripts lancés dans l'ordre naturel.
    //
    // ── CE QUE ÇA COÛTAIT À QUELQU'UN ─────────────────────────────────────
    //
    // Un déploiement neuf sur Render ne lance que le démarrage. La création
    // d'un QG répondait donc HTTP 200 et n'enregistrait rien — « column
    // w.owner does not exist » partait dans un catch que personne ne lit.
    // Le marchand voyait une page normale et n'avait pas de QG.
    //
    // ── LA RÈGLE, DÉSORMAIS ───────────────────────────────────────────────
    //
    //   UNE BASE VIDE + UN DÉMARRAGE = UNE APPLICATION QUI MARCHE.
    //
    // Aucun script à lancer à la main. Le DDL ci-dessous est repris MOT POUR
    // MOT des scripts d'origine — on ne réécrit rien, on met au bon endroit
    // ce qui existait déjà. Les scripts restent en place : ils sont
    // idempotents (`IF NOT EXISTS`) et ne gênent personne. Mais plus rien ne
    // dépend d'eux, et `tests/schema-neuf.test.js` crie si les deux
    // divergent.
    {
        nom: "fondations",
        sql: [
            // ── LE COMPTE ────────────────────────────────────────────────
            // Repris de scripts/init-utilisateurs.js. Tout part d'ici :
            // `workspaces.agence_id`, `samii_conversations.user_id` et
            // `publications.auteur_id` pointent dessus.
            `CREATE TABLE IF NOT EXISTS utilisateurs (
                id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
                nom TEXT, prenom TEXT,
                email TEXT UNIQUE NOT NULL,
                telephone TEXT,
                password_hash TEXT NOT NULL,
                type_compte TEXT DEFAULT 'client',
                metier TEXT,
                role TEXT DEFAULT 'owner',
                statut_acces TEXT DEFAULT 'actif',
                email_verifie BOOLEAN DEFAULT false,
                token_verification TEXT, token_expire_le TIMESTAMP,
                token_reset_password TEXT, token_reset_expire_le TIMESTAMP,
                bio_vitrine TEXT, photo_profil_url TEXT,
                langue_preferee TEXT DEFAULT 'fr',
                pays TEXT,
                abonnement TEXT DEFAULT 'gratuit',
                grade_actuel TEXT DEFAULT 'Soldat',
                score_grade INTEGER DEFAULT 0,
                temps_total_minutes INTEGER DEFAULT 0,
                nb_achats INTEGER DEFAULT 0,
                nb_posts_valides INTEGER DEFAULT 0,
                code_parrainage TEXT, parraine_par TEXT,
                last_login DATE,
                actif BOOLEAN DEFAULT true,
                created_at TIMESTAMP DEFAULT NOW()
            )`,

            // ── LE QG ────────────────────────────────────────────────────
            //
            // ⚠️ LES COLONNES DE `scripts/alter-workspaces.js` SONT ICI, PAS
            // AILLEURS. C'était le défaut le plus coûteux : `init-db.js` créait
            // sept colonnes, le code en attendait vingt et une, et les quatorze
            // autres n'arrivaient que si quelqu'un pensait à lancer un second
            // script. Sans `owner`, la création d'un QG échouait en silence.
            `CREATE TABLE IF NOT EXISTS workspaces (
                id TEXT PRIMARY KEY,
                nom TEXT NOT NULL,
                owner_email TEXT NOT NULL,
                owner TEXT,
                metier TEXT, pays TEXT,
                devise TEXT DEFAULT 'DZD',
                description TEXT, logo TEXT,
                statut TEXT DEFAULT 'actif',
                langue TEXT DEFAULT 'fr',
                timezone TEXT DEFAULT 'Africa/Algiers',
                agence_id TEXT REFERENCES utilisateurs(id),
                agence_statut TEXT DEFAULT 'actif',
                samii TEXT, coffre TEXT, missions TEXT, automatisations TEXT,
                meta_page_id TEXT, meta_access_token TEXT, meta_ad_account_id TEXT,
                created_at TIMESTAMP DEFAULT NOW(),
                updated_at TIMESTAMP DEFAULT NOW()
            )`,

            // Repris de scripts/init-db.js.
            `CREATE TABLE IF NOT EXISTS produits (
                id SERIAL PRIMARY KEY,
                workspace_id TEXT REFERENCES workspaces(id),
                nom TEXT NOT NULL, description TEXT,
                prix NUMERIC NOT NULL,
                stock INTEGER DEFAULT 0,
                photo_url TEXT,
                actif BOOLEAN DEFAULT true,
                created_at TIMESTAMP DEFAULT NOW()
            )`,

            // ── LE FONDATEUR ─────────────────────────────────────────────
            // Repris de scripts/init-admin.js. Sans elle, `/admin/setup`
            // répondait « Erreur serveur » sur une base neuve : personne ne
            // pouvait ouvrir l'administration d'un déploiement tout frais.
            `CREATE TABLE IF NOT EXISTS admin_comptes (
                id SERIAL PRIMARY KEY,
                email TEXT UNIQUE NOT NULL,
                password_hash TEXT NOT NULL,
                created_at TIMESTAMP DEFAULT NOW()
            )`,

            // ── LA MÉMOIRE DES DEUX CHATS ────────────────────────────────
            //
            // Repris de scripts/init-memoire-samii.js. C'est la table que le
            // chat public ET le chat du QG partagent — un seul SAMII, une
            // seule mémoire. Absente, le chat répondait quand même et ne
            // gardait rien : l'erreur partait dans un catch.
            //
            // `session_ref` et son index sont ajoutés plus bas par le bloc
            // « mémoire de SAMII », qui échouait jusqu'ici faute de table.
            `CREATE TABLE IF NOT EXISTS samii_conversations (
                id SERIAL PRIMARY KEY,
                user_id TEXT REFERENCES utilisateurs(id),
                role TEXT, contenu TEXT, source TEXT,
                created_at TIMESTAMP DEFAULT NOW()
            )`,

            // Repris de scripts/create-prospects-vitrine.js — le chat public
            // y dépose un email ou un téléphone laissé en conversation.
            `CREATE TABLE IF NOT EXISTS prospects_vitrine (
                id BIGSERIAL PRIMARY KEY,
                email TEXT, telephone TEXT, message TEXT,
                langue TEXT DEFAULT 'fr', ip TEXT,
                traite BOOLEAN DEFAULT FALSE,
                created_at TIMESTAMPTZ DEFAULT NOW()
            )`,

            // Repris de scripts/init-community.js. `publications_enregistrees`
            // est créée plus bas par ce même fichier et la référence : sans
            // celle-ci, les deux échouaient ensemble.
            `CREATE TABLE IF NOT EXISTS publications (
                id SERIAL PRIMARY KEY,
                auteur_id TEXT REFERENCES utilisateurs(id),
                contenu TEXT, image_url TEXT,
                type TEXT DEFAULT 'texte',
                epingle BOOLEAN DEFAULT false,
                created_at TIMESTAMP DEFAULT NOW()
            )`,

            // ── LE COMMERCE ──────────────────────────────────────────────
            //
            // Reprises de scripts/init-all.js — les trois que le QG et le chat
            // lisent à chaque tour. Ce sont exactement celles que la panne
            // d'ordre faisait disparaître en silence.
            `CREATE TABLE IF NOT EXISTS commandes (
                id TEXT PRIMARY KEY,
                workspace_id TEXT REFERENCES workspaces(id),
                nom_client TEXT, telephone TEXT, email TEXT,
                adresse TEXT, pays TEXT, ville TEXT,
                produit TEXT,
                montant NUMERIC DEFAULT 0,
                devise TEXT DEFAULT 'DZD',
                statut TEXT DEFAULT 'en attente',
                source TEXT DEFAULT 'telegram',
                canal_origine TEXT, numero_suivi TEXT,
                transporteur TEXT, dernier_statut_suivi TEXT,
                date_commande TIMESTAMP DEFAULT NOW()
            )`,
            `CREATE TABLE IF NOT EXISTS clients (
                id SERIAL PRIMARY KEY,
                workspace_id TEXT REFERENCES workspaces(id),
                nom TEXT, telephone TEXT, pays TEXT, ville TEXT,
                total_commandes INTEGER DEFAULT 0,
                total_depense NUMERIC DEFAULT 0,
                devise TEXT DEFAULT 'DZD',
                statut TEXT DEFAULT 'normal',
                created_at TIMESTAMP DEFAULT NOW()
            )`,
            `CREATE TABLE IF NOT EXISTS rendez_vous (
                id SERIAL PRIMARY KEY,
                workspace_id TEXT REFERENCES workspaces(id),
                client_nom TEXT, client_telephone TEXT,
                motif TEXT, date_rdv TIMESTAMP,
                statut TEXT DEFAULT 'en_attente',
                source TEXT DEFAULT 'telegram',
                created_at TIMESTAMP DEFAULT NOW()
            )`,
            // ── LES COLONNES DE COMPTE QUE PERSONNE N'AJOUTAIT ───────────
            //
            // Quatorze colonnes de `utilisateurs` que le code lit et qu'aucun
            // script ne créait. Relevées en balayant le projet, puis vérifiées
            // une par une contre une base neuve.
            //
            // Elles se répartissent en quatre familles, et chacune casse une
            // page entière quand elle manque : la vitrine personnelle
            // (sous-domaine, bannière, thème), la vérification de compte, les
            // pixels publicitaires, et le suivi de l'académie.
            `ALTER TABLE utilisateurs
                ADD COLUMN IF NOT EXISTS sous_domaine TEXT,
                ADD COLUMN IF NOT EXISTS banniere_url TEXT,
                ADD COLUMN IF NOT EXISTS vitrine_theme TEXT,
                ADD COLUMN IF NOT EXISTS vitrine_grille TEXT,
                ADD COLUMN IF NOT EXISTS verification_statut TEXT,
                ADD COLUMN IF NOT EXISTS verification_document_url TEXT,
                ADD COLUMN IF NOT EXISTS verification_note_admin TEXT,
                ADD COLUMN IF NOT EXISTS verification_soumis_le TIMESTAMP,
                ADD COLUMN IF NOT EXISTS pixel_meta TEXT,
                ADD COLUMN IF NOT EXISTS pixel_tiktok TEXT,
                ADD COLUMN IF NOT EXISTS pixel_google TEXT,
                ADD COLUMN IF NOT EXISTS parrainage_le TIMESTAMP,
                ADD COLUMN IF NOT EXISTS lecons_ecommerce_faites TEXT,
                ADD COLUMN IF NOT EXISTS statut_paiement_ccp TEXT`,

            // ── LE JOURNAL ───────────────────────────────────────────────
            // Repris de scripts/init-all.js. `workspaceService.listerParPertinence`
            // le lit pour classer les QG : absent, la liste des QG d'un
            // marchand tombait dans un catch et rendait vide.
            `CREATE TABLE IF NOT EXISTS journal (
                id SERIAL PRIMARY KEY,
                action TEXT, details TEXT,
                workspace_id TEXT, user_id TEXT,
                montant NUMERIC, ref_id TEXT,
                created_at TIMESTAMP DEFAULT NOW()
            )`,

            // ── LA QUESTION QUE POSE LE CENTRE D'ACTIVITÉ ────────────────
            //
            // « Qu'est-ce qui s'est passé chez MOI, le plus récent d'abord ».
            //
            // Mesuré avant de l'écrire : cette table n'avait AUCUN index en
            // dehors de sa clé primaire, alors que `missions_longues` et
            // `social_publications` ont chacune le leur. Elle grossit d'une
            // ligne à chaque commande, chaque paiement, chaque message —
            // indéfiniment, puisque rien ne la purge. Sans cet index, la page
            // la balaie en entier à chaque ouverture, et le ralentissement
            // arrive sans que rien ne le signale : la requête ne casse pas,
            // elle prend seulement de plus en plus de temps.
            //
            // `created_at DESC` dans l'index et pas seulement `workspace_id` :
            // la page trie toujours du plus récent au plus ancien, et sans
            // l'ordre dans l'index, Postgres retrouve vite les lignes du QG
            // puis les trie toutes quand même.
            `CREATE INDEX IF NOT EXISTS idx_journal_ws ON journal (workspace_id, created_at DESC)`,

            // ── LE FIL QUI RELIE LE CHAT AU TRAVAIL ──────────────────────
            //
            // « Chat → mission → activité → résultat → retour au Chat. »
            //
            // Ce retour n'existait pas : `missionsLongues.creer()` recevait le
            // contexte du tour et n'en gardait que le niveau, le palier et
            // l'audience. Une mission lancée depuis une conversation ne savait
            // plus de laquelle elle venait, et le Centre d'activité ne pouvait
            // donc pas proposer « ouvrir dans le Chat ».
            //
            // ── POURQUOI TROIS COLONNES ET PAS UNE ───────────────────────
            //
            // Le lien doit tenir aux TROIS bouts, sinon il se casse au premier
            // maillon manquant : la conversation doit savoir quel tour elle
            // porte, le journal doit savoir de quel tour vient sa ligne, et la
            // mission doit savoir d'où elle a été lancée. Une seule des trois
            // permettrait d'aller dans un sens et pas dans l'autre.
            //
            // La valeur est la MÊME partout : l'identifiant du tour, posé une
            // fois par `routes/api.js` au début du tour et transporté dans le
            // contexte. Pas de jointure à inventer, pas de table de liaison.
            //
            // Additif et rejouable, comme les treize colonnes de `workspaces`
            // au-dessus : `ADD COLUMN IF NOT EXISTS` sur une base qui tourne,
            // aucune donnée touchée, aucune colonne renommée.
            `ALTER TABLE journal ADD COLUMN IF NOT EXISTS conversation_id TEXT`,
            // ⚠️ LE TROISIÈME DE CE GROUPE N'EST PAS ICI, ET C'EST EXPRÈS.
            // `missions_longues` est créée par le bloc SUIVANT : son
            // `ADD COLUMN` vit donc là-bas, juste après son CREATE. Posé ici,
            // il s'exécutait AVANT la naissance de la table — sans effet sur
            // une base qui tourne (la colonne y était déjà), mais sur une base
            // neuve il échouait et la colonne manquait POUR TOUJOURS.
            // Mesuré le 2026-09-30 : c'était le seul échec du démarrage sur
            // une base vierge, et `services/missionsLongues.js` INSÈRE dans
            // cette colonne — toute mission lancée échouait.
            `ALTER TABLE samii_conversations ADD COLUMN IF NOT EXISTS tour_id TEXT`,
            // Retrouver toutes les traces d'un tour — c'est la requête du
            // bouton « ouvrir dans le Chat », dans l'autre sens.
            `CREATE INDEX IF NOT EXISTS idx_journal_tour ON journal (conversation_id) WHERE conversation_id IS NOT NULL`,

            // ── LES COLONNES QUE PERSONNE N'AJOUTAIT ─────────────────────
            //
            // TREIZE COLONNES DE `workspaces` QUE LE CODE LIT ET QU'AUCUN
            // SCRIPT NE CRÉAIT. Relevées en balayant tous les `SELECT … FROM
            // workspaces` et `UPDATE workspaces SET …` du projet, puis
            // vérifiées une par une contre une base neuve — pas devinées.
            //
            // La plus coûteuse est `palier_abonnement` : `abonnementService`
            // l'écrit à chaque changement d'abonnement et la lit pour
            // décider du palier. Sur une base neuve, toute la facturation
            // répondait « column does not exist » dans un catch, et chaque
            // compte retombait sur « free ». Quelqu'un aurait payé sans rien
            // recevoir.
            //
            // Écrites en ALTER et non dans le CREATE au-dessus : une base
            // existante a déjà sa table, et c'est elle qu'il faut rattraper.
            `ALTER TABLE workspaces
                ADD COLUMN IF NOT EXISTS palier_abonnement TEXT DEFAULT 'free',
                ADD COLUMN IF NOT EXISTS messages_depassement_mois INTEGER DEFAULT 0,
                ADD COLUMN IF NOT EXISTS messages_depassement_reset_le DATE,
                ADD COLUMN IF NOT EXISTS confirmations_depassement_mois INTEGER DEFAULT 0,
                ADD COLUMN IF NOT EXISTS confirmations_depassement_reset_le DATE,
                ADD COLUMN IF NOT EXISTS griot_generation_du_mois INTEGER DEFAULT 0,
                ADD COLUMN IF NOT EXISTS griot_generation_reset_le DATE,
                ADD COLUMN IF NOT EXISTS latitude NUMERIC,
                ADD COLUMN IF NOT EXISTS longitude NUMERIC,
                ADD COLUMN IF NOT EXISTS rdv_config TEXT,
                ADD COLUMN IF NOT EXISTS shopify_shop_url TEXT,
                ADD COLUMN IF NOT EXISTS shopify_access_token TEXT,
                ADD COLUMN IF NOT EXISTS shopify_webhooks_actifs BOOLEAN DEFAULT false`,

            `CREATE TABLE IF NOT EXISTS annonces (
                id SERIAL PRIMARY KEY,
                titre TEXT NOT NULL, categorie TEXT,
                region_fournisseur TEXT, description TEXT,
                prix TEXT, devise TEXT DEFAULT 'DZD',
                photo_url TEXT, photos_urls TEXT, caracteristiques TEXT,
                type_vendeur TEXT, vendeur_id TEXT, vendeur_nom TEXT,
                ville TEXT, pays TEXT,
                vues INTEGER DEFAULT 0,
                actif BOOLEAN DEFAULT true,
                created_at TIMESTAMP DEFAULT NOW()
            )`,
        ],
    },

    // ══════════════════════════════════════════════════════════════════════
    // LES MISSIONS LONGUES — ce qui survit à la requête et au redémarrage
    // ══════════════════════════════════════════════════════════════════════
    //
    // CE QU'ON AVAIT, ET POURQUOI ÇA NE SUFFISAIT PAS.
    //
    // `kernel/scheduler.js` enregistre des tâches cron au démarrage — mais
    // en MÉMOIRE, et sans notion d'instance : une tâche qui échoue est
    // écrite dans le journal puis oubliée. `kernel/state.js` est un objet
    // `{}` : tout disparaît au redémarrage. Aucune table de tâches.
    //
    // Le seul motif durable qui marchait déjà, c'est `social_publications` :
    // une ligne avec un statut, une date d'échéance, un compteur d'essais et
    // une erreur, qu'un cron reprend. La forme est juste. Elle ne savait
    // faire qu'une chose : publier.
    //
    // Cette table est le MÊME motif, rendu générique — et elle ne remplace
    // pas l'autre : les publications continuent sur leur rail éprouvé.
    //
    // ── CE QUI REND LA REPRISE RÉELLE ─────────────────────────────────────
    //
    // Trois colonnes, et chacune répond à une panne précise :
    //
    //   etape         où on en est. Une mission avance d'UN cran par
    //                 battement, et le cran est écrit en base avant le
    //                 suivant. Redémarrage entre deux crans : on reprend au
    //                 bon endroit, sans refaire ce qui est fait.
    //
    //   verrou_jusqu  qui la tient, et jusqu'à quand. Deux processus ne
    //                 peuvent pas prendre la même mission. Et un processus
    //                 tué net ne la bloque pas pour toujours : le bail
    //                 expire tout seul, quelqu'un d'autre reprend.
    //
    //   expire_le     la fin, quoi qu'il arrive. Sans elle, une mission qui
    //                 se rate à chaque reprise tourne indéfiniment et
    //                 consomme à chaque battement.
    //
    // ── CE QUI N'EST PAS ICI ──────────────────────────────────────────────
    //
    // Aucun montant. `cout_actes` compte les ACTES réussis, pas le temps
    // passé : une mission qui tourne dix minutes sans rien produire ne doit
    // rien coûter. Le prix de chaque acte vit dans config/credits.js, et lui
    // seul le connaît.
    {
        nom: "missions longues",
        sql: [
            `CREATE TABLE IF NOT EXISTS missions_longues (
                id            BIGSERIAL PRIMARY KEY,
                -- Le propriétaire. Deux colonnes et pas une : le compte
                -- possède la mission, le QG dit sur quoi elle travaille. Un
                -- marchand avec deux QG ne doit pas voir les missions de
                -- l'un depuis l'autre.
                user_id       TEXT,
                workspace_id  TEXT,
                -- L'identifiant de la mission dans config/agents.js. On ne
                -- recopie ni ses étapes ni ses permissions : elles vivent
                -- là-bas, et une copie ici aurait divergé.
                mission       TEXT NOT NULL,
                entree        JSONB NOT NULL DEFAULT '{}'::jsonb,
                -- Ce que le tour avait le droit de faire AU MOMENT DU
                -- LANCEMENT. Gelé exprès : une mission lancée en Maître ne
                -- doit pas continuer avec les droits d'aujourd'hui si
                -- l'abonnement a changé entre-temps, ni dans un sens ni dans
                -- l'autre.
                niveau        TEXT,
                palier        TEXT,
                audience      TEXT,
                etat          TEXT NOT NULL DEFAULT 'attente',
                etape         INTEGER NOT NULL DEFAULT 0,
                etapes_total  INTEGER NOT NULL DEFAULT 0,
                -- Ce que l'étape précédente a produit, pour la suivante.
                -- JAMAIS le contexte d'appel : un agent n'hérite pas des
                -- droits ni des secrets de son voisin (règle du chantier 8).
                passe         JSONB NOT NULL DEFAULT '{}'::jsonb,
                essais        INTEGER NOT NULL DEFAULT 0,
                erreur        TEXT,
                resultat      JSONB,
                -- Les actes RÉUSSIS, pour la facturation. Pas le temps passé.
                cout_actes    JSONB NOT NULL DEFAULT '[]'::jsonb,
                facturee      BOOLEAN NOT NULL DEFAULT false,
                trace         JSONB NOT NULL DEFAULT '[]'::jsonb,
                verrou_jusqu  TIMESTAMPTZ,
                verrou_par    TEXT,
                prochaine_le  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                expire_le     TIMESTAMPTZ,
                created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                debut_le      TIMESTAMPTZ,
                fin_le        TIMESTAMPTZ
            )`,
            // L'index que le battement interroge à chaque passage : les
            // missions dues, non verrouillées. Sans lui, chaque battement
            // balaierait toute la table, y compris les missions terminées.
            `CREATE INDEX IF NOT EXISTS idx_ml_dues
                ON missions_longues (etat, prochaine_le)
                WHERE etat IN ('attente', 'en_cours')`,
            `CREATE INDEX IF NOT EXISTS idx_ml_proprietaire
                ON missions_longues (user_id, created_at DESC)`,
            // ── D'OÙ CETTE MISSION A ÉTÉ LANCÉE ──────────────────────────
            //
            // L'identifiant du tour de conversation. Il complète le trio
            // `journal.conversation_id` / `samii_conversations.tour_id`, dont
            // les deux autres membres sont posés dans le bloc des fondations,
            // avec l'explication du maillon.
            //
            // IL EST ICI, ET PAS LÀ-BAS, POUR UNE RAISON MESURÉE. Placé dans
            // les fondations, il s'exécutait avant le CREATE ci-dessus : sur
            // une base neuve, l'ALTER échouait et la colonne n'arrivait
            // jamais. `services/missionsLongues.js` l'écrit et la relit, donc
            // chaque lancement de mission échouait — et seulement sur une base
            // recréée, jamais sur celle qui tourne.
            //
            // Il reste un ALTER plutôt qu'une colonne du CREATE : c'est ce qui
            // l'ajoute aux bases qui existent déjà, où le CREATE ne fait rien.
            `ALTER TABLE missions_longues ADD COLUMN IF NOT EXISTS conversation_id TEXT`,
        ],
    },

    // ── LES RECHARGES DE CRÉDITS SAMII ───────────────────────────────────
    //
    // POURQUOI CETTE TABLE EXISTE, ALORS QUE LE SOLDE VIT AILLEURS.
    //
    // Le solde est une somme de mouvements dans portefeuille_mouvements, et
    // il le reste : rien n'est recopié ici. Cette table ne sert qu'à une
    // chose — savoir si un paiement a DÉJÀ été crédité.
    //
    // Un webhook de paiement se rejoue. Chargily réessaie quand notre réponse
    // tarde, et il a raison de le faire. Sans une trace unique par paiement,
    // le second passage recréditerait la somme entière : de l'argent qu'on
    // donne sans l'avoir encaissé, et que rien ne signale.
    //
    // `checkout_id UNIQUE` porte cette garantie au niveau de la base, pas
    // dans le code : deux webhooks simultanés ne peuvent pas passer tous les
    // deux le contrôle, quelle que soit la façon dont le code est écrit.
    {
        nom: "recharges de crédits SAMII",
        sql: [
            `CREATE TABLE IF NOT EXISTS recharges_samii (
                id            BIGSERIAL PRIMARY KEY,
                -- TEXT : un identifiant d'utilisateur est un UUID dans cette
                -- base, pas un entier. La table apps a fait l'erreur inverse
                -- et n'a jamais pu servir depuis sa création.
                user_id       TEXT NOT NULL,
                checkout_id   TEXT NOT NULL UNIQUE,
                -- Le montant vendu, en dollars : c'est l'unité de compte.
                montant_usd   NUMERIC(12,4) NOT NULL,
                -- Et ce que la personne a réellement payé, dans SA monnaie,
                -- au taux du jour. Gardé pour pouvoir expliquer une facture
                -- six mois plus tard, quand le taux aura bougé.
                montant_paye  NUMERIC(14,2),
                devise_payee  TEXT,
                taux_applique NUMERIC(14,6),
                statut        TEXT NOT NULL DEFAULT 'en_attente',
                created_at    TIMESTAMP DEFAULT NOW(),
                credite_le    TIMESTAMP
            )`,
            `CREATE INDEX IF NOT EXISTS idx_recharges_samii_user ON recharges_samii(user_id, created_at DESC)`,
        ],
    },
    {
        nom: "applications tierces",
        sql: [
            `CREATE TABLE IF NOT EXISTS apps (
                id                BIGSERIAL PRIMARY KEY,
                slug              TEXT NOT NULL UNIQUE,
                -- TEXT et non BIGINT : un identifiant d'utilisateur est un
                -- UUID dans cette base (6e1f196b-a0cd-…). Déclaré en BIGINT,
                -- ce champ faisait échouer TOUTE requête sur /apps avec
                -- « invalid input syntax for type bigint » — la table n'a
                -- jamais pu servir depuis sa création.
                developpeur_id    TEXT NOT NULL,
                nom               TEXT NOT NULL,
                description       TEXT NOT NULL DEFAULT '',
                url_site          TEXT,
                webhook_url       TEXT,
                portees_demandees TEXT[] NOT NULL DEFAULT '{}',
                statut            TEXT NOT NULL DEFAULT 'brouillon',
                created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW())`,
            `CREATE INDEX IF NOT EXISTS idx_apps_dev ON apps (developpeur_id)`,
            `CREATE INDEX IF NOT EXISTS idx_apps_statut ON apps (statut)`,
            `CREATE TABLE IF NOT EXISTS app_installations (
                id                BIGSERIAL PRIMARY KEY,
                app_id            BIGINT NOT NULL,
                workspace_id      TEXT NOT NULL,
                cle_id            BIGINT,
                portees_accordees TEXT[] NOT NULL DEFAULT '{}',
                actif             BOOLEAN NOT NULL DEFAULT TRUE,
                installee_le      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                revoquee_le       TIMESTAMPTZ,
                UNIQUE (app_id, workspace_id))`,
            `CREATE INDEX IF NOT EXISTS idx_install_ws ON app_installations (workspace_id) WHERE actif`,
            `CREATE INDEX IF NOT EXISTS idx_install_app ON app_installations (app_id)`,
        ],
    },
    {
        // Deux colonnes sur les espaces, et rien d'autre : un bac à sable est
        // un espace ordinaire. Lui donner ses propres tables aurait dupliqué
        // toute la logique métier — et un décor spécial ment toujours, tôt ou
        // tard, sur le comportement réel de la production.
        nom: "bac à sable",
        sql: [
            `ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS est_bac_a_sable BOOLEAN NOT NULL DEFAULT FALSE`,
            `ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS bac_decor TEXT`,
            `CREATE INDEX IF NOT EXISTS idx_ws_bac ON workspaces (owner) WHERE est_bac_a_sable`,
        ],
    },
    {
        nom: "API partenaires — clés, webhooks, journal",
        sql: [
            `CREATE TABLE IF NOT EXISTS api_cles (
                id             BIGSERIAL PRIMARY KEY,
                workspace_id   TEXT,
                agence_id      TEXT,
                nom            TEXT NOT NULL DEFAULT 'Clé API',
                cle_hash       TEXT NOT NULL UNIQUE,
                cle_prefixe    TEXT NOT NULL,
                actif          BOOLEAN NOT NULL DEFAULT TRUE,
                derniere_utilisation TIMESTAMPTZ,
                created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW())`,
            // Rattrapage : une première version ne connaissait que la portée
            // marchand. CREATE TABLE IF NOT EXISTS n'aurait rien corrigé.
            `ALTER TABLE api_cles ADD COLUMN IF NOT EXISTS agence_id TEXT`,
            `ALTER TABLE api_cles ALTER COLUMN workspace_id DROP NOT NULL`,
            // Sans valeur par défaut : un tableau vide DOIT vouloir dire
            // « clé d'avant le Policy Engine », donc accès complet — surtout
            // pas « clé sans aucun droit ».
            `ALTER TABLE api_cles ADD COLUMN IF NOT EXISTS portees TEXT[]`,
            `ALTER TABLE api_cles ADD COLUMN IF NOT EXISTS installation_id BIGINT`,
            `DO $$ BEGIN
                ALTER TABLE api_cles ADD CONSTRAINT api_cles_portee CHECK (
                    (workspace_id IS NOT NULL AND agence_id IS NULL)
                 OR (workspace_id IS NULL AND agence_id IS NOT NULL));
             EXCEPTION WHEN duplicate_object THEN NULL; END $$`,
            `CREATE INDEX IF NOT EXISTS idx_api_cles_hash ON api_cles (cle_hash) WHERE actif`,
            `CREATE INDEX IF NOT EXISTS idx_api_cles_ws ON api_cles (workspace_id)`,
            `CREATE INDEX IF NOT EXISTS idx_api_cles_agence ON api_cles (agence_id)`,

            `CREATE TABLE IF NOT EXISTS webhooks_sortants (
                id            BIGSERIAL PRIMARY KEY,
                workspace_id  TEXT,
                agence_id     TEXT,
                url           TEXT NOT NULL,
                evenements    TEXT[] NOT NULL DEFAULT '{}',
                secret        TEXT NOT NULL,
                actif         BOOLEAN NOT NULL DEFAULT TRUE,
                dernier_essai TIMESTAMPTZ,
                dernier_statut INTEGER,
                echecs        INTEGER NOT NULL DEFAULT 0,
                created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW())`,
            `ALTER TABLE webhooks_sortants ADD COLUMN IF NOT EXISTS agence_id TEXT`,
            `ALTER TABLE webhooks_sortants ALTER COLUMN workspace_id DROP NOT NULL`,
            `DO $$ BEGIN
                ALTER TABLE webhooks_sortants ADD CONSTRAINT webhooks_portee CHECK (
                    (workspace_id IS NOT NULL AND agence_id IS NULL)
                 OR (workspace_id IS NULL AND agence_id IS NOT NULL));
             EXCEPTION WHEN duplicate_object THEN NULL; END $$`,
            `CREATE INDEX IF NOT EXISTS idx_webhooks_ws ON webhooks_sortants (workspace_id) WHERE actif`,
            `CREATE INDEX IF NOT EXISTS idx_webhooks_agence ON webhooks_sortants (agence_id) WHERE actif`,

            `CREATE TABLE IF NOT EXISTS api_journal (
                id           BIGSERIAL PRIMARY KEY,
                cle_id       BIGINT,
                workspace_id TEXT,
                agence_id    TEXT,
                methode      TEXT NOT NULL,
                chemin       TEXT NOT NULL,
                statut       INTEGER NOT NULL,
                portee       TEXT,
                refusee      BOOLEAN NOT NULL DEFAULT FALSE,
                ip           TEXT,
                created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW())`,
            `CREATE INDEX IF NOT EXISTS idx_api_journal_ws ON api_journal (workspace_id, created_at DESC)`,
            `CREATE INDEX IF NOT EXISTS idx_api_journal_cle ON api_journal (cle_id, created_at DESC)`,
        ],
    },
    {
        nom: "Académie — contrat et transactions",
        sql: [
            `CREATE TABLE IF NOT EXISTS academie_acceptations (
                id                SERIAL PRIMARY KEY,
                utilisateur_id    TEXT NOT NULL,
                role              TEXT NOT NULL,
                contrat_version   TEXT NOT NULL,
                empreinte_contrat TEXT NOT NULL,
                ip                TEXT,
                agent             TEXT,
                accepte_le        TIMESTAMPTZ NOT NULL DEFAULT now())`,
            `CREATE INDEX IF NOT EXISTS idx_academie_acceptations_user
                ON academie_acceptations (utilisateur_id, contrat_version)`,
            `CREATE TABLE IF NOT EXISTS academie_transactions (
                id              SERIAL PRIMARY KEY,
                reference       TEXT UNIQUE NOT NULL,
                type            TEXT NOT NULL,
                app_id          INTEGER,
                vendeur_id      TEXT NOT NULL,
                acheteur_id     TEXT NOT NULL,
                workspace_id    TEXT,
                montant_brut    NUMERIC(12,2) NOT NULL,
                devise          TEXT NOT NULL DEFAULT 'USD',
                taux_commission NUMERIC(6,4) NOT NULL,
                commission      NUMERIC(12,2) NOT NULL,
                net_vendeur     NUMERIC(12,2) NOT NULL,
                statut          TEXT NOT NULL DEFAULT 'en_attente',
                detail          TEXT,
                created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
                encaissee_le    TIMESTAMPTZ,
                reversee_le     TIMESTAMPTZ)`,
            `CREATE INDEX IF NOT EXISTS idx_academie_tx_vendeur ON academie_transactions (vendeur_id, statut)`,
            `CREATE INDEX IF NOT EXISTS idx_academie_tx_statut ON academie_transactions (statut, created_at DESC)`,
        ],
    },
    {
        // Les besoins publiés par les marchands, et les réponses des
        // développeurs. C'est par eux que la place se remplit : une vitrine
        // pleine de demandes attire plus un développeur qu'une vitrine pleine
        // d'offres déjà faites — c'est du travail qui l'attend.
        nom: "besoins des marchands",
        sql: [
            `CREATE TABLE IF NOT EXISTS besoins (
                id           BIGSERIAL PRIMARY KEY,
                reference    TEXT UNIQUE NOT NULL,
                auteur_id    TEXT NOT NULL,
                workspace_id TEXT,
                titre        TEXT NOT NULL,
                description  TEXT NOT NULL DEFAULT '',
                metier       TEXT,
                budget_min   NUMERIC(12,2),
                budget_max   NUMERIC(12,2),
                devise       TEXT NOT NULL DEFAULT 'USD',
                -- ouvert : visible et ouvert aux réponses
                -- attribue : le marchand a choisi quelqu'un
                -- clos : plus d'actualité
                statut       TEXT NOT NULL DEFAULT 'ouvert',
                created_at   TIMESTAMPTZ NOT NULL DEFAULT now())`,
            `CREATE INDEX IF NOT EXISTS idx_besoins_statut ON besoins (statut, created_at DESC)`,
            `CREATE INDEX IF NOT EXISTS idx_besoins_metier ON besoins (metier) WHERE statut = 'ouvert'`,
            `CREATE INDEX IF NOT EXISTS idx_besoins_auteur ON besoins (auteur_id)`,

            `CREATE TABLE IF NOT EXISTS besoin_reponses (
                id           BIGSERIAL PRIMARY KEY,
                besoin_id    BIGINT NOT NULL,
                auteur_id    TEXT NOT NULL,
                message      TEXT NOT NULL,
                prix         NUMERIC(12,2),
                devise       TEXT NOT NULL DEFAULT 'USD',
                delai_jours  INTEGER,
                statut       TEXT NOT NULL DEFAULT 'proposee',
                created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
                -- Un développeur répond une fois par besoin : il modifie sa
                -- proposition plutôt que d'en empiler cinq.
                UNIQUE (besoin_id, auteur_id))`,
            `CREATE INDEX IF NOT EXISTS idx_reponses_besoin ON besoin_reponses (besoin_id, created_at DESC)`,
            `CREATE INDEX IF NOT EXISTS idx_reponses_auteur ON besoin_reponses (auteur_id)`,
        ],
    },
    {
        // Les tendances vidéo relevées chez les plateformes. Le cache est
        // partagé par marché, pas par marchand : les tendances d'un marché ne
        // sont pas une donnée personnelle, et l'API YouTube ne donne que
        // 10 000 unités par jour — une recherche en coûte 100. Sans partage,
        // soixante clics le même matin éteignent la fonctionnalité pour tout
        // le monde jusqu'à minuit.
        nom: "tendances vidéo",
        sql: [
            `CREATE TABLE IF NOT EXISTS tendances_video_cache (
                id          BIGSERIAL PRIMARY KEY,
                cle         TEXT NOT NULL,
                resultats   JSONB NOT NULL DEFAULT '[]',
                created_at  TIMESTAMPTZ NOT NULL DEFAULT now())`,
            `CREATE INDEX IF NOT EXISTS idx_tendances_cle ON tendances_video_cache (cle, created_at DESC)`,

            // Une source externe se branche ici, sans redéploiement et sans
            // qu'un scraper n'entre dans le dépôt : une URL, un en-tête, et la
            // correspondance entre leurs champs et les nôtres.
            `CREATE TABLE IF NOT EXISTS tendances_video_sources (
                id           BIGSERIAL PRIMARY KEY,
                nom          TEXT NOT NULL,
                workspace_id TEXT,
                url          TEXT NOT NULL,
                entete       JSONB NOT NULL DEFAULT '{}',
                chemin       TEXT NOT NULL DEFAULT '',
                champs       JSONB NOT NULL DEFAULT '{}',
                actif        BOOLEAN NOT NULL DEFAULT TRUE,
                created_at   TIMESTAMPTZ NOT NULL DEFAULT now())`,
            `CREATE INDEX IF NOT EXISTS idx_tendances_src ON tendances_video_sources (actif, workspace_id)`,
        ],
    },
    {
        nom: "portefeuille",
        sql: [
            `CREATE TABLE IF NOT EXISTS portefeuille_mouvements (
                id              BIGSERIAL PRIMARY KEY,
                operation       TEXT NOT NULL,
                compte          TEXT NOT NULL,
                poche           TEXT NOT NULL,
                sens            SMALLINT NOT NULL CHECK (sens IN (-1, 1)),
                montant         NUMERIC(14,2) NOT NULL CHECK (montant > 0),
                devise          TEXT NOT NULL,
                type            TEXT NOT NULL,
                transaction_ref TEXT,
                rail            TEXT,
                detail          TEXT,
                created_at      TIMESTAMPTZ NOT NULL DEFAULT now())`,
            `CREATE INDEX IF NOT EXISTS idx_pf_solde ON portefeuille_mouvements (compte, devise, poche)`,
            `CREATE INDEX IF NOT EXISTS idx_pf_operation ON portefeuille_mouvements (operation)`,
            `CREATE INDEX IF NOT EXISTS idx_pf_transaction ON portefeuille_mouvements (transaction_ref)`,
            `CREATE TABLE IF NOT EXISTS portefeuille_retraits (
                id          BIGSERIAL PRIMARY KEY,
                reference   TEXT UNIQUE NOT NULL,
                compte      TEXT NOT NULL,
                montant     NUMERIC(14,2) NOT NULL CHECK (montant > 0),
                devise      TEXT NOT NULL,
                rail        TEXT NOT NULL,
                destination TEXT,
                statut      TEXT NOT NULL DEFAULT 'demande',
                created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
                traite_le   TIMESTAMPTZ)`,
            `CREATE INDEX IF NOT EXISTS idx_pf_retraits_statut ON portefeuille_retraits (statut, created_at)`,
            `CREATE INDEX IF NOT EXISTS idx_pf_retraits_compte ON portefeuille_retraits (compte)`,
        ],
    },
    {
        // ── LA TABLE QUI REND SAMII MUETTE ───────────────────────────────
        //
        // `services/connaissances.js` lit `samii_connaissances` à CHAQUE
        // conversation. Aucun fichier de ce dépôt ne la crée : elle
        // n'existait que dans la base de production, posée à la main un
        // jour, et `scripts/securiser-rls.js` se contente de la citer.
        //
        // Sur une base qui ne l'a jamais eue, la conséquence n'est pas
        // « une fonctionnalité en moins » : `POST /api/chat` lève, tombe
        // dans son `catch`, et répond « SAMII démarre. Réessaie dans
        // quelques instants. » — à chaque message, pour toujours. Le chat
        // écrit et la bulle Jarvis sont morts ensemble, sans un mot qui
        // dise pourquoi.
        //
        // Observé pendant la vérification : la bulle a répondu exactement
        // cette phrase, et le journal du serveur disait
        // `relation "samii_connaissances" does not exist`.
        //
        // Les colonnes reprennent celles que `connaissances.js` écrit et
        // relit, sans en inventer une de plus.
        // ── TROIS AUTRES, TROUVÉES PAR LE MÊME CONTRÔLE ──────────────────
        //
        // Une fois `samii_connaissances` réparée, le démarrage sur base vide
        // a nommé trois manques de plus. Tous du même genre : lus par le
        // code, créés nulle part.
        //
        //   `discussions` (+ ses deux tables sœurs)  — le bloc « communautés
        //      partenaires » de ce fichier fait un ALTER dessus. Sur une base
        //      neuve cet ALTER échoue, donc la colonne `communaute` n'existe
        //      pas, donc le cloisonnement entre communautés — celui qui
        //      empêche une membre de chez elle de lire NOTRE salle générale —
        //      n'est pas en place. Une table absente devient ici un trou de
        //      sécurité, pas seulement une page morte.
        //
        //   `utilisateurs.workspace_boutique_id` — lue par vitrine-page,
        //      marketplace, settings et admin.
        //
        //   `utilisateurs.memoire` — lue et écrite à chaque conversation par
        //      `memoireUtilisateur`. Sans elle, SAMII n'apprend rien de
        //      personne, en silence.
        //
        // Les colonnes reprennent celles que les requêtes existantes écrivent
        // et relisent, sans en inventer.
        nom: "salons de discussion",
        sql: [
            `CREATE TABLE IF NOT EXISTS discussions (
                id         BIGSERIAL PRIMARY KEY,
                type       TEXT NOT NULL DEFAULT 'general',
                nom        TEXT,
                created_by TEXT,
                communaute TEXT DEFAULT 'samii',
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`,
            `CREATE TABLE IF NOT EXISTS discussion_membres (
                id            BIGSERIAL PRIMARY KEY,
                discussion_id BIGINT NOT NULL REFERENCES discussions(id) ON DELETE CASCADE,
                user_id       TEXT NOT NULL,
                role          TEXT DEFAULT 'membre',
                created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                UNIQUE (discussion_id, user_id))`,
            `CREATE TABLE IF NOT EXISTS discussion_messages (
                id            BIGSERIAL PRIMARY KEY,
                discussion_id BIGINT NOT NULL REFERENCES discussions(id) ON DELETE CASCADE,
                expediteur_id TEXT,
                contenu       TEXT,
                type          TEXT DEFAULT 'texte',
                media_url     TEXT,
                nom_auteur    TEXT,
                est_ia        BOOLEAN NOT NULL DEFAULT FALSE,
                created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW())`,
            `CREATE INDEX IF NOT EXISTS idx_disc_messages ON discussion_messages (discussion_id, created_at DESC)`,
            `CREATE INDEX IF NOT EXISTS idx_disc_membres ON discussion_membres (user_id)`,
        ],
    },
    {
        // ── Les communautés partenaires ──────────────────────────────────
        // Une créatrice amène son public sous sa marque. Sans ces deux
        // colonnes, « chez elle » n'existe qu'en apparence : le fil des
        // publications était commun aux deux communautés, et le QG de ses
        // membres était le nôtre dès que leur session se vidait.
        nom: "communautés partenaires",
        sql: [
            // À quelle communauté appartient une publication. Le défaut
            // « samii » range l'existant chez nous, ce qui est exact : tout
            // ce qui a été publié jusqu'ici l'a été dans la maison.
            `ALTER TABLE publications ADD COLUMN IF NOT EXISTS communaute TEXT DEFAULT 'samii'`,
            `CREATE INDEX IF NOT EXISTS idx_publications_communaute ON publications (communaute, created_at DESC)`,
            // D'où vient un compte. La session le savait déjà, mais une
            // session se vide : quelqu'un inscrit chez une partenaire qui
            // ferme son téléphone et revient trois jours plus tard
            // retrouvait NOTRE QG, notre marque et nos quatorze modules.
            `ALTER TABLE utilisateurs ADD COLUMN IF NOT EXISTS communaute TEXT DEFAULT 'samii'`,
            // Les discussions. Sans cette colonne, « les groupes à rejoindre »
            // listait TOUS les groupes de la base : ses membres voyaient les
            // nôtres, pouvaient les rejoindre et lire nos conversations. Ce
            // n'est pas une fuite de marque, c'est une fuite de messages.
            `ALTER TABLE discussions ADD COLUMN IF NOT EXISTS communaute TEXT DEFAULT 'samii'`,
            `CREATE INDEX IF NOT EXISTS idx_discussions_communaute ON discussions (communaute, type)`,
        ],
    },
    {
        // ── LE THÈME CHOISI À L'INSCRIPTION ──────────────────────────────
        //
        // Trouvé en montant une base neuve : `POST /register` écrit
        // `theme_visuel`, et AUCUN fichier de ce dépôt ne crée cette
        // colonne. Elle n'existe en production que parce qu'on l'y a ajoutée
        // à la main, un jour, sans le noter nulle part.
        //
        // Conséquence : le jour où l'on repart d'une base vide — une
        // deuxième partenaire, une restauration, un environnement de test —
        // la toute première inscription répond « Erreur serveur. Réessayez. »
        // et personne ne peut créer de compte. Le code est bon, c'est la
        // base qui ne l'a jamais suivi.
        //
        // Le défaut « strategiste » est celui que `POST /register` applique
        // déjà quand le thème demandé n'est pas débloqué.
        nom: "thème visuel du compte",
        sql: [
            `ALTER TABLE utilisateurs ADD COLUMN IF NOT EXISTS theme_visuel TEXT DEFAULT 'strategiste'`,
        ],
    },
    {
        // ── LA MÊME OMISSION, UN CRAN PLUS LOIN ──────────────────────────
        //
        // `workspaces.auto_post_config` n'est créée nulle part au démarrage :
        // seul `scripts/verif-securite-tables.js` la pose, et ce script est
        // lancé à la main. Sur une base qui ne l'a jamais vu passer,
        // `GET /autopost` interroge une colonne absente et tombe.
        //
        // Trouvé pendant la vérification : sur la base d'essai, cette page
        // ne renvoyait pas une erreur — elle arrêtait le serveur entier.
        // Le filet à promesses d'`index.js` empêche désormais l'arrêt ; ce
        // bloc-ci empêche l'erreur elle-même.
        nom: "réglage de publication automatique",
        sql: [
            `ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS auto_post_config JSONB`,
        ],
    },
    {
        nom: "colonnes du compte",
        sql: [
            // L'espace boutique rattaché au compte. TEXT : `workspaces.id`
            // est un TEXT dans cette base, pas un entier.
            `ALTER TABLE utilisateurs ADD COLUMN IF NOT EXISTS workspace_boutique_id TEXT`,
            // JSONB : `memoireUtilisateur` y écrit un objet entier via
            // `JSON.stringify` et le relit tel quel.
            `ALTER TABLE utilisateurs ADD COLUMN IF NOT EXISTS memoire JSONB`,
            // Les réglages permanents que SAMII applique à CHAQUE
            // conversation. Lue par `memoireUtilisateur` et `/api/directives`.
            `ALTER TABLE utilisateurs ADD COLUMN IF NOT EXISTS directives_permanentes TEXT`,
            // ── LE QG OÙ L'ON VEUT ATTERRIR ──────────────────────────────
            //
            // Quelqu'un qui possède plusieurs boutiques doit pouvoir DIRE
            // laquelle est la sienne. Sans cette colonne, la connexion devait
            // deviner, et aucune heuristique ne devine juste :
            //
            //   par `updated_at`      → tombait sur « Ma Boutique Test »,
            //                           vide, jamais utilisée
            //   par dernière activité → deux boutiques à égalité le même
            //                           jour, départagées au hasard
            //
            // Un choix écrit n'est pas une devinette. Vide, on retombe sur le
            // tri par activité (voir workspaceService.ORDRE_QG), qui reste le
            // meilleur défaut pour qui n'a jamais choisi.
            `ALTER TABLE utilisateurs ADD COLUMN IF NOT EXISTS qg_principal TEXT`,

            // ══════════════════════════════════════════════════════════════
            // TROUVÉ EN FAISANT PASSER UNE VRAIE COMMANDE, PAS EN RELISANT
            // ══════════════════════════════════════════════════════════════
            //
            // Base neuve, `npm run fondations`, serveur lancé, vrai webhook
            // WhatsApp entrant, l'outil `passer_commande` réellement appelé.
            // Résultat dans les journaux :
            //
            //   ❌ CommerceEngine.createOrderFromChat :
            //      column "contact_id" of relation "commandes" does not exist
            //
            // AUCUN CLIENT NE POUVAIT COMMANDER SUR UNE INSTALLATION NEUVE.
            // La suite de tests ne pouvait pas le voir : elle ne fait pas
            // passer de commande à travers la vraie base.
            //
            // `contact_id` porte le numéro WhatsApp ou l'identifiant Telegram
            // du client. Sans lui, `commerceEngine` échoue à l'écriture, et
            // `webhook-whatsapp.js` ne retrouve jamais la commande en attente
            // à confirmer — le « OUI » du client ne répond à rien.
            `ALTER TABLE commandes ADD COLUMN IF NOT EXISTS contact_id TEXT`,
            // Écrite par la confirmation client (webhook WhatsApp, boutons
            // Telegram) et lue par le suivi des dépassements de quota.
            `ALTER TABLE commandes ADD COLUMN IF NOT EXISTS confirme_le TIMESTAMP`,
            // `date_commande` existe déjà, mais six requêtes du projet trient
            // sur `created_at`. Deux noms pour la même idée, et c'est le
            // second qui manquait.
            `ALTER TABLE commandes ADD COLUMN IF NOT EXISTS created_at TIMESTAMP DEFAULT NOW()`,

            // ── LA MÉMOIRE DE CONVERSATION N'AVAIT PAS DE TABLE ───────────
            //
            // Même preuve, mêmes journaux, à chaque message reçu :
            //
            //   ❌ memory.get : relation "memoire_sessions" does not exist
            //   ❌ memory.set : relation "memoire_sessions" does not exist
            //
            // `brain/memory.js` la lit et l'écrit depuis toujours ; rien ne la
            // créait. L'échec est attrapé et seulement journalisé, donc SAMII
            // répondait quand même — en oubliant chaque phrase aussitôt dite.
            // Une panne qui ne casse rien et qui abîme tout.
            `CREATE TABLE IF NOT EXISTS memoire_sessions (
                session_key TEXT PRIMARY KEY,
                lang TEXT,
                history JSONB DEFAULT '[]'::jsonb,
                updated_at TIMESTAMP DEFAULT NOW()
            )`,

            // ── CE QU'UN TOUR A RÉELLEMENT COÛTÉ ─────────────────────────
            //
            // Une ligne par TOUR — un message et tout ce que SAMII fait pour
            // y répondre — pas par appel. C'est le tour qui a un sens
            // économique (« ce message a coûté tant ») ; une ligne par appel
            // ferait grossir la table cinq fois plus vite pour la même
            // information, et le détail part de toute façon dans `detail`.
            //
            // Cette table ne facture rien et n'est lue par aucun chemin
            // métier. Elle existe pour qu'une décision tarifaire repose un
            // jour sur des tokens réels plutôt que sur des tailles de prompt
            // converties à la louche.
            //
            // `complet` dit si TOUS les appels du tour ont rendu leurs tokens
            // ET si tous les modèles sont tarifés. Sans lui, une moyenne
            // calculée sur des tours partiels passerait pour une mesure.
            `CREATE TABLE IF NOT EXISTS consommation_ia (
                tour_id TEXT PRIMARY KEY,
                workspace_id TEXT,
                user_id TEXT,
                source TEXT,
                audience TEXT,
                niveau TEXT,
                auto BOOLEAN DEFAULT false,
                appels INTEGER DEFAULT 0,
                appels_mesures INTEGER DEFAULT 0,
                complet BOOLEAN DEFAULT false,
                tokens_entree INTEGER DEFAULT 0,
                tokens_sortie INTEGER DEFAULT 0,
                tokens_reflexion INTEGER DEFAULT 0,
                tokens_cache INTEGER DEFAULT 0,
                cout_google_usd NUMERIC(12,8) DEFAULT 0,
                cout_technique_usd NUMERIC(12,8) DEFAULT 0,
                modeles JSONB,
                detail JSONB,
                duree_ms INTEGER,
                created_at TIMESTAMP DEFAULT NOW()
            )`,
            `CREATE INDEX IF NOT EXISTS idx_conso_ia_quand ON consommation_ia (created_at DESC)`,
            `CREATE INDEX IF NOT EXISTS idx_conso_ia_qg ON consommation_ia (workspace_id, created_at DESC)`,
        ],
    },
    {
        // ── LA MÉMOIRE ET LES LOIS ───────────────────────────────────────
        //
        // Troisième couche révélée par le démarrage sur base vide. Comme les
        // précédentes : lues par le code, créées nulle part.
        //
        //   `samii_lois` — les lois souveraines que `brain/prompts/sovereign`
        //      charge au démarrage. Sans la table, SAMII tourne SANS ses
        //      règles de conduite et rien ne le dit à l'écran.
        //
        //   `projets_samii` + `samii_conversations.projet_id` — le classement
        //      des conversations par projet. Sans la colonne,
        //      `enregistrerTour` échoue à CHAQUE message : SAMII répond, puis
        //      oublie tout, sans que personne le remarque.
        //
        // La table des lois est créée VIDE : son contenu est une décision
        // éditoriale, pas une structure. Une base neuve démarre donc sans
        // lois plutôt qu'avec des lois inventées ici.
        nom: "mémoire de SAMII et lois souveraines",
        sql: [
            `CREATE TABLE IF NOT EXISTS samii_lois (
                id          BIGSERIAL PRIMARY KEY,
                numero      INTEGER,
                table_ref   TEXT,
                titre_table TEXT,
                titre_loi   TEXT,
                texte       TEXT,
                mots_cles   TEXT,
                actif       BOOLEAN NOT NULL DEFAULT TRUE,
                created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW())`,
            `CREATE INDEX IF NOT EXISTS idx_lois_actives ON samii_lois (numero, id) WHERE actif`,

            `CREATE TABLE IF NOT EXISTS projets_samii (
                id         BIGSERIAL PRIMARY KEY,
                user_id    TEXT NOT NULL,
                nom        TEXT NOT NULL DEFAULT 'Projet sans nom',
                archive    BOOLEAN NOT NULL DEFAULT FALSE,
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`,
            `CREATE INDEX IF NOT EXISTS idx_projets_user ON projets_samii (user_id, updated_at DESC) WHERE NOT archive`,

            // NULL = la conversation générale, hors projet. C'est ce que
            // `samiiMemoire` interroge avec `projet_id IS NULL`.
            `ALTER TABLE samii_conversations ADD COLUMN IF NOT EXISTS projet_id BIGINT`,
            // ── LA CONVERSATION D'AVANT LE COMPTE ────────────────────────
            //
            // `user_id` porte une clé étrangère vers `utilisateurs`. Le chat
            // public essayait d'y écrire « anon:<session> » : la base
            // refusait CHAQUE insertion, l'erreur était attrapée et écrite au
            // journal, et personne ne la lisait. Aucune conversation anonyme
            // n'a donc jamais été enregistrée — alors que le message de quota
            // promet « crée ton compte et je garde tout ce qu'on s'est dit ».
            //
            // On ne touche pas à la clé étrangère : elle protège les vraies
            // conversations. Les messages d'un visiteur ont leur propre
            // colonne, et `user_id` reste NULL jusqu'à ce qu'un compte les
            // réclame (services/samiiMemoire.js, rattacherConversationAnonyme).
            `ALTER TABLE samii_conversations ADD COLUMN IF NOT EXISTS session_ref TEXT`,
            `CREATE INDEX IF NOT EXISTS idx_conv_session ON samii_conversations (session_ref)`,
            `CREATE INDEX IF NOT EXISTS idx_conv_projet ON samii_conversations (user_id, projet_id)`,
        ],
    },
    {
        nom: "connaissances permanentes de SAMII",
        sql: [
            `CREATE TABLE IF NOT EXISTS samii_connaissances (
                id             BIGSERIAL PRIMARY KEY,
                user_id        TEXT NOT NULL,
                titre          TEXT,
                contenu_resume TEXT NOT NULL,
                fichier_url    TEXT,
                fichier_nom    TEXT,
                actif          BOOLEAN NOT NULL DEFAULT TRUE,
                created_at     TIMESTAMPTZ NOT NULL DEFAULT now())`,
            // La seule question posée à cette table : « qu'est-ce que ce
            // compte m'a appris, du plus récent au plus ancien ».
            `CREATE INDEX IF NOT EXISTS idx_connaissances_user
                ON samii_connaissances (user_id, created_at DESC) WHERE actif`,
        ],
    },
    {
        // ── CHAQUE MARKETPLACE CHEZ SOI ──────────────────────────────────
        //
        // « Tu lui mets une marketplace VIDE, sans nos colonnes, rattachée
        // aux comptes des membres et à leur profil. »
        //
        // La table `annonces` n'avait aucune notion de communauté. Sa
        // Marketplace aurait donc affiché nos 43 produits CJ, nos
        // fournisseurs importés et les annonces de tous les marchands de la
        // plateforme — exactement la fuite qu'on a déjà corrigée sur le fil,
        // les discussions et le classement, et qui revient à chaque table
        // qu'on n'a pas encore visitée.
        //
        // Le DEFAUT vaut 'samii' et le COALESCE range tout l'existant chez
        // nous : c'est exact, tout ce qui a été publié jusqu'ici l'a été
        // chez nous. Sa Marketplace démarre donc vide, et se remplit de ce
        // que SES membres y mettent.
        nom: "annonces.communaute",
        sql: [
            `ALTER TABLE annonces ADD COLUMN IF NOT EXISTS communaute TEXT DEFAULT 'samii'`,
            `CREATE INDEX IF NOT EXISTS idx_annonces_communaute ON annonces (communaute, actif, created_at DESC)`,
        ],
    },
    {
        // ── LES PUBLICATIONS MISES DE CÔTÉ ───────────────────────────────
        //
        // « Un bouton pour enregistrer. » Quelqu'un voit passer une astuce, un
        // outil, une formation — et n'a pas le temps maintenant. Sans un
        // endroit où le ranger, ça défile et c'est perdu ; c'est exactement ce
        // qui fait revenir les gens dans un fil.
        //
        // La contrainte UNIQUE porte le vrai travail : elle rend « enregistrer
        // deux fois » impossible AU NIVEAU DE LA BASE. Deux clics rapides, une
        // double-tape sur mobile, un rejeu réseau — sans elle, on collectionne
        // des doublons que personne ne sait plus supprimer.
        //
        // ON CONFIE L'EFFACEMENT À POSTGRESQL. Sans ON DELETE CASCADE, la
        // suppression d'une publication laisserait derrière elle des
        // enregistrements pointant vers du vide, et la liste des choses
        // enregistrées se remplirait de lignes fantômes. Le faire à la main
        // dans la route marche jusqu'au jour où une autre route supprime une
        // publication sans y penser.
        nom: "publications_enregistrees",
        sql: [
            `CREATE TABLE IF NOT EXISTS publications_enregistrees (
                id             BIGSERIAL PRIMARY KEY,
                publication_id BIGINT NOT NULL REFERENCES publications(id) ON DELETE CASCADE,
                user_id        TEXT NOT NULL,
                created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
                UNIQUE (publication_id, user_id))`,
            // « Qu'est-ce que j'ai mis de côté ? », par ordre d'ajout : c'est
            // la seule question qu'on posera à cette table.
            `CREATE INDEX IF NOT EXISTS idx_enregistrees_user ON publications_enregistrees (user_id, created_at DESC)`,
        ],
    },
    {
        // ── LES ABONNEMENTS ENTRE MEMBRES ────────────────────────────────
        //
        // « S'abonner à quelqu'un qui publie bien, qui vend des bonnes
        // choses. »
        //
        // C'est ce qui transforme un fil en communauté : sans lien entre
        // les gens, chaque publication repart de zéro et il faut tout
        // relire pour retrouver quelqu'un. Avec l'abonnement, une vendeuse
        // sérieuse se construit un public qui la suit d'une vente à
        // l'autre — c'est exactement ce qu'on lui vend.
        //
        // La contrainte UNIQUE empêche de s'abonner deux fois (double tape
        // sur un téléphone, rejeu réseau). La contrainte CHECK empêche de
        // s'abonner à soi-même : ça n'a aucun sens, ça gonfle son propre
        // compteur, et une règle écrite dans la base ne s'oublie pas dans
        // une route ajoutée plus tard.
        //
        // `communaute` est portée par la ligne : les mêmes deux personnes
        // peuvent se croiser dans deux communautés, et un abonnement pris
        // chez elle ne regarde pas chez nous.
        nom: "abonnements_membres",
        sql: [
            `CREATE TABLE IF NOT EXISTS abonnements_membres (
                id          BIGSERIAL PRIMARY KEY,
                abonne_id   TEXT NOT NULL,
                auteur_id   TEXT NOT NULL,
                communaute  TEXT NOT NULL DEFAULT 'samii',
                created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
                UNIQUE (abonne_id, auteur_id, communaute),
                CONSTRAINT abonnements_membres_pas_soi_meme CHECK (abonne_id <> auteur_id))`,
            // « À qui suis-je abonné ? » — pour filtrer le fil.
            `CREATE INDEX IF NOT EXISTS idx_abonnements_membres_abonne ON abonnements_membres (abonne_id, communaute)`,
            // « Combien de personnes me suivent ? » — sur sa vitrine.
            `CREATE INDEX IF NOT EXISTS idx_abonnements_membres_auteur ON abonnements_membres (auteur_id, communaute)`,
        ],
    },
    {
        // ── Le grand livre des paiements ─────────────────────────────────
        // Les montants sont en NUMERIC et jamais en flottant : sur de
        // l'argent, 0.1 + 0.2 qui ne fait pas 0.3 finit par se voir.
        // `reference` est UNIQUE — c'est elle qui rend une confirmation
        // rejouable sans danger quand un prestataire réémet sa notification,
        // ce qu'ils font tous, parfois des dizaines de fois.
        nom: "paiements",
        sql: [
            `CREATE TABLE IF NOT EXISTS paiements (
                id                    BIGSERIAL PRIMARY KEY,
                reference             TEXT UNIQUE NOT NULL,
                reference_fournisseur TEXT,
                fournisseur           TEXT NOT NULL,
                statut                TEXT NOT NULL DEFAULT 'en_attente',
                montant               NUMERIC(14,2) NOT NULL,
                devise                TEXT NOT NULL,
                acheteur_id           TEXT,
                vendeur_id            TEXT,
                communaute            TEXT DEFAULT 'samii',
                objet_type            TEXT,
                objet_id              TEXT,
                part_vendeur          NUMERIC(14,2),
                part_partenaire       NUMERIC(14,2),
                part_maison           NUMERIC(14,2),
                commission            NUMERIC(14,2),
                taux_commission       NUMERIC(6,4),
                note                  TEXT,
                paye_le               TIMESTAMPTZ,
                created_at            TIMESTAMPTZ NOT NULL DEFAULT now())`,
            `CREATE INDEX IF NOT EXISTS idx_paiements_statut ON paiements (statut, created_at DESC)`,
            // « Combien a-t-elle gagné ce mois-ci ? » est la question qu'on
            // posera le plus souvent à cette table.
            `CREATE INDEX IF NOT EXISTS idx_paiements_communaute ON paiements (communaute, statut, paye_le DESC)`,
        ],
    },
    {
        // ── LE CARNET WHATSAPP DU NUMÉRO OFFICIEL ────────────────────────
        //
        // « Je veux que tout le monde utilise cette API de Meta. »
        //
        // Un seul numéro pour toute la plateforme fait apparaître deux
        // questions que Green API ne posait pas, parce que là-bas le numéro
        // du marchand répondait aux deux tout seul.
        //
        // 1. À QUI PARLE-T-ON ? Un message arrive nu : rien dedans ne dit à
        //    quelle boutique le client s'adresse. Le code de boutique n'est
        //    dans le tout premier message (celui du lien pré-rempli), donc
        //    il faut s'en souvenir — sinon SAMII redemande à chaque fois.
        //
        // 2. A-T-ON LE DROIT DE PARLER ? WhatsApp n'autorise le texte libre
        //    que 24 h après le dernier message DU CLIENT. Passé ce délai,
        //    seuls les modèles approuvés passent, et ils se facturent. Sans
        //    cette date, on ne peut pas choisir — et deviner coûte soit un
        //    message qui n'arrive pas, soit un modèle payé pour rien.
        //
        // Une table, ces deux réponses. La clé est le numéro : c'est ce que
        // Meta nous donne, et c'est stable.
        nom: "whatsapp_contacts",
        sql: [
            `CREATE TABLE IF NOT EXISTS whatsapp_contacts (
                numero          TEXT PRIMARY KEY,
                workspace_id    TEXT,
                communaute      TEXT DEFAULT 'samii',
                nom_client      TEXT,
                dernier_entrant TIMESTAMPTZ,
                dernier_sortant TIMESTAMPTZ,
                created_at      TIMESTAMPTZ NOT NULL DEFAULT now())`,
            // « Qui a écrit récemment à cette boutique ? » — la question du
            // marchand qui ouvre sa messagerie.
            `CREATE INDEX IF NOT EXISTS idx_wa_contacts_workspace ON whatsapp_contacts (workspace_id, dernier_entrant DESC)`,
        ],
    },
    {
        // ── ÉCRIRE À QUELQU'UN, DEPUIS SON PROFIL ────────────────────────
        //
        // « Sur chaque profil on doit pouvoir lui laisser un message, et il
        // doit avoir un espace Mes messages dans son QG pour les lire. »
        //
        // C'est ce qui manquait pour qu'une marketplace serve à vendre. On
        // voyait un produit, on voyait qui le vendait — et il n'y avait
        // aucun moyen de lui poser une question. Le seul chemin était
        // WhatsApp, qui suppose un numéro et une application installée.
        //
        // POURQUOI PAS `discussions`. Cette table-là porte des salons : des
        // conversations à plusieurs, attachées à une communauté, que
        // n'importe quel membre ouvre. Ici c'est l'inverse — deux personnes,
        // et personne d'autre ne doit voir. Mélanger les deux, c'est le
        // jour où une requête de salon remonte un message privé.
        nom: "messages_prives",
        sql: [
            `CREATE TABLE IF NOT EXISTS messages_prives (
                id             BIGSERIAL PRIMARY KEY,
                expediteur_id  TEXT NOT NULL,
                destinataire_id TEXT NOT NULL,
                contenu        TEXT NOT NULL,
                -- La communauté du message, pas celle des personnes : quelqu'un
                -- présent des deux côtés ne doit pas voir sa conversation de
                -- chez nous apparaître sur le domaine d'une partenaire.
                communaute     TEXT DEFAULT 'samii',
                -- Le contexte : « à propos de cette annonce ». Un message qui
                -- arrive sans objet oblige le vendeur à deviner de quoi on
                -- parle, alors qu'il a trente produits en ligne.
                annonce_id     TEXT,
                lu_le          TIMESTAMPTZ,
                created_at     TIMESTAMPTZ NOT NULL DEFAULT now())`,
            // « Qu'est-ce que j'ai reçu ? » — la question de la boîte de
            // réception, posée à chaque ouverture du QG.
            `CREATE INDEX IF NOT EXISTS idx_mp_destinataire ON messages_prives (destinataire_id, communaute, created_at DESC)`,
            // Une conversation, dans les deux sens : c'est la même paire.
            `CREATE INDEX IF NOT EXISTS idx_mp_paire ON messages_prives (expediteur_id, destinataire_id, created_at DESC)`,
            // Le compteur de non-lus, affiché sur chaque page du QG : sans
            // cet index il relit toute la table à chaque affichage.
            `CREATE INDEX IF NOT EXISTS idx_mp_non_lus ON messages_prives (destinataire_id, lu_le) WHERE lu_le IS NULL`,
        ],
    },
    {
        // ══════════════════════════════════════════════════════════════════
        // LES AGENTS SOCIAUX
        // ══════════════════════════════════════════════════════════════════
        //
        // ── CE QUI N'EST PAS CRÉÉ ICI, ET POURQUOI ───────────────────────
        //
        // `social_accounts` était demandé. Il N'EST PAS créé : la table
        // `connecteurs` fait déjà exactement ça — (workspace_id, type,
        // plateforme, config, actif) — et elle porte DÉJÀ les identifiants
        // Facebook, Instagram, Telegram et WhatsApp posés par
        // `routes/connector.js`. En créer une deuxième, ce serait deux
        // endroits où un compte peut être « connecté », qui divergeraient
        // le jour où l'un est mis à jour et pas l'autre. On lit
        // `connecteurs`.
        //
        // `social_schedules` était demandé séparément de
        // `social_publications`. Les deux sont FUSIONNÉES ici, pour la même
        // raison : une publication programmée n'est pas un objet différent
        // d'une publication, c'est la même avec `statut = 'scheduled'` et
        // une date. Deux tables marchant au pas l'une de l'autre finissent
        // toujours par se désynchroniser — c'est exactement le bug trouvé
        // ce matin (une règle écrite deux fois, une seule à jour).
        //
        // ── LA CHAÎNE ────────────────────────────────────────────────────
        //
        //   social_posts        l'idée, une fois. « Parler de la livraison
        //                       gratuite cette semaine. »
        //   social_post_variants une version PAR plateforme. Le même sujet
        //                       ne s'écrit pas pareil sur LinkedIn et TikTok.
        //   social_publications une TENTATIVE d'envoi d'une variante, avec
        //                       son résultat — programmée, réussie, ratée.
        //   social_analytics    ce que la plateforme a répondu plus tard :
        //                       vues, likes, clics. Jamais inventé.
        //   social_agent_runs   ce que chaque agent a fait, combien de temps,
        //                       et ce qu'il a produit.
        nom: "agents sociaux",
        sql: [
            `CREATE TABLE IF NOT EXISTS social_posts (
                id            BIGSERIAL PRIMARY KEY,
                workspace_id  TEXT,
                -- La communauté, comme partout ailleurs : le contenu de chez
                -- elle ne doit jamais apparaître chez nous.
                communaute    TEXT DEFAULT 'samii',
                titre         TEXT,
                -- Le contenu SOURCE, avant adaptation. C'est lui que le
                -- Content Creator écrit et que le Platform Adapter décline.
                contenu       TEXT,
                objectif      TEXT,
                theme         TEXT,
                -- Empreinte du contenu, pour refuser un doublon sans avoir à
                -- comparer des milliers de textes entre eux.
                empreinte     TEXT,
                statut        TEXT NOT NULL DEFAULT 'draft',
                mode          TEXT NOT NULL DEFAULT 'MANUAL',
                cree_par      TEXT,
                created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW())`,
            `CREATE INDEX IF NOT EXISTS idx_sp_ws ON social_posts (workspace_id, created_at DESC)`,
            `CREATE INDEX IF NOT EXISTS idx_sp_statut ON social_posts (statut, created_at DESC)`,
            // Le garde-fou anti-doublon : deux fois la même idée dans le même
            // espace, c'est refusé par la base, pas seulement par du code
            // qu'on peut contourner.
            `CREATE UNIQUE INDEX IF NOT EXISTS idx_sp_empreinte
                ON social_posts (workspace_id, empreinte) WHERE empreinte IS NOT NULL`,

            `CREATE TABLE IF NOT EXISTS social_post_variants (
                id            BIGSERIAL PRIMARY KEY,
                post_id       BIGINT NOT NULL REFERENCES social_posts(id) ON DELETE CASCADE,
                plateforme    TEXT NOT NULL,
                texte         TEXT,
                hashtags      TEXT,
                cta           TEXT,
                media_url     TEXT,
                media_type    TEXT,
                statut        TEXT NOT NULL DEFAULT 'draft',
                -- Ce que le relecteur a trouvé. Gardé même quand c'est bon :
                -- « pourquoi SAMII a-t-elle refusé ce post » est la question
                -- qu'on posera, et sans trace on ne peut pas y répondre.
                revue         JSONB,
                created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                UNIQUE (post_id, plateforme))`,
            `CREATE INDEX IF NOT EXISTS idx_spv_post ON social_post_variants (post_id)`,
            `CREATE INDEX IF NOT EXISTS idx_spv_statut ON social_post_variants (statut, plateforme)`,

            `CREATE TABLE IF NOT EXISTS social_publications (
                id            BIGSERIAL PRIMARY KEY,
                variant_id    BIGINT NOT NULL REFERENCES social_post_variants(id) ON DELETE CASCADE,
                workspace_id  TEXT,
                plateforme    TEXT NOT NULL,
                statut        TEXT NOT NULL DEFAULT 'scheduled',
                -- NULL = à publier dès que possible.
                programmee_le TIMESTAMPTZ,
                publiee_le    TIMESTAMPTZ,
                -- L'identifiant rendu PAR la plateforme. C'est la seule
                -- preuve qu'une publication existe vraiment là-bas, et la
                -- clé pour aller rechercher ses statistiques plus tard.
                externe_id    TEXT,
                externe_url   TEXT,
                -- Le provider qui a fait le travail : "meta", "telegram",
                -- "mock"… Sans ça, impossible de savoir après coup si un
                -- résultat vient d'une vraie publication ou d'une simulation.
                provider      TEXT,
                essais        INTEGER NOT NULL DEFAULT 0,
                erreur        TEXT,
                created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW())`,
            `CREATE INDEX IF NOT EXISTS idx_spub_variant ON social_publications (variant_id)`,
            // La question du planificateur : « qu'y a-t-il à publier
            // maintenant ». Sans cet index, il relit toute la table à chaque
            // passage.
            `CREATE INDEX IF NOT EXISTS idx_spub_a_publier
                ON social_publications (programmee_le) WHERE statut = 'scheduled'`,
            `CREATE INDEX IF NOT EXISTS idx_spub_ws ON social_publications (workspace_id, created_at DESC)`,

            `CREATE TABLE IF NOT EXISTS social_analytics (
                id             BIGSERIAL PRIMARY KEY,
                publication_id BIGINT REFERENCES social_publications(id) ON DELETE CASCADE,
                plateforme     TEXT NOT NULL,
                impressions    BIGINT,
                vues           BIGINT,
                likes          BIGINT,
                commentaires   BIGINT,
                partages       BIGINT,
                clics          BIGINT,
                abonnes_gagnes BIGINT,
                -- Ce que la plateforme a renvoyé, brut. Les colonnes
                -- ci-dessus sont notre lecture ; celle-ci est la source, pour
                -- le jour où on aura mal interprété un champ.
                brut           JSONB,
                -- QUAND la mesure a été prise. Les chiffres d'un post
                -- bougent pendant des jours : une ligne sans date est une
                -- ligne qu'on ne peut pas comparer.
                releve_le      TIMESTAMPTZ NOT NULL DEFAULT NOW())`,
            `CREATE INDEX IF NOT EXISTS idx_sa_pub ON social_analytics (publication_id, releve_le DESC)`,

            `CREATE TABLE IF NOT EXISTS social_agent_runs (
                id           BIGSERIAL PRIMARY KEY,
                agent        TEXT NOT NULL,
                workspace_id TEXT,
                post_id      BIGINT,
                statut       TEXT NOT NULL DEFAULT 'ok',
                -- Ce qu'on lui a donné et ce qu'il a rendu. C'est ce qui
                -- permet de comprendre APRÈS COUP pourquoi un agent a produit
                -- ce qu'il a produit — sinon on ne peut que deviner.
                entree       JSONB,
                sortie       JSONB,
                erreur       TEXT,
                duree_ms     INTEGER,
                created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW())`,
            `CREATE INDEX IF NOT EXISTS idx_sar_agent ON social_agent_runs (agent, created_at DESC)`,
            `CREATE INDEX IF NOT EXISTS idx_sar_post ON social_agent_runs (post_id)`,
        ],
    },
    {
        // ══════════════════════════════════════════════════════════════════
        // LES CONNECTEURS — LA TABLE QUI PORTE TOUS LES JETONS
        // ══════════════════════════════════════════════════════════════════
        //
        // ⚠️ ELLE N'ÉTAIT CRÉÉE NULLE PART AU DÉMARRAGE, et c'est la plus
        // sensible de toute la base.
        //
        // Elle ne naissait que dans `scripts/init-all.js` — un script qu'on
        // lance à la main, une fois, et qu'on oublie. Sur un déploiement neuf,
        // Google, Telegram, WhatsApp, Meta, les transporteurs : rien ne se
        // branche, parce que la table où se rangent leurs jetons n'existe pas.
        // Le secrétaire du matin ne trouve aucun espace à servir, et il le dit
        // sans que personne comprenne pourquoi.
        //
        // ── LA STRUCTURE EST RELEVÉE SUR LA PRODUCTION, PAS SUR LE SCRIPT ──
        //
        // Et ça compte, parce que les deux AVAIENT DIVERGÉ. Mesuré le
        // 2026-11-28 : `scripts/init-all.js` déclare neuf colonnes, la
        // production en a SEPT. Le script ajoute `plateforme` et `mode`, qui
        // n'existent pas en base. Aucun code ne les lit comme colonnes — le
        // `mode` qu'on voit partout (« reel », « depannage ») vit DANS le JSON
        // de `config`, pas dans une colonne.
        //
        // Copier le script aurait donc donné à une base neuve deux colonnes
        // que la production n'a pas. `CREATE TABLE IF NOT EXISTS` ne modifiant
        // jamais une table existante, l'écart serait resté invisible là où on
        // regarde, et présent là où on ne regarde pas.
        //
        // ── L'INDEX QUE LA PRODUCTION N'A PAS ─────────────────────────────
        //
        // La production ne porte que sa clé primaire. Or la lecture qui revient
        // partout est `WHERE workspace_id = $1 AND type = $2`
        // (connectorService.getOne, appelé à chaque message). Avec dix-huit
        // lignes, aucune importance ; l'index est posé pour la suite, et il est
        // additif — sur la production il se crée sans toucher aux données.
        nom: "connecteurs",
        sql: [
            `CREATE TABLE IF NOT EXISTS connecteurs (
                id           SERIAL PRIMARY KEY,
                workspace_id TEXT,
                user_id      TEXT,
                type         TEXT NOT NULL,
                config       TEXT,
                actif        BOOLEAN DEFAULT true,
                created_at   TIMESTAMP DEFAULT now())`,
            `CREATE INDEX IF NOT EXISTS idx_connecteurs_ws_type ON connecteurs (workspace_id, type)`,
            `CREATE INDEX IF NOT EXISTS idx_connecteurs_type_actif ON connecteurs (type) WHERE actif = true`,
        ],
    },
    {
        // ══════════════════════════════════════════════════════════════════
        // LES SIX QUI N'EXISTAIENT QUE PAR L'HISTOIRE
        // ══════════════════════════════════════════════════════════════════
        //
        // Ces six tables vivaient en production sans être créées NULLE PART
        // dans le dépôt : ni ici, ni dans un `scripts/init-*.js`. Elles
        // existaient parce qu'un jour quelqu'un les a créées à la main ou par
        // migration. Sur une base recréée, elles n'existaient pas — et les
        // routes qui les interrogent tombaient sur « relation does not
        // exist ».
        //
        // C'est ce que `A_VERROUILLER_SI_PRESENTE` disait : « si elle est là,
        // elle est verrouillée », faute de pouvoir promettre mieux. Cette
        // liste-là peut maintenant se vider : elles sont créées ici, donc
        // elles passent dans `A_VERROUILLER`, dont la promesse est plus forte
        // — « nous la créons donc nous la verrouillons ».
        //
        // LA STRUCTURE EST RELEVÉE SUR LA PRODUCTION, colonne par colonne, le
        // 2026-09-30. Ça compte plus qu'il n'y paraît : `CREATE TABLE IF NOT
        // EXISTS` ne MODIFIE pas une table existante. Une définition qui
        // diverge de la production ne se verrait donc jamais en production —
        // seulement sur une base neuve, où l'application trouverait des
        // colonnes qui ne sont pas celles qu'elle attend. L'erreur serait
        // invisible là où on regarde, et présente là où on ne regarde pas.
        //
        // L'ORDRE DES BLOCS COMPTE. `livraisons` référence `livreurs`, et
        // `stories_vues` référence `stories` : sur une base neuve, une clé
        // étrangère vers une table pas encore créée fait échouer le CREATE.
        // D'où cet ordre, et non l'alphabétique.
        nom: "les six tables sans acte de naissance",
        sql: [
            // ── Les notifications du navigateur ──────────────────────────
            `CREATE TABLE IF NOT EXISTS push_subscriptions (
                id         SERIAL PRIMARY KEY,
                user_id    TEXT NOT NULL REFERENCES utilisateurs(id),
                endpoint   TEXT NOT NULL UNIQUE,
                p256dh     TEXT NOT NULL,
                auth       TEXT NOT NULL,
                created_at TIMESTAMPTZ DEFAULT now())`,
            `CREATE INDEX IF NOT EXISTS idx_push_subscriptions_user ON push_subscriptions (user_id)`,

            // ── Les cartes achetées dans l'arsenal ───────────────────────
            //
            // `achete_le` et `expire_le` sont des TIMESTAMP SANS fuseau en
            // production, là où presque tout le reste du schéma est en
            // TIMESTAMPTZ. On reproduit ce qui EST, pas ce qu'on aurait
            // écrit : changer le type ici ne toucherait pas la production
            // (la table existe) et créerait un écart entre les deux.
            `CREATE TABLE IF NOT EXISTS cartes_achats (
                id                   SERIAL PRIMARY KEY,
                workspace_id         TEXT NOT NULL,
                carte_id             TEXT NOT NULL,
                prix_paye            NUMERIC,
                devise               TEXT DEFAULT 'USD',
                chargily_checkout_id TEXT,
                statut               TEXT DEFAULT 'en attente',
                achete_le            TIMESTAMP DEFAULT now(),
                expire_le            TIMESTAMP,
                UNIQUE (workspace_id, carte_id))`,

            // ── Les livreurs, puis leurs courses ─────────────────────────
            //
            // Un livreur EST un utilisateur : sa clé primaire est celle de
            // `utilisateurs`, pas un identifiant à lui. Le ON DELETE CASCADE
            // vient de la production.
            `CREATE TABLE IF NOT EXISTS livreurs (
                id              TEXT PRIMARY KEY REFERENCES utilisateurs(id) ON DELETE CASCADE,
                vehicule        TEXT DEFAULT 'moto',
                ville           TEXT DEFAULT '',
                en_ligne        BOOLEAN NOT NULL DEFAULT false,
                latitude        DOUBLE PRECISION,
                longitude       DOUBLE PRECISION,
                position_maj_le TIMESTAMPTZ,
                nb_livraisons   INTEGER NOT NULL DEFAULT 0,
                note_moyenne    NUMERIC,
                actif           BOOLEAN NOT NULL DEFAULT true,
                created_at      TIMESTAMPTZ NOT NULL DEFAULT now())`,

            `CREATE TABLE IF NOT EXISTS livraisons (
                id                   SERIAL PRIMARY KEY,
                workspace_id         TEXT NOT NULL REFERENCES workspaces(id),
                commande_id          TEXT REFERENCES commandes(id),
                livreur_id           TEXT REFERENCES livreurs(id),
                statut               TEXT NOT NULL DEFAULT 'en_attente',
                adresse_recuperation TEXT NOT NULL,
                adresse_livraison    TEXT NOT NULL,
                lat_recuperation     DOUBLE PRECISION,
                lng_recuperation     DOUBLE PRECISION,
                client_nom           TEXT DEFAULT '',
                client_telephone     TEXT DEFAULT '',
                note                 TEXT DEFAULT '',
                created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
                assignee_le          TIMESTAMPTZ,
                recuperee_le         TIMESTAMPTZ,
                livree_le            TIMESTAMPTZ,
                lat_livraison        DOUBLE PRECISION,
                lng_livraison        DOUBLE PRECISION,
                distance_km          NUMERIC,
                prix_livraison       NUMERIC,
                devise               TEXT NOT NULL DEFAULT 'DZD',
                paiement_statut      TEXT NOT NULL DEFAULT 'a_collecter')`,
            `CREATE INDEX IF NOT EXISTS livraisons_workspace_idx ON livraisons (workspace_id)`,
            `CREATE INDEX IF NOT EXISTS livraisons_livreur_idx ON livraisons (livreur_id)`,
            `CREATE INDEX IF NOT EXISTS livraisons_statut_idx ON livraisons (statut)`,

            // ── Les stories, puis qui les a vues ─────────────────────────
            //
            // ⚠️ UNE CLÉ ÉTRANGÈRE DE LA PRODUCTION N'EST PAS REPRISE ICI.
            // En production, `stories.media_id` référence `medias(id)`. Or
            // `medias` n'est créée NULLE PART dans le dépôt — ni ici, ni dans
            // un script — et AUCUNE requête du code ne la touche. Reprendre
            // cette clé rendrait `stories` impossible à créer sur une base
            // neuve : le CREATE échouerait sur une table absente, et les
            // stories ne marcheraient nulle part sauf en production.
            //
            // La colonne est gardée, et son index avec, pour que les deux
            // bases aient les mêmes colonnes. Mesuré avant de décider : le
            // code lit `media_url` (sept fois) et JAMAIS `media_id`, et en
            // production zéro story sur deux porte un `media_id`. La
            // contrainte ne protégeait donc rien qui existe.
            //
            // Le jour où `medias` entre au démarrage, cette clé peut revenir.
            `CREATE TABLE IF NOT EXISTS stories (
                id         BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
                auteur_id  TEXT NOT NULL REFERENCES utilisateurs(id),
                contenu    TEXT,
                media_id   BIGINT,
                media_url  TEXT,
                type       TEXT NOT NULL DEFAULT 'image',
                expires_at TIMESTAMPTZ NOT NULL DEFAULT (now() + INTERVAL '24 hours'),
                created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
                actif      BOOLEAN NOT NULL DEFAULT true)`,
            `CREATE INDEX IF NOT EXISTS idx_stories_auteur_expires ON stories (auteur_id, expires_at)`,
            `CREATE INDEX IF NOT EXISTS idx_stories_media_id ON stories (media_id)`,

            // Une vue par personne et par story : c'est l'UNIQUE qui empêche
            // qu'un rechargement de page compte deux fois.
            `CREATE TABLE IF NOT EXISTS stories_vues (
                id        BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
                story_id  BIGINT NOT NULL REFERENCES stories(id) ON DELETE CASCADE,
                user_id   TEXT NOT NULL REFERENCES utilisateurs(id),
                viewed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
                UNIQUE (story_id, user_id))`,
            `CREATE INDEX IF NOT EXISTS idx_story_views_user ON stories_vues (user_id)`,
        ],
    },
    {
        // ── DESKTOP BRIDGE — APPAREILS ET CODES D'ENRÔLEMENT ─────────────
        //
        // Les appareils ont leur propre identité : une clé API partenaire
        // n'est ni un jeton d'appareil ni un mécanisme de révocation.
        // Le code d'enrôlement est stocké sous forme d'empreinte, expire et
        // ne peut être consommé qu'une fois. Le secret durable n'est stocké
        // que sous forme d'empreinte dans desktop_devices.
        nom: "Desktop Bridge — appareils",
        sql: [
            `CREATE TABLE IF NOT EXISTS desktop_enrollments (
                id             BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
                user_id        TEXT NOT NULL REFERENCES utilisateurs(id) ON DELETE CASCADE,
                workspace_id   TEXT REFERENCES workspaces(id) ON DELETE CASCADE,
                community_slug TEXT NOT NULL,
                device_name    TEXT NOT NULL,
                code_hash      TEXT NOT NULL UNIQUE,
                expires_at     TIMESTAMPTZ NOT NULL,
                consumed_at    TIMESTAMPTZ,
                created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW())`,
            `CREATE INDEX IF NOT EXISTS idx_desktop_enrollments_expiry
                ON desktop_enrollments (expires_at) WHERE consumed_at IS NULL`,
            `CREATE INDEX IF NOT EXISTS idx_desktop_enrollments_user
                ON desktop_enrollments (user_id, created_at DESC)`,

            `CREATE TABLE IF NOT EXISTS desktop_devices (
                id             BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
                user_id        TEXT NOT NULL REFERENCES utilisateurs(id) ON DELETE CASCADE,
                workspace_id   TEXT REFERENCES workspaces(id) ON DELETE CASCADE,
                community_slug TEXT NOT NULL,
                device_name    TEXT NOT NULL,
                token_hash     TEXT NOT NULL UNIQUE,
                token_prefix   TEXT NOT NULL,
                capabilities   TEXT[] NOT NULL DEFAULT '{}',
                last_seen_at   TIMESTAMPTZ,
                revoked_at     TIMESTAMPTZ,
                created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW())`,
            `CREATE INDEX IF NOT EXISTS idx_desktop_devices_user
                ON desktop_devices (user_id, created_at DESC)`,
            `CREATE INDEX IF NOT EXISTS idx_desktop_devices_workspace
                ON desktop_devices (workspace_id) WHERE revoked_at IS NULL`,
            `CREATE INDEX IF NOT EXISTS idx_desktop_devices_community
                ON desktop_devices (community_slug, user_id) WHERE revoked_at IS NULL`,

            // Missions courtes exécutées par un appareil enrôlé. Le serveur
            // reste propriétaire de l'identité et du périmètre ; un appareil
            // ne reçoit que les missions qui lui sont attribuées.
            `CREATE TABLE IF NOT EXISTS desktop_tasks (
                id               BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
                device_id        BIGINT NOT NULL REFERENCES desktop_devices(id) ON DELETE CASCADE,
                user_id          TEXT NOT NULL REFERENCES utilisateurs(id) ON DELETE CASCADE,
                workspace_id     TEXT REFERENCES workspaces(id) ON DELETE CASCADE,
                community_slug   TEXT NOT NULL,
                task_type        TEXT NOT NULL CHECK (task_type IN ('llm.generate')),
                payload          JSONB NOT NULL,
                status           TEXT NOT NULL DEFAULT 'queued'
                                 CHECK (status IN ('queued', 'leased', 'succeeded', 'failed')),
                attempts         INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
                max_attempts     INTEGER NOT NULL DEFAULT 2 CHECK (max_attempts BETWEEN 1 AND 5),
                available_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                lease_expires_at TIMESTAMPTZ,
                started_at       TIMESTAMPTZ,
                completed_at     TIMESTAMPTZ,
                result           JSONB,
                error_code       TEXT,
                created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
            )`,
            `CREATE INDEX IF NOT EXISTS idx_desktop_tasks_queue
                ON desktop_tasks (device_id, available_at, created_at)
                WHERE status = 'queued'`,
            `CREATE UNIQUE INDEX IF NOT EXISTS idx_desktop_tasks_one_active_per_device
                ON desktop_tasks (device_id)
                WHERE status IN ('queued', 'leased')`,
            `CREATE INDEX IF NOT EXISTS idx_desktop_tasks_lease
                ON desktop_tasks (lease_expires_at)
                WHERE status = 'leased'`,
            `CREATE INDEX IF NOT EXISTS idx_desktop_tasks_user
                ON desktop_tasks (community_slug, user_id, created_at DESC)`,
            `CREATE INDEX IF NOT EXISTS idx_desktop_tasks_device_recent
                ON desktop_tasks (device_id, created_at DESC)`,
        ],
    },
    {
        // ── AGENTS EXTERNES — REGISTRE PERSISTANT ────────────────────────
        // Une identité distante est conservée dans PostgreSQL, liée au
        // compte qui l'a enregistrée. La découverte ne lui accorde aucun droit.
        nom: "agents externes SAMII",
        sql: [
            `CREATE TABLE IF NOT EXISTS samii_agents_externes (
                id BIGSERIAL PRIMARY KEY,
                user_id TEXT NOT NULL REFERENCES utilisateurs(id) ON DELETE CASCADE,
                workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
                nom TEXT NOT NULL,
                description TEXT NOT NULL DEFAULT '',
                endpoint_url TEXT NOT NULL,
                protocol TEXT NOT NULL DEFAULT 'a2a'
                    CHECK (protocol IN ('a2a', 'mcp')),
                protocol_version TEXT,
                agent_version TEXT,
                skills JSONB NOT NULL DEFAULT '[]'::jsonb,
                capabilities JSONB NOT NULL DEFAULT '{}'::jsonb,
                statut TEXT NOT NULL DEFAULT 'pending'
                    CHECK (statut IN ('pending', 'active', 'paused', 'blocked')),
                confiance TEXT NOT NULL DEFAULT 'unverified'
                    CHECK (confiance IN ('unverified', 'verified')),
                derniere_verification TIMESTAMPTZ,
                derniere_activite TIMESTAMPTZ,
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                UNIQUE (user_id, workspace_id, endpoint_url)
            )`,
            `CREATE INDEX IF NOT EXISTS idx_samii_agents_externes_user
                ON samii_agents_externes (user_id, statut, updated_at DESC)`,
            `CREATE INDEX IF NOT EXISTS idx_samii_agents_externes_workspace
                ON samii_agents_externes (workspace_id, statut)
                WHERE workspace_id IS NOT NULL`,
            `CREATE TABLE IF NOT EXISTS samii_agents_externes_echanges (
                id BIGSERIAL PRIMARY KEY,
                agent_id BIGINT NOT NULL REFERENCES samii_agents_externes(id) ON DELETE CASCADE,
                user_id TEXT NOT NULL REFERENCES utilisateurs(id) ON DELETE CASCADE,
                workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
                request_id TEXT,
                success BOOLEAN NOT NULL DEFAULT false,
                http_status INTEGER,
                erreur TEXT,
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            )`,
            `CREATE INDEX IF NOT EXISTS idx_samii_agents_echanges_scope
                ON samii_agents_externes_echanges (user_id, workspace_id, agent_id, created_at DESC)`,
        ],
    },

    {
        nom: "apprentissage contrôlé SAMII",
        sql: [
            `CREATE TABLE IF NOT EXISTS samii_apprentissages_evaluations (
                id BIGSERIAL PRIMARY KEY,
                user_id TEXT NOT NULL REFERENCES utilisateurs(id) ON DELETE CASCADE,
                workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
                mission_id TEXT NOT NULL,
                source TEXT NOT NULL CHECK (source IN ('interne', 'externe')),
                agent_source_id TEXT,
                criteres JSONB NOT NULL DEFAULT '[]'::jsonb,
                controles JSONB NOT NULL DEFAULT '[]'::jsonb,
                score SMALLINT NOT NULL DEFAULT 0 CHECK (score BETWEEN 0 AND 100),
                verdict TEXT NOT NULL CHECK (verdict IN ('conforme', 'a_revoir')),
                validation_humaine TEXT NOT NULL DEFAULT 'en_attente'
                    CHECK (validation_humaine IN ('en_attente', 'approuve', 'refuse')),
                reviewer_user_id TEXT,
                resume TEXT NOT NULL DEFAULT '',
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                reviewed_at TIMESTAMPTZ
            )`,
            `CREATE INDEX IF NOT EXISTS idx_samii_apprentissages_scope
                ON samii_apprentissages_evaluations (user_id, workspace_id, created_at DESC)`,
            `CREATE TABLE IF NOT EXISTS samii_methodes_validees (
                id BIGSERIAL PRIMARY KEY,
                user_id TEXT NOT NULL REFERENCES utilisateurs(id) ON DELETE CASCADE,
                workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
                evaluation_id BIGINT NOT NULL REFERENCES samii_apprentissages_evaluations(id) ON DELETE RESTRICT,
                titre TEXT NOT NULL,
                domaine TEXT NOT NULL,
                declencheur TEXT NOT NULL,
                procedure JSONB NOT NULL DEFAULT '[]'::jsonb,
                limites JSONB NOT NULL DEFAULT '[]'::jsonb,
                tags JSONB NOT NULL DEFAULT '[]'::jsonb,
                version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
                statut TEXT NOT NULL DEFAULT 'active' CHECK (statut IN ('active', 'retiree')),
                approuvee_par TEXT NOT NULL,
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            )`,
            `CREATE INDEX IF NOT EXISTS idx_samii_methodes_scope
                ON samii_methodes_validees (user_id, workspace_id, statut, updated_at DESC)`,
        ],
    },
];

// ── Les élargissements de type ───────────────────────────────────────────
// Uniquement des passages vers un type plus large, et jamais l'inverse. Chacun
// est conditionné au type réellement trouvé : une fois passé, il ne se rejoue
// pas. `USING` est obligatoire pour que PostgreSQL accepte de convertir les
// lignes déjà présentes.
const ELARGISSEMENTS = [
    {
        table: "apps", colonne: "developpeur_id",
        depuis: ["bigint", "integer"], vers: "TEXT",
        pourquoi: "les identifiants d'utilisateur sont des UUID, pas des entiers",
    },
];

// Ce que le code suppose de la base. Volontairement court : on n'y met que les
// colonnes dont une erreur de type casse une page entière — pas un inventaire.
const ATTENDUS = [
    { table: "apps",             colonne: "developpeur_id", type: "text" },
    { table: "besoins",          colonne: "auteur_id",      type: "text" },
    { table: "besoin_reponses",  colonne: "auteur_id",      type: "text" },
    { table: "workspaces",       colonne: "owner_email",    type: "text" },
];

async function typeDe(table, colonne) {
    const rows = await db.query(
        `SELECT data_type FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = $1 AND column_name = $2`,
        [table, colonne],
    );
    return rows[0]?.data_type || null;
}

// Ces tables vivent dans le schéma public, exposé par PostgREST avec la clé
// publiable. Sans RLS, n'importe qui lirait les soldes, les clés et le chiffre
// d'affaires de chacun. On active le refus par défaut à chaque démarrage : une
// table créée ici ne doit jamais rester ouverte, même une minute.
const A_VERROUILLER = [
    // ⚠️ `connecteurs` D'ABORD, PARCE QU'ELLE MANQUAIT ET QU'ELLE EST LA PIRE.
    //
    // Elle porte TOUS les jetons : le rafraîchissement Google — qui ouvre une
    // boîte mail entière, sans expiration — les jetons de page Meta, de bot
    // Telegram, les clés de transporteurs.
    //
    // Mesuré le 2026-11-28 : en production, RLS y est bien actif avec zéro
    // policy, donc le refus par défaut s'applique. Mais cette protection avait
    // été posée À LA MAIN, une fois, et n'était écrite nulle part — la table ne
    // figurait dans AUCUNE liste de ce fichier. Les droits `SELECT` d'`anon` et
    // d'`authenticated`, eux, existent toujours.
    //
    // Donc sur une base recréée, la table de tous les jetons naissait SANS RLS
    // et restait lisible avec la clé publiable. C'est exactement la panne que
    // cette liste existe pour empêcher, sur la table qui coûtait le plus cher.
    "connecteurs",
    "apps", "app_installations",
    "api_cles", "webhooks_sortants", "api_journal",
    "samii_agents_externes", "samii_agents_externes_echanges",
    "samii_apprentissages_evaluations", "samii_methodes_validees",
    "desktop_enrollments", "desktop_devices",
    "academie_acceptations", "academie_transactions",
    "portefeuille_mouvements", "portefeuille_retraits",
    "besoins", "besoin_reponses",
    // tendances_video_sources porte des clés d'API tierces : elle ne doit
    // jamais être lisible avec la clé publiable. Le cache l'accompagne, il
    // n'y a aucune raison d'exposer nos relevés.
    "tendances_video_cache", "tendances_video_sources",

    // ── LES SIX QUI PORTENT DES DONNÉES DE PERSONNES ────────────────────
    //
    // Treize tables étaient verrouillées, six ne l'étaient pas — alors
    // qu'elles portent des clients, leurs commandes, leurs paiements et
    // leurs messages privés. L'incohérence ressemblait à une liste qu'on
    // n'a jamais fini d'écrire, pas à un choix.
    //
    // ── CE QUE ÇA CHANGE POUR LE SERVEUR : RIEN ─────────────────────────
    //
    // Il se connecte avec un rôle qui POSSÈDE ces tables, et un
    // propriétaire contourne RLS par défaut. Mesuré sur une vraie base :
    // avant comme après, il lit et écrit les six.
    //
    // La preuve que ça ne casse rien était déjà là, d'ailleurs : les treize
    // du dessus sont toutes lues et écrites par l'application, elles ont
    // RLS depuis longtemps, et la production tourne.
    //
    // ── CE QUE ÇA CHANGE POUR LES AUTRES : TOUT ─────────────────────────
    //
    // Démontré sur une table de démonstration, avec un rôle non
    // propriétaire à qui on avait donné SELECT :
    //
    //     sans RLS   propriétaire 1 ligne | ce rôle 1 ligne  ⚠️ il lit tout
    //     avec RLS   propriétaire 1 ligne | ce rôle 0 ligne  ✅
    //
    // C'est la clé publiable, l'API REST du projet, ou une chaîne de
    // connexion limitée qui fuiterait un jour.
    //
    // ⚠️ AUCUNE POLITIQUE N'EST CRÉÉE, ET C'EST LE POINT. RLS sans
    // politique = personne d'autre que le propriétaire ne voit une ligne.
    // Une politique mal écrite ouvrirait plus qu'elle ne fermerait.
    //
    // ⚠️ ET SURTOUT PAS « FORCE ROW LEVEL SECURITY » : cela appliquerait RLS
    // AU SERVEUR LUI-MÊME. Sans politique, il ne verrait plus une seule
    // ligne — il répondrait 200 partout en n'affichant rien. C'est la panne
    // la plus silencieuse possible, et elle tient à un mot.
    "clients", "commandes", "discussion_messages", "messages_prives",
    "paiements", "workspaces",

    // ══════════════════════════════════════════════════════════════════════
    // LES QUINZE DERNIÈRES — ET CE QUE LA PRODUCTION A DIT
    // ══════════════════════════════════════════════════════════════════════
    //
    // ⚠️ LA LISTE AU-DESSUS ÉTAIT INCOMPLÈTE, ET PERSONNE NE POUVAIT LE SAVOIR
    // EN LISANT CE FICHIER. Il fallait regarder la production.
    //
    // Relevé le 2026-09-27 sur la vraie base : 107 tables, dont **12 sans RLS**.
    // Sous le rôle `anon` — la clé PUBLIABLE — on lisait :
    //
    //     recharges_samii     3 lignes   user_id, checkout_id, montant_usd
    //     consommation_ia    10 lignes   cout_google_usd, cout_technique_usd
    //     social_agent_runs  3302 lignes
    //
    // Et les droits d'`anon` sur ces tables comprenaient INSERT, UPDATE,
    // DELETE et TRUNCATE — pas seulement SELECT. Ce n'était pas « une table
    // oubliée » : c'était l'argent qui entre, notre structure de coûts, et des
    // numéros de téléphone.
    //
    // ── POURQUOI ELLES MANQUAIENT ─────────────────────────────────────────
    //
    // La protection de la production venait de TROIS sources : cette liste
    // (19 tables, au démarrage), `scripts/securiser-rls.js` (10 tables, à la
    // main, une fois), et l'historique. Une protection qui dépend d'un script
    // lancé à la main a le même défaut qu'une table créée par un script : elle
    // ne revient pas sur une base recréée.
    //
    // Les trois marquées « ex-script » ci-dessous étaient dans ce cas : RLS
    // actif en production, mais par `securiser-rls.js` uniquement. Elles
    // rejoignent le démarrage pour que ce ne soit plus un coup de chance.
    //
    // ── LA MESURE, AVANT ET APRÈS, SUR LA PRODUCTION ──────────────────────
    //
    //                          serveur (postgres)   clé publiable (anon)
    //     avant  recharges             3                    3
    //     après  recharges             3                    0     ✅
    //     après  social_agent_runs  3302                    0     ✅
    //
    // Et l'écriture : un INSERT sous `anon` rend désormais
    // « 42501: new row violates row-level security policy ». Le serveur, lui,
    // écrit toujours — vérifié par un INSERT réel dans une transaction annulée.
    //
    // ⚠️ CE QUE RLS NE COUVRE PAS, ET QU'IL FAUT SAVOIR : **TRUNCATE**.
    // PostgreSQL ne fait pas passer TRUNCATE par les politiques — c'est le
    // GRANT qui décide. Mesuré le 2026-09-27 : sous `anon`, TRUNCATE
    // réussissait malgré RLS. Ce n'était pas atteignable par l'API REST
    // (PostgREST n'expose pas ce verbe, et aucune fonction du schéma `public`
    // n'est exécutable par `anon` — vérifié, zéro), mais la porte était
    // ouverte derrière.
    //
    // ✅ REFERMÉ LE 2026-09-30, sur décision du propriétaire : `anon` et
    // `authenticated` n'ont plus TRUNCATE sur aucune des 107 tables, ni sur
    // celles que ce fichier créera. Le geste est en bas de `preparer()`, avec
    // la mesure et ce qu'il ne couvre pas. Vérifié par `tests/rls.test.js`
    // contre un vrai Postgres.
    "recharges_samii", "consommation_ia", "prospects_vitrine", "whatsapp_contacts",
    "social_posts", "social_post_variants", "social_publications",
    "social_analytics", "social_agent_runs",
    "abonnements_membres", "publications_enregistrees", "missions_longues",
    // ex-script : protégées en production par `scripts/securiser-rls.js`, donc
    // par un geste manuel. Elles sont créées au démarrage, elles y sont
    // verrouillées maintenant.
    "memoire_sessions", "projets_samii", "samii_connaissances",

    // ex-conditionnelles : elles vivaient en production sans acte de naissance
    // dans le dépôt. Le bloc « les six tables sans acte de naissance » les
    // crée maintenant au démarrage, donc elles quittent
    // `A_VERROUILLER_SI_PRESENTE` pour la promesse forte de cette liste.
    "cartes_achats", "push_subscriptions", "livraisons", "livreurs",
    "stories", "stories_vues",

    // ── CE QUI N'EST PAS DANS CETTE LISTE, ET POURQUOI ────────────────────
    //
    // `tests/schema-neuf.test.js` refuse — à raison — qu'on inscrive ICI une
    // table que le démarrage ne fabrique pas : la protection ne s'appliquerait
    // jamais, et la liste aurait l'air complète en ne protégeant rien.
    //
    // C'est la règle qui décide où va une table : créée au démarrage → ici ;
    // présente sans être créée → `A_VERROUILLER_SI_PRESENTE`.
];

// ══════════════════════════════════════════════════════════════════════════
// LES TABLES QUI EXISTERAIENT SANS ÊTRE CRÉÉES ICI — AUJOURD'HUI, AUCUNE
// ══════════════════════════════════════════════════════════════════════════
//
// ✅ CETTE LISTE EST VIDE, ET C'ÉTAIT LE BUT ANNONCÉ.
//
// Elle a porté six tables — `cartes_achats`, `push_subscriptions`,
// `livraisons`, `livreurs`, `stories`, `stories_vues` — qui vivaient en
// production sans qu'AUCUNE ligne du dépôt ne les fabrique. Leur protection
// tenait à `scripts/securiser-rls.js` ou à un geste manuel non retracé : donc
// à rien, sur une base recréée.
//
// Le 2026-09-30, leur DDL est entré dans `BLOCS` (bloc « les six tables sans
// acte de naissance », structure relevée sur la production colonne par
// colonne). Elles sont donc passées dans `A_VERROUILLER`, dont la promesse
// est plus forte : « nous la créons DONC nous la verrouillons ».
//
// ── POURQUOI ON GARDE LE MÉCANISME MALGRÉ TOUT ────────────────────────────
//
// Une liste vide n'est pas un mécanisme mort. Le jour où une table apparaît
// en production sans acte de naissance — une migration passée à la main, une
// table créée dans Studio — elle a sa place ici LE TEMPS qu'on écrive son
// DDL. Sans cette liste, le choix serait entre « pas protégée » et « inscrite
// dans A_VERROUILLER où la protection ne s'appliquerait jamais ».
//
// ⚠️ CE N'EST PAS UNE DEUXIÈME LOGIQUE DE SÉCURITÉ. C'est la même boucle, le
// même `ENABLE ROW LEVEL SECURITY`, la même absence de politique. Seule la
// promesse diffère : au-dessus « nous la créons donc nous la verrouillons » ;
// ici « si elle est là, elle est verrouillée ».
//
// LA RÈGLE, en une phrase : créée au démarrage → `A_VERROUILLER` ; présente
// sans être créée → ici. `tests/schema-couverture.test.js` refuse qu'une
// table créée au démarrage reste dans cette liste.
const A_VERROUILLER_SI_PRESENTE = [];

// Les rôles qui ne doivent PAS pouvoir vider une table. Ce sont les deux rôles
// que Supabase expose : `anon` porte la clé publiable, `authenticated` un
// utilisateur connecté via leur authentification. Le geste est en bas de
// `preparer()`, avec la mesure et ce qu'il ne couvre pas.
//
// Déclarés ici, et non écrits dans la requête, pour que `tests/rls.test.js`
// éprouve LA LISTE et non une copie : un rôle ajouté demain est couvert sans
// que personne pense à toucher au test.
const SANS_TRUNCATE = ["anon", "authenticated"];

async function preparer() {
    let creees = 0;
    let echecs = 0;

    for (const bloc of BLOCS) {
        for (const sql of bloc.sql) {
            try {
                await db.query(sql);
                creees++;
            } catch (err) {
                echecs++;
                console.error(`❌ Schéma (${bloc.nom}) : ${err.message}`);
            }
        }
    }

    // Les élargissements passent après les créations : une table qui vient
    // d'être créée a déjà le bon type, la condition ci-dessous ne fait rien.
    for (const m of ELARGISSEMENTS) {
        try {
            const actuel = await typeDe(m.table, m.colonne);
            if (!actuel || !m.depuis.includes(actuel)) continue;
            await db.query(
                `ALTER TABLE public.${m.table}
                 ALTER COLUMN ${m.colonne} TYPE ${m.vers} USING ${m.colonne}::${m.vers}`,
            );
            console.log(`🔧 ${m.table}.${m.colonne} : ${actuel} → ${m.vers.toLowerCase()} (${m.pourquoi}).`);
        } catch (err) {
            echecs++;
            console.error(`❌ Élargissement (${m.table}.${m.colonne}) : ${err.message}`);
        }
    }

    // La vérification ne corrige rien : elle dit tout haut ce qui ne colle pas,
    // au démarrage, plutôt que de laisser un client le découvrir en cliquant.
    for (const a of ATTENDUS) {
        try {
            const actuel = await typeDe(a.table, a.colonne);
            if (actuel === null) {
                console.warn(`⚠️ Schéma : ${a.table}.${a.colonne} est absente — le code compte dessus.`);
            } else if (actuel !== a.type) {
                console.warn(`⚠️ Schéma : ${a.table}.${a.colonne} est en « ${actuel} », le code attend « ${a.type} ».`);
            }
        } catch { /* base momentanément injoignable : déjà signalé plus haut */ }
    }

    // On demande d'abord LESQUELLES existent, au lieu de lancer l'ALTER et de
    // laisser l'erreur tomber : `services/db.js` journalise tout échec, et une
    // base neuve affichait cinq « ❌ relation does not exist » parfaitement
    // normaux au démarrage. Un ❌ qui ne veut rien dire apprend à ignorer les
    // vrais. Même geste que `scripts/securiser-rls.js`, qui interroge la base
    // avant d'agir.
    let siPresentes = [];
    try {
        const trouvees = await db.query(
            `SELECT relname FROM pg_class
              WHERE relnamespace = 'public'::regnamespace AND relkind = 'r'
                AND relname = ANY($1)`,
            [A_VERROUILLER_SI_PRESENTE],
        );
        siPresentes = trouvees.map((r) => r.relname);
    } catch { /* base injoignable : déjà signalé plus haut */ }

    // Une seule boucle pour les deux listes : même ALTER, même absence de
    // politique. Seule la promesse diffère — au-dessus « nous la créons donc
    // nous la verrouillons », ici « si elle est là, elle est verrouillée ».
    for (const table of [...A_VERROUILLER, ...siPresentes]) {
        try {
            await db.query(`ALTER TABLE public.${table} ENABLE ROW LEVEL SECURITY`);
        } catch (err) {
            // La table peut ne pas exister si son bloc a échoué : inutile de
            // crier deux fois pour la même cause.
            if (!/does not exist/i.test(err.message)) {
                console.warn(`⚠️ RLS (${table}) : ${err.message}`);
            }
        }
    }

    // ── TRUNCATE : LE VERROU QUE RLS NE POSE PAS ──────────────────────────
    //
    // PostgreSQL ne fait pas passer TRUNCATE par les politiques : c'est le
    // GRANT qui décide. Une table peut donc avoir RLS active, ne rien laisser
    // lire à `anon`... et se laisser VIDER par lui. Mesuré le 2026-09-30 :
    // `anon` et `authenticated` détenaient TRUNCATE sur les 107 tables.
    //
    // DEUX GESTES, PARCE QU'UN SEUL NE TIENT PAS :
    //   1. les tables qui existent maintenant ;
    //   2. celles que ce fichier créera demain. `pg_default_acl` accordait
    //      « arwdDxtm » — le D est TRUNCATE — à toute table future. Sans le
    //      second ordre, la prochaine table ajoutée ici serait arrivée avec
    //      TRUNCATE ouvert à la clé publiable, et le premier n'y aurait rien
    //      changé.
    //
    // Appliqué en production par migration le 2026-09-30 ; répété ici parce
    // qu'une protection qui ne vit que dans une migration passée ne revient
    // PAS sur une base recréée. C'est la leçon des trois « ex-script »
    // ci-dessus, payée une fois.
    //
    // `anon` et `authenticated` sont des rôles Supabase : ils n'existent pas
    // sur un Postgres local. On DEMANDE donc lesquels sont là avant d'agir,
    // au lieu de lancer le REVOKE et de laisser l'erreur tomber — même geste,
    // et même raison, que le verrou conditionnel juste au-dessus :
    // `services/db.js` journalise TOUT échec, et un Postgres local affichait
    // deux « ❌ role "anon" does not exist » parfaitement normaux à chaque
    // démarrage. Un ❌ qui ne veut rien dire apprend à ignorer les vrais.
    //
    // ⚠️ CE QUE CECI NE FERME PAS : `pg_default_acl` porte aussi une entrée
    // posée par `supabase_admin`, qui vaut pour les tables créées PAR lui —
    // le tableau de bord Supabase. Notre connexion est `postgres`, ni
    // superutilisateur ni membre de supabase_admin : elle ne peut pas la
    // modifier. Une table créée à la main dans Studio arrive donc encore avec
    // TRUNCATE ouvert. Le serveur, lui, crée tout en `postgres`.
    //
    // Les noms de rôles sont interpolés parce qu'un GRANT/REVOKE n'accepte pas
    // de paramètre à cette place. Ils ne viennent PAS de l'extérieur : ce sont
    // ceux que `pg_roles` a confirmés parmi `SANS_TRUNCATE`, une constante de
    // ce fichier. Ils ne peuvent valoir que « anon » ou « authenticated ».
    try {
        const presents = (await db.query(
            `SELECT rolname FROM pg_roles WHERE rolname = ANY($1)`,
            [SANS_TRUNCATE],
        )).map((r) => r.rolname);

        if (presents.length) {
            const roles = presents.join(", ");
            await db.query(`REVOKE TRUNCATE ON ALL TABLES IN SCHEMA public FROM ${roles}`);
            await db.query(
                `ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE TRUNCATE ON TABLES FROM ${roles}`);
        }
    } catch (err) {
        console.warn(`⚠️ TRUNCATE (${SANS_TRUNCATE.join(", ")}) : ${err.message}`);
    }

    console.log(echecs === 0
        ? `✅ Schéma vérifié (${creees} instructions, ${A_VERROUILLER.length} tables protégées).`
        : `⚠️ Schéma vérifié avec ${echecs} échec(s) — voir ci-dessus.`);
    return { creees, echecs };
}

module.exports = {
    preparer, BLOCS, A_VERROUILLER, A_VERROUILLER_SI_PRESENTE, SANS_TRUNCATE,
    ELARGISSEMENTS, ATTENDUS,
};
