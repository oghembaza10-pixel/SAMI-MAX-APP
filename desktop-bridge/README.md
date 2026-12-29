# SAMII Desktop Bridge — conception initiale

## Rôle

Processus séparé installé sur le PC Windows de l'utilisateur. Il ne remplace pas SAMII Cloud et ne modifie pas le serveur Render. Il expose les capacités locales uniquement à SAMII après enrôlement explicite de l'appareil.

## Architecture en place

- SAMII Cloud reste l'autorité : identité, utilisateurs, espaces, permissions et file de missions.
- Le Bridge initie une connexion HTTPS sortante vers SAMII Cloud ; aucun port entrant n'est ouvert sur le PC.
- Ollama reste lié à `127.0.0.1:11434) et n'est jamais exposé sur Internet.
- Le planner commun essaie Qwen local en premier pour les conversations textuelles. Si le PC n'est pas enrôlé/en ligne, si la réponse locale est incertaine ou si la demande exige un outil, une recherche ou une vision, le tour revient à Gemini.
- Les canaux qui utilisent le planner partagent cette règle : QG, Jarvis, WhatsApp, Telegram et autres intégrations raccordées au même cerveau.
- Chaque appareil ne traite que les missions de son propre compte et de son QG. Un client sans appareil local actif reste servi par le moteur Cloud.
- Le navigateur, les fichiers personnels et le contrôle global du bureau ne sont pas activés.

## Contrat de sécurité obligatoire

1. Enrôlement par code à usage unique, à durée courte, confirmé depuis une session SAMII authentifiée.
2. Jeton propre à chaque appareil, révocable depuis SAMII ; stockage Windows protégé (Credential Manager/DPAPI), jamais dans le dépôt.
3. Connexion sortante uniquement, TLS obligatoire, validation stricte du serveur et renouvellement des jetons.
4. Liste blanche de capacités et de chemins ; aucun shell arbitraire, aucune exécution de commande reçue du cloud.
5. Autorisation explicite avant envoi de messages, paiement, suppression, publication ou toute action irréversible.
6. Journal local minimal et journal cloud des actions, sans enregistrer les secrets ni le contenu privé inutile.
7. Limites de taille, durée, fréquence et concurrence ; arrêt d'urgence local.
8. Refus par défaut si l'appareil est révoqué, si la permission manque ou si le serveur n'est pas joignable.

## Capacités de la première version

- device.health : état du Bridge, version et disponibilité d'Ollama ; aucune donnée personnelle.
- llm.generate : demande locale à Ollama avec modèle autorisé, délai maximal et taille de prompt limitée.
- browser.open et browser.navigate : navigation Playwright dans un profil SAMII dédié, sans accès aux mots de passe du navigateur personnel.
- Aucune commande terminal, aucun accès général au disque, aucun clic global sur le bureau dans cette première version.

## Dépendances et contraintes du dépôt

Le dépôt SAMII demande de ne pas modifier index.js, package.json, le schéma SQL ou les variables d'environnement sans accord explicite. Le Bridge est donc conçu comme un projet autonome, sous desktop-bridge/, avec ses propres dépendances et son propre cycle de tests. L'intégration cloud attendra un endpoint dédié et audité côté SAMII.

## Étapes de réalisation

1. Définir le protocole cloud (enrôlement, heartbeat, révocation, messages signés).
2. Implémenter le service Windows local et son stockage de jeton.
3. Ajouter le client Ollama local, avec vérification de disponibilité et limites.
4. Ajouter Playwright dans un profil isolé et des capacités restreintes.
5. Ajouter l'endpoint cloud dans une branche séparée après audit des middlewares d'authentification, du cloisonnement par communauté et des journaux.
6. Tester les révocations, les tentatives de rejeu, les permissions refusées, les coupures réseau et les mises à jour.

## Démarrage du connecteur Cloud Windows

Prérequis : Node.js 22, Ollama démarré sur le PC et le modèle `qwen3:4b` installé.

1. Depuis une session SAMII authentifiée, créer un code d'enrôlement via `POST /desktop-bridge/enrollments` avec `deviceName`. Le code est à usage unique et expire après cinq minutes.
2. Dans PowerShell, définir temporairement `SAMII_CLOUD_URL` avec l'URL HTTPS de SAMII et `SAMII_ENROLLMENT_CODE` avec le code reçu.
3. Lancer `node desktop-bridge/agent.js`. Le Bridge échange le code, chiffre le jeton appareil avec DPAPI dans le profil Windows, puis interroge la file Cloud.
4. Le jeton n'est jamais écrit en clair dans le dépôt ni dans un fichier de configuration. Il est lié au compte Windows courant.
5. Pour arrêter : `Ctrl+C). Une révocation dans SAMII bloque le prochain polling. Le jeton a une durée de vie de 90 jours ; un nouvel enrôlement sera nécessaire après expiration ou révocation.

Le PC ne reçoit que des missions `llm.generate`. Il n'exécute aucune commande shell reçue du Cloud. Le connecteur ne peut traiter qu'une génération à la fois et applique un délai maximal local.

## Tests automatisés

Le workflow `.github/workflows/desktop-bridge.yml` exécute les vérifications de syntaxe Node.js 22 puis `node desktop-bridge/agent.test.js` à chaque modification du runtime. La fusion de ce workflow dans `OG.LABO` permet maintenant de déclencher ces tests sur cette demande de fusion.

## Non-objectifs

Pas de prise de contrôle invisible du PC, pas d'accès distant général, pas d'exposition publique d'Ollama, pas de déploiement automatique sur Render.
