# SAMII Desktop Bridge

## Fonctionnement

Le Bridge est un processus Node.js lancé sur le PC Windows. Il relie SAMII Cloud à Ollama local, sans exposer Ollama sur Internet.

- Le PC ouvre uniquement une connexion HTTPS sortante vers SAMII Cloud.
- Ollama reste accessible uniquement sur `127.0.0.1:11434`.
- Le planner commun essaie Qwen local en premier pour les tours textuels lorsque l'appareil actif appartient au compte et au QG concernés.
- Cette priorité est commune aux canaux qui passent par le planner : QG, Jarvis, WhatsApp, Telegram et autres intégrations.
- Si le PC est hors ligne, non enrôlé, si Qwen est incertain ou si la demande nécessite une action, un outil, une donnée externe, une recherche Web ou la vision, SAMII délègue à Gemini.
- Un compte sans appareil local actif continue d'utiliser le moteur Cloud.

## Sécurité

1. Enrôlement depuis une session SAMII authentifiée, par code à usage unique valable cinq minutes.
2. Jeton distinct par appareil, stocké chiffré par DPAPI Windows et révocable depuis SAMII.
3. HTTPS obligatoire pour les serveurs distants ; HTTP n'est accepté que pour les tests sur localhost.
4. Le Cloud ne peut envoyer que des missions `llm.generate` avec un prompt limité. Aucun shell, aucune commande arbitraire, aucun accès général au disque.
5. Les missions sont cloisonnées par utilisateur, QG, communauté et appareil.
6. Le Bridge traite une génération à la fois, avec un délai maximal local.
7. Un jeton révoqué est effacé lorsque le Cloud le refuse. Un jeton expiré après 90 jours nécessite un nouvel enrôlement.

## Démarrage sur Windows

Prérequis : Node.js 22, Ollama démarré et le modèle `qwen3:4b` installé.

1. Depuis une session SAMII authentifiée, créer un code avec `POST /desktop-bridge/enrollments` et le champ `deviceName`.
2. Dans PowerShell, définir temporairement `SAMII_CLOUD_URL` avec l'URL HTTPS de SAMII et `SAMII_ENROLLMENT_CODE` avec le code reçu.
3. Lancer `node desktop-bridge/agent.js`.
4. Le Bridge échange le code, chiffre le jeton avec DPAPI dans le profil Windows, puis commence le polling Cloud.
5. Arrêter avec `Ctrl+C`. Aucun port entrant n'est nécessaire.

Le jeton n'est pas écrit en clair dans le dépôt ou dans un fichier de configuration. Le code d'enrôlement est à usage unique.

## Limites actuelles

- Seule la capacité `llm.generate` est active.
- Pas de navigation Playwright, pas d'accès aux fichiers personnels et pas de contrôle global du bureau.
- Le flux local renvoie une réponse complète, pas des tokens en streaming.
- Les tours qui nécessitent des outils ou des capacités distantes sont traités par Gemini.
- Le connecteur Windows doit être lancé sur chaque appareil qui doit fournir son propre calcul local.

## Tests

Le workflow `.github/workflows/desktop-bridge.yml` vérifie la syntaxe et les protections du runtime. La suite `desktop-bridge-cloud.test.js` couvre aussi le polling sortant et le retour d'une mission simulée. La suite `desktop-inference.test.js` couvre le routage Qwen puis la délégation à Gemini.
