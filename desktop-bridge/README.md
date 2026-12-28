# SAMII Desktop Bridge — conception initiale

## Rôle

Processus séparé installé sur le PC Windows de l'utilisateur. Il ne remplace pas SAMII Cloud et ne modifie pas le serveur Render. Il expose les capacités locales uniquement à SAMII après enrôlement explicite de l'appareil.

## Architecture cible

- SAMII Cloud reste l'autorité : identité, utilisateurs, espaces, permissions, missions et journal d'audit.
- Le Bridge initie lui-même une connexion sortante TLS vers SAMII Cloud. Aucun port entrant n'est ouvert sur le PC.
- Ollama reste lié à l'interface locale (127.0.0.1:11434) et n'est jamais exposé directement sur Internet.
- Le navigateur est automatisé en priorité par Playwright, dans un profil dédié et isolé. Le contrôle global du bureau est exclu de la première version.
- Le Bridge ne lit aucun fichier personnel par défaut.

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

## Tests automatisés

Le workflow `.github/workflows/desktop-bridge.yml` exécute les vérifications de syntaxe Node.js 22 puis `node desktop-bridge/agent.test.js` à chaque modification du runtime. La fusion de ce workflow dans `OG.LABO` permet maintenant de déclencher ces tests sur cette demande de fusion.

## Non-objectifs

Pas de prise de contrôle invisible du PC, pas d'accès distant général, pas d'exposition publique d'Ollama, pas de déploiement automatique sur Render.
