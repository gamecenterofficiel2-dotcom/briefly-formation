const TABLES_ = {
  Users: ['id', 'payload'],
  Requests: ['id', 'payload'],
  Sessions: ['id', 'payload'],
  Codes: ['id', 'payload'],
  Courses: ['id', 'payload'],
  Lessons: ['id', 'payload'],
  Progress: ['id', 'payload'],
  Assignments: ['id', 'payload'],
  ProgressionRequests: ['id', 'payload']
};
const STAFF_TRACKS_ = {
  training: { label: 'Staff en formation', next: 'staff' },
  staff: { label: 'Staff', next: 'senior' },
  senior: { label: 'Super Staff', next: 'cofounder' },
  cofounder: { label: 'Co-fondateur', next: '' }
};
const STAFF_CATEGORIES_ = [1, 2, 3];
const STAFF_STEPS_ = ['training-1'].concat(
  ['staff', 'senior', 'cofounder'].flatMap(track =>
    STAFF_CATEGORIES_.map(category => track + '-' + category))
);
const CODE_TTL_MS_ = 10 * 60 * 1000;
const SESSION_TTL_MS_ = 7 * 24 * 60 * 60 * 1000;
const OAUTH_STATE_TTL_SECONDS_ = 600;
const MAX_UPLOAD_BYTES_ = 20 * 1024 * 1024;
const PPTX_MIME_TYPE_ = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
const SLIDES_MIME_TYPE_ = 'application/vnd.google-apps.presentation';
const DASHBOARD_REVISION_PREFIX_ = 'dashboard-revision:';
const TABLE_CACHE_PREFIX_ = 'table-data:';
const CACHE_TTL_SECONDS_ = 21600;
const PARTNERSHIP_CHANNEL_ID_ = '1579535494394421373';
let spreadsheetCache_ = null;

