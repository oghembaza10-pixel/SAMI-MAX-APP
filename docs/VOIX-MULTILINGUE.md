# Voix multilingue SAMII — plan d'intégration

## Objectif
Ajouter une synthèse vocale française et une synthèse en darija algérienne, sans remplacer les replis existants et sans modifier `index.js`.

## Moteurs retenus pour validation
- Français : **MeloTTS** (`myshell-ai/MeloTTS`), licence MIT annoncée par le dépôt officiel, prise en charge du français et inférence CPU annoncée comme temps réel. Le dépôt documente un identifiant de locuteur `FR`, mais ne garantit pas à lui seul une voix masculine : valider le timbre à l'écoute avant de l'activer comme voix principale.
- Darija : **Hadra-TTS Kokoro 82M** (`touati-kamel/Hadra-TTS-kokoro`), fiche modèle sous Apache-2.0, avec le profil masculin grave `rawi` et prise en charge annoncée du mélange darija/français. La fiche contient des exemples d'inférence qui doivent être reproduits et vérifiés avec les poids réels avant mise en production.
- Ne pas intégrer **EL-HARRACHI-Lite** dans une offre commerciale tant qu'une autorisation commerciale écrite n'a pas été obtenue : sa licence communautaire actuelle réserve l'usage commercial à un accord payant.

## Architecture proposée
1. Garder le service Node/Render SAMII actuel inchangé pour l'instant.
2. Exécuter les moteurs Python dans un service TTS séparé, appelé par SAMII via une URL privée/configurée et un secret serveur.
3. Ajouter ensuite une route SAMII authentifiée qui relaie uniquement le texte borné et la langue demandée, sans exposer le secret au navigateur.
4. Dans `public/js/voix-sortie.js`, sélectionner le moteur selon l'écriture du texte (arabe/darija ou latin/français), puis conserver Piper, navigateur et ElevenLabs comme replis.
5. Limiter les requêtes, fixer un délai d'attente, ne jamais journaliser le texte privé, et ne jamais rendre le service TTS accessible sans authentification.

## Ordre de travail
- Étape A : reproduire MeloTTS FR sur CPU, écouter et valider le rendu masculin, mesurer mémoire/latence.
- Étape B : reproduire Hadra-TTS avec le profil `rawi`, vérifier les voix et le mélange français/darija.
- Étape C : construire le service TTS isolé et ses tests.
- Étape D : raccorder SAMII derrière un indicateur de fonctionnalité, puis ouvrir une PR testée.
- Étape E : n'activer sur Render qu'après validation des ressources et du coût.

## Garde-fous
- Aucun changement de `index.js` dans cette première étape.
- Aucun remplacement ou retrait de Piper.
- Aucun changement de commande Build/Start Render ni aucune variable Render dans cette PR.
- Ne pas fusionner dans `OG.LABO` avant tests et validation du rendu audio réel.
