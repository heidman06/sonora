# Changelog

## v2.27.1 - 2026-12-09
- **Serveur plus fluide pendant l'analyse audio :** le calcul (silences, tempo, énergie) tourne dans un thread séparé (`node:worker_threads`, intégré à Node) au lieu de bloquer le serveur quelques centaines de ms par titre. Si le thread ne démarre pas ou dépasse 60 s, le calcul se fait dans le fil principal comme avant.
- **Minutes non mesurées plafonnées** (statistiques et récap du mois) : une écoute sans mesure réelle ne compte plus la durée entière du titre, mais au plus le temps jusqu'au titre suivant et au plus 30 min. Avant, un live de 24 h lancé puis abandonné comptait 24 h et faussait le meilleur jour et l'artiste du mois.
- **Artistes vides ignorés :** « NA », « N/A », « Unknown Artist »… ne sont plus pris pour des artistes. Ils n'apparaissent plus dans :
  - les tops, le nombre d'artistes et les nouveaux artistes ;
  - les « Parce que tu écoutes… », les mix quotidiens, les ambiances et la radio.
- **Limite connue :** des scrobbles Subsonic envoyés en lot après une coupure réseau arrivent avec la même heure ; ils comptent donc presque 0 min, sauf le dernier.

## v2.27.0 - 2026-12-08
- **Écoute réelle mesurée :** l'app envoie combien de secondes chaque titre a vraiment été écouté (`POST /api/mus/listen`, colonne `history.listened`) :
  - une recherche ou un « suivant » ne compte pas comme écoute ; un enchaînement écran verrouillé, si ;
  - un titre zappé (moins de 30 s) ne pèse plus dans tes goûts, un titre fini (80 % ou plus) pèse davantage ;
  - un titre zappé deux fois sans jamais être fini sort des mix, de la radio et des recos. Il reste dans ta bibliothèque ;
  - les minutes des statistiques sont celles réellement écoutées quand elles sont connues.