function doGet(event) {
  if (event && event.parameter && event.parameter.oauth === 'callback') {
    return handleDiscordOAuthCallback_(event.parameter);
  }
  return HtmlService.createHtmlOutputFromFile('App')
    .setTitle('Briefly Formation')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

function setupBrieflyFormation() {
  const props = PropertiesService.getScriptProperties();
  const required = [
    'SPREADSHEET_ID', 'ADMIN_DISCORD_ID', 'SESSION_SECRET',
    'DISCORD_GUILD_ID', 'DISCORD_STAFF_ROLE_ID', 'DISCORD_STAFF_TRAINING_ROLE_ID',
    'DISCORD_CLIENT_ID', 'DISCORD_CLIENT_SECRET'
  ];
  const missing = required.filter(key => !props.getProperty(key));
  if (missing.length) throw new Error('Configurez les propriétés de script requises : ' + missing.join(', '));
  if (!/^\d{17,20}$/.test(props.getProperty('ADMIN_DISCORD_ID'))) throw new Error('ADMIN_DISCORD_ID doit être un ID Discord valide.');
  if (props.getProperty('SESSION_SECRET').length < 32) throw new Error('SESSION_SECRET doit contenir au moins 32 caractères.');
  const spreadsheet = SpreadsheetApp.openById(props.getProperty('SPREADSHEET_ID'));
  Object.keys(TABLES_).forEach(name => {
    let sheet = spreadsheet.getSheetByName(name);
    if (!sheet) sheet = spreadsheet.insertSheet(name);
    if (!sheet.getLastRow()) sheet.appendRow(TABLES_[name]);
  });
  ensureAdminRole_();
  migrateLegacyRequests_();
  return 'Briefly Formation est prêt. Les onglets sont configurés. Connectez-vous avec le compte Discord administrateur pour accéder à l’administration.';
}

function getConfig() {
  const props = PropertiesService.getScriptProperties();
  let partnershipRoles = [];
  let partnershipError = '';
  try {
    partnershipRoles = getPartnershipMentionRoles_();
  } catch (error) {
    partnershipError = error.message;
  }
  return {
    discordReady: Boolean(
      props.getProperty('DISCORD_GUILD_ID') && props.getProperty('DISCORD_STAFF_ROLE_ID') &&
      props.getProperty('DISCORD_CLIENT_ID') &&
      props.getProperty('DISCORD_CLIENT_SECRET')
    ),
    developmentCodes: props.getProperty('APP_ENV') === 'development' && props.getProperty('DEV_VERIFICATION_CODES') === 'true',
    partnershipReady: Boolean(props.getProperty('DISCORD_PARTNERSHIP_WEBHOOK_URL')),
    partnershipRoles,
    partnershipError
  };
}

function beginDiscordOAuth() {
  return runSafely_(() => {
    const props = PropertiesService.getScriptProperties();
    const clientId = props.getProperty('DISCORD_CLIENT_ID');
    const redirectUri = discordRedirectUri_();
    if (!clientId || !props.getProperty('DISCORD_CLIENT_SECRET') ||
        !props.getProperty('DISCORD_GUILD_ID') || !props.getProperty('DISCORD_STAFF_ROLE_ID')) {
      throw new Error('La connexion Discord n’est pas entièrement configurée.');
    }
    const state = Utilities.getUuid().replace(/-/g, '');
    CacheService.getScriptCache().put('oauth-state:' + state, 'pending', OAUTH_STATE_TTL_SECONDS_);
    const params = [
      'client_id=' + encodeURIComponent(clientId),
      'redirect_uri=' + encodeURIComponent(redirectUri),
      'response_type=code',
      'scope=' + encodeURIComponent('identify guilds.members.read'),
      'state=' + encodeURIComponent(state)
    ];
    return { ok: true, state, url: 'https://discord.com/oauth2/authorize?' + params.join('&') };
  });
}

function getDiscordOAuthResult(state) {
  return runSafely_(() => {
    if (typeof state !== 'string' || !/^[a-f0-9]{32}$/.test(state)) throw new Error('Session de connexion Discord invalide.');
    const cache = CacheService.getScriptCache();
    const resultKey = 'oauth-result:' + state;
    const serialized = cache.get(resultKey);
    if (!serialized) {
      if (cache.get('oauth-state:' + state)) return { ok: true, pending: true };
      throw new Error('La connexion Discord a expiré. Recommencez.');
    }
    cache.remove(resultKey);
    return JSON.parse(serialized);
  });
}

function handleDiscordOAuthCallback_(params) {
  const state = typeof params.state === 'string' ? params.state : '';
  const cache = CacheService.getScriptCache();
  const stateKey = 'oauth-state:' + state;
  const claimed = /^[a-f0-9]{32}$/.test(state) && withLock_(() => {
    if (cache.get(stateKey) !== 'pending') return false;
    cache.put(stateKey, 'processing', OAUTH_STATE_TTL_SECONDS_);
    return true;
  });
  if (!claimed) {
    return HtmlService.createHtmlOutput('<!doctype html><html lang="fr"><meta charset="utf-8"><title>Connexion Briefly</title>' +
      '<body style="font:16px sans-serif;text-align:center;padding:3rem;color:#14223e">' +
      '<p>Cette demande de connexion est déjà terminée ou expirée. Fermez cette fenêtre et recommencez.</p></body></html>')
      .setTitle('Connexion Discord — Briefly Formation');
  }
  let result = { ok: false, error: 'La connexion Discord a échoué. Fermez cette fenêtre et réessayez.' };
  try {
    result = completeDiscordOAuth_(params);
  } catch (error) {
    console.error('Discord OAuth callback failed: ' + error.message);
    result = { ok: false, error: error.message || 'La connexion Discord a échoué.' };
  }
  cache.put('oauth-result:' + state, JSON.stringify(result), OAUTH_STATE_TTL_SECONDS_);
  cache.remove(stateKey);
  const html = '<!doctype html><html lang="fr"><meta charset="utf-8"><title>Connexion Briefly</title>' +
    '<body style="font:16px sans-serif;text-align:center;padding:3rem;color:#14223e">' +
    '<p>Connexion terminée. Vous pouvez fermer cette fenêtre.</p><script>window.close();</script></body></html>';
  return HtmlService.createHtmlOutput(html).setTitle('Connexion Discord — Briefly Formation');
}

function completeDiscordOAuth_(params) {
  if (params.error) throw new Error('La connexion Discord a été annulée ou refusée.');
  if (typeof params.code !== 'string' || params.code.length > 2048) {
    throw new Error('Discord n’a pas renvoyé de code de connexion valide.');
  }
  const props = PropertiesService.getScriptProperties();
  const tokenResponse = UrlFetchApp.fetch('https://discord.com/api/v10/oauth2/token', {
    method: 'post',
    contentType: 'application/x-www-form-urlencoded',
    payload: {
      client_id: props.getProperty('DISCORD_CLIENT_ID'),
      client_secret: props.getProperty('DISCORD_CLIENT_SECRET'),
      grant_type: 'authorization_code',
      code: params.code,
      redirect_uri: discordRedirectUri_()
    },
    muteHttpExceptions: true
  });
  const tokenData = parseDiscordJson_(tokenResponse, 'Échange OAuth Discord');
  if (!tokenData.access_token) throw new Error('Discord n’a pas fourni de jeton OAuth valide.');
  const user = discordOAuthRequest_('users/@me', tokenData.access_token);
  if (!user.id || !/^\d{17,20}$/.test(String(user.id)) ||
      typeof user.username !== 'string' || !user.username.trim()) {
    throw new Error('Discord n’a pas fourni une identité de compte valide.');
  }
  const member = discordOAuthRequest_(
    'users/@me/guilds/' + encodeURIComponent(props.getProperty('DISCORD_GUILD_ID')) + '/member',
    tokenData.access_token,
    true
  );
  const roleId = props.getProperty('DISCORD_STAFF_ROLE_ID');
  if (!Array.isArray(member.roles) || !member.roles.includes(roleId)) {
    throw new Error('Ce compte Discord ne possède pas le rôle Staff requis sur le serveur.');
  }
  const adminId = props.getProperty('ADMIN_DISCORD_ID');
  const displayName = String(user.id) === adminId
    ? String(user.username)
    : String(user.global_name || user.username);
  const avatarHash = typeof user.avatar === 'string' && /^[a-zA-Z0-9_]{1,128}$/.test(user.avatar)
    ? user.avatar
    : '';
  return createDiscordLoginSession_(String(user.id), String(user.username), displayName, member.roles, avatarHash);
}

function createDiscordLoginSession_(discordId, discordUsername, displayName, discordRoles, avatarHash) {
  return withLock_(() => {
    const users = readTable_('Users');
    const user = users.find(item => item.discordId === discordId) || {
      id: Utilities.getUuid(), username: displayName, discordId,
      role: 'user', createdAt: new Date().toISOString()
    };
    user.username = displayName;
    user.avatarHash = avatarHash || '';
    user.staffRoleIds = Array.isArray(discordRoles)
      ? discordRoles.map(roleId => String(roleId)).filter(Boolean)
      : [];
    user.role = discordId === PropertiesService.getScriptProperties().getProperty('ADMIN_DISCORD_ID') ? 'admin' : 'user';
    if (!user.staffProgression) user.staffProgression = staffProgressionFromRoles_(discordRoles);
    if (!users.some(item => item.id === user.id)) users.push(user);
    writeTable_('Users', users);
    const token = createSession_(user);
    return {
      ok: true,
      username: displayName || discordUsername,
      user: publicUser_(user),
      token,
      message: 'Connexion Discord réussie. Votre rôle Staff a été vérifié.'
    };
  });
}

function discordOAuthRequest_(endpoint, accessToken, allowNotFound) {
  const response = UrlFetchApp.fetch('https://discord.com/api/v10/' + endpoint, {
    headers: { Authorization: 'Bearer ' + accessToken },
    muteHttpExceptions: true
  });
  if (allowNotFound && response.getResponseCode() === 404) {
    throw new Error('Ce compte Discord ne semble pas avoir rejoint le serveur configuré.');
  }
  return parseDiscordJson_(response, 'Vérification du compte Discord');
}

function parseDiscordJson_(response, operation) {
  const status = response.getResponseCode();
  let data;
  try {
    data = JSON.parse(response.getContentText());
  } catch (error) {
    throw new Error(operation + ' : réponse Discord illisible (HTTP ' + status + ').');
  }
  if (status < 200 || status >= 300) {
    const code = data && data.code != null ? String(data.code) : 'inconnu';
    const message = data && typeof data.message === 'string' ? data.message.slice(0, 160) : 'erreur sans détail';
    console.error(operation + ' failed: HTTP ' + status + ', code=' + code + ', message=' + message);
    throw new Error(operation + ' refusée par Discord (HTTP ' + status + ', code ' + code + '). ' + message);
  }
  return data;
}

function discordRedirectUri_() {
  const url = ScriptApp.getService().getUrl();
  if (!url) throw new Error('Déployez Apps Script comme application Web avant de configurer la connexion Discord.');
  return url + '?oauth=callback';
}

function beginLogin(input) {
  return runSafely_(() => {
    const config = getConfig();
    if (config.discordReady) throw new Error('Utilisez le bouton de connexion Discord.');
    if (!config.developmentCodes) throw new Error('La vérification Discord n’est pas configurée. La connexion est indisponible.');
    const discordUsername = cleanDiscordUsername_(input && input.discordUsername);
    if (!discordUsername) throw new Error('Saisissez votre nom Discord (nom d’utilisateur ou nom de profil, pas votre ID numérique).');
    const challenge = withLock_(() => {
      const codes = readTable_('Codes').filter(code => code.expiresAt > Date.now());
      const existingChallenge = codes.find(code => code.discordUsername === discordUsername.toLowerCase());
      if (existingChallenge) throw new Error('Un code de connexion vous a déjà été envoyé. Vérifiez vos messages privés.');
      const code = randomCode_();
      const pending = {
        id: Utilities.getUuid(), discordId: 'dev:' + discordUsername.toLowerCase(),
        discordUsername: discordUsername.toLowerCase(), displayName: discordUsername,
        codeHash: secretDigest_(code), attempts: 0, expiresAt: Date.now() + CODE_TTL_MS_
      };
      codes.push(pending);
      writeTable_('Codes', codes);
      return code;
    });
    return { ok: true, message: 'Code de développement généré; aucun rôle Discord n’a été vérifié.', developmentCode: challenge };
  });
}

function verifyLogin(input) {
  return runSafely_(() => withLock_(() => {
    const discordUsername = cleanDiscordUsername_(input && input.discordUsername);
    const code = String(input && input.code || '');
    if (!discordUsername || !/^\d{6}$/.test(code)) throw new Error('Saisissez votre nom Discord et le code à 6 chiffres.');
    const codes = readTable_('Codes');
    const pending = codes.find(item => item.discordUsername === discordUsername.toLowerCase());
    if (!pending || pending.expiresAt <= Date.now()) {
      writeTable_('Codes', codes.filter(item => item.expiresAt > Date.now()));
      throw new Error('Code absent ou expiré. Recommencez la connexion Discord.');
    }
    pending.attempts++;
    if (pending.attempts > 5 || !constantEqual_(pending.codeHash, secretDigest_(code))) {
      writeTable_('Codes', pending.attempts >= 5 ? codes.filter(item => item.id !== pending.id) : codes);
      throw new Error('Code invalide. Après cinq essais, recommencez la connexion Discord.');
    }
    const users = readTable_('Users');
    const user = users.find(item => item.discordId === pending.discordId) || {
      id: Utilities.getUuid(), username: pending.displayName, discordId: pending.discordId,
      role: 'user', createdAt: new Date().toISOString()
    };
    user.username = pending.displayName;
    user.role = pending.discordId === PropertiesService.getScriptProperties().getProperty('ADMIN_DISCORD_ID') ? 'admin' : 'user';
    if (!users.some(item => item.id === user.id)) users.push(user);
    writeTable_('Users', users);
    writeTable_('Codes', codes.filter(item => item.id !== pending.id));
    const token = createSession_(user);
    return { ok: true, user: publicUser_(user), token };
  }));
}

function dashboard(token) {
  return runSafely_(() => {
    let user = requireUser_(token);
    const assignments = readTable_('Assignments');
    const users = readTable_('Users');
    const allCourses = readTable_('Courses');
    const allLessons = readTable_('Lessons');
    const progress = readTable_('Progress');
    const progressionRequests = readTable_('ProgressionRequests');
    const storedUser = users.find(item => item.id === user.id);
    if (storedUser) {
      user = Object.assign(user, storedUser);
      user.role = user.discordId === PropertiesService.getScriptProperties().getProperty('ADMIN_DISCORD_ID')
        ? 'admin'
        : 'user';
    }
    const revision = getDashboardRevision_(user);
    const admin = user.role === 'admin';
    const staffProgression = getStaffProgressionSummary_(user, allCourses, allLessons, progress, progressionRequests);
    const visibleCourses = allCourses.filter(course => admin || (
      course.published && (course.staffStep
        ? course.staffStep === staffProgression.stepKey &&
          staffCourseMatchesUser_(course, user) &&
          staffCourseAccessible_(course, allCourses, allLessons, progress, user)
        : assignments.some(assignment => assignment.userId === user.id && assignment.courseId === course.id))
    ));
    const courses = visibleCourses.map(course => {
      const lessons = allLessons.filter(lesson => lesson.courseId === course.id);
      const assigned = assignments.some(assignment =>
        assignment.userId === user.id && assignment.courseId === course.id) ||
        (!admin && Boolean(course.staffStep && course.staffStep === staffProgression.stepKey));
      const assignedCount = assignments.filter(assignment => assignment.courseId === course.id).length;
      const completed = progress.filter(item =>
        item.userId === user.id && item.courseId === course.id && item.completedAt).length;
      return Object.assign({}, course, {
        lessonCount: lessons.length,
        assigned,
        assignedCount,
        completedLessons: completed
      });
    });
    const visibleAssignments = assignments.map(assignment => {
      const assignedUser = users.find(item => item.id === assignment.userId) || {};
      const course = allCourses.find(item => item.id === assignment.courseId) || {};
      return Object.assign({}, assignment, {
        username: assignedUser.username || 'Compte inconnu',
        courseTitle: course.title || 'Formation supprimée'
      });
    });
    const writtenAnswers = admin
      ? progress.flatMap(item => (item.answers || [])
        .filter(answer => answer.questionType === 'text' && answer.response)
        .map(answer => {
          const lesson = allLessons.find(candidate => candidate.id === item.lessonId) || {};
          const course = allCourses.find(candidate => candidate.id === item.courseId) || {};
          const answerUser = users.find(candidate => candidate.id === item.userId) || {};
          return {
            username: answerUser.username || 'Compte inconnu',
            courseTitle: course.title || 'Formation supprimée',
            lessonTitle: lesson.title || 'Module supprimé',
            prompt: answer.prompt,
            response: answer.response,
            submittedAt: item.completedAt
          };
        })).slice(-100)
      : [];
    const visibleProgressionRequests = admin
      ? progressionRequests.filter(request => request.status === 'pending').map(request => {
        const requestUser = users.find(item => item.id === request.userId) || {};
        const course = allCourses.find(item => item.id === request.courseId) || {};
        return Object.assign({}, request, {
          username: requestUser.username || 'Compte inconnu',
          courseTitle: course.title || 'Formation supprimée',
          stepLabel: staffStepLabel_(request.stepKey)
        });
      })
      : [];
    return {
      ok: true,
      user: publicUser_(user),
      staffProgression,
      missingStaffSteps: admin
        ? STAFF_STEPS_
          .filter(stepKey => !allCourses.some(course => course.published && course.staffStep === stepKey))
          .map(stepKey => ({ key: stepKey, label: staffStepLabel_(stepKey) }))
        : [],
      staffPlan: admin
        ? STAFF_STEPS_.map(stepKey => ({
          key: stepKey,
          label: staffStepLabel_(stepKey),
          courses: allCourses
            .filter(course => course.published && course.staffStep === stepKey)
            .sort((left, right) =>
              (Number(left.staffOrder) || 1) - (Number(right.staffOrder) || 1) ||
              String(left.title || '').localeCompare(String(right.title || '')))
            .map(course => ({
              title: course.title,
              order: Number(course.staffOrder) || 1,
              roles: Array.isArray(course.staffRoleNames) && course.staffRoleNames.length
                ? course.staffRoleNames
                : (Array.isArray(course.staffRoleIds) ? course.staffRoleIds : [])
            }))
        }))
        : [],
      courses,
      assignments: admin ? visibleAssignments : visibleAssignments.filter(item => item.userId === user.id),
      members: admin ? users.filter(item => item.role !== 'admin').map(publicUser_) : [],
      writtenAnswers,
      progressionRequests: visibleProgressionRequests,
      revision
    };
  });
}

function getDashboardVersion(token) {
  return runSafely_(() => {
    const user = requireUser_(token);
    return { ok: true, revision: getDashboardRevision_(user) };
  });
}

function requestStaffProgressionReview(token) {
  return runSafely_(() => withLock_(() => {
    const user = requireUser_(token);
    const users = readTable_('Users');
    const storedUser = users.find(item => item.id === user.id);
    if (!storedUser) throw new Error('Compte introuvable.');
    if (!storedUser.staffProgression) {
      storedUser.staffProgression = staffProgressionFromRoles_([]);
      writeTable_('Users', users);
    }
    const summary = getStaffProgressionSummary_(
      storedUser, readTable_('Courses'), readTable_('Lessons'),
      readTable_('Progress'), readTable_('ProgressionRequests')
    );
    if (summary.complete) throw new Error('Le parcours Staff est déjà terminé.');
    if (!summary.course) throw new Error('La formation de cette étape n’est pas encore publiée.');
    if (!summary.courseComplete) throw new Error('Terminez tous les modules de la formation avant de demander une validation.');
    if (summary.pendingRequest) throw new Error('Votre demande de validation est déjà en attente.');
    const request = {
      id: Utilities.getUuid(),
      userId: user.id,
      courseId: summary.course.id,
      stepKey: summary.stepKey,
      status: 'pending',
      createdAt: new Date().toISOString()
    };
    const requests = readTable_('ProgressionRequests');
    requests.push(request);
    writeTable_('ProgressionRequests', requests);
    return { ok: true, message: 'Demande envoyée à l’administration pour validation.' };
  }));
}

function reviewStaffProgressionRequest(token, requestId, decision) {
  return runSafely_(() => withLock_(() => {
    const admin = requireUser_(token);
    if (admin.role !== 'admin') throw new Error('Accès réservé à l’administration.');
    if (typeof requestId !== 'string' || !requestId || !['approved', 'rejected'].includes(decision)) {
      throw new Error('La décision de validation est invalide.');
    }
    const requests = readTable_('ProgressionRequests');
    const request = requests.find(item => item.id === requestId && item.status === 'pending');
    if (!request) throw new Error('Cette demande est déjà traitée ou introuvable.');
    const users = readTable_('Users');
    const member = users.find(item => item.id === request.userId);
    if (!member) throw new Error('Le membre associé à cette demande est introuvable.');
    const summary = getStaffProgressionSummary_(
      member, readTable_('Courses'), readTable_('Lessons'),
      readTable_('Progress'), requests
    );
    if (summary.stepKey !== request.stepKey || !summary.courseComplete) {
      throw new Error('La progression ou la formation a changé depuis cette demande; vérifiez le dossier du membre.');
    }
    request.status = decision;
    request.decidedAt = new Date().toISOString();
    request.decidedBy = admin.id;
    if (decision === 'approved') {
      const currentIndex = STAFF_STEPS_.indexOf(request.stepKey);
      const nextStep = STAFF_STEPS_[currentIndex + 1];
      member.staffProgression = nextStep
        ? staffProgressionFromStep_(nextStep)
        : { track: 'cofounder', category: 3, complete: true, updatedAt: request.decidedAt };
      writeTable_('Users', users);
      readTable_('Sessions').filter(session => session.userId === member.id && session.expiresAt > Date.now())
        .forEach(session => cacheSession_(session, member));
    }
    writeTable_('ProgressionRequests', requests);
    return {
      ok: true,
      message: decision === 'approved'
        ? 'Étape validée. Le parcours du membre a été mis à jour; les rôles Discord restent à gérer séparément.'
        : 'Demande refusée. Le membre pourra demander une nouvelle validation après avoir terminé la formation.'
    };
  }));
}

function createPartnershipPost(token, input) {
  return runSafely_(() => {
    const user = requireUser_(token);
    if (!/^\d{17,20}$/.test(String(user.discordId || ''))) {
      throw new Error('La publication est réservée aux membres Staff connectés avec Discord.');
    }
    const props = PropertiesService.getScriptProperties();
    const webhookUrl = props.getProperty('DISCORD_PARTNERSHIP_WEBHOOK_URL');
    if (!webhookUrl) throw new Error('Le webhook Discord des partenariats n’est pas configuré.');
    if (!/^https:\/\/discord\.com\/api\/webhooks\/\d{17,20}\/[A-Za-z0-9._-]{20,200}$/.test(webhookUrl)) {
      throw new Error('DISCORD_PARTNERSHIP_WEBHOOK_URL est invalide. Créez un nouveau webhook Discord et copiez son URL complète dans les propriétés du script.');
    }
    if (!input || typeof input !== 'object') throw new Error('Les informations du partenariat sont invalides.');

    const serverName = cleanPartnershipText_(input.serverName, 100, 'nom du serveur');
    const promotion = cleanPartnershipText_(input.promotion, 1400, 'publicité');
    if (serverName.length < 2) throw new Error('Le nom du serveur doit contenir au moins 2 caractères.');
    if (promotion.length < 10) throw new Error('La publicité doit contenir au moins 10 caractères.');

    const mention = typeof input.mentionRoleId === 'string' ? input.mentionRoleId : '';
    let mentionRoleId = '';
    if (mention === 'everyone' || mention === 'here') {
      mentionRoleId = mention;
    } else if (mention && mention !== 'none') {
      const roles = getPartnershipMentionRoles_();
      if (!roles.some(role => role.id === mention)) {
        throw new Error('Cette mention n’est pas autorisée pour les partenariats.');
      }
      mentionRoleId = mention;
    }
    const safePromotion = escapeDiscordMentions_(promotion);
    const content = '**Nouveau partenariat**\n\n' +
      escapeDiscordMentions_(serverName) + '\n' +
      safePromotion +
      (mentionRoleId === 'everyone' ? '\n\n@everyone' :
        mentionRoleId === 'here' ? '\n\n@here' :
          mentionRoleId ? '\n\n<@&' + mentionRoleId + '>' : '');
    if (content.length > 2000) throw new Error('Le message complet dépasse la limite Discord de 2 000 caractères.');

    const cache = CacheService.getScriptCache();
    const userCooldownKey = 'partnership-user:' + user.discordId;
    const channelCooldownKey = 'partnership-channel:' + PARTNERSHIP_CHANNEL_ID_;
    withLock_(() => {
      if (cache.get(userCooldownKey)) throw new Error('Vous venez déjà de publier. Réessayez dans une minute.');
      if (cache.get(channelCooldownKey)) throw new Error('Une annonce vient d’être publiée. Attendez une minute avant la suivante.');
      cache.put(userCooldownKey, '1', 300);
      cache.put(channelCooldownKey, '1', 60);
    });

    let response;
    try {
      response = UrlFetchApp.fetch(
        webhookUrl + '?wait=true',
        {
          method: 'post',
          contentType: 'application/json',
          payload: JSON.stringify({
            content,
            allowed_mentions: {
              parse: mentionRoleId === 'everyone' || mentionRoleId === 'here' ? ['everyone'] : [],
              roles: mentionRoleId && mentionRoleId !== 'everyone' && mentionRoleId !== 'here' ? [mentionRoleId] : []
            }
          }),
          muteHttpExceptions: true
        }
      );
    } catch (error) {
      const detail = error && error.message
        ? String(error.message).replace(webhookUrl, '[URL du webhook masquée]').slice(0, 180)
        : 'erreur réseau inconnue';
      console.error('Partnership webhook request failed: ' + detail);
      throw new Error('Le webhook Discord n’a pas pu être contacté : ' + detail);
    }

    const status = response.getResponseCode();
    if (status < 200 || status >= 300) {
      if (status < 500 && status !== 429) cache.remove(userCooldownKey);
      if (status < 500) cache.remove(channelCooldownKey);
      let detail = '';
      try {
        const data = JSON.parse(response.getContentText());
        detail = data && typeof data.message === 'string' ? data.message.slice(0, 160) : '';
        if (status === 429 && Number.isFinite(Number(data.retry_after))) {
          cache.put(userCooldownKey, '1', Math.min(300, Math.max(1, Math.ceil(Number(data.retry_after)))));
        }
      } catch (error) {
        detail = '';
      }
      throw new Error('Discord a refusé la publication (HTTP ' + status + ').' + (detail ? ' ' + detail : ''));
    }
    let message;
    try {
      message = JSON.parse(response.getContentText());
    } catch (error) {
      throw new Error('Discord a répondu HTTP ' + status + ', mais sa confirmation était illisible. Vérifiez le salon avant de réessayer.');
    }
    if (!message || typeof message.id !== 'string' || !/^\d{17,20}$/.test(message.id)) {
      throw new Error('Discord a répondu HTTP ' + status + ', mais n’a pas confirmé la création du message.');
    }
    return {
      ok: true,
      message: 'Partenariat publié dans Discord (message ' + message.id.slice(-6) + ').',
      messageId: message.id
    };
  });
}

function assignCourse(token, userId, courseId) {
  return runSafely_(() => withLock_(() => {
    const user = requireUser_(token);
    if (user.role !== 'admin') throw new Error('Accès réservé à l’administration.');
    const member = readTable_('Users').find(item => item.id === userId && item.role !== 'admin');
    if (!member) throw new Error('Membre introuvable. Il doit d’abord s’être connecté avec Discord.');
    const course = readTable_('Courses').find(item => item.id === courseId && item.published);
    if (!course) throw new Error('Publiez la formation avant de l’attribuer.');
    if (course.staffStep) throw new Error('Cette formation fait partie du parcours Staff et se débloque selon la progression du membre.');
    const assignments = readTable_('Assignments');
    if (assignments.some(item => item.userId === userId && item.courseId === courseId)) {
      throw new Error('Cette formation est déjà attribuée à ce membre.');
    }
    assignments.push({
      id: userId + ':' + courseId,
      userId,
      courseId,
      assignedAt: new Date().toISOString(),
      assignedBy: user.id
    });
    writeTable_('Assignments', assignments);
    return { ok: true, message: 'Formation attribuée à ' + member.username + '.' };
  }));
}

function removeCourseAssignment(token, userId, courseId) {
  return runSafely_(() => withLock_(() => {
    const user = requireUser_(token);
    if (user.role !== 'admin') throw new Error('Accès réservé à l’administration.');
    const assignments = readTable_('Assignments');
    const filtered = assignments.filter(item => !(item.userId === userId && item.courseId === courseId));
    if (filtered.length === assignments.length) throw new Error('Cette attribution est introuvable.');
    writeTable_('Assignments', filtered);
    return { ok: true, message: 'Accès à la formation retiré.' };
  }));
}

function deleteCourse(token, courseId) {
  return runSafely_(() => withLock_(() => {
    const user = requireUser_(token);
    if (user.role !== 'admin') throw new Error('Accès réservé à l’administration.');
    if (typeof courseId !== 'string' || !courseId) throw new Error('Formation invalide.');
    const courses = readTable_('Courses');
    const course = courses.find(item => item.id === courseId);
    if (!course) throw new Error('Formation introuvable.');

    const lessons = readTable_('Lessons');
    const removedLessons = lessons.filter(lesson => lesson.courseId === courseId);
    const remainingLessons = lessons.filter(lesson => lesson.courseId !== courseId);
    const remainingFileIds = new Set(remainingLessons.map(lesson => lesson.fileId).filter(Boolean));
    const fileIds = Array.from(new Set(removedLessons.map(lesson => lesson.fileId).filter(Boolean)));
    fileIds.forEach(fileId => {
      if (!remainingFileIds.has(fileId) && isCourseAsset_(fileId)) {
        DriveApp.getFileById(fileId).setTrashed(true);
      }
    });

    writeTable_('Courses', courses.filter(item => item.id !== courseId));
    writeTable_('Lessons', remainingLessons);
    writeTable_('Assignments', readTable_('Assignments').filter(item => item.courseId !== courseId));
    writeTable_('Progress', readTable_('Progress').filter(item => item.courseId !== courseId));
    writeTable_('ProgressionRequests', readTable_('ProgressionRequests').filter(item => item.courseId !== courseId));
    return { ok: true, message: 'Formation supprimée avec ses attributions et sa progression.' };
  }));
}

function saveCourse(token, input) {
  return runSafely_(() => withLock_(() => {
    const user = requireUser_(token);
    if (user.role !== 'admin') throw new Error('Accès réservé à l’administration.');
    if (!input || typeof input !== 'object') throw new Error('Les informations de la formation sont invalides.');
    const title = cleanText_(input.title, 100);
    const description = cleanText_(input.description, 1000);
    const staffStep = typeof input.staffStep === 'string' ? input.staffStep : '';
    const staffOrder = Math.max(1, Math.min(999, Number(input.staffOrder) || 1));
    const staffRoleIds = Array.isArray(input.staffRoleIds)
      ? input.staffRoleIds.map(roleId => String(roleId).trim()).filter(Boolean).slice(0, 20)
      : [];
    const staffRoleNames = Array.isArray(input.staffRoleNames)
      ? input.staffRoleNames.map(roleName => cleanText_(roleName, 80)).filter(Boolean).slice(0, 20)
      : [];
    if (staffStep && !STAFF_STEPS_.includes(staffStep)) {
      throw new Error('Sélectionnez une étape valide du parcours Staff.');
    }
    if (title.length < 3) throw new Error('Le titre doit contenir au moins 3 caractères.');
    if (!Array.isArray(input.lessons) || input.lessons.length < 1 || input.lessons.length > 60) {
      throw new Error('Une formation doit contenir entre 1 et 60 modules.');
    }

    const courses = readTable_('Courses');
    const existing = input.courseId ? courses.find(item => item.id === input.courseId) : null;
    if (input.courseId && !existing) throw new Error('Cette formation est introuvable.');
    if (staffStep && staffRoleIds.some(roleId => !/^\d{17,20}$/.test(roleId))) {
      throw new Error('Chaque ID de rôle Discord doit contenir uniquement les chiffres de son identifiant.');
    }
    const courseId = existing ? existing.id : Utilities.getUuid();
    const oldLessons = readTable_('Lessons').filter(lesson => lesson.courseId === courseId);
    const lessons = input.lessons.map((lesson, index) => validateLesson_(lesson, courseId, index, oldLessons));
    lessons.forEach((lesson, index) => {
      const previous = oldLessons.find(item => item.id === input.lessons[index].id);
      if (previous && lessonSignature_(previous) !== lessonSignature_(lesson)) lesson.id = Utilities.getUuid();
    });
    const course = existing || { id: courseId, createdAt: new Date().toISOString() };
    course.title = title;
    course.description = description;
    course.published = input.published === true;
    course.staffStep = staffStep;
    course.staffOrder = staffStep ? staffOrder : 0;
    course.staffRoleIds = staffStep ? staffRoleIds : [];
    course.staffRoleNames = staffStep ? staffRoleNames : [];
    course.updatedAt = new Date().toISOString();
    course.createdBy = user.id;
    if (!existing) courses.push(course);
    writeTable_('Courses', courses);

    const allLessons = readTable_('Lessons').filter(lesson => lesson.courseId !== courseId).concat(lessons);
    writeTable_('Lessons', allLessons);
    const validLessonIds = new Set(lessons.map(lesson => lesson.id));
    writeTable_('Progress', readTable_('Progress').filter(item =>
      item.courseId !== courseId || validLessonIds.has(item.lessonId)));
    return { ok: true, course, message: existing ? 'Formation mise à jour.' : 'Formation créée.' };
  }));
}

function getCourseForAdmin(token, courseId) {
  return runSafely_(() => {
    const user = requireUser_(token);
    if (user.role !== 'admin') throw new Error('Accès réservé à l’administration.');
    const course = readTable_('Courses').find(item => item.id === courseId);
    if (!course) throw new Error('Formation introuvable.');
    return {
      ok: true,
      course,
      lessons: readTable_('Lessons')
        .filter(item => item.courseId === courseId)
        .sort((left, right) => left.order - right.order)
    };
  });
}

function setCoursePublished(token, courseId, published) {
  return runSafely_(() => withLock_(() => {
    const user = requireUser_(token);
    if (user.role !== 'admin') throw new Error('Accès réservé à l’administration.');
    const courses = readTable_('Courses');
    const course = courses.find(item => item.id === courseId);
    if (!course) throw new Error('Formation introuvable.');
    course.published = published === true;
    course.updatedAt = new Date().toISOString();
    writeTable_('Courses', courses);
    return { ok: true, message: course.published ? 'Formation publiée.' : 'Formation retirée du catalogue.' };
  }));
}

function uploadCourseAsset(token, input) {
  return runSafely_(() => {
    const user = requireUser_(token);
    if (user.role !== 'admin') throw new Error('Accès réservé à l’administration.');
    if (!input || typeof input.fileName !== 'string' || typeof input.base64 !== 'string') {
      throw new Error('Le fichier envoyé est invalide.');
    }
    const fileName = input.fileName.trim().replace(/[\/\\:*?"<>|]/g, '_').slice(0, 150);
    const lowerName = fileName.toLowerCase();
    const mimeType = lowerName.endsWith('.mp4') ? 'video/mp4'
      : lowerName.endsWith('.pptx') ? PPTX_MIME_TYPE_ : '';
    if (!mimeType || input.mimeType !== mimeType) {
      throw new Error('Formats acceptés : vidéo MP4 et présentation PowerPoint PPTX.');
    }
    if (input.base64.length > Math.ceil(MAX_UPLOAD_BYTES_ * 4 / 3) + 8 ||
        !/^[A-Za-z0-9+/]*={0,2}$/.test(input.base64)) {
      throw new Error('Fichier trop volumineux ou illisible. La limite est de 20 Mo par fichier.');
    }
    const bytes = Utilities.base64Decode(input.base64);
    if (!bytes.length || bytes.length > MAX_UPLOAD_BYTES_) {
      throw new Error('Fichier vide ou trop volumineux. La limite est de 20 Mo par fichier.');
    }
    const blob = Utilities.newBlob(bytes, mimeType, fileName);
    const folder = getCourseFolder_();
    let file;
    let slideCount = 0;
    if (mimeType === PPTX_MIME_TYPE_) {
      try {
        file = createConvertedPresentation_(folder, fileName, blob, bytes.length);
        slideCount = SlidesApp.openById(file.id).getSlides().length;
        if (!slideCount) throw new Error('La présentation ne contient aucune diapositive.');
      } catch (error) {
        if (file && file.id) DriveApp.getFileById(file.id).setTrashed(true);
        if (/aucune diapositive/i.test(error.message || '')) throw error;
        throw new Error('Conversion PPTX impossible. Activez le service avancé Google Drive API v3 dans Apps Script et réessayez.');
      }
    } else {
      file = folder.createFile(blob);
    }
    return {
      ok: true,
      fileId: file.id || file.getId(),
      fileName,
      mimeType: file.mimeType || file.getMimeType(),
      slideCount
    };
  });
}

function createConvertedPresentation_(folder, fileName, blob, byteLength) {
  const baseUrl = 'https://www.googleapis.com/upload/drive/v3/files';
  const metadata = {
    name: fileName.replace(/\.pptx$/i, ''),
    mimeType: SLIDES_MIME_TYPE_,
    parents: [folder.getId()]
  };
  const authorization = 'Bearer ' + ScriptApp.getOAuthToken();
  const initiate = UrlFetchApp.fetch(baseUrl + '?uploadType=resumable&fields=id,name,mimeType', {
    method: 'post',
    contentType: 'application/json',
    payload: JSON.stringify(metadata),
    headers: {
      Authorization: authorization,
      'X-Upload-Content-Type': PPTX_MIME_TYPE_,
      'X-Upload-Content-Length': String(byteLength)
    },
    muteHttpExceptions: true
  });
  if (initiate.getResponseCode() < 200 || initiate.getResponseCode() >= 300) {
    throw new Error('Google Drive a refusé la conversion PPTX (HTTP ' + initiate.getResponseCode() + ').');
  }
  const responseHeaders = initiate.getHeaders();
  const uploadUrl = responseHeaders.Location || responseHeaders.location;
  if (typeof uploadUrl !== 'string' || !/^https:\/\/www\.googleapis\.com\/upload\//.test(uploadUrl)) {
    throw new Error('Google Drive n’a pas démarré le téléversement de la présentation.');
  }
  const uploaded = UrlFetchApp.fetch(uploadUrl, {
    method: 'put',
    contentType: PPTX_MIME_TYPE_,
    payload: blob.getBytes(),
    headers: { Authorization: authorization },
    muteHttpExceptions: true
  });
  if (uploaded.getResponseCode() < 200 || uploaded.getResponseCode() >= 300) {
    throw new Error('Google Drive n’a pas pu convertir le fichier PPTX (HTTP ' + uploaded.getResponseCode() + ').');
  }
  try {
    const file = JSON.parse(uploaded.getContentText());
    if (!file.id || file.mimeType !== SLIDES_MIME_TYPE_) throw new Error('Fichier converti invalide.');
    return file;
  } catch (error) {
    throw new Error('Google Drive a renvoyé une réponse de conversion illisible.');
  }
}

function deleteCourseAsset(token, fileId) {
  return runSafely_(() => {
    const user = requireUser_(token);
    if (user.role !== 'admin') throw new Error('Accès réservé à l’administration.');
    const referenced = readTable_('Lessons').some(lesson => lesson.fileId === fileId);
    if (!referenced && isCourseAsset_(fileId)) DriveApp.getFileById(fileId).setTrashed(true);
    return { ok: true };
  });
}

function getCourse(token, courseId) {
  return runSafely_(() => {
    const user = requireUser_(token);
    const course = readTable_('Courses').find(item => item.id === courseId);
    if (!course) throw new Error('Formation introuvable.');
    const admin = user.role === 'admin';
    const assigned = readTable_('Assignments').some(assignment =>
      assignment.userId === user.id && assignment.courseId === courseId);
    const progression = staffProgression_(user);
    const progressionCourse = course.staffStep && course.staffStep === staffStepKey_(progression);
    const staffAccessible = course.staffStep
      ? staffCourseAccessible_(course, readTable_('Courses'), readTable_('Lessons'), readTable_('Progress'), user)
      : true;
    if (!admin && (!course.published || (course.staffStep
      ? !progressionCourse || !staffCourseMatchesUser_(course, user) || !staffAccessible
      : !assigned))) {
      throw new Error('Cette formation n’est pas encore accessible dans votre parcours.');
    }
    const progress = readTable_('Progress').filter(item => item.userId === user.id && item.courseId === courseId);
    const lessons = readTable_('Lessons')
      .filter(lesson => lesson.courseId === courseId)
      .sort((left, right) => left.order - right.order)
      .map(lesson => {
        const result = Object.assign({}, lesson, {
              completed: progress.some(item => item.lessonId === lesson.id && item.completedAt),
              score: (progress.find(item => item.lessonId === lesson.id) || {}).score
            });
        if (!admin && result.questions) {
          result.questions = result.questions.map(question => ({
            id: question.id, prompt: question.prompt, type: question.type, choices: question.choices
          }));
        }
        return result;
      });
    const allCourses = readTable_('Courses');
    const allLessons = readTable_('Lessons');
    const allProgress = readTable_('Progress');
    const summary = course.staffStep
      ? getStaffProgressionSummary_(user, allCourses, allLessons, allProgress, readTable_('ProgressionRequests'))
      : null;
    return {
      ok: true,
      course: Object.assign({}, course, { staffPlanComplete: Boolean(summary && summary.courseComplete) }),
      lessons,
      revision: getDashboardRevision_(user)
    };
  });
}

function getCourseAsset(token, lessonId) {
  return runSafely_(() => {
    const user = requireUser_(token);
    const lesson = requireEnrolledLesson_(user, lessonId);
    if (lesson.type !== 'video') throw new Error('Ce module ne contient pas de vidéo.');
    const blob = DriveApp.getFileById(lesson.fileId).getBlob();
    const bytes = blob.getBytes();
    if (bytes.length > MAX_UPLOAD_BYTES_) throw new Error('Cette vidéo dépasse la limite de lecture en ligne de 20 Mo.');
    return { ok: true, mimeType: 'video/mp4', base64: Utilities.base64Encode(bytes) };
  });
}

function getPresentationSlide(token, lessonId, slideIndex) {
  return runSafely_(() => {
    const user = requireUser_(token);
    const lesson = requireEnrolledLesson_(user, lessonId);
    if (lesson.type !== 'presentation') throw new Error('Ce module ne contient pas de diaporama.');
    const slides = SlidesApp.openById(lesson.fileId).getSlides();
    const index = Number(slideIndex);
    if (!Number.isInteger(index) || index < 0 || index >= slides.length) {
      throw new Error('Cette diapositive n’existe pas.');
    }
    const pageId = slides[index].getObjectId();
    const thumbnailUrl = 'https://slides.googleapis.com/v1/presentations/' +
      encodeURIComponent(lesson.fileId) + '/pages/' + encodeURIComponent(pageId) +
      '/thumbnail?thumbnailProperties.mimeType=PNG&thumbnailProperties.thumbnailSize=LARGE';
    const headers = { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() };
    const thumbnailResponse = UrlFetchApp.fetch(thumbnailUrl, { headers, muteHttpExceptions: true });
    if (thumbnailResponse.getResponseCode() < 200 || thumbnailResponse.getResponseCode() >= 300) {
      throw new Error('Google Slides n’a pas pu préparer cette diapositive (HTTP ' + thumbnailResponse.getResponseCode() + ').');
    }
    let thumbnail;
    try {
      thumbnail = JSON.parse(thumbnailResponse.getContentText());
    } catch (error) {
      throw new Error('Google Slides a renvoyé une miniature illisible.');
    }
    if (typeof thumbnail.contentUrl !== 'string') throw new Error('Google Slides n’a pas fourni l’image de la diapositive.');
    const imageResponse = UrlFetchApp.fetch(thumbnail.contentUrl, { headers, muteHttpExceptions: true });
    if (imageResponse.getResponseCode() < 200 || imageResponse.getResponseCode() >= 300) {
      throw new Error('Impossible de charger l’image de la diapositive.');
    }
    return {
      ok: true,
      index,
      total: slides.length,
      base64: Utilities.base64Encode(imageResponse.getBlob().getBytes())
    };
  });
}

function completeLesson(token, lessonId) {
  return runSafely_(() => withLock_(() => {
    const user = requireUser_(token);
    const lesson = requireEnrolledLesson_(user, lessonId);
    if (lesson.type === 'quiz') throw new Error('Répondez au questionnaire pour valider ce module.');
    saveProgress_(user, lesson, { answers: [], score: null });
    return { ok: true, message: 'Module marqué comme terminé.' };
  }));
}

function submitLessonQuiz(token, lessonId, answers) {
  return runSafely_(() => withLock_(() => {
    const user = requireUser_(token);
    const lesson = requireEnrolledLesson_(user, lessonId);
    if (lesson.type !== 'quiz') throw new Error('Ce module n’est pas un questionnaire.');
    if (!Array.isArray(answers) || answers.length !== lesson.questions.length) {
      throw new Error('Répondez à toutes les questions avant de valider.');
    }
    const submitted = new Map(answers.map(answer => [answer.questionId, answer.value]));
    let correct = 0;
    let graded = 0;
    const responses = lesson.questions.map(question => {
      if (!submitted.has(question.id)) throw new Error('Répondez à toutes les questions avant de valider.');
      const value = String(submitted.get(question.id) || '').trim();
      if (!value || value.length > 2000) throw new Error('Chaque réponse doit être renseignée (2 000 caractères maximum).');
      const response = { questionId: question.id, questionType: question.type, prompt: question.prompt, response: value };
      if (question.type === 'qcm') {
        graded++;
        response.isCorrect = /^\d+$/.test(value) && Number(value) === question.correctIndex;
        if (response.isCorrect) correct++;
      }
      return response;
    });
    const score = graded ? Math.round(correct * 100 / graded) : null;
    saveProgress_(user, lesson, { answers: responses, score, graded });
    return {
      ok: true,
      score,
      message: score === null
        ? 'Réponses enregistrées. Les réponses libres seront examinées par l’administration.'
        : 'Questionnaire terminé : ' + correct + ' bonne(s) réponse(s) sur ' + graded + '.'
    };
  }));
}

function validateLesson_(input, courseId, order, oldLessons) {
  if (!input || typeof input !== 'object') throw new Error('Un module de la formation est invalide.');
  const type = String(input.type || '');
  if (!['video', 'presentation', 'text', 'quiz'].includes(type)) throw new Error('Type de module invalide.');
  const title = cleanText_(input.title, 120);
  if (!title) throw new Error('Chaque module doit avoir un titre.');
  const previous = oldLessons.find(lesson => lesson.id === input.id);
  const lesson = {
    id: previous ? previous.id : Utilities.getUuid(),
    courseId,
    order,
    type,
    title,
    content: '',
    fileId: '',
    fileName: '',
    questions: []
  };
  if (type === 'text') {
    lesson.content = sanitizeRichText_(input.content);
    if (!lesson.content.replace(/<[^>]*>/g, '').trim()) throw new Error('Ajoutez du texte à chaque module de type texte.');
  } else if (type === 'video' || type === 'presentation') {
    const fileId = String(input.fileId || '');
    if (!/^[A-Za-z0-9_-]{10,100}$/.test(fileId) || !isCourseAsset_(fileId)) {
      throw new Error('Ajoutez un fichier MP4 ou PPTX valide à chaque module concerné.');
    }
    const file = DriveApp.getFileById(fileId);
    const expectedMime = type === 'video' ? 'video/mp4' : SLIDES_MIME_TYPE_;
    if (file.getMimeType() !== expectedMime) throw new Error('Le type du fichier ne correspond pas au module.');
    lesson.fileId = fileId;
    lesson.fileName = cleanText_(String(input.fileName || ''), 150) || file.getName();
    if (type === 'presentation') {
      lesson.slideCount = SlidesApp.openById(fileId).getSlides().length;
      if (!lesson.slideCount) throw new Error('La présentation ne contient aucune diapositive.');
    }
  } else {
    if (!Array.isArray(input.questions) || input.questions.length < 1 || input.questions.length > 50) {
      throw new Error('Un questionnaire doit contenir entre 1 et 50 questions.');
    }
    lesson.questions = input.questions.map((question, index) => {
      if (!question || !['qcm', 'text'].includes(question.type)) throw new Error('Type de question invalide.');
      const prompt = cleanText_(question.prompt, 1000);
      if (!prompt) throw new Error('Chaque question doit contenir un énoncé.');
      const oldQuestion = previous && (previous.questions || []).find(item => item.id === question.id);
      const normalized = {
        id: oldQuestion ? oldQuestion.id : Utilities.getUuid(),
        prompt,
        type: question.type
      };
      if (question.type === 'qcm') {
        if (!Array.isArray(question.choices) || question.choices.length < 2 || question.choices.length > 8) {
          throw new Error('Chaque QCM doit proposer de 2 à 8 réponses.');
        }
        normalized.choices = question.choices.map(choice => cleanText_(choice, 200));
        if (normalized.choices.some(choice => !choice)) throw new Error('Les réponses d’un QCM ne peuvent pas être vides.');
        const correctIndex = Number(question.correctIndex);
        if (!Number.isInteger(correctIndex) || correctIndex < 0 || correctIndex >= normalized.choices.length) {
          throw new Error('Sélectionnez la bonne réponse de chaque QCM.');
        }
        normalized.correctIndex = correctIndex;
      }
      return normalized;
    });
  }
  return lesson;
}

function lessonSignature_(lesson) {
  return JSON.stringify([lesson.type, lesson.content, lesson.fileId, lesson.questions || []]);
}

function requireEnrolledLesson_(user, lessonId) {
  const lesson = readTable_('Lessons').find(item => item.id === lessonId);
  if (!lesson) throw new Error('Module introuvable.');
  const course = readTable_('Courses').find(item => item.id === lesson.courseId);
  if (!course) throw new Error('Formation introuvable.');
  const progressionCourse = course.staffStep && course.staffStep === staffStepKey_(staffProgression_(user));
  if (user.role !== 'admin' && (!course.published || (course.staffStep
    ? !progressionCourse || !staffCourseMatchesUser_(course, user) ||
      !staffCourseAccessible_(course, readTable_('Courses'), readTable_('Lessons'), readTable_('Progress'), user)
    : !readTable_('Assignments').some(assignment =>
      assignment.userId === user.id && assignment.courseId === course.id)))) {
    throw new Error('Cette formation n’a pas été attribuée à votre compte.');
  }
  return lesson;
}

function saveProgress_(user, lesson, result) {
  const progress = readTable_('Progress');
  const id = user.id + ':' + lesson.id;
  const record = {
    id,
    userId: user.id,
    courseId: lesson.courseId,
    lessonId: lesson.id,
    completedAt: new Date().toISOString(),
    score: result.score,
    graded: result.graded || 0,
    answers: result.answers
  };
  const index = progress.findIndex(item => item.id === id);
  if (index === -1) progress.push(record);
  else progress[index] = record;
  writeTable_('Progress', progress);
}

function getCourseFolder_() {
  return withLock_(() => {
    const props = PropertiesService.getScriptProperties();
    const folderId = props.getProperty('COURSE_DRIVE_FOLDER_ID');
    if (folderId) {
      try {
        return DriveApp.getFolderById(folderId);
      } catch (error) {
        throw new Error('Le dossier de fichiers de formation configuré est introuvable dans Google Drive.');
      }
    }
    const folder = DriveApp.createFolder('Briefly Formation — contenus');
    props.setProperty('COURSE_DRIVE_FOLDER_ID', folder.getId());
    return folder;
  });
}

function isCourseAsset_(fileId) {
  if (typeof fileId !== 'string' || !/^[A-Za-z0-9_-]{10,100}$/.test(fileId)) return false;
  const folderId = PropertiesService.getScriptProperties().getProperty('COURSE_DRIVE_FOLDER_ID');
  if (!folderId) return false;
  try {
    const parents = DriveApp.getFileById(fileId).getParents();
    while (parents.hasNext()) if (parents.next().getId() === folderId) return true;
  } catch (error) {
    return false;
  }
  return false;
}

function getPartnershipMentionRoles_() {
  const raw = PropertiesService.getScriptProperties().getProperty('PARTNERSHIP_MENTION_ROLES');
  if (!raw) return [];
  if (raw.length > 5000) throw new Error('PARTNERSHIP_MENTION_ROLES est trop volumineux.');
  let roles;
  try {
    roles = JSON.parse(raw);
  } catch (error) {
    throw new Error('PARTNERSHIP_MENTION_ROLES doit être un tableau JSON de rôles autorisés.');
  }
  if (!Array.isArray(roles) || roles.length > 25) {
    throw new Error('PARTNERSHIP_MENTION_ROLES doit contenir au maximum 25 rôles.');
  }
  const seen = new Set();
  return roles.map(role => {
    if (!role || typeof role !== 'object' ||
        typeof role.id !== 'string' || !/^\d{17,20}$/.test(role.id) ||
        typeof role.name !== 'string') {
      throw new Error('Chaque rôle de PARTNERSHIP_MENTION_ROLES doit avoir un nom et un ID Discord valide.');
    }
    if (seen.has(role.id)) throw new Error('Un même rôle apparaît plusieurs fois dans PARTNERSHIP_MENTION_ROLES.');
    seen.add(role.id);
    const name = cleanText_(role.name, 50);
    if (!name) throw new Error('Chaque rôle autorisé doit avoir un nom.');
    return { id: role.id, name };
  });
}

function cleanPartnershipText_(value, maxLength, label) {
  if (typeof value !== 'string') throw new Error('Le champ ' + label + ' doit être du texte.');
  if (value.length > maxLength) {
    throw new Error('Le champ ' + label + ' dépasse la limite de ' + maxLength + ' caractères.');
  }
  const text = cleanText_(value, maxLength);
  if (/@[\u200B\u200C\u200D\uFEFF]*(?:everyone|here)\b/i.test(text)) {
    throw new Error('Les mentions @everyone et @here ne sont pas autorisées dans ' + label + '.');
  }
  return text;
}

function escapeDiscordMentions_(value) {
  return value.replace(/@/g, '@\u200B');
}

function cleanText_(value, maxLength) {
  if (typeof value !== 'string') return '';
  return value.replace(/<[^>]*>/g, '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, maxLength);
}

function sanitizeRichText_(value) {
  if (typeof value !== 'string' || value.length > 50000) throw new Error('Le texte du module ne peut pas dépasser 50 000 caractères.');
  const allowed = new Set(['p', 'br', 'strong', 'b', 'em', 'i', 'u', 'ul', 'ol', 'li', 'h2', 'h3', 'blockquote', 'div']);
  return value
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style|iframe|object|svg|math)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<\/?([a-zA-Z0-9-]+)\b[^>]*>/g, (tag, name) => {
      const normalized = name.toLowerCase();
      if (!allowed.has(normalized)) return '';
      return tag.charAt(1) === '/' ? '</' + normalized + '>' : '<' + normalized + (normalized === 'br' ? '>' : '>');
    });
}

function logout(token) {
  return runSafely_(() => withLock_(() => {
    const hash = sessionHash_(String(token || ''));
    CacheService.getScriptCache().remove('session-auth:' + hash);
    CacheService.getScriptCache().remove('session-auth:v2:' + hash);
    CacheService.getScriptCache().remove('session-auth:v3:' + hash);
    writeTable_('Sessions', readTable_('Sessions').filter(item => item.tokenHash !== hash));
    return { ok: true };
  }));
}

function ensureAdminRole_() {
  const props = PropertiesService.getScriptProperties();
  const users = readTable_('Users');
  const adminId = props.getProperty('ADMIN_DISCORD_ID');
  users.forEach(user => { user.role = user.discordId === adminId ? 'admin' : 'user'; });
  if (users.length) writeTable_('Users', users);
}

function migrateLegacyRequests_() {
  const courses = readTable_('Courses');
  const requests = readTable_('Requests');
  const legacy = requests.filter(request => !request.courseId && request.formation);
  legacy.forEach(request => {
    let course = courses.find(item => item.title === request.formation);
    if (!course) {
      course = {
        id: Utilities.getUuid(),
        title: cleanText_(String(request.formation), 100) || 'Formation existante',
        description: 'Formation conservée depuis les demandes déjà enregistrées. Le contenu peut être ajouté en créant une nouvelle formation.',
        published: true,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        createdBy: 'migration'
      };
      courses.push(course);
    }
    request.courseId = course.id;
  });
  if (legacy.length) {
    writeTable_('Courses', courses);
    writeTable_('Requests', requests);
  }
  const assignments = readTable_('Assignments');
  const assignedKeys = new Set(assignments.map(item => item.userId + ':' + item.courseId));
  requests.filter(request => request.status === 'accepted' && request.courseId).forEach(request => {
    const key = request.userId + ':' + request.courseId;
    if (!assignedKeys.has(key)) {
      assignments.push({
        id: key,
        userId: request.userId,
        courseId: request.courseId,
        assignedAt: request.decidedAt || request.createdAt || new Date().toISOString(),
        assignedBy: 'migration'
      });
      assignedKeys.add(key);
    }
  });
  if (assignments.length) writeTable_('Assignments', assignments);
}

function createSession_(user) {
  const token = Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '');
  const sessions = readTable_('Sessions').filter(item => item.expiresAt > Date.now());
  const session = { id: Utilities.getUuid(), tokenHash: sessionHash_(token), userId: user.id, expiresAt: Date.now() + SESSION_TTL_MS_ };
  sessions.push(session);
  writeTable_('Sessions', sessions);
  cacheSession_(session, user);
  return token;
}

function requireUser_(token) {
  if (typeof token !== 'string' || token.length < 40 || token.length > 100) throw new Error('Connexion requise.');
  const hash = sessionHash_(token);
  const cache = CacheService.getScriptCache();
  const cacheKey = 'session-auth:v3:' + hash;
  const cached = cache.get(cacheKey);
  if (cached) {
    const entry = JSON.parse(cached);
    if (entry.expiresAt > Date.now()) {
      entry.user.role = entry.user.discordId === PropertiesService.getScriptProperties().getProperty('ADMIN_DISCORD_ID')
        ? 'admin'
        : 'user';
      return entry.user;
    }
    cache.remove(cacheKey);
  }
  const session = readTable_('Sessions').find(item => item.expiresAt > Date.now() && constantEqual_(item.tokenHash, hash));
  if (!session) throw new Error('Session expirée. Reconnectez-vous.');
  const user = readTable_('Users').find(item => item.id === session.userId);
  if (!user) throw new Error('Compte introuvable. Reconnectez-vous.');
  user.role = user.discordId === PropertiesService.getScriptProperties().getProperty('ADMIN_DISCORD_ID')
    ? 'admin'
    : 'user';
  cacheSession_(session, user);
  return user;
}

function publicUser_(user) {
  const progression = staffProgression_(user);
  const avatarHash = typeof user.avatarHash === 'string' && /^[a-zA-Z0-9_]{1,128}$/.test(user.avatarHash)
    ? user.avatarHash
    : '';
  const avatarUrl = avatarHash && /^\d{17,20}$/.test(String(user.discordId || ''))
    ? 'https://cdn.discordapp.com/avatars/' + user.discordId + '/' + avatarHash +
      (avatarHash.startsWith('a_') ? '.gif' : '.png') + '?size=128'
    : '';
  return {
    id: user.id,
    username: user.username,
    avatarUrl,
    role: user.role,
    staffProgression: {
      track: progression.track,
      category: progression.category,
      complete: progression.complete
    }
  };
}

function readTable_(name) {
  const cache = CacheService.getScriptCache();
  const revision = revisionValue_('table:' + name);
  const cacheKey = TABLE_CACHE_PREFIX_ + name + ':' + revision;
  const cached = cache.get(cacheKey);
  if (cached) {
    try {
      return JSON.parse(cached);
    } catch (error) {
      cache.remove(cacheKey);
    }
  }
  const sheet = getSheet_(name);
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) {
    cacheTable_(cache, cacheKey, []);
    return [];
  }
  const items = sheet.getRange(2, 1, lastRow - 1, 2).getValues()
    .filter(row => row[1])
    .map(row => JSON.parse(row[1]));
  cacheTable_(cache, cacheKey, items);
  return items;
}

