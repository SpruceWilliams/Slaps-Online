const SLAPS_LEGACY_ADMIN_AUTH_PROPERTY = 'SLAPS_LEGACY_ADMIN_AUTH_V1';
const SLAPS_LEGACY_ADMIN_SESSION_MS = 8 * 60 * 60 * 1000;
const SLAPS_LEGACY_ADMIN_RETRY_MS = 5 * 60 * 1000;
const SLAPS_LEGACY_ADMIN_MAX_FAILURES = 5;
const SLAPS_LEGACY_ADMIN_MAX_SESSIONS = 24;

function slapsLegacyAdminDigest(value) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, value, Utilities.Charset.UTF_8)
    .map(byte => (byte & 255).toString(16).padStart(2, '0')).join('');
}

function slapsLegacyAdminFail_(message, code) {
  const error = new Error(message);
  error.slapsCode = code;
  throw error;
}

function slapsLegacyAdminVerifier_(properties) {
  const verifier = properties.getProperty('SLAPS_ADMIN_VERIFIER');
  return /^[a-f0-9]{32,128}:[a-f0-9]{64}$/.test(verifier || '') ? verifier : '';
}

function slapsLegacyAdminConfigured() {
  return Boolean(slapsLegacyAdminVerifier_(PropertiesService.getScriptProperties()));
}

function slapsLegacyAdminPasswordMatches_(password, verifier) {
  if (typeof password !== 'string' || !password.length || password.length > 256) return false;
  const [salt, expected] = verifier.split(':');
  const actual = slapsLegacyAdminDigest(salt + ':' + password);
  let difference = 0;
  for (let index = 0; index < expected.length; index++) {
    difference |= actual.charCodeAt(index) ^ expected.charCodeAt(index);
  }
  return difference === 0;
}

function slapsLegacyAdminRead_(properties, verifier) {
  const verifierDigest = slapsLegacyAdminDigest(verifier);
  let saved;
  try {
    saved = JSON.parse(properties.getProperty(SLAPS_LEGACY_ADMIN_AUTH_PROPERTY) || 'null');
  } catch {
    slapsLegacyAdminFail_('Admin sign-in is temporarily unavailable.', 'unavailable');
  }
  return saved?.verifierDigest === verifierDigest
    ? saved
    : { verifierDigest, failures: 0, retryAfter: 0, sessions: {} };
}

function slapsLegacyAdminSave_(properties, state) {
  properties.setProperty(SLAPS_LEGACY_ADMIN_AUTH_PROPERTY, JSON.stringify(state));
}

// The sign-in counter and session updates share the original project's lock.
function slapsLegacyAdminLocked_(work) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) slapsLegacyAdminFail_('Please retry shortly.', 'busy');
  try {
    return work(PropertiesService.getScriptProperties());
  } finally {
    lock.releaseLock();
  }
}

function slapsLegacyAdminLogin(password) {
  return slapsLegacyAdminLocked_(properties => {
    const verifier = slapsLegacyAdminVerifier_(properties);
    if (!verifier) slapsLegacyAdminFail_('Admin sign-in is not configured.', 'admin_unconfigured');
    const state = slapsLegacyAdminRead_(properties, verifier);
    const now = Date.now();
    if (state.retryAfter > now) slapsLegacyAdminFail_('Too many attempts. Try again shortly.', 'rate_limited');
    if (state.retryAfter) {
      state.failures = 0;
      state.retryAfter = 0;
    }
    if (!slapsLegacyAdminPasswordMatches_(password, verifier)) {
      state.failures++;
      if (state.failures >= SLAPS_LEGACY_ADMIN_MAX_FAILURES) state.retryAfter = now + SLAPS_LEGACY_ADMIN_RETRY_MS;
      slapsLegacyAdminSave_(properties, state);
      slapsLegacyAdminFail_('Admin sign-in failed.', 'unauthorised');
    }

    const active = Object.entries(state.sessions).filter(([, session]) => session.expires > now);
    state.sessions = Object.fromEntries(active.slice(-(SLAPS_LEGACY_ADMIN_MAX_SESSIONS - 1)));
    const token = (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '').toLowerCase();
    // Bearer tokens never enter Script Properties or the match spreadsheet.
    state.sessions[slapsLegacyAdminDigest(token)] = {
      id: Utilities.getUuid(), expires: now + SLAPS_LEGACY_ADMIN_SESSION_MS
    };
    state.failures = 0;
    state.retryAfter = 0;
    slapsLegacyAdminSave_(properties, state);
    return { token };
  });
}

function slapsLegacyAdminSession_(token, properties) {
  if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) {
    slapsLegacyAdminFail_('Sign in again as an admin.', 'unauthorised');
  }
  const verifier = slapsLegacyAdminVerifier_(properties);
  if (!verifier) slapsLegacyAdminFail_('Sign in again as an admin.', 'unauthorised');
  const state = slapsLegacyAdminRead_(properties, verifier);
  const key = slapsLegacyAdminDigest(token);
  const session = state.sessions[key];
  if (!Number.isFinite(session?.expires) || session.expires <= Date.now()) {
    slapsLegacyAdminFail_('Sign in again as an admin.', 'unauthorised');
  }
  return { state, key, id: session.id };
}

function slapsLegacyAdminRequire(token) {
  const session = slapsLegacyAdminSession_(token, PropertiesService.getScriptProperties());
  return { id: session.id };
}

function slapsLegacyAdminLogout(token) {
  slapsLegacyAdminLocked_(properties => {
    const { state, key } = slapsLegacyAdminSession_(token, properties);
    delete state.sessions[key];
    slapsLegacyAdminSave_(properties, state);
  });
}
