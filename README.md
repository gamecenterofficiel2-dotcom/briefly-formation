# Briefly Formation

Portail de formation en français, hébergé sur GitHub Pages. Le membre se connecte directement avec Discord via OAuth2. Apps Script vérifie son identité et son rôle Staff. Les formations générales peuvent être attribuées par l’administration; les formations du parcours Staff sont débloquées à l’étape atteinte. Aucun code privé ni mot de passe à créer. Un profil interne est créé automatiquement lors de la première connexion.

## 1. Préparer Google Sheets et Apps Script

1. Créez une feuille Google Sheets. Copiez son ID depuis l'URL : c'est la valeur entre `/d/` et `/edit`.
2. Ouvrez [script.google.com](https://script.google.com) et créez un projet autonome. Créez-y un fichier `Code.gs` et un fichier HTML nommé `App`, puis copiez le contenu de `apps-script/Code.gs` et `apps-script/App.html`. L’illustration de Brie affichée dans le parcours est servie par GitHub Pages : conservez aussi `public/assets/briefly-mascot-guide.jpg` dans les fichiers publiés du site.
3. Déployez d’abord le projet comme application Web (**Déployer → Nouveau déploiement → Application Web**, exécution en tant que vous; accès pour les visiteurs du portail), puis copiez l’URL terminant par `/exec`.
4. Dans le [portail développeur Discord](https://discord.com/developers/applications), créez ou ouvrez l’application Discord. Dans **OAuth2 → General**, ajoutez comme redirect URI l’URL Apps Script suivie de `?oauth=callback` (par exemple `https://script.google.com/macros/s/ID_DU_DEPLOIEMENT/exec?oauth=callback`). Copiez le Client ID et créez/copiez le Client Secret. La connexion Staff se fait par OAuth et ne nécessite pas de bot; un bot est nécessaire uniquement pour publier les partenariats.
5. Dans **Paramètres du projet → Propriétés du script**, ajoutez :

   | Propriété | Valeur |
   |---|---|
   | `SPREADSHEET_ID` | ID de votre feuille |
   | `ADMIN_DISCORD_ID` | ID Discord privé et stable du compte `Polo2738jiji`; c’est l’unique compte administrateur |
   | `SESSION_SECRET` | Secret aléatoire d'au moins 32 caractères |
   | `DISCORD_CLIENT_ID` | Client ID de l’application Discord |
   | `DISCORD_CLIENT_SECRET` | Client Secret de l’application Discord |
   | `DISCORD_GUILD_ID` | ID de votre serveur Discord |
   | `DISCORD_STAFF_ROLE_ID` | ID du rôle Staff requis |
   | `DISCORD_STAFF_TRAINING_ROLE_ID` | ID du rôle Discord « Staff en formation »; configurez `1587115533025812656` pour promouvoir les membres ayant déjà le rôle Staff |
   | `DISCORD_SENIOR_STAFF_ROLE_ID` | ID du rôle Super Staff; configurez-le avec l’ID `1586063834806747328` fourni pour votre serveur |
   | `DISCORD_COFOUNDER_ROLE_ID` | ID du rôle Co-fondateur (facultatif, uniquement pour initialiser directement les nouveaux comptes déjà Co-fondateurs) |
   | `DISCORD_PARTNERSHIP_WEBHOOK_URL` | URL complète d’un webhook Discord privé pour le salon de partenariats |
   | `PARTNERSHIP_MENTION_ROLES` | Liste JSON facultative des rôles autorisés, par exemple `[{"id":"123456789012345678","name":"Partenaires"}]`; les options `@here` et `@everyone` sont toujours disponibles |

   Dans la page OAuth2, les scopes `identify` et `guilds.members.read` sont demandés par le site à la connexion. Le redirect URI doit correspondre exactement à l’URL Apps Script du déploiement. Les propriétés de script restent privées : ne mettez jamais de secret dans le dépôt, `app-config.js` ou le HTML.
6. La personne qui se connecte doit elle-même être membre du serveur et avoir le rôle Staff. Utilisez le mode développeur Discord pour copier l’ID du serveur, du rôle et du compte admin. Le nom affiché `Polo2738jiji` ne suffit pas à attribuer les droits : seul l’ID configuré dans `ADMIN_DISCORD_ID` est administrateur, même si le nom Discord change.
7. Dans l’éditeur Apps Script, cliquez sur **Services → +**, ajoutez **Drive API** (version 3) et acceptez l’activation de l’API si Google le demande. L’application utilise Drive API pour convertir les PPTX en présentations Google Slides privées; `DriveApp` et `SlidesApp` servent à stocker les fichiers et produire les aperçus de diapositives.
8. Pour activer les partenariats, créez un webhook dans les paramètres du salon Discord `1579535494394421373`, puis copiez son URL dans la propriété privée `DISCORD_PARTNERSHIP_WEBHOOK_URL` des propriétés du script. Cette URL donne le droit de publier : ne la partagez jamais et ne la mettez pas dans le dépôt. Si elle a été révélée, supprimez/révoquez ce webhook et créez-en un nouveau avant de continuer. Le bot n’a pas besoin d’être en ligne. Les options de mention sont limitées par `PARTNERSHIP_MENTION_ROLES`; testez d’abord avec « Aucune mention ». Les annonces sont limitées par membre et par salon.
9. Sélectionnez `setupBrieflyFormation` dans l’éditeur Apps Script et cliquez **Exécuter**. Accordez les autorisations demandées. Cette étape crée les onglets `Users`, `Requests` (conservé pour migrer les anciennes inscriptions), `Sessions`, `Codes`, `Courses`, `Lessons`, `Progress`, `Assignments` et `ProgressionRequests`. Les anciennes demandes acceptées sont converties en attributions; les anciennes demandes en attente ne donnent pas d’accès. Le profil admin est créé automatiquement à sa première connexion OAuth.
10. Dans **Gérer les déploiements**, modifiez le déploiement Web existant et publiez une nouvelle version pour conserver la même URL. Si vous créez un déploiement avec une nouvelle URL, mettez à jour le redirect URI Discord et `public/app-config.js`.

À chaque connexion, Discord authentifie le compte puis renvoie à Apps Script son identité et, avec le scope `guilds.members.read`, ses rôles dans le serveur configuré. Si le compte a le rôle Staff requis, une session est créée immédiatement — sans code ni message privé. Le jeton OAuth de l’utilisateur est utilisé uniquement pendant la vérification et n’est pas enregistré. Les sessions ont une durée limitée et seule leur empreinte est conservée dans Sheets. La feuille et le projet Apps Script ne doivent pas être partagés avec les visiteurs du site.

Cette connexion évite les appels bot vers la recherche des membres et ne dépend ni du statut en ligne du bot ni de **Server Members Intent**. Si l’autorisation échoue encore, vérifiez que le redirect URI correspond exactement au déploiement et que l’application demande `identify` et `guilds.members.read`.

## 2. Publier sur GitHub Pages

1. Dans `public/app-config.js`, remplacez la valeur vide de `BRIEFLY_APP_URL` par l'URL de l'application Web Apps Script. Cette URL est publique; elle ne contient pas le jeton du bot ni les autres secrets.
2. Poussez les fichiers du dépôt sur la branche `main`.
3. Dans GitHub, ouvrez **Settings → Pages** et choisissez **GitHub Actions** comme source. Le workflow `.github/workflows/pages.yml` publiera automatiquement le dossier `public` à chaque mise à jour de `main`.
4. Ouvrez l'adresse Pages affichée dans les paramètres du dépôt. L’animation du logo joue à chaque ouverture et rechargement, puis une vague de transition révèle l’application Apps Script. Pendant la restauration d’une session existante, l’application indique « Patientez, nous vous reconnectons… ».

GitHub Pages ne peut pas exécuter Node.js ni un serveur API. C'est pourquoi l'interface avec appels `google.script.run`, l'authentification et les intégrations Discord/Sheets sont fournies par Apps Script; Pages sert uniquement la page publique et le logo.

## Créer et suivre les formations

- Connectez-vous avec le compte Discord dont l’ID correspond à `ADMIN_DISCORD_ID` (le compte de Polo). C’est le seul compte auquel le serveur attribue le rôle admin; les autres membres ne peuvent ni créer ni publier de formation.
- Un nouveau membre Staff commence au niveau **Staff · Catégorie 1**, sauf si son rôle Discord correspond à l’ID de Super Staff ou de Co-fondateur configuré ci-dessus; dans ce cas, il commence à la Catégorie 1 de ce niveau. Configurez les propriétés des rôles avant que les membres concernés se connectent après l’installation. Une progression déjà initialisée n’est pas changée automatiquement par les rôles Discord.
- Le parcours commence par **Staff en formation** pour les membres qui possèdent à la fois le rôle Staff et `1587115533025812656`. Une fois sa formation validée, le membre passe à Staff Catégorie 1. Puis le parcours suit Staff Catégories 1, 2 et 3; Super Staff Catégories 1, 2 et 3; Co-fondateur Catégories 1, 2 et 3. À la dernière validation, le parcours est terminé. La progression du site est distincte des rôles Discord; l’attribution ou le retrait des rôles Discord reste manuel.
- Dans **Atelier de formation**, liez une formation publiée à une étape à l’aide du menu **Étape du parcours Staff**. Une seule formation publiée peut être liée à chaque étape. Elle est automatiquement accessible aux membres à cette étape, sans attribution manuelle; les autres formations peuvent rester libres et être attribuées comme auparavant.
- Une fois tous les modules de la formation d’étape terminés, le membre peut envoyer une demande de validation. Les administrateurs la retrouvent dans **Administration → Demandes de validation** et peuvent valider ou refuser. Une validation débloque la prochaine étape; un refus laisse le membre à son niveau et il peut demander à nouveau. L’administration n’attribue jamais automatiquement de rôle Discord.
- Un membre doit d’abord se connecter au moins une fois avec Discord et avoir le rôle Staff pour apparaître dans la liste de l’administrateur. Dans **Formations**, créez et publiez un parcours, puis sélectionnez le membre et cliquez **Attribuer**. Il n’y a pas de demande d’inscription : l’administrateur donne et peut retirer l’accès directement.
- Dans **Atelier de formation**, créez une formation et ajoutez autant de modules que nécessaire, dans l’ordre souhaité : texte avec mise en forme, vidéo MP4, présentation PPTX convertie en diaporama navigable, ou questionnaire. Un quiz accepte des QCM notés automatiquement et des questions ouvertes; les réponses libres sont visibles par l’administrateur. Une formation peut être enregistrée comme brouillon ou publiée, puis modifiée ou retirée du catalogue.
- L’administrateur peut supprimer une formation. Cette action retire aussi ses modules, accès, progressions et fichiers associés de Drive.
- Tout membre connecté après vérification de son rôle Staff peut publier un partenariat dans la catégorie **Partenariats**. Le nom du serveur et la publicité sont publiés sous le titre « Nouveau partenariat » dans le salon `1579535494394421373`; ajoutez l’invitation Discord directement dans la publicité, elle apparaît en texte brut. L’auteur peut choisir une mention personnalisée configurée par l’administrateur, `@here`, `@everyone` ou aucune mention. Les annonces sont limitées par membre et par salon.
- Les membres voient les formations qui leur sont attribuées ainsi que celle associée à leur étape actuelle; les formations libres publiées mais non attribuées restent visibles uniquement par l’administration.
- Les MP4 et PPTX sont limités à **20 Mo par fichier**. Les fichiers restent privés dans le Drive du propriétaire Apps Script. Le portail les fournit uniquement après vérification de la session et de l’attribution; les diapositives sont rendues une par une. La conversion PPTX peut modifier certains éléments de mise en page ou animations.
- Les formations, attributions et progressions sont communes à tous les visiteurs car elles sont conservées dans la même feuille Sheets et le même Drive. L’application vérifie les modifications toutes les **secondes** avec un marqueur léger en cache; elle ne relit les données ni ne met à jour l’interface que lorsqu’un changement est détecté. Le navigateur peut ralentir les minuteries d’un onglet masqué. Le jeton de session est conservé dans le stockage local du navigateur pour rester connecté après actualisation; il est supprimé à la déconnexion ou à l’expiration.

## Développement et limites

Pour essayer le parcours sans Discord, définissez `APP_ENV=development` et `DEV_VERIFICATION_CODES=true` dans les propriétés du script : le code de test sera affiché dans l'interface, sans aucune vérification de rôle. **Ne laissez jamais ce mode actif pour un site public.** En configuration normale, si les paramètres OAuth Discord sont absents, la connexion est désactivée et l'interface l'indique.

Les fichiers de cours sont stockés dans le dossier Drive `Briefly Formation — contenus`, créé automatiquement au premier téléversement. Ils restent privés; ne modifiez pas leurs autorisations Drive manuellement. Cette implémentation stocke les enregistrements JSON dans Sheets et réécrit les onglets lors des changements. `LockService` réduit les collisions, mais Google Sheets / Apps Script ont des limites de quotas et ne sont pas une base transactionnelle adaptée à un trafic élevé ou à une application critique. Vérifiez aussi les règles de déploiement et d'accès Google Workspace de votre compte avant d'ouvrir le site au public.

La vérification une fois par seconde peut consommer rapidement les quotas Apps Script si beaucoup de membres restent connectés. Pour un grand nombre d’utilisateurs, augmentez l’intervalle ou migrez vers un backend avec notifications temps réel.