function writeTable_(name, items) {
  const sheet = getSheet_(name);
  const rows = [TABLES_[name]].concat(items.map(item => [item.id, JSON.stringify(item)]));
  const previousRows = sheet.getLastRow();
  sheet.getRange(1, 1, rows.length, 2).setValues(rows);
  if (previousRows > rows.length) {
    sheet.getRange(rows.length + 1, 1, previousRows - rows.length, 2).clearContent();
  }
  bumpRevision_('table:' + name);
  cacheTable_(CacheService.getScriptCache(), TABLE_CACHE_PREFIX_ + name + ':' + revisionValue_('table:' + name), items);
  if (name === 'Courses' || name === 'Lessons') bumpRevision_('catalog');
  if (name === 'Assignments') bumpRevision_('assignments');
  if (name === 'Users') {
    bumpRevision_('members');
    new Set(items.map(item => item.id).filter(Boolean)).forEach(userId => bumpRevision_('progression:' + userId));
  }
  if (name === 'ProgressionRequests') {
    bumpRevision_('progression-requests');
    new Set(items.map(item => item.userId).filter(Boolean)).forEach(userId => bumpRevision_('progression:' + userId));
  }
  if (name === 'Progress') {
    bumpRevision_('admin-progress');
    new Set(items.map(item => item.userId).filter(Boolean)).forEach(userId => bumpRevision_('progress:' + userId));
  }
}

