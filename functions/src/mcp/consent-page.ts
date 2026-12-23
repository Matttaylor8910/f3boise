import {FIREBASE_WEB_CONFIG} from "./config";

export interface ConsentPageParams {
  clientName: string;
  clientId: string;
  redirectUri: string;
  state: string;
  codeChallenge: string;
  codeChallengeMethod: string;
  wantsWrite: boolean;
  resource: string;
  /** Where the page posts his decision. */
  postUrl: string;
  /** Where the page asks who has signed in. */
  whoUrl: string;
}

/**
 * @param {string} value Text for an HTML page
 * @return {string} The text, safe inside markup and attributes
 */
function esc(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;")
    .replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

const STYLE = `
  :root { color-scheme: light dark; --accent: #ff7a3d; --accent-text: #c2470f;
    --bg: #f6f7f9; --surface: #fff; --text: #14181f; --muted: #5b6573;
    --line: rgba(20,24,31,.14); }
  @media (prefers-color-scheme: dark) { :root { --accent-text: #ff8a52;
    --bg: #0b0e13; --surface: #131820; --text: #eef1f5; --muted: #98a2b1;
    --line: rgba(255,255,255,.14); } }
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100vh; display: flex; align-items: center;
    justify-content: center; background: var(--bg); color: var(--text);
    font: 16px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto,
      Helvetica, Arial, sans-serif; }
  .card { width: 100%; max-width: 420px; margin: 16px; padding: 28px;
    background: var(--surface); border: 1px solid var(--line);
    border-radius: 16px; box-shadow: 0 12px 40px -16px rgba(0,0,0,.35); }
  .eyebrow { font-size: 12px; font-weight: 700; letter-spacing: .08em;
    text-transform: uppercase; color: var(--accent-text); }
  h1 { font-size: 22px; line-height: 1.25; margin: 6px 0 10px; }
  p { margin: 0 0 14px; }
  .muted { color: var(--muted); font-size: 14px; }
  label.field { display: block; font-size: 14px; font-weight: 600; }
  input[type=tel], input[type=text] { width: 100%; margin-top: 6px;
    padding: 12px 14px; font: inherit; color: inherit; background: transparent;
    border: 1px solid var(--line); border-radius: 10px; }
  input.code { letter-spacing: .4em; text-align: center; font-size: 22px; }
  input:focus-visible, button:focus-visible { outline: 2px solid var(--accent);
    outline-offset: 2px; }
  button { width: 100%; margin-top: 10px; padding: 13px 16px; font: inherit;
    font-weight: 700; border-radius: 10px; border: 1px solid transparent;
    cursor: pointer; }
  button.primary { background: var(--accent); color: #1a0d05; }
  button.secondary { background: transparent; color: inherit;
    border-color: var(--line); font-weight: 600; }
  button:disabled { opacity: .55; cursor: default; }
  .scope { display: flex; gap: 12px; align-items: flex-start; padding: 12px;
    margin: 10px 0; border: 1px solid var(--line); border-radius: 10px;
    font-size: 15px; }
  .scope input { margin-top: 4px; width: 18px; height: 18px;
    accent-color: var(--accent); }
  .scope.off { opacity: .6; }
  .error { margin-top: 12px; color: #d4322a; font-size: 14px; }
  .hidden { display: none !important; }
  .who { font-weight: 700; }
`;

/**
 * The consent page: sign in the way the app does, with a text code, say who
 * is asking, and let him choose whether it may make changes. It posts his ID
 * token and the untouched authorization request back, and the server decides.
 * @param {ConsentPageParams} p The authorization request
 * @return {string} The page
 */
export function renderConsentPage(p: ConsentPageParams): string {
  const name = esc(p.clientName);
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Connect ${name} to F3 Boise</title>
<style>${STYLE}</style>
</head>
<body>
<main class="card">
  <div class="eyebrow">F3 Boise</div>
  <h1>Connect ${name}</h1>
  <p class="muted">${name} is asking to use F3 Boise as you. It can look
    things up the way you can on f3boise.com. Nothing is shared with anyone
    but ${name}.</p>

  <p class="muted" id="checking">Checking if you're signed in…</p>

  <section id="phoneStep" class="hidden">
    <label class="field">Your phone number
      <input type="tel" id="phone" inputmode="tel" autocomplete="tel"
        placeholder="(208) 555-0123">
    </label>
    <button class="primary" id="sendCode">Text me a code</button>
  </section>

  <section id="codeStep" class="hidden">
    <label class="field">The 6-digit code we texted
      <input type="text" id="code" class="code" inputmode="numeric"
        autocomplete="one-time-code" maxlength="6" placeholder="······">
    </label>
    <button class="primary" id="confirmCode">Sign in</button>
    <button class="secondary" id="changePhone">Use a different number</button>
  </section>

  <section id="notIn" class="hidden">
    <p><strong>That number isn't tied to a PAX yet.</strong></p>
    <p class="muted">F3 Boise is invite only. Ask a man who is already in the
      app to add your number, then come back.</p>
    <button class="secondary" id="notInSwitch">Try another number</button>
  </section>

  <form id="consent" class="hidden" method="POST"
      action="${esc(p.postUrl)}">
    <p>Signed in as <span class="who" id="who"></span>.
      <button type="button" class="secondary" id="switch"
        style="width:auto;margin:0 0 0 6px;padding:4px 10px;font-size:13px">
        Switch</button></p>
    <label class="scope"><input type="checkbox" checked disabled>
      <span><strong>Look things up.</strong> Backblasts, PAX, the Q line-up,
        workouts and stats, the same as the site.</span></label>
    <label class="scope" id="writeBox"><input type="checkbox"
        name="scope_write" id="scope_write" ${p.wantsWrite ? "checked" : ""}>
      <span><strong>Make changes.</strong> Fix backblasts, post preblasts,
        sign men up to Q. Admins only, and posts go to Slack.</span></label>
    <input type="hidden" name="id_token" id="id_token">
    <input type="hidden" name="client_id" value="${esc(p.clientId)}">
    <input type="hidden" name="redirect_uri" value="${esc(p.redirectUri)}">
    <input type="hidden" name="state" value="${esc(p.state)}">
    <input type="hidden" name="code_challenge"
      value="${esc(p.codeChallenge)}">
    <input type="hidden" name="code_challenge_method"
      value="${esc(p.codeChallengeMethod)}">
    <input type="hidden" name="resource" value="${esc(p.resource)}">
    <input type="hidden" name="decision" id="decision" value="allow">
    <button class="primary" type="submit">Allow</button>
    <button class="secondary" type="button" id="deny">Cancel</button>
  </form>

  <div class="error hidden" id="error" role="alert"></div>
  <div id="recaptcha"></div>
</main>
<script src="https://www.gstatic.com/firebasejs/9.23.0/firebase-app-compat.js"></script>
<script src="https://www.gstatic.com/firebasejs/9.23.0/firebase-auth-compat.js"></script>
<script>
(function () {
  var config = ${JSON.stringify(FIREBASE_WEB_CONFIG)};
  var whoUrl = ${JSON.stringify(p.whoUrl)};
  firebase.initializeApp(config);
  var auth = firebase.auth();
  var $ = function (id) { return document.getElementById(id); };
  var confirmation = null;
  var verifier = null;

  function show(step) {
    ['checking', 'phoneStep', 'codeStep', 'notIn', 'consent']
        .forEach(function (id) {
      $(id).classList.toggle('hidden', id !== step);
    });
    $('error').classList.add('hidden');
  }
  function fail(message) {
    $('error').textContent = message;
    $('error').classList.remove('hidden');
  }
  // A US number typed any way a man types it, as E.164
  function e164(raw) {
    var digits = raw.replace(/\\D/g, '');
    if (digits.length === 10) return '+1' + digits;
    if (digits.length === 11 && digits[0] === '1') return '+' + digits;
    return raw.trim().indexOf('+') === 0 ? '+' + digits : '';
  }

  // Whoever is signed in: say who, and offer what he may do
  function greet(user) {
    user.getIdToken().then(function (token) {
      return fetch(whoUrl, {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({id_token: token})
      }).then(function (r) { return r.json(); });
    }).then(function (who) {
      if (!who.member) { show('notIn'); return; }
      $('who').textContent = who.name;
      $('writeBox').classList.toggle('off', !who.isAdmin);
      $('scope_write').disabled = !who.isAdmin;
      if (!who.isAdmin) $('scope_write').checked = false;
      show('consent');
    }).catch(function () {
      show('phoneStep');
      fail('Couldn\\'t check who you are. Try again.');
    });
  }

  auth.onAuthStateChanged(function (user) {
    if (user) greet(user); else show('phoneStep');
  });

  $('sendCode').addEventListener('click', function () {
    var phone = e164($('phone').value);
    if (!phone) { fail('Enter a 10-digit US number.'); return; }
    $('sendCode').disabled = true;
    if (verifier) { try { verifier.clear(); } catch (e) {} }
    $('recaptcha').innerHTML = '<div></div>';
    verifier = new firebase.auth.RecaptchaVerifier(
      $('recaptcha').firstElementChild, {size: 'invisible'});
    auth.signInWithPhoneNumber(phone, verifier).then(function (result) {
      confirmation = result;
      show('codeStep');
      $('code').focus();
    }).catch(function (e) {
      fail(e.code === 'auth/too-many-requests' ?
        'Too many tries. Wait a few minutes.' :
        'Couldn\\'t text that number. Check it and try again.');
    }).then(function () { $('sendCode').disabled = false; });
  });

  $('confirmCode').addEventListener('click', function () {
    var code = $('code').value.replace(/\\D/g, '');
    if (code.length !== 6) { fail('Enter the 6 digits.'); return; }
    $('confirmCode').disabled = true;
    confirmation.confirm(code).catch(function () {
      fail('That code didn\\'t work. Check it and try again.');
    }).then(function () { $('confirmCode').disabled = false; });
  });
  $('code').addEventListener('keydown', function (ev) {
    if (ev.key === 'Enter') $('confirmCode').click();
  });
  $('phone').addEventListener('keydown', function (ev) {
    if (ev.key === 'Enter') $('sendCode').click();
  });

  function toPhone() { show('phoneStep'); }
  function startOver() { auth.signOut().then(toPhone); }
  $('changePhone').addEventListener('click', toPhone);
  $('notInSwitch').addEventListener('click', startOver);
  $('switch').addEventListener('click', startOver);
  $('deny').addEventListener('click', function () {
    $('decision').value = 'deny';
    $('consent').submit();
  });
  $('consent').addEventListener('submit', function (ev) {
    if ($('decision').value === 'deny') return;
    ev.preventDefault();
    if (!auth.currentUser) { show('phoneStep'); return; }
    auth.currentUser.getIdToken(true).then(function (token) {
      $('id_token').value = token;
      $('consent').submit();
    }).catch(function () { fail('Sign in again.'); });
  });
})();
</script>
</body>
</html>`;
}

/**
 * A plain page for an error nobody can fix by trying again.
 * @param {string} title The heading
 * @param {string} message What happened
 * @return {string} The page
 */
export function renderMessagePage(title: string, message: string): string {
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${esc(title)}</title><style>${STYLE}</style></head>
<body><main class="card"><div class="eyebrow">F3 Boise</div>
<h1>${esc(title)}</h1><p>${esc(message)}</p></main></body></html>`;
}
