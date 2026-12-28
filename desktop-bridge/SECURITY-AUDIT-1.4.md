# Brique 1.4 — audit préalable du pont Cloud ↔ PC

Statut : audit documentaire uniquement. Aucun code applicatif, aucune configuration, aucun schéma SQL et aucune variable d'environnement n'ont été modifiés.

Branche de travail : `audit/desktop-bridge-1-4`, créée depuis `OG.LABO`.

## 1. État vérifié

### Runtime local existant

`desktop-bridge/agent.js` fournit actuellement un service HTTP limité à `127.0.0.1`, avec :
- jeton aléatoire temporaire en mémoire ;
- vérification de l'origine navigateur et de l'en-tête Host ;
- accès à un seul modèle fixé (`qwen3:4b`) sur Ollama local ;
- limites de taille, fréquence, concurrence et durée ;
- aucune commande shell ni lecture générale du disque.

Ce runtime est local uniquement. Il ne possède pas encore de transport sortant vers SAMII Cloud, d'enrôlement d'appareil, de stockage persistant de jeton ni de mécanisme de révocation cloud.

### Sessions HTTP

Dans `index.js`, Express utilise `express-session` avec `connect-pg-simple` et une table PostgreSQL `session`. Cette session HTTP n'est pas automatiquement appliquée à Socket.IO.

### Point bloquant — Socket.IO

Le serveur est créé avec `new Server(server)`. Le bloc de connexion Socket.IO accepte ensuite un événement client `join` contenant une chaîne `workspaceId`, puis appelle directement `socket.join(workspaceId)`.

Dans le code examiné, ce gestionnaire ne vérifie ni la session de l'utilisateur, ni son identité, ni son appartenance au workspace demandé avant de rejoindre la room. Le service `services/socketService.js` permet par ailleurs d'émettre des événements vers ces rooms.

**Conséquence :** un client Socket.IO ne doit pas pouvoir choisir librement la room d'un workspace. Selon les événements effectivement émis dans ces rooms, cela peut exposer des mises à jour appartenant à un autre espace. Il faut traiter ce point comme un bloqueur de sécurité avant de faire transiter des données ou des capacités du Desktop Bridge par Socket.IO.

Correction attendue, à concevoir et tester avant toute modification :
1. authentifier le handshake Socket.IO à partir de la session serveur existante ;
2. refuser par défaut les connexions sans session valide ;
3. vérifier en base que l'utilisateur appartient bien au workspace demandé ;
4. dériver les rooms côté serveur depuis les droits vérifiés, jamais depuis un identifiant arbitraire fourni par le navigateur ;
5. vérifier les événements émis et leurs données, puis tester les tentatives d'accès croisé entre deux comptes et deux communautés.

Le correctif toucherait au bloc Socket.IO d'`index.js` et probablement à un nouveau module dédié. **Aucune modification de ce bloc n'est incluse dans cette brique documentaire.**

### A2A et MCP

Les routes A2A et MCP ne posent pas actuellement une authentification générale par clé. Le registre `services/competencesAgents.js` déclare cependant une seule compétence publique : `commerce-afrique-francophone`. Elle consulte un registre de données publiques, n'accède pas aux données d'un marchand et n'appelle aucun modèle. Elle est plafonnée et l'autorisation refuse par défaut toute future compétence déclarée avec `acces: "cle"` si la clé ou la portée explicite manque.

Avant d'ajouter une compétence privée ou coûteuse, l'authentification par clé et les portées doivent être obligatoires sur cette capacité.

### Clés API partenaires

Le mécanisme existant de `api_cles` est destiné aux intégrations partenaires : empreinte SHA-256 en base, portées, rattachement workspace/agence et révocation. Les accès d'agence sont revérifiés en base à chaque appel.

Ces clés ne doivent pas être réutilisées comme jetons de Desktop Bridge : l'identité, les permissions, le cycle de vie et la révocation d'un appareil sont différents. Le Bridge doit avoir des identifiants propres, liés à un appareil et révocables indépendamment.

### Schéma

Le schéma existant contient notamment `api_cles`, `webhooks_sortants` et `api_journal`. Aucun registre dédié aux appareils Desktop Bridge / enrôlements n'a été identifié dans le schéma inspecté.

Toute table d'appareils ou d'enrôlement nécessitera une proposition SQL séparée, une stratégie de migration non destructive et l'accord explicite du propriétaire avant toute modification du schéma.

## 2. Architecture cible proposée

- Le Desktop Bridge ouvre lui-même une connexion TLS sortante vers le Cloud ; aucun port entrant n'est ouvert sur le PC.
- L'enrôlement commence depuis une session SAMII authentifiée, avec un code à usage unique, court et consommable une seule fois.
- Chaque appareil reçoit un identifiant et un secret distincts. Le secret n'est affiché qu'une fois, stocké côté Windows via DPAPI / Credential Manager et conservé côté serveur sous forme d'empreinte.
- Les jetons sont limités à des capacités explicites et peuvent être révoqués immédiatement.
- Le Cloud ne transmet jamais de commande shell arbitraire. Il ne peut appeler que des capacités inscrites dans une liste blanche.
- Les actions sensibles (publication, envoi de message, suppression, paiement) exigent une confirmation humaine.
- Le protocole prévoit expiration, renouvellement, anti-rejeu, limites de débit, heartbeat, journal d'audit et arrêt d'urgence local.
- Ollama reste exclusivement lié à `127.0.0.1:11434`.

## 3. Ordre de réalisation

1. Corriger et tester le contrôle d'accès Socket.IO dans une modification ciblée d'`index.js` — après accord explicite.
2. Créer un module autonome de gestion des appareils et du protocole d'enrôlement.
3. Soumettre séparément la migration SQL minimale pour les appareils et leurs jetons — après accord explicite.
4. Ajouter le transport TLS sortant dans `desktop-bridge/`, sans ouvrir de port entrant.
5. Ajouter les tests d'enrôlement, expiration, révocation, rejeu, isolation des workspaces et des communautés, coupure réseau et permissions.
6. Déployer uniquement après validation explicite ; aucun déploiement Render n'est autorisé par ce document.

## 4. Fichiers protégés et limites

- `index.js` : aucun changement dans cet audit. Toute modification future devra être un petit diff ciblé, relu ligne par ligne et couvert par des tests.
- `services/schema.js` : aucun changement dans cet audit.
- `package.json`, variables d'environnement et configuration Render : aucun changement.
- Aucun secret, jeton ou identifiant personnel n'est ajouté au dépôt.
- La branche principale `OG.LABO` et la production ne sont pas modifiées par ce document.

## 5. Tests de sécurité obligatoires avant ouverture

- un utilisateur A ne peut jamais rejoindre la room du workspace B ;
- un utilisateur non connecté ne peut rejoindre aucune room privée ;
- un utilisateur d'une communauté partenaire ne peut recevoir aucun événement de la communauté maison, et inversement ;
- un appareil révoqué ne peut plus établir ni conserver de session Cloud ;
- un code d'enrôlement expiré, déjà consommé ou rejoué est refusé ;
- une capacité non listée, un modèle non autorisé ou une commande système est refusé ;
- les coupures réseau et redémarrages ne réactivent pas un jeton révoqué.

---
Document de cadrage technique ; il ne constitue ni une activation Cloud ni une autorisation de migration ou de déploiement.
