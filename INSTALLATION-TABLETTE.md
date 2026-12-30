# Pupitre Piano — Guide d'installation sur Samsung Galaxy Tab S7 FE (100 % gratuit & hors-ligne)

## Contenu du pack PWA
- `index.html` : Interface bibliothèque (liste à gauche + aperçu 1re page à droite) et lecteur plein écran.
- `styles.css` : Thème sombre spécial pupitre de piano adapté à l'écran 12,4" de la Samsung S7 FE (portrait et paysage).
- `app.js` : Gestion des profils utilisateurs, favoris, filtres, pédale Bluetooth, stylet S Pen et écrasement direct des PDF.
- `sw.js` : Service Worker mettant en cache l'application et les moteurs PDF (`pdf.js` et `pdf-lib`) dès la première ouverture pour un fonctionnement **100 % hors-ligne (mode avion)**.
- `manifest.json`, `icon-192.png`, `icon-512.png` : Manifeste WebAPK permettant d'installer l'application avec une vraie icône plein écran sur Android.

---

## Installation en 2 minutes via GitHub Pages (Gratuit, sans serveur à lancer)

1. Créez un compte gratuit sur [github.com](https://github.com) (si vous n'en avez pas) et cliquez sur **New repository**.
2. Nommez-le par exemple `pupitre-piano`, laissez-le en **Public**, cochez **Add a README file**, puis cliquez sur **Create repository**.
3. Cliquez sur **Add file → Upload files**, glissez-déposez les **7 fichiers** décompressés de ce ZIP (`index.html`, `styles.css`, `app.js`, `sw.js`, `manifest.json`, `icon-192.png`, `icon-512.png`) et cliquez sur **Commit changes**.
4. Allez dans **Settings → Pages** (dans le menu de gauche), sous **Branch** sélectionnez `main` (dossier `/ (root)`) puis cliquez sur **Save**.
5. Après ~45 secondes, votre lien `https://votre-nom.github.io/pupitre-piano/` est actif.
   *(Rappel : vos partitions PDF restent 100 % en local sur la mémoire de votre tablette et ne sont jamais envoyées sur Internet).*

## Sur votre Samsung Galaxy Tab S7 FE

1. Placez votre dossier de partitions dans un emplacement accessible comme `Documents/Partitions` (évitez la racine directe de `Téléchargements` qu'Android verrouille par sécurité).
2. Ouvrez une seule fois votre lien dans **Google Chrome** (v132+) ou **Samsung Internet** (v29+) en Wi-Fi.
3. Attendez que le voyant en haut à gauche affiche **« Hors-ligne prêt ✓ »** (2 secondes), puis appuyez sur **📲 Installer l'appli** (ou menu `⋮` → *Ajouter à l'écran d'accueil → Installer*).
4. Vous pouvez désormais **couper le Wi-Fi** et lancer **Pupitre Piano** depuis votre écran d'accueil !

## Astuces au pupitre
- **Stylet S Pen :** Le bouton **« ✒️ S Pen seul »** est activé par défaut : posez librement la main ou tournez les pages au doigt sans jamais faire de trace, seul le S Pen écrit ! Le bouton latéral du S Pen active aussi automatiquement la gomme.
- **Pédale Bluetooth :** Activez *Paramètres Android → Gestion globale → Clavier physique → Afficher le clavier à l'écran* pour garder le clavier tactile lors de vos recherches de partitions lorsque la pédale est allumée.