function cacheTable_(cache, key, items) {
  const serialized = JSON.stringify(items);
  if (Utilities.newBlob(serialized).getBytes().length > 90000) return;
  cache.put(key, serialized, CACHE_TTL_SECONDS_);
}

function getDashboardRevision_(user) {
  const progressKey = user.role === 'admin' ? 'admin-progress' : 'progress:' + user.id;
  return [
    revisionValue_('catalog'),
    revisionValue_('assignments'),
    user.role === 'admin' ? revisionValue_('members') : '0',
    revisionValue_(progressKey),
    revisionValue_(user.role === 'admin' ? 'progression-requests' : 'progression:' + user.id)
  ].join(':');
}

function revisionValue_(name) {
  return CacheService.getScriptCache().get(DASHBOARD_REVISION_PREFIX_ + name) || '0';
}

function bumpRevision_(name) {
  CacheService.getScriptCache().put(DASHBOARD_REVISION_PREFIX_ + name, Utilities.getUuid(), CACHE_TTL_SECONDS_);
}

function cacheSession_(session, user) {
  const remainingSeconds = Math.ceil((session.expiresAt - Date.now()) / 1000);
  if (remainingSeconds <= 0) return;
  CacheService.getScriptCache().put(
    'session-auth:v3:' + session.tokenHash,
    JSON.stringify({ expiresAt: session.expiresAt, user: publicUserForCache_(user) }),
    Math.min(CACHE_TTL_SECONDS_, remainingSeconds)
  );
}

