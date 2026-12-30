# Pupitre Piano v2.0 — Mise à jour pour Samsung Galaxy Tab S7 FE

## Nouveautés de la version 2.0
1. **Chargement direct au lancement sans redemander le dossier** : le catalogue complet et les fichiers PDF sont mis en cache miroir local (`IndexedDB`) dès la première indexation. Toutes vos partitions chargent et s'ouvrent instantanément dès l'ouverture de l'application (le réglage d'emplacement du dossier est rangé dans `⚙️ Paramètres → Dossier & Appli`).
2. **Profils Donna (rose) et Gaëtan (bleu) par défaut** : bascule en 1 tap depuis la barre supérieure, avec réglages indépendants liés au profil actif dans `⚙️ Paramètres`.
3. **Option pour masquer tous les commentaires et aides de tutoriel** : dans `⚙️ Paramètres → Profils & Réglages`.
4. **Filtres et tris réorganisés en grilles 2×2 et segments clairs** : plus aucun bouton (*Modifiés*, *Maîtrisé*, *A → Z*) n'est coupé, en portrait comme en paysage.
5. **Correction du message d'erreur `classList` à l'enregistrement** : l'écrasement du PDF s'exécute proprement sans erreur parasite.
6. **Outil Texte au clavier (`🔤`)** : s'utilise conjointement avec le stylo (`✏️`), le surligneur (`🖍️`) et la gomme (`🧽`), avec symboles musicaux rapides (`♯`, `♭`, `♮`, `♩=`, `𝑝`, `𝑚𝑓`, `𝑓`), déplacement libre et intégration directe dans le PDF écrasé.
7. **20 couleurs + sélecteur libre & curseurs continus de largeur** : curseurs fluides pour le stylo, le surligneur (largeur + transparence), la taille du texte et la gomme.

## Comment envoyer cette mise à jour sur votre tablette en 1 minute
1. Sur votre ordinateur, ouvrez votre dépôt GitHub existant, cliquez sur **Add file → Upload files**.
2. Glissez les fichiers décompressés (`index.html`, `styles.css`, `app.js`, `sw.js`, `manifest.json`, `icon-192.png`, `icon-512.png`) : GitHub remplace automatiquement les anciens fichiers du même nom. Cliquez sur **Commit changes**.
3. Patientez ~1 minute, activez le Wi-Fi sur la Samsung S7 FE, ouvrez **Pupitre Piano**, attendez 3 secondes, puis fermez et rouvrez l'application une fois. La version 2.0 est installée hors-ligne !
