# יום ביומו

Lecteur quotidien du 'Hitat et des études journalières (Houmach avec Rachi, Tehillim, Tanya, Rambam 1 et 3 chapitres, Michna, Daf Yomi).

Site 100 % statique : aucun serveur, aucune clé d'API. Les textes et le calendrier sont chargés en direct depuis :

- [Sefaria](https://developers.sefaria.org) — `api/calendars` (paracha et alyot, Tanya Yomi, Rambam, Michna, Daf) et `api/v3/texts` (textes)
- [Hebcal](https://www.hebcal.com/home/developer-apis) — date hébraïque et heure du coucher du soleil

## Fonctionnement

- **Houmach** : alya du jour selon le jour de la semaine (dimanche = 1re, Chabbat = 7e), Rachi verset par verset.
- **Tehillim** : cycle mensuel Habad (table de 30 jours), le 29 d'un mois de 29 jours donne 140–150.
- **Tanya** : portion « Tanya Yomi » du calendrier Sefaria, de la référence du jour jusqu'à celle du lendemain.
- **Coucher du soleil** : option pour passer automatiquement au lendemain après la chkia.
- **Israël / diaspora** : déduit de la ville choisie (paramètre `diaspora` de Sefaria).
- **Application installable (PWA)** et lecture hors ligne : bouton « שמירת 7 הימים הבאים » dans les réglages.
- **Mode « הכול בדף אחד »** : tout le programme du jour sur une seule page.
- **Sefer HaMitsvot** : programme du jour via Hebcal (`dsm=on`), textes Sefaria (domaine public).
- **Partager** : envoie le programme du jour avec un lien `?d=AAAA-MM-JJ` (WhatsApp ou partage du téléphone).
- **Interface en hébreu ou en français** (réglages), les textes restent en hébreu.
- **Alerte** quand Sefaria ou Hebcal ne répond pas, avec bouton « réessayer ».
- **Découpages Habad** : exceptions par rapport à Sefaria dans `CHABAD_ALIYOT` ; pendant une fête, la paracha suivante est étudiée.

## Licences des textes

| Texte | Version Sefaria | Licence |
|---|---|---|
| Tanakh | Tanach with Nikkud | Domaine public |
| Rachi | Rosenbaum & Silbermann | Domaine public |
| Rambam, Michna | Torat Emet | Domaine public |
| Tanya | Kehot Publication Society | CC-BY-NC |
| Talmud | William Davidson Edition | CC-BY-NC |

Les textes CC-BY-NC imposent un usage **non commercial** avec attribution.
Hayom Yom et la brochure « Dvar Malkhout » ne sont pas reproduits : le site renvoie vers leurs pages officielles.

## Déploiement (Cloudflare Pages)

Projet relié à ce dépôt GitHub. Réglages : *Framework preset* = None, *Build command* = vide, *Build output directory* = `/`.
Chaque `git push` sur `main` republie le site.

## Licence

Code sous licence MIT (voir `LICENSE`). Les textes chargés depuis Sefaria gardent leurs propres licences (tableau ci-dessus).

## Statistiques privées (`/stats`)

La page et l'API `/api/stats` sont protégées côté serveur par vérification de signature
JWT **Cloudflare Access** (RS256, JWKS, audience, émetteur et expiration).
**Fail-closed** : sans configuration Access valide, elles répondent 503/403 et aucune donnée n'est divulguée.
La page ne doit pas être mise en ligne avant configuration et test de l'application Access.

1. Dans **Cloudflare Zero Trust → Access → Applications**, créer une application **Self-hosted**
   couvrant **yom-beyomo.pages.dev/stats** et **yom-beyomo.pages.dev/api/stats**
   (ou deux applications partageant la même audience si Cloudflare le permet, sinon adapter la validation).
   Définir une policy **Allow** limitée à votre adresse email exacte, avec une méthode d'identification sécurisée.
   Ne pas utiliser une policy Allow Everyone.
2. Dans les **variables d'environnement Cloudflare Pages** du projet, définir :
   - `ACCESS_TEAM_DOMAIN` : URL complète `https://<team>.cloudflareaccess.com` sans slash final.
   - `ACCESS_AUD` : **Application AUD tag** de l'application Access protégeant les deux URLs.
   Ne jamais mettre ces valeurs dans l'HTML. Le JWT n'est pas conservé dans D1.
3. Dans **Workers & Pages → D1 → yom-beyomo → Console**, inspecter en lecture seule :
   `SELECT name FROM sqlite_master WHERE type='table'`,
   `PRAGMA table_info(visits)`, `PRAGMA table_info(feedback)`.
   Tables attendues par le code existant :
   `visits(day, uid, lang, city, standalone)` avec unicité `(day,uid)` ;
   `feedback(created, uid, rating, message, contact, lang, page)` ;
   `ping_ip(day, h, n)` et `ping_rejects(day, reason, n)` (filtre anti-gonflement du compteur) :
   ```sql
   CREATE TABLE IF NOT EXISTS ping_ip (day TEXT NOT NULL, h TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (day, h));
   CREATE TABLE IF NOT EXISTS ping_rejects (day TEXT NOT NULL, reason TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (day, reason));
   ```
   `ping_ip.h` est un hash SHA-256 salé de l'IP qui change chaque jour (variable optionnelle `PING_SALT`) ;
   l'IP n'est jamais stockée et ces lignes sont effacées après 2 jours.
4. Tester sans authentification `/stats` et `/api/stats` : aucun chiffre ni message privé ne doit être rendu.
   Puis authentifié : consulter graphiques, langues, villes sélectionnées et avis ; tester une erreur D1.
   Vérifier l'absence de cache public pour les réponses et l'absence d'indexation.

**Portée des mesures :** le script de visite n'enregistre au maximum qu'une visite par appareil/jour
(si DNT désactivé et requête réussie). `COUNT(DISTINCT uid)` approxime des appareils,
pas des personnes. Le tableau affiche les 90 dernières journées présentes en base,
et les 100 derniers avis. Les coordonnées de contact des avis ne sont accessibles qu'aux administrateurs authentifiés.

## Lecteur דבר מלכות (branche de préparation)

Le lien `דבר מלכות` n'apparaît plus sur l'accueil tant que l'autorisation de l'éditeur n'est pas obtenue. La route `/dvar-malkhout` (sans extension) répond 503 tant que le lecteur privé n'est pas activé.
Le lecteur PDF est **désactivé par défaut** : le fournisseur indique que les téléchargements sont réservés à l'usage personnel (https://dvarmalchus.org/). Une autorisation explicite pour un affichage destiné aux visiteurs est à confirmer.
Aucun PDF n'est recopié, hébergé, téléchargé par le serveur ou mis en cache par cette fonctionnalité.

**Pour finir avant fusion :** obtenir l'autorisation de l'éditeur et une URL directe HTTPS officielle de PDF, vérifier sa compatibilité avec l'affichage en iframe (en-têtes CSP / X-Frame-Options), puis renseigner `dvar-malkhout-manifest.json`. Pour l'affichage automatique, il faudra une source officielle fournissant chaque semaine une correspondance vérifiable entre date, édition Israël/diaspora et PDF; ne pas deviner les URLs ou pages du jour. Tester mobile et desktop et respecter les conditions de diffusion. Sans ces points, la page affiche honnêtement « PDF non disponible ».

### Préparation de la sélection hebdomadaire

La page charge `/dvar-malkhout-manifest.json` avec refus par défaut : `publicDisplayAuthorized:false` et tableau `editions:[]`. Elle n'essaie **aucun téléchargement automatique** tant que l'autorisation et une source PDF officielle ne sont pas confirmées. Après autorisation documentée, une entrée peut être saisie manuellement dans le manifeste, par exemple avec `title`, `start`, `end` (dates ISO vérifiées), `region` (`israel`, `diaspora` ou `all`), `approved:true` et `pdfUrl` (URL HTTPS directe .pdf sur le domaine éditeur). La validation des droits et de la compatibilité iframe reste à faire. Le navigateur sélectionne une entrée en fonction du jour et de la région configurée ; aucune correspondance jour/page n'est supposée.

Ne changer `publicDisplayAuthorized` à `true` qu'après accord de l'éditeur, vérification du lien direct et des contraintes de redistribution. L'éditeur décrit les téléchargements comme réservés à l'usage personnel : https://dvarmalchus.org/ . Les options futures d'administration ou de synchronisation ne doivent pas publier ni stocker de PDF avant cet accord.

### Utilisation avant autorisation de diffusion

La branche `feature/dvar-malkhout-local-pdf-preview` permet de choisir manuellement un PDF sur l'appareil de l'utilisateur et de le lire localement dans son navigateur avec le lecteur PDF intégré. Le fichier n'est pas téléversé vers Cloudflare ni partagé avec les visiteurs ; le lecteur n'utilise que `URL.createObjectURL` puis libère l'URL avec `URL.revokeObjectURL`. Taille maximale 50 Mo. La lecture dépend du support PDF du navigateur. Aucun stockage R2, synchronisation ou récupération automatique n'est activé. Les brochures officielles ne sont pas hébergées publiquement en l'absence d'autorisation.

## Prototype privé Dvar Malkhout (branche isolée)

**État : en attente d'accord de l'éditeur.** Aucun PDF officiel n'est aspiré, stocké, diffusé ou chargé automatiquement. Le lecteur personnel accepte un fichier local dans le navigateur. Le code prépare un point d'entrée protégé `/dvar-malkhout`; il n'existe plus de copie HTML publique dans cette branche.

Le point d'entrée répond **503 par défaut**. Pour un test privé, installer préalablement une application Cloudflare Access Self-hosted ciblant le chemin `/dvar-malkhout` sur le *hostname de Preview concerné*, limitée à l'adresse de l'administrateur, puis configurer pour **Preview** :
- `ACCESS_TEAM_DOMAIN` : domaine d'équipe au format `https://<team>.cloudflareaccess.com`
- `DVAR_PRIVATE_ACCESS_AUD` : audience de **cette** application Access (ne pas réutiliser aveuglément celle des statistiques)
- `DVAR_PRIVATE_PREVIEW_ENABLED` : `true`, seulement après vérification des deux paramètres précédents.

Le serveur valide la signature et l'audience JWT via `functions/_access.js`. Tant que l'application Access n'est pas en place et que l'URL de Preview n'est pas protégée par sa politique, **ne pas considérer Preview comme privé**. Une branche GitHub d'un dépôt public n'est pas un dépôt privé. Les aperçus Cloudflare Pages sont susceptibles d'avoir des URLs publiques : il faut restreindre les aperçus dans Cloudflare Access / Pages et tester une session non autorisée. Aucun réglage Cloudflare n'a été effectué automatiquement.

**À développer après permission écrite :** connecteur de découverte de métadonnées de la nouvelle brochure sur la source officielle ; URL PDF canonique, comparaison de paracha/semaine, Israël/diaspora, journalisation, contrôles anti-SSRF et erreurs ; affichage intégré uniquement si le droit de diffusion et les en-têtes de framing le permettent. Aucun traitement automatique de brochures sous droits n'est activé.

## WhatsApp Manager (`/admin/whatsapp`)

Module d'administration pour préparer, valider et suivre les publications WhatsApp quotidiennes
(chaîne + statut), sans rien changer au site public. **Rien n'est publié sans validation manuelle.**

### Ce qui est publié

| Créneau (Asia/Jerusalem) | Cible | Contenu | Visuel |
|---|---|---|---|
| 07:30 | Chaîne | Programme du jour (Houmach, Tehilim, Tanya, Rambam, Hayom Yom) + lien `?d=` | carré 1080×1080 |
| 07:30 | Statut | Même programme, légende courte + lien | vertical 1080×1920 |
| 18:00 | Chaîne | Pensée hassidique : extrait **verbatim** du Hayom Yom du jour (source `/api/hayomyom`, droits « credit » de la Bibliothèque de Loubavitch), avec sa référence | carré 1080×1080 |

Les textes viennent uniquement des sources déjà utilisées par le site (Sefaria, Hebcal, ChassidusHub/Chabad Library).
Si une source manque, la ligne est omise ; si le Hayom Yom n'est pas disponible, la pensée du soir reste vide et
ne peut pas être validée sans texte **et** source saisis à la main. Aucune citation n'est générée.

### Garde-fous (côté serveur, testés)

- **Validation obligatoire**, liée à une version : toute modification annule la validation et l'image.
- **Anti-doublon persistant dans D1** : `UNIQUE(day, slot)` + `CHECK` sur les 3 créneaux (donc 2 publications chaîne
  et 1 statut maximum par jour) + table `wa_send_ledger` indépendante, verrou atomique (`batch`) avant chaque envoi.
- **Jamais de renvoi automatique** : sans réponse de n8n après 15 min → statut « incertain » à vérifier à la main.
- **Jamais en retard** : un envoi non parti 60 min après l'heure prévue expire.
- **Chabbat / Yom Tov** (Hebcal, Jérusalem, calendrier Israël) : bloqué le samedi, les jours de Yom Tov et à partir de
  30 min avant l'allumage des bougies. Si Hebcal ne répond pas → **pas de publication** (fail-closed).
- **Aucune clé Evolution dans Cloudflare ni dans le navigateur** : seul n8n (sur le VPS) détient la clé.
  Le Worker fournit les images via des URLs signées HMAC valables 3 h.
- Interface et API admin protégées par **Cloudflare Access** (fail-closed), CSP stricte avec nonce, contrôle d'origine sur les POST.

### Capacités réelles d'Evolution API (vérifiées, pas supposées)

- `POST /message/sendStatus/{instance}` et `POST /message/sendMedia/{instance}` sont documentés en v2.
  La doc indique que `sendStatus` est « en cours de révision » : le workflow démarre donc en **mode test**
  (`STATUS_TEST_ONLY: true`, statut visible uniquement par votre numéro).
- **Publication sur une chaîne (`@newsletter`)** : le support a été fusionné dans la branche `develop` d'Evolution API
  (PR #2296, décembre 2025) et n'était pas signalé dans une version publiée. Le module démarre donc en
  **publication manuelle assistée** : à 07:30 / 18:00, n8n vous envoie sur votre WhatsApp l'image et le texte prêts
  à transférer, et l'admin propose « copier le texte », « télécharger l'image », « ouvrir la chaîne », « j'ai publié ».
- Le workflow sonde chaque jour la version installée (`GET /`, `/instance/connectionState`, `POST /chat/findChannels`)
  et l'affiche dans l'onglet « מערכת ». Le mode automatique sur la chaîne reste refusé par le serveur tant que
  `newsletter_send` ≠ `verified` (ce qui exige `findChannels` disponible **et** `NEWSLETTER_VERIFIED: true` après un test réel).

### Mise en place (après validation sur la branche)

1. **D1** : `npx wrangler d1 migrations apply yom-beyomo --remote` (ou coller `migrations/0006_whatsapp_manager.sql`
   dans la console D1). Uniquement des `CREATE … IF NOT EXISTS` ; tout est **désactivé** par défaut.
2. **Cloudflare Access** : application Self-hosted couvrant `yombeyomo.com/admin/*` **et** `yombeyomo.com/api/wa/admin/*`
   (et `yom-beyomo.pages.dev` équivalent), policy Allow limitée à votre email.
   **Ne pas** protéger `/api/wa/n8n/*` ni `/api/wa/media/*` (protégés par secret / signature).
3. **Variables Cloudflare Pages** (type *Secret*) :
   - `WA_ACCESS_AUD` : AUD de cette application Access (`ACCESS_TEAM_DOMAIN` existe déjà).
   - `WA_N8N_SECRET` : 32+ caractères aléatoires (`openssl rand -hex 32`).
   - `WA_MEDIA_SECRET` : 32+ caractères aléatoires, différent du précédent.
4. **n8n** : importer `n8n/yom-beyomo-whatsapp-manager.json`, créer 3 credentials *Header Auth* :
   - « Yom Beyomo Worker » : `Authorization` = `Bearer <WA_N8N_SECRET>`
   - « Evolution API key » : `apikey` = clé Evolution
   - « n8n API key » : `X-N8N-API-KEY` = clé API n8n (Settings → n8n API)

   Remplir le nœud **Config** (URLs, instance, votre numéro). Lancer « Manual run — probe » puis vérifier l'onglet מערכת.
5. **Anciens déclencheurs** : la sonde liste les workflows n8n actifs qui mentionnent WhatsApp/Evolution.
   Rien n'est désactivé automatiquement : cliquer « השבתה » dans l'admin, n8n l'exécute au passage suivant.
   Côté Cloudflare, aucun Worker du compte n'est lié à WhatsApp (vérifié : `hayom-yom-api` sert les traductions).
6. Activer chaque type de publication dans « הגדרות », valider les brouillons de la veille (créés à 20:00),
   tester un statut en mode test, puis passer `STATUS_TEST_ONLY` à `false`.
7. **Rappels Telegram** (optionnel) : sélectionner la credential Telegram (bot) sur les nœuds « Telegram: … »
   et mettre votre chat id dans `TELEGRAM_CHAT_ID` (vide = pas de Telegram).
   - 20:00 : « prêt pour demain » pour chaque brouillon activé, avec un bouton qui ouvre la page admin
     directement sur la publication (`?day=…&focus=status_morning`). L'approbation reste un tap dans la page :
     c'est elle qui dessine l'image, et rien n'est jamais approuvé automatiquement.
   - 07:00 : dernier rappel si ce n'est toujours pas approuvé.
   - Après l'envoi : publié / refusé / incertain. Publication expirée : prévenu une fois.
   - Aucun message pendant Chabbat et Yom Tov (jusqu'à la Havdala), ni si le calendrier est illisible.
8. **Approuver depuis Telegram** (bouton « ✅ Publier ») :
   - Sur le VPS, à côté de n8n (même réseau Docker) : un Chrome sans interface, par ex.
     `docker run -d --name browserless --restart unless-stopped --network stack_default -e CONCURRENT=2 ghcr.io/browserless/chromium`
     (ou le même service dans le docker-compose de n8n). Ne pas l'exposer sur Internet.
   - n8n l'appelle (`BROWSERLESS_URL` dans Config) pour ouvrir `/api/wa/media/render/:id` (URL signée, 30 min) :
     la page dessine l'image avec **le même code** que la page admin (`admin-src/render.js`) et l'enregistre
     pour cette version exacte du brouillon. Telegram reçoit la photo + ✅ Publier / ❌ Annuler / 🔗 Voir.
   - Les clics arrivent **directement sur le site** (webhook Telegram → `/api/wa/telegram`), pas dans n8n.
     Variables Cloudflare Pages : `TG_BOT_TOKEN` (*Secret*, le token du bot), `TG_WEBHOOK_SECRET`
     (*Secret*, 32+ caractères `A-Z a-z 0-9 _ -`), `TG_ADMIN_CHAT_ID` (votre id Telegram). Puis ouvrir une fois
     `https://yombeyomo.com/api/wa/admin/telegram/setup` (protégé par Access) pour brancher le webhook.
     Seuls les clics venant de votre compte Telegram sont acceptés ; le Worker revérifie tout
     (version, Chabbat, heure, quota, type activé). Un brouillon modifié depuis le message ne peut plus être
     approuvé depuis Telegram (« modifié depuis ce message »).
   - Sans browserless, ou si le rendu échoue : message texte avec le lien, comme avant.
   - browserless peut aussi être le service hébergé (browserless.io) : `BROWSERLESS_URL` = `https://production-ams.browserless.io`
     et le token collé dans Config (dans n8n, jamais dans Git).

### Développement et tests

- Interface : éditer `admin-src/whatsapp.html` puis `node tools/embed-admin.mjs` (génère `functions/admin/_whatsapp_page.js`).
- Workflow n8n : `python3 tools/build-n8n-workflow.py`.
- Tests (SQLite réel, réseau simulé) : `node --test tests/wa.test.mjs` — Access, secret n8n, CSRF, création des brouillons,
  validation, versions, anti-doublon, verrou, envoi incertain, expiration, Chabbat / bougies / Yom Tov / Hebcal indisponible,
  anciens déclencheurs.
