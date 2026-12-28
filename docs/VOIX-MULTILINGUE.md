# Voix multilingue SAMII — état de l'intégration

## Français — moteur retenu : tiny-voca-fr
- Projet upstream : [DanielSuncost/tiny-voca-fr](https://github.com/DanielSuncost/tiny-voca-fr)
- Licence annoncée : Apache-2.0 pour le code et les poids.
- Modèle : 4,5 millions de paramètres, ONNX annoncé autour de 18 Mo.
- Voix sélectionnée : `FR_M1` (masculine). `FR_F1` est également publiée.
- Inférence dans le navigateur avec ONNX Runtime Web et eSpeak NG WebAssembly ; aucun calcul TTS supplémentaire sur Render.
- Le modèle est téléchargé à la demande après activation de la voix et mis en cache côté navigateur.
- L'adaptateur SAMII est `public/js/voix-tiny-voca-fr.js`. Il est appelé par `public/js/voix-sortie.js` avant les fournisseurs existants.
- En cas d'échec du téléchargement, du worker ou de la lecture, SAMII revient aux fournisseurs déjà présents. Piper n'est ni supprimé ni modifié.

**Limite connue :** l'auteur indique que la voix masculine est moins naturelle que la féminine et peut conserver une légère sonorité mécanique. L'intégration technique est présente dans cette branche, mais la qualité audio et la latence doivent encore être écoutées et mesurées sur un vrai navigateur avant fusion/production.

Un banc d'écoute isolé reste disponible : `/essais/voix-francaise.html`.

## Darija — candidat à valider : Hadra-TTS Kokoro 82M
- Modèle : [touati-kamel/Hadra-TTS-kokoro](https://huggingface.co/touati-kamel/Hadra-TTS-kokoro)
- Licence annoncée sur la fiche : Apache-2.0.
- Spécialisation annoncée : darija algérienne, phonologie régionale et mélange français/darija.
- Profil masculin grave annoncé : `rawi`.
- Le dépôt de poids fait environ 656 Mo.

**Blocage :** la fiche annonce `kahwa`, `rawi` et `loubna`, mais son exemple de pipeline de production appelle `KPipeline` avec `voice="am_adam"` au lieu de charger explicitement `voices/rawi.pt`. L'exemple de chargement direct est incomplet. Aucune intégration arabe ne sera déclarée avant reproduction du chargement exact, écoute et mesure CPU/RAM.

## Architecture et garde-fous
1. Le français est routé vers `FR_M1` quand le moteur est prêt.
2. Le téléchargement français est différé et s'effectue dans le navigateur.
3. Les fournisseurs actuels restent disponibles en secours.
4. Le moteur darija reste séparé jusqu'à validation technique.
5. Aucun texte privé n'est journalisé par l'adaptateur.
6. Aucun changement de `index.js`, du schéma, des variables Render ou des commandes Build/Start.
7. Aucun déploiement ni fusion dans `OG.LABO` avant validation audio et CI.