function publicUserForCache_(user) {
  return {
    id: user.id,
    username: user.username,
    discordId: user.discordId,
    avatarHash: user.avatarHash || '',
    staffRoleIds: Array.isArray(user.staffRoleIds) ? user.staffRoleIds : [],
    role: user.role,
    staffProgression: staffProgression_(user)
  };
}

function staffProgressionFromRoles_(roles) {
  const props = PropertiesService.getScriptProperties();
  const roleIds = Array.isArray(roles) ? roles : [];
  const staffRoleId = props.getProperty('DISCORD_STAFF_ROLE_ID');
  const trainingRoleId = props.getProperty('DISCORD_STAFF_TRAINING_ROLE_ID');
  if (props.getProperty('DISCORD_COFOUNDER_ROLE_ID') &&
      roleIds.includes(props.getProperty('DISCORD_COFOUNDER_ROLE_ID'))) {
    return staffProgressionFromStep_('cofounder-1');
  }
  if (props.getProperty('DISCORD_SENIOR_STAFF_ROLE_ID') &&
      roleIds.includes(props.getProperty('DISCORD_SENIOR_STAFF_ROLE_ID'))) {
    return staffProgressionFromStep_('senior-1');
  }
  if (trainingRoleId && staffRoleId &&
      roleIds.includes(staffRoleId) && roleIds.includes(trainingRoleId)) {
    return staffProgressionFromStep_('training-1');
  }
  return staffProgressionFromStep_('staff-1');
}

