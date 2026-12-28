# Voix multilingue SAMII — état du prototype

## Objectif
Donner à SAMII une voix masculine française et une voix en darija algérienne, sans remplacer les fournisseurs existants et sans modifier `index.js`.

## Français — prototype choisi : tiny-voca-fr
- Projet : [DanielSuncost/tiny-voca-fr](https://github.com/DanielSuncost/tiny-voca-fr)
- Licence annoncée : Apache-2.0 pour le code et les poids.
- Modèle compact : 4,5 millions de paramètres, poids ONNX annoncés à environ 18 Mo.
- Deux voix françaises : `FR_F1` et `FR_M1`; `FR_M1` est la voix masculine.
- Fonctionne dans le navigateur via ONNX Runtime Web et eSpeak NG WebAssembly, sans calcul TTS sur Render.
- Limites déclarées par l'auteur : la voix masculine est moins naturelle que la féminine, une légère trace mécanique peut subsister, et le modèle ne fait pas de streaming.

Un banc d'écoute isolé a été ajouté : `public/essais/voix-francaise.html`. Il charge le modèle depuis Hugging Face au premier essai et le met en cache dans le navigateur. Il n'est pas raccordé à la voix de production de SAMII. L'écoute réelle doit précéder toute activation.

Les fichiers `worker.js`, `frontend-fr.js` et la licence Apache-2.0 ont été copiés depuis le dépôt upstream dans `public/js/vendor/tiny-voca-fr/`; les sources et attributions sont conservées.

## Darija — candidat : Hadra-TTS Kokoro 82M
- Modèle : [touati-kamel/Hadra-TTS-kokoro](https://huggingface.co/touati-kamel/Hadra-TTS-kokoro)
- Licence annoncée sur la fiche : Apache-2.0.
- Spécialisation annoncée : darija algérienne, phonologie régionale et mélange français/darija.
- Profil masculin grave annoncé : `rawi`.
- Le dépôt de poids fait environ 656 Mo.

**Blocage à lever avant intégration :** la fiche annonce les voix `kahwa`, `rawi` et `loubna`, mais son exemple de pipeline de production appelle `KPipeline` avec `voice="am_adam"` au lieu de charger explicitement le fichier `voices/rawi.pt`. L'exemple de chargement direct est incomplet. Je ne vais donc pas prétendre que la voix `rawi` fonctionne tant que son chargement exact n'est pas reproduit et écouté. Le dépôt de modèle doit être validé sur CPU et sa chaîne d'inférence confirmée avant d'écrire l'adaptateur SAMII.

## Architecture cible
1. Garder le serveur Node/Render et la voix actuelle intacts.
2. Français : modèle léger dans le navigateur, avec téléchargement différé et cache local.
3. Darija : moteur séparé tant que son empreinte mémoire et sa méthode d'inférence ne sont pas confirmées.
4. Détection de script/langue côté client : arabe vers moteur darija; français vers moteur français.
5. Piper, navigateur et ElevenLabs restent des replis. Aucun texte privé ne doit être journalisé.

## Étapes restantes
- Faire écouter le prototype français `FR_M1` et vérifier son rendu sur ordinateur et téléphone.
- Reproduire le chargement du vrai checkpoint Hadra avec le profil `rawi`, puis produire et écouter plusieurs phrases algériennes (arabe et mélange français/darija).
- Ajouter des tests d'intégration et le routage multilingue uniquement après validation des deux sorties audio.
- N'activer la voix en production qu'après tests, mesure de latence et validation du coût.

## Garde-fous
- Aucun changement de `index.js`.
- Aucun retrait ou remplacement de Piper.
- Aucun changement des commandes Build/Start ni des variables Render.
- Aucun déploiement ni fusion dans `OG.LABO` avant validation audio réelle.