- **Volume égal et blancs coupés** (réglage « Volume égal + blancs coupés », activé par défaut) :
  - les titres déjà en cache sont analysés en tâche de fond par le serveur (ffmpeg, priorité basse, rien n'est téléchargé pour ça) : volume (LUFS), silences de début et de fin, tempo, énergie ;
  - un titre trop fort est baissé, jamais monté (cible −10 LUFS, au plus −14 dB) ;
  - mode direct (bureau, Android) : les silences de début sont sautés et le titre suivant démarre dès la fin de la musique ;
  - file iOS : le serveur prépare une variante corrigée du segment.
- **Radio adaptative :** deux zaps d'affilée, ou deux zaps sur le même artiste, et la suite de la radio est recalculée :
  - les nouveaux titres partent du dernier titre aimé ou écouté jusqu'au bout ;
  - l'artiste zappé passe en fin de file ;
  - la radio se remplit seule quand il reste moins de 5 titres.
- **Mix du moment :** « Ton mix du matin / de l'après-midi / du soir / de nuit », selon l'heure locale :
  - il reprend ce que tu écoutes habituellement à cette heure-là ;
  - à défaut, il choisit les titres dont l'énergie convient au créneau.
- **Transitions façon DJ :** l'ordre des mix suit une courbe d'énergie (montée, pic puis redescente ; montée le matin, descente la nuit) sans enchaîner deux fois le même artiste.
- **Ambiances détectées au son :** Chill, Sport et Soirée se basent aussi sur l'énergie et le tempo analysés, pas seulement sur les titres et les artistes.
- **« Parce que tu écoutes X · Y »** sur les mix construits à partir d'artistes, dont Découvertes.
- **Récap du mois** (Statistiques) : minutes écoutées, part des titres écoutés jusqu'au bout, artiste du mois, nouveaux artistes, plus longue série de jours, moment préféré, meilleur jour, titres du mois, image partageable (1080×1350).
- **Limites connues :**
  - iPhone : un titre jamais analysé et absent du cache est joué sans correction la première fois ;
  - iPhone : pas de fondu enchaîné, et le volume d'un titre seul n'est pas réglable par l'app ;
  - la radio adaptative en file iOS ne se recalcule que quand l'app est au premier plan ;
  - énergie, tempo et ambiances sont des estimations.

## v2.26.3 - 2026-12-08
- **Plus de lecture qui démarre toute seule à la réouverture de l'app** (intimité) :
  - après une pause, un incident (flux expiré, réseau, serveur redémarré) ne relance plus le titre avec « Reconnexion… » : il reste affiché en pause, et la lecture suivante repart de la même position, sans nouvelle entrée d'historique ;
  - réouverture à froid : l'erreur du son muet de déverrouillage (1er toucher) ne relance plus le dernier titre ;
  - retour dans l'app après plus d'une minute sans progression de la lecture (lecture figée par iOS) : mise en pause au lieu d'une relance ;
  - une pause demandée (bouton, écran verrouillé) l'emporte toujours ;
  - pendant une vraie écoute, la reconnexion automatique fonctionne comme avant.
- **File iOS (iPhone) :** ajouter, retirer, déplacer ou mélanger des titres ne relance plus la lecture quand elle est en pause, et ne fait plus repartir le titre en cours du début.

## v2.26.2 - 2026-12-08
- **Vignettes légères :** les petites pochettes (≤ 60 px) chargent la taille mq (≈ 6 Ko) au lieu de maxres (≈ 56 Ko, souvent absente côté YouTube) :
  - concernées : lignes de titres, mini-lecteur, file d'attente, lignes de bibliothèque, recommandations, lecteur et barre latérale du bureau ;
  - les grandes pochettes restent en HD : cartes, tuiles de playlist, meilleur résultat, lecteur plein écran ;
  - « Titres que tu aimes » sur iPhone (écran ×3) : 2,4 Mo → 277 Ko d'images, rendu identique.

## v2.26.1 - 2026-12-08
- **iPhone : plus de titre muet qui défile.** En file iOS (HLS), quand l'iPhone redemandait un titre encore en préparation, le serveur répondait par du silence de toute la durée du titre :
  - la 2e requête attend désormais le vrai fichier ;
  - avant de renoncer, le serveur retente par le cache audio local ;
  - un test reproduit le cas (deux requêtes simultanées).
- **Titre indisponible (vidéo bloquée ou supprimée) sur iPhone :** l'app le détecte (`/musique/hls/etat/<id>`), affiche « Titre indisponible — suivant » et passe au suivant au lieu de faire défiler 4 minutes de silence. Relire ce silence ne relance plus yt-dlp à chaque requête.
- **Pochette introuvable :** tuile graphite avec une note au lieu de l'icône d'image cassée :
  - partout : lignes, mix, accueil, lecteurs, panneau « En cours » ;
  - sur l'écran verrouillé : icône Sonora.
- **Exploitation :**
  - le smoke test planifié (systemd, toutes les 15 min) échouait depuis au moins le 26/11 : lancé depuis `/`, il ne trouvait pas `./data` ;
  - les erreurs yt-dlp sont journalisées par la fin du message (la ligne `ERROR`).

## v2.26.0 - 2026-12-08
- **Bureau en « Graphite + verre »** (≥ 1000 px, thème sombre ; le mobile et le thème clair ne changent pas) :
  - structure en graphite mat : barre latérale pleine hauteur #111, zone centrale #161616, cartes #1a1a1a, commandes « en relief » ;
  - contraste net : textes blanc / #bdbdbd / #8f8f8f au lieu de blancs translucides sur verre ;
  - la lecture reste en verre : lecteur flottant teinté par la pochette, panneau « en cours », fenêtres ;
  - halo de la pochette en haut à droite ; compteurs et durées à chiffres tabulaires ; puce de filtre active en blanc.
- **Nouveau logo** : un « S » en onde sonore, dégradé corail → rose → violet, dans l'app (bureau et mobile) et dans les icônes :
  - iPhone : icône pleine sans coins blancs ;
  - Android : icône maskable ;
  - favicon.
- **Écran verrouillé (iPhone)** :
  - le titre, l'artiste et la pochette suivent la lecture : en HLS, « suivant/précédent » ne mettait pas à jour les métadonnées, et au redémarrage de l'app aucune n'était posée ;
  - les métadonnées sont reposées au premier « playing » de chaque titre ;
  - boutons précédent/suivant pour la musique au lieu de « ±10 s », gardés pour les podcasts ; déplacement dans le titre depuis l'écran verrouillé.
  - L'onglet du navigateur affiche « Titre · Artiste ».

## v2.25.0 - 2026-12-08
- **Enchaînements sans attente** : le titre suivant est préchargé en mémoire pendant la lecture (4 s après le début, un seul à la fois, 40 Mo max, ignoré en économie de données, en HLS et pour les épisodes). Mesuré sur le bundle de production, avec une latence émulée de 100 ms : fin de titre → suivant, de 163–171 ms à ~20–30 ms de blanc ; clic « suivant », de 176–190 ms à ~30–45 ms. Un titre pas encore en cache serveur (~4,6 s de résolution) est résolu pendant la lecture du précédent. Le fondu enchaîné réutilise aussi ce préchargement.
- **Fondu enchaîné réparé** (il n'avait en fait jamais fonctionné) : le lecteur secondaire émettait « waiting » dès son lancement, ce qui annulait le fondu aussitôt. Il attend désormais d'être prêt. Si le titre se termine avant la fin de la rampe, le relais est immédiat. Ce relais se fait sans trou : le principal redémarre en silence et se recale sur le secondaire. Toute action pendant le fondu (pause, recherche, saut, file modifiée) l'annule proprement. En cas d'échec, la lecture enchaîne normalement au lieu de s'arrêter. Plus de fondu vers un épisode de podcast.
- **Premier « play » qui ne faisait rien** corrigé : le déverrouillage audio iOS chargeait un son muet au premier contact et le clic le mettait en pause ; il fallait appuyer deux fois. Une remise à zéro tardive au démarrage pouvait aussi couper une lecture lancée pendant le chargement de la bibliothèque.
- **Démarrage non bloquant** : l'app s'affiche dès le cache local, la bibliothèque se rafraîchit ensuite. Requêtes de lecture (GET) plafonnées à 30 s au lieu de pendre indéfiniment.
- **Bureau pleine largeur** : la colonne centrale n'est plus plafonnée à 1040 px ni centrée ; elle est alignée sur la barre de recherche (gauche) et l'avatar (droite). Grilles en colonnes automatiques sur très grands écrans.
- Bureau : flou invisible retiré de l'en-tête au défilement ; le point du logo ne tourne que pendant la lecture. Préchargements HEAD dédoublonnés ; attribut `data-playing` écrit seulement quand il change.
- Serveur : fichiers Vite fingerprintés (`/musique/assets/*-<hash>`) servis en `Cache-Control: immutable` 1 an ; réponse gzip mémorisée au lieu d'être recompressée à chaque requête.

## v2.24.0 - 2026-12-08
- Design **Liquid Glass premium** (bureau + mobile) : verre épais à reflet de bord et spéculaire teinté par la pochette sur la tab bar, le mini lecteur, la sidebar et le lecteur bureau ; « verre peint » sans flou sur les petits éléments (puces, segments, réglages).
- Accueil : date + salutation, 6 accès rapides (titres aimés, mix, playlists, hors ligne, nouveaux épisodes), ambiances à pastilles, Pour toi avec « Tout lancer » et menu ⋯ (« Pas intéressé »).
- Recherche : grand champ en verre avec « Coller », détection des liens Spotify / Apple Music / Deezer / YouTube avec import direct, récents supprimables, grille « Parcourir », meilleur résultat mis en avant.
- Bibliothèque : filtres Tout / Playlists / Titres aimés / Téléchargés / Podcasts, tuiles Titres aimés et Hors ligne, listes automatiques, playlists en grille ou liste avec menu ⋯ (ouvrir, supprimer).
- Feuille **Compte et réglages** derrière l'avatar (langue, fondu, thème, comptes, installation, version, déconnexion) ; recherche Ctrl/Cmd+K dans l'en-tête bureau.
- Lecteur bureau : barre flottante à vague (décorative), paroles, file, volume ; ajout à une playlist, téléchargement et vitesse dans le menu ⋯ ; ±10 s réservé aux épisodes.
- Petites feuilles sur bureau : voile d'arrière-plan réellement affiché (il restait enfermé dans la feuille).

## v2.23.0 - 2026-11-28
- Chips d'ambiance (Accueil « Explorer par goût » et Recherche) : ils **lancent un mix** de titres (radio) au lieu d'ouvrir une recherche ; plus de navigation, la lecture démarre directement.
- Requêtes d'ambiance **dans le temps** : année courante dynamique (2026) et libellés « Nouveautés » sans année figée ; MOODS_VERSION 4 (invalide le cache).
- Tests moods mis à jour (parité serveur/client, requêtes datées). 97 tests serveur, 94 vitest.

## v2.22.0 - 2026-11-27
- Bibliothèque/playlist : **sélection multiple** (mode Sélectionner, cases rondes, barre d'actions « Retirer » au-dessus de la tab bar) ; suppression groupée avec rafraîchissement.
- Fix régression : `usePrefetch` était appelé dans `removeTrack` (hook hors rendu) — déplacé au niveau du composant.

## v2.21.0 - 2026-11-27
- Stats d'écoute : sélecteur de période **3 / 6 / 12 mois** (l'API supportait déjà `months`), le reste (totaux, top titres, top artistes, barres mensuelles, accès depuis Bibliothèque) était déjà en place et reste inchangé.

## v2.20.0 - 2026-11-27
- Bibliothèque : **filtre** des playlists (recherche instantanée) et **tri** Récents / Nom, libellé d'import générique (« Importer une playlist »).

## v2.19.0 - 2026-11-27
- Lecture : **décalage des paroles** ±0,5 s (persistant, boutons −/+, valeur affichée), contrôles hors zone de scroll ; le panneau se révèle correctement à l'ouverture (plus de chevauchement avec le bouton File d'attente).
- Vérifié : crossfade réglable 0/3/6/10 s et minuteur sommeil 15/30/45/60/fin déjà en place — inchangés.
- HLS iOS : file sans blanc (gapless) par construction ; crossfade désactivé en HLS (message existant).

## v2.18.0 - 2026-11-27
- PWA **share-target** : partager un lien Spotify/Apple/YouTube vers Sonara ouvre l'import prérempli avec aperçu automatique (SW `/musique/share` → `?share=` → `#/library` → feuille Import). Testé de bout en bout.
- **Invite d'installation** : bouton « Installer l'application » dans Bibliothèque quand `beforeinstallprompt` est disponible (PWA standalone).
- Toast de mise à jour : déjà en place (UpdateBanner + SKIP_WAITING), inchangé.

## v2.17.0 - 2026-11-27
- Import v2 : une seule feuille avec onglets **Lien** / **CSV**. Détection automatique YouTube, Spotify (embed), Apple Music (page), Deezer (API publique) + export CSV. Aperçu (source, nb de titres, liste) puis import en une action.
- API : `POST /api/mus/import/preview` et `/import/apply` (YouTube → piste directe ; Spotify/Apple/Deezer/CSV → playlist + résolution via `pending`). Fetch serveur limité aux hôtes connus, 4 Mo max, 15 s.
- Mesures : Spotify 50 titres/336 ms, Apple 50/635 ms, Deezer 50/374 ms, YouTube 182/3,9 s, CSV instantané.

## v2.16.0 - 2026-11-27
- Recherche : **recherches récentes** (8 max, chip + « Effacer », persistées en localStorage) affichées à la place de l'empty-state, et **filtre persistant** (Songs/Videos/Albums/Artists restauré au retour). Mobile/desktop inchangés sinon.

## v2.15.2 - 2026-11-27
- Recherche mobile : le chip « Podcasts » n'est plus collé au sous-titre (marge 16 px au-dessus, 14 px en dessous) ; desktop inchangé (chip masqué ≥1000 px).

## v2.15.1 - 2026-11-27
- CI : suppression effective du harnais `tests/stream-fast-e2e.test.mjs` (chemin proxy sidecar retiré) qui faisait échouer le job « Unit and API tests » sur GitHub.

## v2.15.0 - 2026-11-27
- Moov-first / lecture pendant le téléchargement : l'URL **complète** (`yt-dlp -g`, Range illimité) est pré-résolue et réutilisée.
  - `/musique/dl` proxifie le Range immédiatement si l'URL est prête → **22 ms** mesurés (X-Sonora-Fast).
  - HLS : ffmpeg lit l'URL complète (il seek le `moov` en fin de fichier) au lieu d'attendre le proxy → **segment froid 815 ms** (5,6 Mo) après pré-résolution, contre ~5 s avant.
  - Sans pré-résolution : ~4 s (résolution yt-dlp) puis lecture immédiate.
- Prefetch (résultats de recherche, likes, playlists, HEAD des titres suivants) résout désormais l'URL complète en tâche de fond.

## v2.14.1 - 2026-11-27
- Tests : suppression du harnais e2e du proxy sidecar (chemin retiré en v2.14.0) ; la suite serveur repasse verte.

## v2.14.0 - 2026-11-27
- HLS progressif RÉELLEMENT actif : `createWriteStream` manquait dans les imports de hls.mjs → l'appel levait une ReferenceError et retombait sur la génération non-progressive. Segment à froid (audio en cache) : **3,08 s → 47 ms**.
- Téléchargement : l'URL du sidecar InnerTube est **throttlée à 256 Ko** par googlevideo (403 au-delà) ; le cache utilise désormais l'URL `yt-dlp -g` (Range complet) → les fichiers se remplissent à nouveau, prefetch et segments suivants redeviennent rapides.
- Retrait du proxy Range sidecar dans /musique/dl (il ajoutait ~1 s puis échouait au-delà de 256 Ko).
- Reste : le choix d'un titre totalement froid (audio non téléchargé) reste à ~4 s (résolution yt-dlp) + lecture ; piste suivante = moov-first/fMP4.

## v2.13.2 - 2026-11-27
- HLS : tentative de streaming progressif du .ts (pipe ffmpeg + probesize réduit). **Aucun gain mesuré** : les m4a bruts de googlevideo ont l'atome moov en fin de fichier, ffmpeg doit donc lire tout le morceau avant de produire le segment ; les fichiers déjà cachés (finaliser = faststart) restent servis en 0,1–0,5 s. Le code est conservé (utile si le fichier est faststart) sans régression.
- Constat : le cache de streaming est côté serveur (data/musique ~2 Go + data/hls ~1,6 Go) ; seuls les téléchargements « Offline » sont côté client (IndexedDB).

## v2.13.1 - 2026-11-27
- Tests : le harnais e2e du fast-start passe par le sidecar InnerTube (plus Piped) ; override `SONORA_RESOLVER_ALLOW_INSECURE` réservé aux tests.

## v2.13.0 - 2026-11-27
- Résolveur InnerTube local (sidecar `resolver/`, youtubei.js, port 8090) : URLs googlevideo m4a en ~0,9 s, avec cache 5 h et repli yt-dlp. Le hub proxifie le Range immédiatement (X-Sonora-Fast).
- Mesures prod : titre à froid **4,66 s → 1,55 s** (206 + X-Sonora-Fast=1) ; segment HLS à froid avec audio réel 3,6 Mo ; avec URL pré-résolue, segment en ~0,7 s.
- `resolve-url.mjs` : sidecar d'abord, yt-dlp en secours ; prefetch des titres visibles désormais quasi instantané.

## v2.12.1 - 2026-11-27
- FIX « le titre avance mais pas de son » : un bloc legacy du handler /musique/dl référençait rapideActif/resoudreRapide après leur suppression des imports → ReferenceError → 502 « proxy error » instantané à chaque requête froide d'ffmpeg, qui générait alors un segment de SILENCE (le morceau avançait sans son). Bloc supprimé.
- HLS : en cas d'échec de génération, un seul retry après 3 s avant le fallback silence ; le silence n'est plus réutilisé que 60 s (au lieu de 10 min).
- Proxy Range borné à 2,5 s pour ne jamais bloquer la lecture.
- Mesures : segment HLS à froid 4,87 s (audio réel) ; avec URL pré-résolée 694 ms.

## v2.12.0 - 2026-11-27
- Pré-résolution spéculative : les 3 premiers titres visibles (recherche, likes, téléchargements, playlist) et les têtes de mixes sont résolus côté serveur (POST/GET /api/mus/prefetch) dès l'affichage. Mesure prod : titre à froid pré-résolu servi en 100 ms (206, X-Sonora-Fast=1) au lieu de ~4 s.

## v2.11.1 - 2026-11-27
- Résolveur : --extractor-args youtube:player_skip=configs → résolution à froid 4,65 s → 4,05 s (mesuré) ; s applique à la pré-résolution des têtes et des titres préchargés.

## v2.11.0 - 2026-11-27
- Pré-résolution des URLs audio (yt-dlp -g + cookies, cache TTL 5 h) et proxy Range googlevideo : les têtes de mixes sont pré-résolues dès /api/mus/mixes2 et chaque titre préchargé (HEAD) l'est aussi. Mesure prod : première tête de mix à 77 ms (X-Sonora-Fast=1) au lieu de ~4,6 s.
- Piped local vérifié : image déjà à jour, 0 audioStreams (protection YouTube) → non utilisable comme résolveur ; le chemin Piped reste opt-in.

## v2.10.0 - 2026-11-27
- Démarrage rapide audio (opt-in SONORA_FAST=1) : résolution Piped + proxy Range googlevideo (allowlist par saut, m4a, fallback strict, 416/403, plafond de flux) ; tests unitaires + e2e (206 sans yt-dlp, HEAD sans Piped). Désactivé par défaut : le Piped de cette instance renvoie 0 audioStreams et yt-dlp reste à ~4,6 s de résolution, donc aucun gain mesuré en prod.
- Correctif réel des blancs entre titres : prefetch réarmé à chaque transition HLS (v2.9.4).

## v2.9.4 - 2026-11-27
- File HLS iPhone : prefetchNext est réarmé à CHAQUE transition de piste (avant, seulement au démarrage de la file → 2 titres préchargés puis plus rien, d'où ~4,6 s de téléchargement à chaque morceau). Les 2 titres suivants sont maintenant préchargés en continu.

## v2.9.3 - 2026-11-27
- Player mobile : scrollbar du contenu masquée (plus de barre grise à droite, largeur rendue aux contrôles) ; le scroll reste tactile/molette

## v2.9.2 - 2026-11-27
- Player mobile : le contenu (pochette→paroles) scrolle dans .player-scroll ; le bouton File d'attente reste HORS scroll, toujours visible en bas, jamais recouvert par les paroles ni l'état vide ; desktop conserve la grille + Queue sticky

## v2.9.1 - 2026-11-27
- Bouton File d'attente (Queue) toujours visible : sticky en bas du player avec fond dégradé opaque → les paroles ne le recouvrent plus et il reste accessible sans scroller

## v2.9.0 - 2026-11-26
- Vue player : le scroll passe sur .player (interne) ; la sheet (fond artwork flouté + vignette) ne scrolle plus → suppression de la couture horizontale / bande de couleur différente en bas ; fond ambiant uniforme ; file d'attente en flux sous les paroles ; scroll tactile/molette opérationnel

## v2.8.9 - 2026-11-26
- Scroll mobile réparé dans la vue player/paroles : la sheet était overflow:hidden (contenu clipé, aucun scroll possible) → overflow-y:auto + touch-action pan-y + overscroll contain sur le panneau paroles ; la sheet et les paroles défilent maintenant au doigt/molette

## v2.8.8 - 2026-11-26
- Paroles : reveal fiable à l'ouverture (scrollTop calculé sur la sheet) — mobile et desktop ; la sheet se cale une fois sur le panneau puis reste stable pendant l'auto-scroll confiné

## v2.8.7 - 2026-11-26
- Paroles mobile : à l'ouverture du panneau, la sheet se cale une fois dessus (reveal) pour que les paroles soient visibles sans chercher ; ensuite l'auto-scroll reste confiné au panneau ; marge de séparation sous les actions

## v2.8.6 - 2026-11-26
- Sheet player / panneau paroles : scroll horizontal masqué (plus de barre horizontale intempestive en bas de la sheet)

## v2.8.5 - 2026-11-26
- Paroles : l'auto-scroll est confiné au conteneur de paroles (scrollTop interne) au lieu de scrollIntoView qui faisait monter la page/sheet à l'infini ; hauteur bornée (46vh) + pleine largeur dans la grille desktop → la vue ne casse plus ; la ligne active reste centrée, tap = seek

## v2.8.4 - 2026-11-25
- Recherche desktop : scope « Podcasts » intégré au segmented (5e onglet) avec résultats inline (top pays par défaut, recherche par pays) ; chip orpheline masquée sur desktop ; segmented compact inline ; empty-state resserré ; mobile inchangé (chip conservée, 3 onglets)

## v2.8.3 - 2026-11-25
- Nouveaux épisodes : pochettes du show affichées (l'API /api/pod/new renvoie show_image ; avant, cases grises vides)

## v2.8.2 - 2026-11-25
- Sélection podcasts = top 25 Apple par pays (FR: Les Grosses Têtes, US: The Daily, ES: El Partidazo de COPE) avec vraies pochettes ; plus de shows streamables par pays

## v2.8.1 - 2026-11-25
- Scrollbars desktop fines et discrètes partout (file d'attente, sheets, panneau droit) : plus de barre native claire à droite ; révélées au survol
- Découverte podcasts : iTunes Search par pays (FR/US/ES) avec feedUrl + fallback gpodder ; Sélection = top podcasts Apple par pays (les plus écoutés) avec vraies pochettes ; « jordi wild » (ES) trouve désormais The Wild Project

## v2.8.0 - 2026-11-25
- Podcasts façon Spotify : découverte gpodder (sans clé) + sélection FR/EN/ES + import RSS manuel ; page show (pochette/description/suivre/refresh), nouveaux épisodes, reprise de progression per-compte, vitesse jusqu'à 2× sur les épisodes, sleep/download réutilisés ; audio épisodes proxy Range + cache séparé + URL signées HMAC ; garde anti-SSRF (https strict, IP privées/DNS pin, redirects re-gardés) ; gardes 'ep' serveur (likes/playlists/history/feedback) ; file séparée musique/épisodes ; mobile 3 onglets intact ; 89 tests serveur + 91 vitest verts

## v2.7.3 - 2026-11-25
- Desktop : correction d'une régression de la v2.7.2 — le remplissage accent des sliders seek/volume avait été écrasé par un fond gris plat (le niveau ne se voyait plus) ; le dégradé accent piloté par --fill est restauré, pouces recentrés verticalement (margin-top -4/-3px) ; le curseur reflète de nouveau le niveau réel

## v2.7.2 - 2026-11-25
- Desktop : icônes au trait unifié 1.6 (au lieu de 1.8) et tailles optiques cohérentes par contexte (sidebar 18, player 17-18, lignes 16, header 16), hiérarchie de couleur txt-3→txt→accent, sliders seek/volume fins (pouce 12/10px), durées et sous-titres en tabular/teinte discrète, boutons header 36px homogènes ; mobile conserve le trait 1.8 d'origine

## v2.7.1 - 2026-11-25
- Desktop : suppression du halo rectangulaire sous le header (source du décalage noir en haut) ; header transparent au repos (aucun rectangle), opaque + filet + pleine largeur jusqu'au panneau uniquement au scroll ; l'état scrollé est branché sur le défilement interne de la colonne ; mobile inchangé

## v2.7.0 - 2026-11-25
- Desktop : les mixes passent en vraie grille (plus de carte tranchée ni de fondu), barre de défilement invisible au repos et révélée au survol, bande vide à droite supprimée quand aucun titre ne joue (la place du panneau n'est réservée que s'il existe), halo ambiant accent en haut d'accueil, rythme resserré, état actif de la sidebar teinté ; mobile inchangé

## v2.6.3 - 2026-11-25
- Desktop : gouttière de 18px entre le contenu et la barre de défilement (la barre ne chevauche plus les cartes), fondu de 26px en bout des rangées horizontales, panneau droit repensé (pochette arrondie 20px, file scrollable indépendante, actions épinglées sous un filet), respiration basse de colonne ; mobile inchangé

## v2.6.2 - 2026-11-25
- Desktop : molette fonctionnelle partout (sidebar/header/panneau, sauf zones scrollables), header opaque (fini le contenu qui bave dessous) avec hairline au scroll, hairline du panneau file, padding bas de colonne

## v2.6.1 - 2026-11-25
- Desktop : le contenu défile dans sa colonne (plus de scrollbar à l'extrême droite de la fenêtre) avec une barre fine, arrondie et discrète (thumb 3px de marge, couleur token, hover plus contrasté, min 40px) ; html/body figés à >=1000px pour éviter le double scroll ; mobile <=999px inchangé

## v2.6.0 - 2026-11-25
- Desktop : couche visuelle append-only (>=1000px) — contenu centré à 1040px, H1 40px, chips et titres resserrés, cartes 184px, lignes de pistes plus denses, recherche 640px, en-têtes conservés au scroll, hovers thème clair via tokens, rayons de focus corrects, reduced-motion respecté ; mobile <=999px strictement inchangé

## v2.5.8 - 2026-11-25
- Mixes : MIXES_VERSION porté à 2 (serveur + client) pour invalider les caches contenant les anciennes coquilles vides ; les comptes froids reçoivent désormais 3 mixes remplis (18 titres, 4 pochettes) et les comptes chauds récupèrent leurs mixes réels avec images

## v2.5.7 - 2026-11-25
- Hover des titres adouci (scale 1.06 au lieu de 1.5, z-index du bouton) : le bouton play/pause n'est plus recouvert
- Mixes des comptes froids : 3 mixes remplis (18 titres + 4 pochettes chacun) depuis resolve_cache, au lieu de coquilles vides ; clic = lecture directe

## v2.5.6 - 2026-11-25
- Recherche : doublons supprimés (dedupe par videoId, y compris au chargement suivant)
- Égaliseur : l'animation se fige réellement en pause (attribut data-playing + animation-play-state)
- Ligne de titre : bouton play/pause dédié (40x40 mobile), play si titre non courant, pause sinon
- Mixes froids : pochettes en mosaïque dégradée par mood (fin des tuiles grises)
- Playlist vide : message + bouton « Ajouter des titres » vers la recherche

## v2.5.3 - 2026-11-25
- Inscription : champ « Code d'invitation » dans le formulaire (mode création de compte) + message explicite en cas de code requis/invalide ; api.register/engine.register transmettent le code

## v2.5.2 - 2026-11-25
- Logo aligné sur la marque retenue : squircle dégradé corail→magenta→violet avec waveform blanche (3 barres arrondies) ; favicon, icônes 180/192/512 et maskable régénérées, sources SVG à jour

## v2.5.1 - 2026-11-25
- Nouveau logo/favicon : squircle sombre avec halo, disque dégradé rose→violet, anneau lumineux et bouton play blanc lisible dès 16 px ; icônes 180/192/512 + maskable régénérées, SVG source ajouté (frontend/public/icon.svg)

## v2.5.0 - 2026-11-25
- Securite de l'exposition publique : passerelle dediee Sonora-only (allowlist, 404 hors Sonora, rate-limit par IP), inscription fermee par code d'invitation (SONORA_SIGNUP_CODE), /api/piped reserve aux sessions, en-tetes de securite, dashboard retire du 443 public (tailnet :8449)
- Recherche : CTA « Connecte-toi pour chercher » pour les invites
- Docs : SECURITY-PUBLIC.md + TUNNEL.md (gateway 3012, dashboard 8449, restauration serve)

## v2.4.7 - 2026-11-25
- Accueil invité : plus de fausses cartes de mix (coquilles à pochettes vides qui ressemblaient à un chargement infini) — une carte « Connecte-toi pour tes mixes » avec bouton Sign in ; les comptes froids gardent leurs mixes de secours avec une tuile typée au lieu de cases grises

## v2.4.6 - 2026-11-25
- Lecteur : refonte verre Apple — bouton fermer dégagé des bords (inset 16/12 + safe-area), pochette réduite (58vw/260 px, 56vw/230 ≤400 px) pour rendre de l'espace vertical, contrôles et actions en verre translucide (hairline, highlight interne, blur saturé, ombre douce), état actif teinté accent, espacements resserrés (meta 18, controls 14, player 8)

## v2.4.5 - 2026-11-25
- Lecteur mobile : la rangée de 7 actions ne déborde plus — grille 4+3 cellules avec libellés courts (Aimer/Ajouter/Paroles/Sommeil/Vitesse/Radio/Offline) ×3 ; sur ≥700 px une seule rangée d'icônes sans libellés ; icône ondes dédiée pour la radio (plus de confusion avec l'onglet Écouter)

## v2.4.4 - 2026-11-24
- Téléchargements résilients : manifeste local (localStorage) en plus d'IndexedDB ; si le stockage IDB est vidé/indisponible (pression mémoire iOS, upgrade bloqué), la liste est restaurée depuis le manifeste avec un badge « copie hors ligne perdue » et la lecture re-télécharge automatiquement la copie ; retry IDB (2 tentatives) ; la liste en mémoire n'est plus jamais vidée par une erreur transitoire ; une copie blob vide n'est plus utilisée comme source (stream + re-sauvegarde)

## v2.4.3 - 2026-11-24
- Recherche : plus de double état vide (« Search » + « No results ») quand aucune requête n'est saisie ; les blocs de résultats (titres/vidéos/artistes/albums) ne se rendent que si une requête est présente ; l'état vide unique affiche les chips personnalisées

## v2.4.2 - 2026-11-24
- Plus de lecture automatique à la réouverture de l'app : au boot l'élément media est mis en pause sans src (la file et le titre restent pour une reprise manuelle), et toute tentative de play avant un premier geste utilisateur (tap/clavier/contrôle MediaSession) est refusée — y compris la restauration de session media iOS

## v2.4.1 - 2026-11-24
- « Récemment écouté » sans doublons : /api/mus/history renvoie désormais un titre distinct par videoId (dernière écoute gardée, ROW_NUMBER PARTITION BY) + dédup côté client en ceinture-bretelles ; le journal d'écoutes brut reste intact pour les stats/top
- Nettoyage en prod des 23 lignes d'historique « QA » laissées par les sweeps automatisés de vérification ( artefacts de test, pas des écoutes utilisateur )

## v2.4.0 - 2026-11-24
- Tes Mix façon Spotify : 8 à 12 mixes personnalisés par compte (daily par artiste, mixes par mood, découvertes, en boucle, favoris, archives, rotation, vrac), 15–60 titres selon corpus, covers mosaïque 2×2, noms/sous-titres localisés ×3 ; endpoint /mixes2 (cache mix_cache TTL 45 min + seed jour UTC, purges événementielles + epoch anti-résurrection, warm borné cooldown 6 h daily-only) ; /mixes v1 legacy inchangé ; vue #/mixes + détail ; chips de recherche personnalisées (4–6 scorées / 6 statiques) ; design Elephant-Goldfish rév. 2 (22 constats corrigés)

## v2.3.3 - 2026-11-24
- Icônes explicites : crayon pour renommer une playlist, ondes pour « lancer la radio », compteur pour la vitesse (l'ancien glyphe « rays » ressemblait à un spinner de chargement)

## v2.3.1 - 2026-11-24
- Correctifs responsive iPhone : rangée d'actions playlist scrollable depuis le début (plus de boutons rognés aux deux bords), bouton renommer aligné à côté du titre (plus de pastille orpheline), menu ⋯ / ajout / import en vraie feuille basse avec scrim et rangées 48 px (plus de plein écran transparent), cibles tactiles like/⋯/corbeille 40×40 px (étaient 27×20), gouttières resserrées ≤ 400 px

## v2.3.0 - 2026-11-24
- Moods d'exploration personnalisés par compte : pools localisés 14×3 (FR identique à l'existant, EN/ES marchés US-UK/LatAm), scoring local déterministe (artistes mappés cap 24 + tokens récents cap 12, alias cross-marché), 2 chips « parce que tu aimes X », exploration = découverte (moods non signalés d'abord), endpoint GET /api/mus/moods?lang (cache compte+langue TTL 30 min, purge sur like/feedback/éditions playlist), skeleton chips + stale-while-revalidate localStorage borné LRU 12, effets HomeView séparés (switch de langue = 1 fetch), garde de course ; tests 48/48 backend + 85/85 frontend ; design Elephant-Goldfish rév. 2 (18 constats corrigés)

## v2.2.5 - 2026-11-24
- Correctif boutons : la file HLS n'est plus tentée sur Chrome/Android (canPlayType « maybe » mensonger) — réservée à iOS/Safari (« probably ») ; en mode direct, next/prev/seek/vitesse/crossfade/repeat fonctionnent normalement sur Chrome desktop et Android
- Radio : seed imposé en tête de file côté client (design F6)
- UndoToast : classe undo-toast (testabilité)

## v2.2.4 - 2026-11-24
- sleepHalted réarmé par toute intention de lecture utilisateur (playTrack, reprise, bascule de compte) : le crossfade redevient opérant après un déclenchement de la minuterie ; garde CLI du resolver par realpath (liens symboliques) ; réserves documentées dans LIMITATIONS.md (filet i18n figé, sleepHalted, garde resolver)

## v2.2.3 - 2026-11-24
- Course sleep-minutes × crossfade fermée par un marqueur sleepHalted survivant au reset de sleep (garde du relais, abandon de la rampe, shouldArm) + test ; setRate met à jour fadeMedia ; garde CLI du resolver par import.meta.url/pathToFileURL ; DECISION.md arithmétique corrigée

## v2.2.2 - 2026-11-24
- Résidus de la re-revue finale : relais crossfade ne journalise plus de titre fantôme quand le sleep repause ; fadeMedia calé sur la vitesse utilisateur et dans le viewport (iOS) ; scroll de rehydratation après commit des derniers lots ; dédup in-flight de radio() (un seul warm par seed) ; garde CLI de musique-resolve (module importable, tests v21c réellement exécutés : 32/32) ; SW ne purge jamais sans meta ; clés seed i18n couvertes par le test ; timing d'extraction palette exposé pour les CA

## v2.2.1 - 2026-11-24
- Correctifs de la revue finale Goldfish (18 constats) : filet ended capture (sleep), garde sleep×crossfade, rehydratation TrackList non corrompue, vitesse persistée via defaultPlaybackRate, sémaphore recos simple prise, warm radio non court-circuité, undo avec toasts + ordre reconstruit, classe playing, DOM page ≤ 100 (batchSize 20), saveQueueAsPlaylist bulk, sélecteurs média réels, SW meta-cache, palette négative évincée, registerSw dans main, compte à rebours sleep en-tête, /stats GET-only, tests supplémentaires (resolver ordre, statsPour, sleep ended, crossfade sleep, i18n dynamiques), artefacts perf + captures commis au dépôt

## v2.2.0 - 2026-11-24
- Refonte visuelle incrémentale « Apple Music × hi-fi » : tokens contraste AA (tout texte ≤ 13 px, dark+light, pire cas translucide recalculé couche/couche), gradient blanc du mini/tabs supprimé, verre .78
- Ambient dynamique par pochette (buckets 32×32, cache de promesses 64, reset explicite, color-mix + repli rgba) + halo player dédié ; CSS mort .ambient supprimé
- Motion system : springs CSS (ouverture 420 ms / fermeture 240 ms avec variante desktop centrée), morph play/pause, burst du like 6 particules, stagger 1er lot ≤ 12 lignes, kill prefers-reduced-motion étendu aux delays + timers JS
- Typo Inter Variable OFL (latin 48 256 o transférés, unicode-range), tabular-nums généralisé, précache SW étendu aux woff2
- Panneau « Now playing » 320 px ≥ 1500 px (rang dépouillé 6 éléments, ≤ 52 nœuds, mount conditionnel)
- 6 états vides illustrés (SVG stroke 1.8, ≤ 10/11 nœuds, pleine largeur en grille) ; test i18n anti-hints-orphelins
- Micro-détails : mute réel avec restauration, temps restant au survol desktop + aria-valuetext, reset ranges webkit+moz (plus de bleu natif), preview pochette hover CSS, badge langue globe+code, toggle thème animé, icônes ±10 s distinctes
- Marque : manifest purpose any + entrée maskable dédiée (50 % safe-zone), favicon.svg référencé, theme-color meta dynamique (#07070a / #f7f7f9)
- QA : tsc 0 erreur, vitest 76/76 (dont contrast + palette), build OK ; audio/* et server/* intouchés

## v2.1.0 - 2026-11-24
- Lot 0 : 17 correctifs backend/frontend (silence HLS éphémère, course .part, LRU réel, AbortSignal, shuffle Fisher-Yates + restauration, bascule compte sans désync, reprise session iOS, durées HLS réelles, filtre mixte à limites de mots, métadonnées CarPlay/feedback, ordre imports Spotify, i18n toasts/aria/ErrorBoundary, Espace sans hijack des boutons)
- Lot 1 : seek au relâchement, volume masqué iOS, barre desktop enrichie (repeat/shuffle/ajout/download/±10 s/vitesse), retour + scroll restauré, pochettes HD same-origin (maxres→mq), skeletons, égaliseur, progression download %, version injectée
- Échelle : TrackList à délégation (index absolu, lots 100, rehydratation rAF), sélecteur usePlayerSelector à cache d'égalité, UiState (11 consommateurs), vue #/liked filtrée, bibliothèque réordonnée, drapeaux stale par source, test i18n durci (keysets + littéraux + copies EN→ES)
- Playlists : colonne position (backfill unique, NULL-last), bulk ≤100 avec durées, reorder transactionnel, renommage inline, retrait + undo 5 s par compensation, export M3U/JSON, import YouTube avec aperçu + compensation, ConfirmDialog accessible
- Features : paroles synchronisées lrclib (cache IDB v2 durci), minuterie de sommeil (mode fin + filet ended), crossfade direct égal-power (blob révoqué), vitesse 0.75–1.5× + Shift+flèches ±10 s + handlers MediaSession, radio par titre/artiste + CarPlay getSimilarSongs2, playlists intelligentes top/recent/never, statistiques #/stats (history.duration + NULLIF + invalidation cache), service worker app-shell offline + bannière MAJ sans coupure, alertes ntfy (timer 5 min, dédup 6 h)
- QA : node:test 30/30, vitest 62/62, smoke prod 14/14, QA API 54/54 ; DOM froid ≤ 100 ; boot offline vérifié

## v2.0.3 - 2026-11-24
- Lock screen / Now Playing progress now uses the current track duration via MediaSession setPositionState
- Fixes negative/queue-length remaining time on iOS lock screen for HLS queues

## v2.0.2 - 2026-11-24
- Desktop layout: sidebar navigation, wide content and a dedicated player bar
- Desktop player is now a two-column dialog; mobile keeps the full-screen sheet
- Home hero with greeting/date; light-theme sidebar fixed
- Album playlists resolved through yt-dlp when Piped returns metadata only
- HLS track changes now update history and MediaSession metadata
- Keyboard shortcuts on PC (Space, ArrowLeft/ArrowRight)

## v2.0.1 - 2026-11-24
- PWA update badge now respects React playback state (no forced reload while playing)
- Final React build deployed as the production  client

## v2.0.0 - 2026-11-24
- New React 19 + Vite 7 + TypeScript web client is now the default at `/musique/`
- Legacy vanilla client preserved at `/musique-legacy/`
- Queue editing (move/remove), download removal, error boundary and typed audio engine
- Docker/CI now build and ship the React client

## v1.19.0 - 2026-11-24
- HLS: unavailable tracks now produce a silent segment instead of a 502, so the native queue keeps advancing
- HLS segment URLs carry the track duration for accurate fallback segments

## v1.18.0 - 2026-11-24
- iOS background playback: native HLS queue (`/musique/hls/index.m3u8`) so tracks advance with the screen locked
- On-demand HLS audio segments generated with ffmpeg and cached
- Automatic fallback to per-track audio if HLS is unavailable

## v1.17.2 - 2026-11-24
- Background playback: tracks now advance synchronously on ended (no async IndexedDB wait)
- Prefetch of the next two tracks for faster transitions and iOS background

## v1.17.1 - 2026-11-24
- Playback resilience: stall watchdog, automatic recovery and skip of unavailable tracks
- Anonymized screenshots (demo account, no personal playlist names)

## v1.17.0 - 2026-11-24
- English UI added and set as the default language on first launch
- Language switch now cycles English, Spanish and French
- Fixed mobile bottom navigation alignment (equal-width, centered icons)
- English screenshots refreshed

## v1.16.2 - 2026-11-24
- Added banner and fresh mobile/desktop screenshots to the README
- Translated all source-code comments to English
- No functional change

## v1.16.1 - 2026-11-24
- English documentation for the public open-source repository
- README badges, English release checklist and package metadata
- No functional change

## v1.16.0 - 2026-11-24
- Durations extended to likes and history
- Public GitHub release (sanitized history)

## v1.15.0
- Real durations in the app API (playlists, likes, history)
- Shared duration module and Subsonic duration support

## v1.14.0
- Offline playback prefers downloaded blobs over stream cache

## v1.13.0
- Real durations for Subsonic/CarPlay, NOTICE

## v1.12.0
- Release documentation, publishing checklist, verified bundle

## v1.11.1
- Cold-cache smoke tolerance, feedback triggers recompute

## v1.11.0
- Recommendation feedback (dismiss/like) with UI

## v1.10.0
- Recommendations v3 with Piped related seeds

## v1.9.0
- Subsonic albums and artists mapping, CarPlay test guide

## v1.8.0
- Amperfy endpoint coverage, Subsonic auth cache, load test

## v1.7.0
- Subsonic gateway for CarPlay/Amperfy

## v1.6.0
- Daily Mixes

## v1.5.0
- API input validation fixes

## v1.4.0
- Session TTL and logout revocation, mix anti-repetition

## v1.3.0
- Dockerfile, compose, CI, node:test suite

## v1.2.0
- Standalone server, audio extraction, environment config

## v1.1.0
- Recommendations v2, Mix, health endpoint, smoke test

## v1.0.0
- Initial PWA: accounts, playlists, likes, history, Spotify import