function staffProgressionFromStep_(stepKey) {
  if (stepKey === 'training-1') {
    return { track: 'training', category: 1, complete: false, updatedAt: new Date().toISOString() };
  }
  const match = /^(staff|senior|cofounder)-([123])$/.exec(String(stepKey || ''));
  if (!match) return { track: 'staff', category: 1, complete: false };
  return {
    track: match[1],
    category: Number(match[2]),
    complete: false,
    updatedAt: new Date().toISOString()
  };
}

function staffProgression_(user) {
  const progression = user && user.staffProgression;
  if (!progression || !STAFF_TRACKS_[progression.track] ||
      !STAFF_CATEGORIES_.includes(Number(progression.category))) {
    return staffProgressionFromStep_('staff-1');
  }
  return {
    track: progression.track,
    category: Number(progression.category),
    complete: progression.complete === true,
    updatedAt: progression.updatedAt || ''
  };
}

function staffStepKey_(progression) {
  return progression && !progression.complete
    ? progression.track + '-' + progression.category
    : '';
}

function staffStepLabel_(stepKey) {
  if (stepKey === 'training-1') return 'Staff en formation · Catégorie 1';
  const match = /^(staff|senior|cofounder)-([123])$/.exec(String(stepKey || ''));
  if (!match) return 'Étape inconnue';
  return STAFF_TRACKS_[match[1]].label + ' · Catégorie ' + match[2];
}

