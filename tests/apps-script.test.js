const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

test('Discord-only login, Staff verification, course authoring, files, and learner progress', () => {
  const adminDiscordId = '323456789012345678';
  const properties = new Map([
    ['SPREADSHEET_ID', 'test-sheet'],
    ['ADMIN_DISCORD_ID', adminDiscordId],
    ['SESSION_SECRET', 'a-test-session-secret-that-is-longer-than-thirty-two-characters'],
    ['DISCORD_GUILD_ID', '999999999999999999'],
    ['DISCORD_STAFF_ROLE_ID', '888888888888888888'],
    ['DISCORD_STAFF_TRAINING_ROLE_ID', '1587115533025812656'],
    ['DISCORD_CLIENT_ID', 'test-client-id'],
    ['DISCORD_CLIENT_SECRET', 'test-client-secret'],
    ['DISCORD_PARTNERSHIP_WEBHOOK_URL', 'https://discord.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'],
    ['PARTNERSHIP_MENTION_ROLES', '[{"id":"777777777777777777","name":"Partenaires"}]']
  ]);
  const tabs = new Map();
  const cache = new Map();
  const driveFolders = new Map();
  const driveFiles = new Map();
  let fileSequence = 0;
  let pendingDriveUpload = null;
  let sentPartnershipPayload = null;
  let partnershipHttpStatus = 200;
  let partnershipFetchError = false;
  let oauthStateBeingProcessed = '';
  let spreadsheetOpenCount = 0;
  let spreadsheetReadCount = 0;
  let memberRoles = ['888888888888888888'];
  let oauthUser = { id: '223456789012345678', username: 'staffmember', global_name: 'Staff Member', avatar: 'a_testavatar' };
  const staffRoleId = '888888888888888888';

  const utilities = {
    getUuid: () => crypto.randomUUID(),
    computeDigest: (_algorithm, value) => crypto.createHash('sha256').update(value).digest(),
    computeHmacSha256Signature: (value, secret) => crypto.createHmac('sha256', secret).update(value).digest(),
    base64EncodeWebSafe: value => Buffer.from(value).toString('base64url'),
    base64Encode: value => Buffer.from(value).toString('base64'),
    base64Decode: value => Array.from(Buffer.from(value, 'base64')),
    newBlob: (bytes, mimeType, name) => ({
      bytes, mimeType, name,
      getBytes() { return typeof this.bytes === 'string' ? Buffer.from(this.bytes) : this.bytes; }
    }),
    DigestAlgorithm: { SHA_256: 'sha256' }
  };
  const createFolder = name => {
    const id = 'folder-briefly-test-0001';
    const folder = {
      getId: () => id,
      createFile: blob => {
        const fileId = `file-briefly-test-${String(++fileSequence).padStart(4, '0')}`;
        const file = {
          getId: () => fileId,
          getName: () => blob.name,
          getMimeType: () => blob.mimeType,
          getBlob: () => ({ getBytes: () => blob.bytes }),
          getParents: () => {
            const parents = [folder];
            return { hasNext: () => parents.length > 0, next: () => parents.shift() };
          },
          setSharing() {},
          setTrashed(value) { this.trashed = value; }
        };
        driveFiles.set(fileId, file);
        return file;
      }
    };
    driveFolders.set(id, folder);
    return folder;
  };
  const response = (status, value, headers = {}) => ({
    getResponseCode: () => status,
    getContentText: () => JSON.stringify(value),
    getHeaders: () => headers
  });
  const context = {
    console,
    PropertiesService: { getScriptProperties: () => ({
      getProperty: key => properties.get(key) || null,
      setProperty: (key, value) => properties.set(key, value)
    }) },
    SpreadsheetApp: {
      openById: () => {
        spreadsheetOpenCount++;
        return ({
        getSheetByName: name => tabs.get(name) || null,
        insertSheet: name => {
          const sheet = {
            rows: [],
            getLastRow() { spreadsheetReadCount++; return this.rows.length; },
            appendRow(row) { this.rows.push(row); },
            clearContents() { this.rows = []; },
            getRange(startRow, startColumn, rowCount, columnCount) {
              return {
                setValues: values => { sheet.rows = values.map(row => row.slice()); },
                clearContent: () => { sheet.rows.splice(startRow - 1, rowCount); },
                getValues: () => {
                  spreadsheetReadCount++;
                  return sheet.rows.slice(startRow - 1, startRow - 1 + rowCount)
                    .map(row => row.slice(startColumn - 1, startColumn - 1 + columnCount));
                }
              };
            }
          };
          tabs.set(name, sheet);
          return sheet;
        }
      });
      }
    },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    DriveApp: {
      createFolder,
      getFolderById: id => driveFolders.get(id),
      getFileById: id => {
        const file = driveFiles.get(id);
        if (!file || file.trashed) throw new Error('File not found');
        return file;
      }
    },
    SlidesApp: {
      openById: () => ({
        getSlides: () => [0, 1, 2].map(index => ({ getObjectId: () => `slide-${index}` }))
      })
    },
    CacheService: { getScriptCache: () => ({
      get: key => {
        const entry = cache.get(key);
        if (!entry || entry.expires <= Date.now()) return null;
        return entry.value;
      },
      put: (key, value, seconds) => cache.set(key, { value, expires: Date.now() + seconds * 1000 }),
      remove: key => cache.delete(key)
    }) },
    ScriptApp: {
      getService: () => ({ getUrl: () => 'https://script.google.com/macros/s/test-deployment/exec' }),
      getOAuthToken: () => 'script-oauth-token'
    },
    Utilities: utilities,
    UrlFetchApp: { fetch: (url, options = {}) => {
      if (url === properties.get('DISCORD_PARTNERSHIP_WEBHOOK_URL') + '?wait=true') {
        assert.equal(options.method, 'post');
        assert.equal(options.headers, undefined);
        sentPartnershipPayload = JSON.parse(options.payload);
        if (partnershipFetchError) throw new Error('Temporary network error');
        return partnershipHttpStatus === 200
          ? response(200, { id: '123456789012345678' })
          : response(partnershipHttpStatus, { code: 50013, message: 'Missing Permissions' });
      }
      if (url === 'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id,name,mimeType') {
        assert.equal(options.method, 'post');
        assert.equal(options.headers.Authorization, 'Bearer script-oauth-token');
        assert.equal(options.headers['X-Upload-Content-Type'], 'application/vnd.openxmlformats-officedocument.presentationml.presentation');
        pendingDriveUpload = JSON.parse(options.payload);
        return response(200, {}, { Location: 'https://www.googleapis.com/upload/drive/v3/files?upload_id=test' });
      }
      if (url === 'https://www.googleapis.com/upload/drive/v3/files?upload_id=test') {
        assert.equal(options.method, 'put');
        const folder = driveFolders.get(pendingDriveUpload.parents[0]);
        const blob = {
          bytes: Array.from(options.payload),
          name: pendingDriveUpload.name,
          mimeType: pendingDriveUpload.mimeType
        };
        const file = folder.createFile(blob);
        return response(200, {
          id: file.getId(),
          name: pendingDriveUpload.name,
          mimeType: pendingDriveUpload.mimeType
        });
      }
      if (url.endsWith('/oauth2/token')) {
        if (oauthStateBeingProcessed) {
          const pendingResult = context.getDiscordOAuthResult(oauthStateBeingProcessed);
          assert.equal(pendingResult.ok, true);
          assert.equal(pendingResult.pending, true);
        }
        assert.equal(options.payload.client_id, 'test-client-id');
        assert.equal(options.payload.client_secret, 'test-client-secret');
        assert.equal(options.payload.redirect_uri, 'https://script.google.com/macros/s/test-deployment/exec?oauth=callback');
        return response(200, { access_token: 'temporary-user-token', token_type: 'Bearer' });
      }
      if (url.endsWith('/users/@me/guilds/999999999999999999/member')) {
        assert.equal(options.headers.Authorization, 'Bearer temporary-user-token');
        return response(200, { roles: memberRoles });
      }
      if (url.endsWith('/users/@me') && options.headers.Authorization === 'Bearer temporary-user-token') {
        return response(200, oauthUser);
      }
      if (url.startsWith('https://slides.googleapis.com/')) {
        assert.equal(options.headers.Authorization, 'Bearer script-oauth-token');
        return response(200, { contentUrl: 'https://image.test/slide' });
      }
      if (url === 'https://image.test/slide') {
        return {
          getResponseCode: () => 200,
          getBlob: () => ({ getBytes: () => Buffer.from('slide-image') })
        };
      }
      throw new Error(`Unexpected request: ${url}`);
    } },
    HtmlService: {
      XFrameOptionsMode: { ALLOWALL: 'ALLOWALL' },
      createHtmlOutput: html => ({
        html,
        setTitle(title) { this.title = title; return this; }
      }),
      createHtmlOutputFromFile: name => ({
        setTitle(title) { this.title = title; return this; },
        setXFrameOptionsMode(mode) { this.mode = mode; return this; },
        name
      })
    }
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../apps-script/Code.gs'), 'utf8'), context);
  const appHtml = fs.readFileSync(path.join(__dirname, '../apps-script/App.html'), 'utf8');
  const publicHtml = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');
  const logoAnimation = path.join(__dirname, '../public/assets/briefly-logo-animation.mp4');
  const formationLogo = path.join(__dirname, '../public/assets/briefly-formation-logo.png');
  assert.ok(fs.statSync(logoAnimation).size > 0);
  assert.ok(fs.statSync(formationLogo).size > 0);
  assert.match(publicHtml, /briefly-logo-animation\.mp4/);
  assert.match(publicHtml, /briefly-formation-logo\.png/);
  assert.match(publicHtml, /id="brand-lockup"/);
  assert.match(publicHtml, /@keyframes logo-rides-wave\{to\{transform:translateX\(190vw\);opacity:0\}\}/);
  assert.match(publicHtml, /intro\.classList\.add\('logo-carried'\)/);
  assert.match(publicHtml, /clip-path:inset\(40% 5% 39% 40%\)/);
  assert.match(publicHtml, /transform:translate\(26vw,-50%\)/);
  assert.match(publicHtml, /#intro\.logo-shift video\{[^}]*opacity:1\}/);
  assert.doesNotMatch(publicHtml, /#intro\.logo-replaced #logo-intro\{opacity:0\}/);
  assert.match(publicHtml, /intro\.classList\.add\('logo-shift'\)/);
  assert.match(publicHtml, /intro\.classList\.add\('logo-replaced'\)/);
  assert.match(publicHtml, /intro\.classList\.add\('logo-replaced'\);\s*window\.setTimeout\(startWave, 760\)/);
  assert.match(publicHtml, /wave\.addEventListener\('animationend', finishTransition, \{ once: true \}\)/);
  assert.match(publicHtml, /const finishTransition = \(\) => \{[\s\S]*?intro\.remove\(\);[\s\S]*?wave\.remove\(\);[\s\S]*?frame\.classList\.add\('ready'\)/);
  assert.match(publicHtml, /window\.setTimeout\(finishTransition, 1100\)/);
  assert.match(publicHtml, /wave-cross/);
  assert.match(publicHtml, /<svg viewBox="0 0 100 100"/);
  assert.match(publicHtml, /<path d="M12 0H84C98 7 76 13 89 21/);
  assert.match(publicHtml, /H14C4 94 22 87 11 80/);
  assert.doesNotMatch(publicHtml, /border-radius:0 50% 50%/);
  assert.match(publicHtml, /prefers-reduced-motion/);
  assert.doesNotMatch(publicHtml, /briefly-intro-played|introAlreadyPlayed/);
  assert.match(publicHtml, /animation\.play\(\)\.catch\(revealApp\)/);
  assert.doesNotMatch(appHtml, /Unexpected embedding origin/);
  assert.match(appHtml, /Grandir ensemble/);
  assert.doesNotMatch(appHtml, /Parcours de formation|Accédez aux contenus attribués|Progression personnelle|Retrouvez votre avancement|Partagez les communautés qui vous rassemblent/);
  assert.doesNotMatch(appHtml, /class="login-highlights"|class="login-highlight"/);
  assert.match(appHtml, /class="workspace-menu" aria-label="Navigation de l’espace"/);
  assert.match(appHtml, /data-workspace-target="pathway" aria-current="page">Parcours Staff/);
  assert.match(appHtml, /data-workspace-target="courses">Formations/);
  assert.match(appHtml, /data-workspace-target="partnerships">Partenariats/);
  assert.match(appHtml, /data-workspace-view="pathway"/);
  assert.match(appHtml, /data-workspace-view="courses"/);
  assert.match(appHtml, /\.workspace-view:not\(\.is-active\)\{display:none\}/);
  assert.match(appHtml, /\.grid\.workspace-view\.is-active\{display:grid\}/);
  assert.match(appHtml, /function renderStaffCourseSetupNotice/);
  assert.match(appHtml, /Le parcours Staff n’est pas encore entièrement configuré/);
  assert.match(appHtml, /Ouvrir l’Atelier de formation/);
  assert.match(appHtml, /admin\?renderStaffCourseSetupNotice\(data\.missingStaffSteps\|\|\[\],data\.staffPlan\|\|\[\]\):''/);
  assert.match(appHtml, /name="staffOrder"/);
  assert.match(appHtml, /name="staffRoleIds"/);
  assert.match(appHtml, /name="staffRoleNames"/);
  const setupNoticeFunction = appHtml.slice(
    appHtml.indexOf('function renderStaffCourseSetupNotice'),
    appHtml.indexOf('\n    function renderStaffProgressionPanel')
  );
  const renderSetupNotice = vm.runInNewContext(`${setupNoticeFunction}; renderStaffCourseSetupNotice`, {
    escapeHtml: value => String(value).replace(/[&<>"']/g, character => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    })[character])
  });
  assert.equal(renderSetupNotice([], []), '');
  const setupPlan = [
    { label: 'Staff · Catégorie 1', courses: [] },
    { label: 'Super Staff · Catégorie 2', courses: [{ order: 1, title: 'Formation SS', roles: ['Super Staff'] }] }
  ];
  const missingStepsNotice = renderSetupNotice([{ label: 'Staff · Catégorie 1' }, { label: 'Super Staff · Catégorie 2' }], setupPlan);
  assert.match(missingStepsNotice, /Staff · Catégorie 1/);
  assert.match(missingStepsNotice, /Super Staff · Catégorie 2/);
  assert.match(missingStepsNotice, /data-workspace-target="admin-tools"/);
  assert.match(appHtml, /\.pathway-progress-fill\{background:linear-gradient\(90deg,#326cb7,#8bbcff\)/);
  assert.match(appHtml, /\.pathway-group\.is-current \.pathway-group-index\{border-color:#75aef5/);
  assert.doesNotMatch(appHtml, /<a href="#(?:workspace-overview|admin-courses|partnership-section|admin-progression|admin-tools|admin-answers)/);
  assert.match(appHtml, /admin\?`<details class="admin-menu"><summary>Administration/);
  assert.match(appHtml, /id="admin-tools"/);
  assert.match(appHtml, /id="admin-answers"/);
  assert.match(appHtml, /<svg viewBox="0 0 24 18" aria-hidden="true"/);
  assert.match(appHtml, /class="discord-login"/);
  assert.match(appHtml, /Se connecter avec Discord/);
  assert.doesNotMatch(appHtml, /Votre rôle Staff est vérifié automatiquement|sans code ni message privé/);
  assert.doesNotMatch(appHtml, /code a été envoyé en message privé/);
  assert.doesNotMatch(appHtml, /name="discordId"|Entrez votre ID Discord/);
  assert.match(appHtml, /getDiscordOAuthResult/);
  assert.match(appHtml, /data-lesson-type/);
  assert.match(appHtml, /Valider mes réponses/);
  assert.match(appHtml, /getPresentationSlide/);
  assert.match(appHtml, /Partenariats/);
  assert.match(appHtml, /@here/);
  assert.match(appHtml, /@everyone/);
  assert.match(appHtml, /Publier le partenariat/);
  assert.doesNotMatch(appHtml, /partnership-invite|name="inviteUrl"|Lien d’invitation Discord/);
  assert.match(appHtml, /lien d’invitation directement dans la publicité/);
  assert.match(appHtml, /id="partnership-status"/);
  assert.match(appHtml, /showPartnershipStatus\(status,result\.error/);
  assert.match(appHtml, /showPartnershipStatus\(status,result\.message,'success'\)/);
  assert.match(appHtml, /Envoi de l’annonce au salon Discord/);
  assert.match(appHtml, /Patientez, nous vous reconnectons/);
  assert.doesNotMatch(appHtml, /Patientez, nous préparons votre espace/);
  assert.match(appHtml, /function renderReconnect/);
  assert.match(appHtml, /function initializeApp/);
  assert.doesNotMatch(appHtml, /Connectez-vous avec Discord pour continuer/);
  assert.doesNotMatch(appHtml, /VOTRE ESPACE DE FORMATION|Autorisez la connexion Discord/);
  assert.match(appHtml, /catch\(error\)\{notify\(error\.message/);
  assert.match(appHtml, /data-delete-course/);
  assert.match(appHtml, /localStorage/);
  assert.match(appHtml, /setInterval\(checkForUpdates,1000\)/);
  assert.doesNotMatch(appHtml, /id="logo"/);
  assert.match(appHtml, /Les fichiers restent privés dans Google Drive/);
  assert.match(appHtml, /getDashboardVersion/);
  assert.match(appHtml, /withButtonBusy/);
  assert.match(appHtml, /aria-busy/);
  assert.match(appHtml, /Attribuer à un membre/);
  assert.match(appHtml, /function renderStaffProgressionPanel/);
  assert.match(appHtml, /MON COMPTE/);
  assert.match(appHtml, /alt="" referrerpolicy="no-referrer"/);
  assert.match(appHtml, /aria-controls="staff-profile-details"/);
  assert.match(appHtml, /function installStaffProfileToggle/);
  assert.match(appHtml, /installStaffProfileToggle\(\);/);
  assert.doesNotMatch(appHtml, /Trois niveaux, trois catégories par niveau/);
  assert.match(appHtml, /prefers-reduced-motion:reduce/);
  assert.match(appHtml, /role="progressbar"/);
  assert.match(appHtml, /pathway-progress-fill/);
  assert.match(appHtml, /briefly-mascot-guide\.jpg/);
  assert.doesNotMatch(appHtml, /Brie, ton guide|Consulte les formations disponibles pour ton étape/);
  assert.match(appHtml, /Les étapes de ton parcours/);
  assert.match(appHtml, /data-workspace-target="courses">Formations/);
  assert.doesNotMatch(appHtml, /pathway-next-label|pathway-course-link/);
  assert.doesNotMatch(appHtml, /class="pathway-course"/);
  assert.match(appHtml, /data-open-course="\$\{escapeHtml\(course\.id\)\}">Ouvrir la formation/);
  assert.match(appHtml, /id="request-progression"/);
  assert.match(appHtml, /name="staffStep"/);
  assert.match(appHtml, /reviewStaffProgressionRequest/);
  assert.match(appHtml, /Demandes de validation/);
  assert.match(appHtml, /\$\{renderStaffProgressionPanel\(data\.staffProgression,user\)\}/);
  assert.match(appHtml, /function installWorkspaceNavigation/);
  assert.match(appHtml, /section\.classList\.toggle\('is-active',section===view\)/);
  assert.doesNotMatch(appHtml, /Demander cette formation|Demande reçue/);
  assert.doesNotMatch(appHtml, /location\.reload/);
  const toggleFunction = appHtml.slice(
    appHtml.indexOf('function installStaffProfileToggle'),
    appHtml.indexOf('\n    async function withButtonBusy')
  );
  const listeners = {};
  const attributes = { 'aria-expanded': 'false' };
  const profileClasses = [];
  const profile = { classList: { toggle: (name, value) => profileClasses.push([name, value]) } };
  const button = {
    getAttribute: name => attributes[name],
    setAttribute: (name, value) => { attributes[name] = value; },
    closest: () => profile,
    addEventListener: (type, listener) => { listeners[type] = listener; }
  };
  const details = { setAttribute: (name, value) => { details[name] = value; } };
  const installToggle = vm.runInNewContext(`${toggleFunction}; installStaffProfileToggle`, {
    document: { querySelector: selector => selector === '#staff-profile-toggle' ? button : details }
  });
  installToggle();
  listeners.click();
  assert.equal(attributes['aria-expanded'], 'true');
  assert.equal(details['aria-hidden'], 'false');
  listeners.click();
  assert.equal(attributes['aria-expanded'], 'false');
  assert.equal(details['aria-hidden'], 'true');
  assert.deepEqual(profileClasses, [['is-open', true], ['is-open', false]]);
  const pathwayFunction = appHtml.slice(
    appHtml.indexOf('function renderStaffProgressionPanel'),
    appHtml.indexOf('\n    function renderProgressionRequests')
  );
  const pathwaySteps = [
    ['', 'Formation libre'],
    ['training-1', 'Staff en formation · Catégorie 1'],
    ['staff-1', 'Staff · Catégorie 1'], ['staff-2', 'Staff · Catégorie 2'], ['staff-3', 'Staff · Catégorie 3'],
    ['senior-1', 'Super Staff · Catégorie 1'], ['senior-2', 'Super Staff · Catégorie 2'], ['senior-3', 'Super Staff · Catégorie 3'],
    ['cofounder-1', 'Co-fondateur · Catégorie 1'], ['cofounder-2', 'Co-fondateur · Catégorie 2'], ['cofounder-3', 'Co-fondateur · Catégorie 3']
  ];
  const renderPathway = vm.runInNewContext(`${pathwayFunction}; renderStaffProgressionPanel`, {
    STAFF_STEP_OPTIONS: pathwaySteps,
    staffStepLabel: step => (pathwaySteps.find(([value]) => value === step) || [])[1] || '',
    escapeHtml: value => String(value).replace(/[&<>"']/g, character => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    })[character])
  });
  const pathwayHtml = renderPathway({
    stepKey: 'senior-2',
    stepLabel: 'Super Staff · Catégorie 2',
    complete: false,
    pendingRequest: null,
    course: { title: 'Formation Super Staff' },
    courseComplete: true
  }, {
    username: 'Staff Member',
    avatarUrl: 'https://cdn.discordapp.com/avatars/223456789012345678/avatar.png?size=128',
    role: 'user'
  });
  assert.match(pathwayHtml, /<strong>Staff Member<\/strong>/);
  assert.match(pathwayHtml, /src="https:\/\/cdn\.discordapp\.com\/avatars/);
  assert.match(pathwayHtml, /aria-valuenow="5"/);
  assert.match(pathwayHtml, /aria-current="step"/);
  assert.doesNotMatch(pathwayHtml, /Brie, ton guide|Consulte les formations disponibles pour ton étape/);
  assert.match(pathwayHtml, /Prendre plus de responsabilités/);
  assert.match(pathwayHtml, /Ton avancement/);
  assert.match(pathwayHtml, /À faire maintenant/);
  assert.match(pathwayHtml, /À faire maintenant/);
  assert.match(pathwayHtml, /Super Staff/);
  assert.doesNotMatch(pathwayHtml, /Staff Supérieur|pathway-next|data-workspace-target="courses"/);
  assert.match(pathwayHtml, /Co-fondateur/);
  assert.doesNotMatch(pathwayHtml, /Formation Super Staff/);
  assert.doesNotMatch(pathwayHtml, /staff-1|senior-2/);
  const firstStepHtml = renderPathway({
    stepKey: 'staff-1',
    stepLabel: 'Staff · Catégorie 1',
    complete: false,
    pendingRequest: null,
    course: null,
    courseComplete: false
  }, { username: 'Nouveau Staff', avatarUrl: '', role: 'user' });
  assert.match(firstStepHtml, /aria-valuenow="1"/);
  assert.match(firstStepHtml, /<span aria-hidden="true">N<\/span>/);
  assert.doesNotMatch(firstStepHtml, /Étape à préparer|pathway-next/);
  const completedPathwayHtml = renderPathway({
    stepKey: '',
    stepLabel: 'Parcours terminé',
    complete: true,
    pendingRequest: null,
    course: null,
    courseComplete: false
  }, { username: 'Staff Member', avatarUrl: '', role: 'user' });
  assert.match(completedPathwayHtml, /aria-valuenow="10"/);
  assert.match(completedPathwayHtml, /10\/10 étapes terminées/);
  assert.match(completedPathwayHtml, /Parcours terminé/);
  const serverCode = fs.readFileSync(path.join(__dirname, '../apps-script/Code.gs'), 'utf8');
  assert.doesNotMatch(serverCode, /members\/search/);
  assert.doesNotMatch(serverCode, /ANYONE_WITH_LINK|setSharing/);
  assert.doesNotMatch(serverCode, /function applyForCourse|function reviewApplication/);

  assert.match(context.setupBrieflyFormation(), /prêt/);
  assert.equal(context.doGet().mode, 'ALLOWALL');
  assert.equal(context.getConfig().discordReady, true);
  assert.doesNotMatch(serverCode, /sendDiscordCode_/);
  assert.match(serverCode, /getProperty\('DISCORD_PARTNERSHIP_WEBHOOK_URL'\)/);
  assert.match(serverCode, /parse: mentionRoleId === 'everyone' \|\| mentionRoleId === 'here' \? \['everyone'\] : \[\]/);
  assert.match(serverCode, /PARTNERSHIP_CHANNEL_ID_ = '1579535494394421373'/);
  assert.equal(context.getConfig().partnershipReady, true);
  assert.deepEqual(JSON.parse(JSON.stringify(context.getConfig().partnershipRoles)), [
    { id: '777777777777777777', name: 'Partenaires' }
  ]);
  properties.set('PARTNERSHIP_MENTION_ROLES', 'not-json');
  assert.equal(context.getConfig().partnershipReady, true);
  assert.match(context.getConfig().partnershipError, /tableau JSON/);
  properties.set('PARTNERSHIP_MENTION_ROLES', '[{"id":"777777777777777777","name":"Partenaires"}]');
  const oauthStart = context.beginDiscordOAuth();
  assert.equal(oauthStart.ok, true, oauthStart.error);
  assert.notEqual(context.beginDiscordOAuth().state, oauthStart.state);
  const authorizeUrl = new URL(oauthStart.url);
  assert.equal(authorizeUrl.searchParams.get('client_id'), 'test-client-id');
  assert.equal(authorizeUrl.searchParams.get('redirect_uri'), 'https://script.google.com/macros/s/test-deployment/exec?oauth=callback');
  assert.match(authorizeUrl.searchParams.get('scope'), /identify/);
  assert.match(authorizeUrl.searchParams.get('scope'), /guilds.members.read/);
  assert.equal(context.getDiscordOAuthResult(oauthStart.state).pending, true);

  oauthStateBeingProcessed = oauthStart.state;
  const callback = context.doGet({ parameter: { oauth: 'callback', state: oauthStart.state, code: 'one-time-oauth-code' } });
  oauthStateBeingProcessed = '';
  assert.equal(callback.title, 'Connexion Discord — Briefly Formation');
  const duplicateCallback = context.doGet({ parameter: { oauth: 'callback', state: oauthStart.state, code: 'replayed-code' } });
  assert.match(duplicateCallback.html, /déjà terminée ou expirée/);
  const challenge = context.getDiscordOAuthResult(oauthStart.state);
  assert.equal(challenge.ok, true, challenge.error);
  assert.ok(challenge.token);
  assert.equal(challenge.username, oauthUser.global_name);
  assert.match(challenge.message, /rôle Staff a été vérifié/);
  assert.equal(challenge.user.role, 'user');
  assert.equal(challenge.user.avatarUrl, 'https://cdn.discordapp.com/avatars/223456789012345678/a_testavatar.gif?size=128');
  assert.equal(context.dashboard(challenge.token).ok, true);
  const storedUser = context.readTable_('Users').find(user => user.discordId === '223456789012345678');
  assert.equal(context.publicUser_({ ...storedUser, avatarHash: 'invalid/hash' }).avatarUrl, '');
  assert.match(serverCode, /session-auth:v3:/);
  assert.equal(context.readTable_('Codes').length, 0);
  assert.equal(context.getDiscordOAuthResult(oauthStart.state).ok, false);
  const verified = challenge;
  const partnership = context.createPartnershipPost(verified.token, {
    serverName: 'Serveur partenaire',
    promotion: 'Une communauté conviviale pour partager et apprendre : https://discord.gg/example @membres.',
    mentionRoleId: '777777777777777777'
  });
  assert.equal(partnership.ok, true, partnership.error);
  assert.equal(partnership.messageId, '123456789012345678');
  assert.match(partnership.message, /Partenariat publié dans Discord/);
  assert.equal(sentPartnershipPayload.allowed_mentions.parse.length, 0);
  assert.deepEqual(JSON.parse(JSON.stringify(sentPartnershipPayload.allowed_mentions.roles)), ['777777777777777777']);
  assert.match(sentPartnershipPayload.content, /^\*\*Nouveau partenariat\*\*\n\nServeur partenaire\nUne communauté conviviale[\s\S]*https:\/\/discord\.gg\/example/);
  assert.doesNotMatch(sentPartnershipPayload.content, /\]\(https:\/\/discord\.gg\/example\)/);
  assert.doesNotMatch(sentPartnershipPayload.content, /\*\*Serveur :\*\*|\*\*Invitation :\*\*|\*\*Publicité :\*\*/);
  assert.match(sentPartnershipPayload.content, /<@&777777777777777777>/);
  assert.equal(sentPartnershipPayload.content.includes('@\u200B'), true);
  assert.equal(context.createPartnershipPost(verified.token, {
    serverName: 'Serveur',
    promotion: 'Ping @everyone maintenant please'
  }).ok, false);
  assert.equal(context.createPartnershipPost(verified.token, {
    serverName: 'Serveur',
    promotion: 'Un texte suffisamment long pour cette annonce.',
    mentionRoleId: '666666666666666666'
  }).ok, false);
  cache.delete('partnership-user:223456789012345678');
  cache.delete('partnership-channel:1579535494394421373');
  const everyonePost = context.createPartnershipPost(verified.token, {
    serverName: 'Serveur partenaire',
    promotion: 'Une communauté conviviale pour partager et apprendre.',
    mentionRoleId: 'everyone'
  });
  assert.equal(everyonePost.ok, true, everyonePost.error);
  assert.match(sentPartnershipPayload.content, /@everyone/);
  assert.deepEqual(JSON.parse(JSON.stringify(sentPartnershipPayload.allowed_mentions.parse)), ['everyone']);
  assert.equal(sentPartnershipPayload.allowed_mentions.roles.length, 0);
  cache.delete('partnership-user:223456789012345678');
  cache.delete('partnership-channel:1579535494394421373');
  const herePost = context.createPartnershipPost(verified.token, {
    serverName: 'Serveur partenaire',
    promotion: 'Une communauté conviviale pour partager et apprendre.',
    mentionRoleId: 'here'
  });
  assert.equal(herePost.ok, true, herePost.error);
  assert.match(sentPartnershipPayload.content, /@here/);
  assert.deepEqual(JSON.parse(JSON.stringify(sentPartnershipPayload.allowed_mentions.parse)), ['everyone']);
  cache.delete('partnership-user:223456789012345678');
  cache.delete('partnership-channel:1579535494394421373');
  partnershipHttpStatus = 403;
  const forbiddenPartnership = context.createPartnershipPost(verified.token, {
    serverName: 'Serveur partenaire',
    promotion: 'Une communauté conviviale pour partager et apprendre.',
    mentionRoleId: 'everyone'
  });
  assert.equal(forbiddenPartnership.ok, false);
  assert.match(forbiddenPartnership.error, /HTTP 403.*Missing Permissions/);
  partnershipHttpStatus = 200;
  assert.equal(context.createPartnershipPost(verified.token, {
    serverName: 'Serveur partenaire',
    promotion: 'Une communauté conviviale pour partager et apprendre.'
  }).ok, true);
  cache.delete('partnership-user:223456789012345678');
  cache.delete('partnership-channel:1579535494394421373');
  partnershipFetchError = true;
  const networkError = context.createPartnershipPost(verified.token, {
    serverName: 'Serveur partenaire',
    promotion: 'Une communauté conviviale pour partager et apprendre.'
  });
  assert.equal(networkError.ok, false);
  assert.match(networkError.error, /Temporary network error/);
  assert.doesNotMatch(networkError.error, /abcdefghijklmnopqrstuvwxyz/);
  partnershipFetchError = false;
  context.readTable_('Codes');
  const readsAfterCacheWarmup = spreadsheetReadCount;
  context.readTable_('Codes');
  assert.equal(spreadsheetReadCount, readsAfterCacheWarmup);
  context.writeTable_('Codes', [{ id: 'cache-probe' }]);
  assert.equal(context.readTable_('Codes')[0].id, 'cache-probe');
  assert.ok(spreadsheetReadCount > readsAfterCacheWarmup);
  context.writeTable_('Codes', []);
  const initialVersion = context.getDashboardVersion(verified.token);
  assert.equal(initialVersion.ok, true);
  assert.equal(initialVersion.revision, context.dashboard(verified.token).revision);
  const spreadsheetReadsBeforePoll = spreadsheetOpenCount;
  assert.equal(context.getDashboardVersion(verified.token).revision, initialVersion.revision);
  assert.equal(spreadsheetOpenCount, spreadsheetReadsBeforePoll);

  const unauthorized = context.assignCourse(verified.token, verified.user.id, 'unknown-course');
  assert.equal(unauthorized.ok, false);
  assert.match(unauthorized.error, /Accès réservé/);
  assert.equal(context.dashboard(verified.token).courses.length, 0);

  oauthUser = { id: adminDiscordId, username: 'polo2738jiji', global_name: 'Polo' };
  const adminStart = context.beginDiscordOAuth();
  assert.equal(adminStart.ok, true, adminStart.error);
  context.doGet({ parameter: { oauth: 'callback', state: adminStart.state, code: 'admin-oauth-code' } });
  const adminChallenge = context.getDiscordOAuthResult(adminStart.state);
  assert.equal(adminChallenge.ok, true, adminChallenge.error);
  assert.equal(adminChallenge.user.role, 'admin');
  assert.equal(adminChallenge.username, 'polo2738jiji');
  assert.equal(context.dashboard(adminChallenge.token).assignments.length, 0);
  const allStaffSteps = ['training-1', 'staff-1', 'staff-2', 'staff-3', 'senior-1', 'senior-2', 'senior-3', 'cofounder-1', 'cofounder-2', 'cofounder-3'];
  assert.deepEqual(JSON.parse(JSON.stringify(context.dashboard(adminChallenge.token).missingStaffSteps.map(step => step.key))), allStaffSteps);
  assert.deepEqual(JSON.parse(JSON.stringify(context.dashboard(verified.token).missingStaffSteps)), []);

  const forbiddenCourse = context.saveCourse(verified.token, {
    title: 'Formation interdite', lessons: [{ type: 'text', title: 'Texte', content: '<p>Contenu</p>' }]
  });
  assert.equal(forbiddenCourse.ok, false);
  assert.match(forbiddenCourse.error, /Accès réservé/);
  assert.equal(context.uploadCourseAsset(verified.token, {
    fileName: 'video.mp4', mimeType: 'video/mp4', base64: Buffer.from('video').toString('base64')
  }).ok, false);

  const video = context.uploadCourseAsset(adminChallenge.token, {
    fileName: 'introduction.mp4', mimeType: 'video/mp4', base64: Buffer.from('fake mp4').toString('base64')
  });
  assert.equal(video.ok, true, video.error);
  const presentation = context.uploadCourseAsset(adminChallenge.token, {
    fileName: 'guide.pptx',
    mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    base64: Buffer.from('fake pptx').toString('base64')
  });
  assert.equal(presentation.ok, true, presentation.error);
  assert.equal(context.uploadCourseAsset(adminChallenge.token, {
    fileName: 'archive.zip', mimeType: 'application/zip', base64: 'YWJj'
  }).ok, false);

  const created = context.saveCourse(adminChallenge.token, {
    title: 'Staff générale',
    description: 'Parcours de prise de fonction.',
    published: true,
    lessons: [
      { type: 'text', title: 'Bienvenue', content: '<p><strong>Début du parcours</strong></p><script>alert(1)</script>' },
      { type: 'video', title: 'Présentation vidéo', fileId: video.fileId },
      { type: 'presentation', title: 'Guide illustré', fileId: presentation.fileId },
      { type: 'quiz', title: 'Vérification des acquis', questions: [
        { type: 'qcm', prompt: 'Le rôle Staff est-il nécessaire ?', choices: ['Non', 'Oui'], correctIndex: 1 },
        { type: 'text', prompt: 'Que souhaitez-vous apprendre ?' }
      ] }
    ]
  });
  assert.equal(created.ok, true, created.error);
  const courseId = created.course.id;
  assert.equal(context.dashboard(verified.token).courses.length, 0);
  assert.equal(context.deleteCourse(verified.token, courseId).ok, false);
  const adminCourse = context.getCourseForAdmin(adminChallenge.token, courseId);
  assert.equal(adminCourse.ok, true);
  assert.equal(adminCourse.lessons.length, 4);
  assert.match(adminCourse.lessons[0].content, /<strong>Début du parcours<\/strong>/);
  assert.doesNotMatch(adminCourse.lessons[0].content, /script|alert/);
  assert.equal(adminCourse.lessons[1].fileId, video.fileId);
  assert.equal(context.getCourseAsset(verified.token, adminCourse.lessons[1].id).ok, false);
  assert.equal(context.getPresentationSlide(verified.token, adminCourse.lessons[2].id, 0).ok, false);
  assert.equal(context.getCourse(verified.token, courseId).ok, false);

  oauthUser = { id: '523456789012345678', username: 'secondmember', global_name: 'Second Member' };
  const secondMemberStart = context.beginDiscordOAuth();
  context.doGet({ parameter: { oauth: 'callback', state: secondMemberStart.state, code: 'second-member-code' } });
  const secondMember = context.getDiscordOAuthResult(secondMemberStart.state);
  assert.equal(secondMember.ok, true);
  context.writeTable_('Requests', [
    { id: 'legacy-accepted', userId: secondMember.user.id, courseId, formation: 'Staff générale', status: 'accepted', createdAt: '2026-01-01T00:00:00.000Z', decidedAt: '2026-01-02T00:00:00.000Z' },
    { id: 'legacy-pending', userId: verified.user.id, courseId, formation: 'Staff générale', status: 'pending', createdAt: '2026-01-03T00:00:00.000Z' }
  ]);
  context.migrateLegacyRequests_();
  assert.equal(context.getCourse(secondMember.token, courseId).ok, true);
  assert.equal(context.getCourse(verified.token, courseId).ok, false);
  assert.equal(context.assignCourse(verified.token, verified.user.id, courseId).ok, false);
  const assigned = context.assignCourse(adminChallenge.token, verified.user.id, courseId);
  assert.equal(assigned.ok, true, assigned.error);
  assert.equal(context.assignCourse(adminChallenge.token, verified.user.id, courseId).ok, false);
  const adminDashboard = context.dashboard(adminChallenge.token);
  assert.equal(adminDashboard.assignments.length, 2);
  const memberAssignment = adminDashboard.assignments.find(item => item.userId === verified.user.id);
  assert.equal(memberAssignment.username, 'Staff Member');
  assert.equal(memberAssignment.courseTitle, 'Staff générale');
  assert.equal(context.getCourse(verified.token, courseId).ok, true);
  assert.equal(context.dashboard(verified.token).courses.length, 1);
  const memberRevisionBeforeProgress = context.getDashboardVersion(verified.token).revision;
  const secondMemberRevisionBeforeProgress = context.getDashboardVersion(secondMember.token).revision;
  const adminRevisionBeforeProgress = context.getDashboardVersion(adminChallenge.token).revision;
  const learnerCourse = context.getCourse(verified.token, courseId);
  assert.equal(learnerCourse.ok, true);
  assert.equal(learnerCourse.lessons.length, 4);
  assert.equal(learnerCourse.lessons[3].questions[0].correctIndex, undefined);
  assert.equal(context.getCourseAsset(verified.token, learnerCourse.lessons[1].id).ok, true);
  const slide = context.getPresentationSlide(verified.token, learnerCourse.lessons[2].id, 1);
  assert.equal(slide.ok, true, slide.error);
  assert.equal(slide.total, 3);
  assert.equal(Buffer.from(slide.base64, 'base64').toString(), 'slide-image');
  assert.equal(context.getPresentationSlide(verified.token, learnerCourse.lessons[2].id, 10).ok, false);
  assert.equal(context.completeLesson(verified.token, learnerCourse.lessons[0].id).ok, true);
  assert.equal(context.completeLesson(verified.token, learnerCourse.lessons[1].id).ok, true);
  const quizResult = context.submitLessonQuiz(verified.token, learnerCourse.lessons[3].id, [
    { questionId: learnerCourse.lessons[3].questions[0].id, value: '1' },
    { questionId: learnerCourse.lessons[3].questions[1].id, value: 'Je veux apprendre à accueillir les membres.' }
  ]);
  assert.equal(quizResult.ok, true, quizResult.error);
  assert.equal(quizResult.score, 100);
  assert.notEqual(context.getDashboardVersion(verified.token).revision, memberRevisionBeforeProgress);
  assert.equal(context.getDashboardVersion(secondMember.token).revision, secondMemberRevisionBeforeProgress);
  assert.notEqual(context.getDashboardVersion(adminChallenge.token).revision, adminRevisionBeforeProgress);
  const afterQuiz = context.getCourse(verified.token, courseId);
  assert.equal(afterQuiz.lessons[3].completed, true);
  assert.equal(afterQuiz.lessons[3].score, 100);
  assert.equal(context.dashboard(adminChallenge.token).writtenAnswers[0].response, 'Je veux apprendre à accueillir les membres.');
  assert.equal(context.saveCourse(verified.token, { courseId, title: 'Not allowed' }).ok, false);
  assert.equal(context.setCoursePublished(verified.token, courseId, false).ok, false);
  assert.equal(context.setCoursePublished(adminChallenge.token, courseId, false).ok, true);
  assert.equal(context.getCourse(verified.token, courseId).ok, false);
  assert.equal(context.setCoursePublished(adminChallenge.token, courseId, true).ok, true);
  assert.equal(context.getCourse(verified.token, courseId).ok, true);
  assert.equal(context.dashboard(verified.token).courses[0].completedLessons, 3);
  const editableCourse = context.getCourseForAdmin(adminChallenge.token, courseId);
  const editedLessons = editableCourse.lessons.map((lesson, index) => Object.assign({}, lesson, {
    content: index === 0 ? '<p>Contenu mis à jour</p>' : lesson.content
  }));
  assert.equal(context.saveCourse(adminChallenge.token, {
    courseId, title: editableCourse.course.title, description: editableCourse.course.description,
    published: true, lessons: editedLessons
  }).ok, true);
  assert.equal(context.getCourse(verified.token, courseId).lessons[0].completed, false);
  assert.equal(context.dashboard(verified.token).courses[0].completedLessons, 2);
  assert.equal(context.removeCourseAssignment(verified.token, verified.user.id, courseId).ok, false);
  assert.equal(context.removeCourseAssignment(adminChallenge.token, verified.user.id, courseId).ok, true);
  assert.equal(context.getCourse(verified.token, courseId).ok, false);
  assert.equal(context.assignCourse(adminChallenge.token, verified.user.id, courseId).ok, true);
  assert.equal(context.getCourse(verified.token, courseId).ok, true);
  const deleted = context.deleteCourse(adminChallenge.token, courseId);
  assert.equal(deleted.ok, true, deleted.error);
  assert.equal(context.getCourse(verified.token, courseId).ok, false);
  assert.equal(context.dashboard(verified.token).courses.length, 0);
  assert.equal(context.readTable_('Courses').some(item => item.id === courseId), false);
  assert.equal(context.readTable_('Lessons').some(item => item.courseId === courseId), false);
  assert.equal(context.readTable_('Assignments').some(item => item.courseId === courseId), false);
  assert.equal(context.readTable_('Progress').some(item => item.courseId === courseId), false);
  assert.equal(driveFiles.get(video.fileId).trashed, true);
  assert.equal(driveFiles.get(presentation.fileId).trashed, true);

  const firstStep = context.saveCourse(adminChallenge.token, {
    title: 'Parcours Staff · Catégorie 1',
    description: 'Formation liée à la première étape.',
    published: true,
    staffStep: 'staff-1',
    staffOrder: 1,
    staffRoleIds: [staffRoleId],
    staffRoleNames: ['Staff test'],
    lessons: [{ type: 'text', title: 'Accueil', content: '<p>Bienvenue.</p>' }]
  });
  assert.equal(firstStep.ok, true, firstStep.error);
  const firstStepCourseId = firstStep.course.id;
  assert.equal(firstStep.course.staffOrder, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(firstStep.course.staffRoleIds)), [staffRoleId]);
  assert.deepEqual(JSON.parse(JSON.stringify(firstStep.course.staffRoleNames)), ['Staff test']);
  assert.equal(context.dashboard(adminChallenge.token).staffPlan.find(step => step.key === 'staff-1').courses[0].title, 'Parcours Staff · Catégorie 1');
  assert.deepEqual(JSON.parse(JSON.stringify(context.dashboard(adminChallenge.token).missingStaffSteps.map(step => step.key))), ['training-1'].concat(allStaffSteps.slice(2)));
  const duplicateStepDraft = context.saveCourse(adminChallenge.token, {
    title: 'Autre formation Catégorie 1',
    published: false,
    staffStep: 'staff-1',
    lessons: [{ type: 'text', title: 'Accueil', content: '<p>Autre contenu.</p>' }]
  });
  assert.equal(duplicateStepDraft.ok, true, duplicateStepDraft.error);
  assert.equal(context.setCoursePublished(adminChallenge.token, duplicateStepDraft.course.id, true).ok, true);
  assert.equal(context.deleteCourse(adminChallenge.token, duplicateStepDraft.course.id).ok, true);
  assert.equal(context.dashboard(verified.token).staffProgression.stepKey, 'staff-1');
  assert.equal(context.dashboard(verified.token).courses.some(course => course.id === firstStepCourseId), true);
  assert.equal(context.assignCourse(adminChallenge.token, verified.user.id, firstStepCourseId).ok, false);
  const firstStepCourse = context.getCourse(verified.token, firstStepCourseId);
  assert.equal(firstStepCourse.ok, true);
  const sequentialCourse = context.saveCourse(adminChallenge.token, {
    title: 'Staff Catégorie 1 — Rang 2',
    published: true,
    staffStep: 'staff-1',
    staffOrder: 2,
    staffRoleIds: [staffRoleId],
    staffRoleNames: ['Staff test'],
    lessons: [{ type: 'text', title: 'Deuxième étape', content: '<p>Ordre séquentiel.</p>' }]
  });
  assert.equal(sequentialCourse.ok, true, sequentialCourse.error);
  assert.equal(context.getCourse(verified.token, sequentialCourse.course.id).ok, false);
  assert.equal(context.completeLesson(verified.token, firstStepCourse.lessons[0].id).ok, true);
  assert.equal(context.getCourse(verified.token, sequentialCourse.course.id).ok, true);
  const sequentialLesson = context.getCourse(verified.token, sequentialCourse.course.id);
  assert.equal(context.completeLesson(verified.token, sequentialLesson.lessons[0].id).ok, true);
  const firstReview = context.requestStaffProgressionReview(verified.token);
  assert.equal(firstReview.ok, true, firstReview.error);
  const pendingRequest = context.dashboard(adminChallenge.token).progressionRequests[0];
  assert.equal(pendingRequest.username, 'Staff Member');
  assert.equal(pendingRequest.stepLabel, 'Staff · Catégorie 1');
  assert.equal(context.reviewStaffProgressionRequest(adminChallenge.token, pendingRequest.id, 'approved').ok, true);
  assert.equal(context.dashboard(verified.token).staffProgression.stepKey, 'staff-2');
  assert.equal(context.getCourse(verified.token, firstStepCourseId).ok, false);

  const secondStep = context.saveCourse(adminChallenge.token, {
    title: 'Parcours Staff · Catégorie 2',
    published: true,
    staffStep: 'staff-2',
    lessons: [{ type: 'text', title: 'Accueil', content: '<p>Étape suivante.</p>' }]
  });
  assert.equal(secondStep.ok, true, secondStep.error);
  assert.deepEqual(JSON.parse(JSON.stringify(context.dashboard(adminChallenge.token).missingStaffSteps.map(step => step.key))), ['training-1'].concat(allStaffSteps.slice(3)));
  const secondStepCourse = context.getCourse(verified.token, secondStep.course.id);
  assert.equal(secondStepCourse.ok, true);
  assert.equal(context.completeLesson(verified.token, secondStepCourse.lessons[0].id).ok, true);
  const secondReview = context.requestStaffProgressionReview(verified.token);
  assert.equal(secondReview.ok, true, secondReview.error);
  const secondRequest = context.dashboard(adminChallenge.token).progressionRequests[0];
  assert.equal(context.reviewStaffProgressionRequest(adminChallenge.token, secondRequest.id, 'rejected').ok, true);
  assert.equal(context.dashboard(verified.token).staffProgression.stepKey, 'staff-2');
  assert.equal(context.requestStaffProgressionReview(verified.token).ok, true);
  const retryRequest = context.dashboard(adminChallenge.token).progressionRequests[0];
  assert.equal(context.reviewStaffProgressionRequest(adminChallenge.token, retryRequest.id, 'approved').ok, true);
  assert.equal(context.dashboard(verified.token).staffProgression.stepKey, 'staff-3');
  assert.equal(context.deleteCourse(adminChallenge.token, firstStepCourseId).ok, true);
  assert.equal(context.deleteCourse(adminChallenge.token, secondStep.course.id).ok, true);

  const trainingRoleId = '1587115533025812656';
  const trainingCourse = context.saveCourse(adminChallenge.token, {
    title: 'Formation Staff en formation',
    published: true,
    staffStep: 'training-1',
    staffOrder: 1,
    staffRoleIds: [trainingRoleId],
    staffRoleNames: ['Staff en formation'],
    lessons: [{ type: 'text', title: 'Bienvenue', content: '<p>Validation de passage vers Staff.</p>' }]
  });
  assert.equal(trainingCourse.ok, true, trainingCourse.error);
  memberRoles = [staffRoleId, trainingRoleId];
  oauthUser = { id: '723456789012345678', username: 'stafftraining', global_name: 'Staff en formation' };
  const trainingStart = context.beginDiscordOAuth();
  context.doGet({ parameter: { oauth: 'callback', state: trainingStart.state, code: 'training-staff-code' } });
  const trainingMember = context.getDiscordOAuthResult(trainingStart.state);
  assert.equal(trainingMember.ok, true, trainingMember.error);
  assert.equal(context.dashboard(trainingMember.token).staffProgression.stepKey, 'training-1');
  assert.equal(context.dashboard(trainingMember.token).courses.some(course => course.id === trainingCourse.course.id), true);
  const trainingCourseView = context.getCourse(trainingMember.token, trainingCourse.course.id);
  assert.equal(trainingCourseView.ok, true);
  assert.equal(context.completeLesson(trainingMember.token, trainingCourseView.lessons[0].id).ok, true);
  assert.equal(context.requestStaffProgressionReview(trainingMember.token).ok, true);
  const trainingRequest = context.dashboard(adminChallenge.token).progressionRequests[0];
  assert.equal(context.reviewStaffProgressionRequest(adminChallenge.token, trainingRequest.id, 'approved').ok, true);
  assert.equal(context.dashboard(trainingMember.token).staffProgression.stepKey, 'staff-1');
  memberRoles = [staffRoleId];

  const seniorStaffRoleId = '1586063834806747328';
  properties.set('DISCORD_SENIOR_STAFF_ROLE_ID', seniorStaffRoleId);
  memberRoles = [staffRoleId, seniorStaffRoleId];
  oauthUser = { id: '623456789012345678', username: 'seniorstaff', global_name: 'Senior Staff' };
  const seniorStart = context.beginDiscordOAuth();
  context.doGet({ parameter: { oauth: 'callback', state: seniorStart.state, code: 'senior-staff-code' } });
  const seniorMember = context.getDiscordOAuthResult(seniorStart.state);
  assert.equal(seniorMember.ok, true, seniorMember.error);
  assert.equal(context.dashboard(seniorMember.token).staffProgression.stepKey, 'senior-1');
  assert.equal(context.logout(seniorMember.token).ok, true);

  memberRoles = [];
  const noStaffStart = context.beginDiscordOAuth();
  context.doGet({ parameter: { oauth: 'callback', state: noStaffStart.state, code: 'no-staff-code' } });
  const noStaff = context.getDiscordOAuthResult(noStaffStart.state);
  assert.equal(noStaff.ok, false);
  assert.match(noStaff.error, /rôle Staff/);
  const invalidCallback = context.doGet({ parameter: { oauth: 'callback', state: noStaffStart.state, code: 'replay-code' } });
  assert.equal(invalidCallback.title, 'Connexion Discord — Briefly Formation');
  assert.equal(context.beginLogin({ discordUsername: 'fake-user' }).ok, false);

  memberRoles = [staffRoleId];
  oauthUser = { id: '423456789012345678', username: 'polo2738jiji', global_name: 'Polo' };
  const impostorStart = context.beginDiscordOAuth();
  context.doGet({ parameter: { oauth: 'callback', state: impostorStart.state, code: 'impostor-oauth-code' } });
  const impostor = context.getDiscordOAuthResult(impostorStart.state);
  assert.equal(impostor.ok, true);
  assert.equal(impostor.user.role, 'user');
  const userRecords = context.readTable_('Users');
  userRecords.find(user => user.discordId === oauthUser.id).role = 'admin';
  context.writeTable_('Users', userRecords);
  assert.equal(context.dashboard(impostor.token).user.role, 'user');
  const impostorPublish = context.setCoursePublished(impostor.token, courseId, false);
  assert.equal(impostorPublish.ok, false, JSON.stringify(impostorPublish));

  assert.equal(context.logout(verified.token).ok, true);
  assert.equal(context.dashboard(verified.token).ok, false);
  const persisted = JSON.stringify(Array.from(tabs.entries()).map(([name, sheet]) => [name, sheet.rows]));
  assert.equal(persisted.includes('temporary-user-token'), false);
  assert.equal(persisted.includes('passwordHash'), false);
  assert.doesNotMatch(fs.readFileSync(path.join(__dirname, '../apps-script/App.html'), 'utf8'), /Créer un compte|name="password"/);
});