function staffCourseMatchesUser_(course, user) {
  const roleIds = Array.isArray(course.staffRoleIds) ? course.staffRoleIds.map(String) : [];
  if (!roleIds.length) return true;
  const memberRoleIds = Array.isArray(user.staffRoleIds) ? user.staffRoleIds.map(String) : [];
  return roleIds.some(roleId => memberRoleIds.includes(roleId));
}

function staffPlanCourses_(courses, stepKey, user) {
  return courses
    .filter(course => course.published && course.staffStep === stepKey && staffCourseMatchesUser_(course, user))
    .sort((left, right) =>
      (Number(left.staffOrder) || 1) - (Number(right.staffOrder) || 1) ||
      String(left.title || '').localeCompare(String(right.title || '')));
}

function staffCourseAccessible_(course, courses, lessons, progress, user) {
  if (!course || !course.staffStep) return true;
  const plan = staffPlanCourses_(courses, course.staffStep, user);
  const courseIndex = plan.findIndex(item => item.id === course.id);
  if (courseIndex < 0) return false;
  for (let index = 0; index < courseIndex; index++) {
    const previous = plan[index];
    const previousLessons = lessons.filter(item => item.courseId === previous.id);
    if (!previousLessons.length) return false;
    const completed = previousLessons.every(item =>
      progress.some(entry => entry.userId === user.id && entry.lessonId === item.id && entry.completedAt));
    if (!completed) return false;
  }
  return true;
}

function getStaffProgressionSummary_(user, courses, lessons, progress, requests) {
  const progression = staffProgression_(user);
  const stepKey = staffStepKey_(progression);
  const planCourses = stepKey ? staffPlanCourses_(courses, stepKey, user) : [];
  const planProgress = planCourses.map(course => {
    const courseLessons = lessons.filter(item => item.courseId === course.id).sort((a, b) => a.order - b.order);
    const completedLessons = courseLessons.filter(lesson =>
      progress.some(item => item.userId === user.id && item.lessonId === lesson.id && item.completedAt)).length;
    return {
      id: course.id,
      title: course.title,
      description: course.description || '',
      staffOrder: Number(course.staffOrder) || 1,
      lessonCount: courseLessons.length,
      completedLessons,
      complete: Boolean(courseLessons.length && completedLessons === courseLessons.length)
    };
  });
  const courseComplete = Boolean(planProgress.length && planProgress.every(item => item.complete));
  const course = planProgress.find(item => !item.complete) || planProgress[planProgress.length - 1] || null;
  const completedLessons = course ? course.completedLessons : 0;
  const pendingRequest = requests.find(item =>
    item.userId === user.id && item.stepKey === stepKey && item.status === 'pending') || null;
  const currentIndex = stepKey ? STAFF_STEPS_.indexOf(stepKey) : STAFF_STEPS_.length;
  return {
    track: progression.track,
    trackLabel: progression.complete ? 'Parcours terminé' : STAFF_TRACKS_[progression.track].label,
    category: progression.category,
    complete: progression.complete,
    stepKey,
    stepLabel: progression.complete ? 'Toutes les étapes validées' : staffStepLabel_(stepKey),
    currentIndex,
    steps: STAFF_STEPS_.map((key, index) => ({
      key,
      label: staffStepLabel_(key),
      status: index < currentIndex ? 'completed' : index === currentIndex ? 'current' : 'upcoming'
    })),
    course: course ? {
      id: course.id,
      title: course.title,
      description: course.description || '',
      lessonCount: course.lessonCount
    } : null,
    courses: planProgress,
    completedLessons,
    courseComplete,
    pendingRequest: pendingRequest ? {
      id: pendingRequest.id,
      status: pendingRequest.status,
      createdAt: pendingRequest.createdAt
    } : null
  };
}

function getSheet_(name) {
  const id = PropertiesService.getScriptProperties().getProperty('SPREADSHEET_ID');
  if (!id) throw new Error('SPREADSHEET_ID n’est pas configuré.');
  if (!spreadsheetCache_) spreadsheetCache_ = SpreadsheetApp.openById(id);
  let sheet = spreadsheetCache_.getSheetByName(name);
  if (!sheet) {
    sheet = spreadsheetCache_.insertSheet(name);
    sheet.appendRow(TABLES_[name]);
  }
  return sheet;
}

function withLock_(callback) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    return callback();
  } finally {
    lock.releaseLock();
  }
}

function sessionHash_(token) {
  return secretDigest_(token);
}

function secretDigest_(value) {
  const secret = PropertiesService.getScriptProperties().getProperty('SESSION_SECRET');
  if (!secret) throw new Error('SESSION_SECRET n’est pas configuré.');
  const bytes = Utilities.computeHmacSha256Signature(String(value), secret);
  return Utilities.base64EncodeWebSafe(bytes);
}

function constantEqual_(left, right) {
  left = String(left);
  right = String(right);
  let difference = left.length ^ right.length;
  const length = Math.max(left.length, right.length);
  for (let i = 0; i < length; i++) difference |= (left.charCodeAt(i % (left.length || 1)) || 0) ^ (right.charCodeAt(i % (right.length || 1)) || 0);
  return difference === 0;
}

function randomCode_() {
  let digits = '';
  while (digits.length < 6) digits += Utilities.getUuid().replace(/\D/g, '');
  return digits.slice(0, 6);
}

function cleanDiscordUsername_(value) {
  if (typeof value !== 'string') return '';
  const username = value.trim().replace(/^@/, '');
  return username.length >= 2 && username.length <= 32 &&
    !/^\d{17,20}$/.test(username) && !/[\u0000-\u001f\u007f]/.test(username) ? username : '';
}

function runSafely_(callback) {
  try {
    return callback();
  } catch (error) {
    return { ok: false, error: error.message || 'Une erreur est survenue.' };
  }
}
