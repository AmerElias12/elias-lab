/* ============================================================
   Elias Lab Notebook — UI logic
   Reads from the cache (getProtocols(), etc. in data.js) and
   writes through async DB.* mutators. Works in local OR shared
   (Supabase) mode transparently.
   ============================================================ */

// ── REMEMBERED LOGIN EMAILS ────────────────────────────────
// Emails that have signed in on this device (most recent first).
// Only addresses — passwords are never stored.
var LN_EMAILS_KEY = 'elias_ln_known_emails';

function getKnownEmails() {
  try { return JSON.parse(localStorage.getItem(LN_EMAILS_KEY) || '[]'); }
  catch (e) { return []; }
}
function rememberEmail(email) {
  if (!email) return;
  email = email.toLowerCase().trim();
  var list = getKnownEmails().filter(function (e) { return e !== email; });
  list.unshift(email);
  try { localStorage.setItem(LN_EMAILS_KEY, JSON.stringify(list.slice(0, 5))); } catch (e) { }
}
function forgetEmail(email) {
  var list = getKnownEmails().filter(function (e) { return e !== email; });
  try { localStorage.setItem(LN_EMAILS_KEY, JSON.stringify(list)); } catch (e) { }
  renderKnownEmails();
}
function renderKnownEmails() {
  var list = getKnownEmails();
  var dl = document.getElementById('ln-known-emails');
  if (dl) dl.innerHTML = list.map(function (e) { return '<option value="' + esc(e) + '">'; }).join('');

  var chips = document.getElementById('ln-email-chips');
  if (!chips) return;
  if (!list.length) { chips.innerHTML = ''; return; }
  chips.innerHTML = list.map(function (e) {
    return '<span class="ln-email-chip"><button type="button" class="ln-chip-use" onclick="useKnownEmail(\'' + esc(e) + '\')">' + esc(e) + '</button>' +
      '<button type="button" class="ln-chip-x" title="Forget this email" aria-label="Forget ' + esc(e) + '" onclick="forgetEmail(\'' + esc(e) + '\')">×</button></span>';
  }).join('');
}
// Reveal the password field — makes it obvious when the browser has autofilled
// something other than what you meant to type.
function lnTogglePw() {
  var f = document.getElementById('ln-password');
  var b = document.getElementById('ln-pw-toggle');
  if (!f || !b) return;
  var show = f.type === 'password';
  f.type = show ? 'text' : 'password';
  b.textContent = show ? 'Hide' : 'Show';
  b.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
  f.focus();
}

function useKnownEmail(email) {
  var f = document.getElementById('ln-email');
  if (f) f.value = email;
  var pw = document.getElementById('ln-password');
  if (pw) pw.focus();
}

// ── AUTH SCREENS ───────────────────────────────────────────
function showLoginScreen() {
  document.getElementById('ln-login-screen').style.display = 'flex';
  document.getElementById('ln-app').style.display = 'none';
  renderKnownEmails();
  var last = getKnownEmails()[0];
  var f = document.getElementById('ln-email');
  if (last && f && !f.value) f.value = last;
}
function lnMsg(txt, type) {
  var el = document.getElementById('ln-login-msg');
  el.style.display = 'block'; el.className = 'ln-msg ' + type; el.textContent = txt;
}
function lnAuthMode(mode) {
  document.getElementById('ln-signup-fields').style.display = mode === 'signup' ? 'block' : 'none';
  document.getElementById('ln-signin-link').style.display = mode === 'signup' ? 'inline' : 'none';
  document.getElementById('ln-signup-link').style.display = mode === 'signup' ? 'none' : 'inline';
  document.getElementById('ln-primary-btn').textContent = mode === 'signup' ? 'Create Account →' : 'Sign In →';
  document.getElementById('ln-primary-btn').dataset.mode = mode;
  document.getElementById('ln-login-msg').style.display = 'none';
}
async function lnPrimary() {
  var mode = document.getElementById('ln-primary-btn').dataset.mode || 'signin';
  var email = document.getElementById('ln-email').value.trim();
  var pw = document.getElementById('ln-password').value;
  if (!email || !pw) { lnMsg('Please enter email and password.', 'error'); return; }
  if (mode === 'signup') {
    var name = document.getElementById('ln-name').value.trim();
    if (!name) { lnMsg('Please enter your full name.', 'error'); return; }
    lnMsg('Creating account…', 'info');
    var r = await DB.signUp(name, email, pw);
    if (!r.ok) { lnMsg(r.error, 'error'); return; }
    lnMsg('Account created! It is now pending approval by the PI. You will be able to sign in once approved.' + (DB.mode === 'supabase' ? ' Check your email to confirm your address.' : ''), 'success');
    lnAuthMode('signin');
    return;
  }
  lnMsg('Signing in…', 'info');
  var res = await DB.signIn(email, pw);
  if (!res.ok) { lnMsg(res.error, 'error'); return; }
  rememberEmail(email);
  lnShowApp(res.user);
}
async function lnLogout() {
  await DB.signOut();
  // Keep the email so signing back in is one field; clear only the password.
  document.getElementById('ln-password').value = '';
  document.getElementById('ln-login-msg').style.display = 'none';
  showLoginScreen();
}

function lnShowApp(user) {
  document.getElementById('ln-login-screen').style.display = 'none';
  document.getElementById('ln-app').style.display = 'block';
  document.getElementById('ln-sidebar-name').textContent = user.name;
  document.getElementById('ln-welcome-msg').textContent = 'Welcome back, ' + user.name.split(' ').slice(-1)[0] + '!';
  document.getElementById('ln-admin-nav').style.display = user.role === 'admin' ? 'block' : 'none';
  lnLastRefresh = Date.now();
  // A link to an entry (#entry/<id>, e.g. opened in a new tab) goes straight
  // to it; showing the dashboard first would clear that address.
  var target = location.hash;
  // Reopen whatever was open last time *before* showing anything: the first
  // lnShow saves the tab list, which would write over the list being read.
  if (window.LabTabs) LabTabs.boot();
  lnShow('dashboard');
  if (/^#(entry|plasmid)\//.test(target)) { history.replaceState(null, '', target); routeHash(); }
  lnBirthdayGreeting(user);
}

// ── BIRTHDAYS ──────────────────────────────────────────────
/* A day and a month for each member, set by the PI in User Management. No
   year: the notebook needs to know when to say happy birthday, not how old
   anybody is, and what is kept is readable by every member.

   Somebody born on 29 February is celebrated on the 28th in a year that
   has no 29th, rather than once every four years. */
var LN_MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
function lnBirthdays() { return (getInventory().birthdays || []).filter(function (b) { return b && b.userId && b.month && b.day; }); }
function lnBirthdayOf(userId) { return lnBirthdays().filter(function (b) { return b.userId === userId; })[0] || null; }
function lnBirthdayText(b) { return b ? b.day + ' ' + LN_MONTHS[b.month - 1] : ''; }
function lnBirthdaysOn(date) {
  var m = date.getMonth() + 1, d = date.getDate(), y = date.getFullYear();
  var leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
  var users = {};
  getUsers().forEach(function (u) { users[u.id] = u; });
  return lnBirthdays().filter(function (b) {
    if (users[b.userId] && users[b.userId].status !== 'approved') return false;
    return (+b.month === m && +b.day === d) || (!leap && m === 2 && d === 28 && +b.month === 2 && +b.day === 29);
  }).map(function (b) { return { userId: b.userId, name: (users[b.userId] && users[b.userId].name) || b.name || 'a lab member' }; });
}
function lnNameList(names) {
  if (names.length < 2) return names[0] || '';
  return names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1];
}
/* Said once when the notebook opens, on the day. Reloading the page in the
   same tab does not say it again; signing in again does. */
function lnBirthdayGreeting(user) {
  var who = lnBirthdaysOn(new Date());
  var old = document.getElementById('ln-bday');
  if (old) old.remove();
  if (!who.length) return;
  var names = who.map(function (w) { return w.name; });
  var mine = who.some(function (w) { return w.userId === user.id; });
  var welcome = document.getElementById('ln-welcome-msg');
  if (welcome) welcome.textContent += ' \ud83c\udf82 Today is ' + (mine && who.length === 1 ? 'your' : lnNameList(names) + '\u2019s') + ' birthday.';
  var key = 'elias_bday_seen', stamp = new Date().toDateString() + '|' + user.id;
  try { if (sessionStorage.getItem(key) === stamp) return; sessionStorage.setItem(key, stamp); } catch (e) { /* blocked: say it anyway */ }
  var box = document.createElement('div');
  box.id = 'ln-bday';
  box.className = 'ln-bday';
  box.setAttribute('role', 'dialog');
  box.setAttribute('aria-label', 'Happy birthday');
  var others = who.filter(function (w) { return w.userId !== user.id; }).map(function (w) { return w.name; });
  box.innerHTML = '<div class="ln-bday-card">' +
    '<div class="ln-bday-balloons" aria-hidden="true"><span>\ud83c\udf88</span><span>\ud83c\udf89</span><span>\ud83c\udf88</span><span>\ud83c\udf8a</span><span>\ud83c\udf88</span></div>' +
    '<div class="ln-bday-cake" aria-hidden="true">\ud83c\udf82</div>' +
    '<h2>Happy Birthday, ' + esc(lnNameList(names)) + '!</h2>' +
    '<p>' + (mine
      ? 'Wishing you a wonderful day and a great year ahead, from everyone at the Elias Lab.' +
        (others.length ? ' You share today with ' + esc(lnNameList(others)) + '.' : '')
      : 'Today is ' + esc(lnNameList(names)) + '\u2019s birthday. Don\u2019t forget to wish them a happy one!') + '</p>' +
    '<button type="button" class="ln-add-btn" id="ln-bday-close">\ud83c\udf89 Lovely</button></div>';
  function close() { box.remove(); }
  box.addEventListener('click', function (e) { if (e.target === box || e.target.id === 'ln-bday-close') close(); });
  document.body.appendChild(box);
  var btn = document.getElementById('ln-bday-close');
  if (btn) btn.focus();
}
function openBirthdayModal(userId) {
  if (!DB.isAdmin()) return;
  var u = getUsers().filter(function (x) { return x.id === userId; })[0];
  if (!u) return;
  var b = lnBirthdayOf(userId) || {};
  function opts(n, labelOf, chosen) {
    var out = '<option value="">\u2014</option>';
    for (var i = 1; i <= n; i++) out += '<option value="' + i + '"' + (+chosen === i ? ' selected' : '') + '>' + labelOf(i) + '</option>';
    return out;
  }
  document.getElementById('ln-modal-content').innerHTML =
    '<button class="ln-close-btn" onclick="closeModal()">\u00d7</button><h3>Birthday \u2014 ' + esc(u.name) + '</h3>' +
    '<div class="ln-form-grid">' +
      '<div class="ln-form-row"><label>Day</label><select id="bd-day">' + opts(31, function (i) { return i; }, b.day) + '</select></div>' +
      '<div class="ln-form-row"><label>Month</label><select id="bd-month">' + opts(12, function (i) { return LN_MONTHS[i - 1]; }, b.month) + '</select></div>' +
    '</div>' +
    '<div class="hint">Only the day and the month are kept, not the year. On the day, every member sees a happy-birthday message when they open the notebook.</div>' +
    '<div class="ln-modal-actions">' +
      (b.id ? '<button class="ln-modal-cancel" onclick="saveBirthday(\'' + userId + '\', true)">Remove birthday</button>' : '') +
      '<button class="ln-modal-cancel" onclick="closeModal()">Cancel</button>' +
      '<button class="ln-modal-save" onclick="saveBirthday(\'' + userId + '\')">Save</button></div>';
  document.getElementById('ln-modal-bg').classList.add('open');
}
async function saveBirthday(userId, remove) {
  if (!DB.isAdmin()) return;
  var u = getUsers().filter(function (x) { return x.id === userId; })[0];
  var had = lnBirthdayOf(userId);
  try {
    if (remove) { if (had) await DB.removeInventory('birthdays', had.id); }
    else {
      var day = +document.getElementById('bd-day').value, month = +document.getElementById('bd-month').value;
      if (!day || !month) { alert('Choose both a day and a month.'); return; }
      if (day > [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1]) { alert(LN_MONTHS[month - 1] + ' has no day ' + day + '.'); return; }
      await DB.upsertInventory('birthdays', { id: had ? had.id : undefined, userId: userId, name: u ? u.name : '', month: month, day: day });
    }
  } catch (e) { alert('Could not save the birthday: ' + e.message); return; }
  closeModal(); renderAdmin();
}

// ── THE NOTEBOOK AS A PHONE APP ────────────────────────────
/* On a phone the menu is a drawer that slides over the page, opened from
   the bar at the top and closed by choosing something or tapping outside. */
function lnDrawer(open) {
  var shell = document.querySelector('.ln-shell');
  if (shell) shell.classList.toggle('nav-open', !!open);
}
/* Installing. Chrome and Edge hand the page an event it can use to offer
   the install itself; Safari on an iPhone has no such thing, and the only
   way is the Share menu, so there the button explains it. Inside the Wix
   page nothing can be installed at all — it has to be the notebook's own
   address — so that is said too, with the address. */
var lnInstallEvent = null;
window.addEventListener('beforeinstallprompt', function (e) { e.preventDefault(); lnInstallEvent = e; });
window.addEventListener('appinstalled', function () { lnInstallEvent = null; lnInstallButton(); });
function lnIsInstalled() {
  return (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || window.navigator.standalone === true;
}
function lnInstallButton() {
  var btn = document.getElementById('ln-install-btn');
  if (btn) btn.style.display = lnIsInstalled() ? 'none' : '';
}
function lnInstall() {
  lnDrawer(false);
  if (lnInstallEvent) {
    var ev = lnInstallEvent; lnInstallEvent = null;
    ev.prompt();
    return;
  }
  var here = location.origin + location.pathname;
  var framed = false;
  try { framed = window.self !== window.top; } catch (e) { framed = true; }
  document.getElementById('ln-modal-content').innerHTML =
    '<button class="ln-close-btn" onclick="closeModal()">\u00d7</button><h3>\ud83d\udcf1 Install the Lab Notebook on your phone</h3>' +
    (framed ? '<p class="ln-install-warn">You are looking at the notebook inside another page. Open its own address first, then install from there:</p>' : '<p>Open this address in your phone\u2019s browser:</p>') +
    '<input class="ln-install-url" readonly value="' + esc(here) + '" onfocus="this.select()">' +
    '<h4>iPhone or iPad (Safari)</h4><ol><li>Tap the <strong>Share</strong> button (the square with an arrow).</li>' +
      '<li>Choose <strong>Add to Home Screen</strong>.</li><li>Tap <strong>Add</strong>.</li></ol>' +
    '<h4>Android (Chrome)</h4><ol><li>Tap the <strong>\u22ee</strong> menu at the top right.</li>' +
      '<li>Choose <strong>Install app</strong> or <strong>Add to Home screen</strong>.</li><li>Tap <strong>Install</strong>.</li></ol>' +
    '<h4>Computer (Chrome or Edge)</h4><ol><li>Click the install icon at the right end of the address bar.</li></ol>' +
    '<div class="hint">The app opens full screen from its own icon, and signs in the same way as the website. It needs a connection to load the lab\u2019s data.</div>' +
    '<div class="ln-modal-actions"><button class="ln-modal-save" onclick="closeModal()">Done</button></div>';
  document.getElementById('ln-modal-content').className = 'ln-modal ln-install';
  document.getElementById('ln-modal-bg').classList.add('open');
}
(function () {
  function go() { lnInstallButton(); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', go); else go();
  if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator && /^https?:$/.test(location.protocol)) {
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('sw.js').catch(function () { /* not allowed here: the site works without it */ });
    });
  }
})();

// ── SHARED-MODE REFRESH ────────────────────────────────────
// Pull other members' edits whenever the tab comes back into view, and every
// 30 minutes while it stays open (which also renews attachment links before
// they expire). Skipped while a form is open so nothing is redrawn mid-edit.
var lnCurrentSection = 'dashboard';
var lnLastRefresh = 0, lnRefreshing = false;
var LN_REFRESH_MIN_GAP = 30 * 1000;
async function lnRefreshFromServer() {
  if (lnRefreshing || DB.mode !== 'supabase' || !currentUser()) return;
  if (document.visibilityState !== 'visible') return;
  if (Date.now() - lnLastRefresh < LN_REFRESH_MIN_GAP) return;
  if (document.getElementById('ln-modal-bg').classList.contains('open')) return;
  if (lnCurrentSection === 'entry' || lnCurrentSection === 'plasmid') return; // may hold unsaved edits
  lnRefreshing = true;
  try {
    if (await DB.refresh()) { lnLastRefresh = Date.now(); lnRerender(); }
  } catch (e) { /* offline or a transient error: keep showing the cached data */ }
  finally { lnRefreshing = false; }
}
// Redraw the open section, keeping whatever is typed in its search box.
function lnRerender() {
  var s = lnCurrentSection;
  var search = document.querySelector('#ln-' + s + ' .ln-search');
  if (s === 'protocols') renderProtocols(search ? search.value : '');
  else if (s === 'notebooks') renderNotebooks(search ? search.value : '');
  else if (s === 'admin') renderAdmin();
  else lnShow(s);
}
document.addEventListener('visibilitychange', lnRefreshFromServer);
window.addEventListener('focus', lnRefreshFromServer);
setInterval(lnRefreshFromServer, 30 * 60 * 1000);

// ── PRINTING ───────────────────────────────────────────────
/* Every page has a Print button (window.print). Print CSS hides the sidebar,
   buttons and search boxes; this header says what was printed, when, by whom. */
window.addEventListener('beforeprint', function () {
  var head = document.getElementById('ln-print-head');
  if (!head) return;
  var sec = document.querySelector('.ln-section.active');
  var title = sec && sec.id === 'ln-entry' ? (document.getElementById('e-title') || {}).value : (sec && sec.querySelector('h2') ? sec.querySelector('h2').textContent : '');
  var user = currentUser();
  head.textContent = 'Elias Lab \u00b7 Lab Notebook' + (title ? ' \u2014 ' + title : '') + ' \u00b7 printed ' +
    new Date().toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) + (user ? ' by ' + user.name : '');
});

// ── NAVIGATION ─────────────────────────────────────────────
function lnShow(section) {
  // Leaving an edited page no longer loses it: the tab keeps what was typed,
  // and the question is asked when the tab is closed instead. So nothing is
  // confirmed here, and entryDirty survives the move.
  if (section !== 'entry' && section !== 'plasmid' && /^#(entry|plasmid)\//.test(location.hash)) {
    history.replaceState(null, '', location.pathname + location.search);
  }
  // The two item pages are noted by their own render paths, which know the id;
  // keyed on the section alone they would all share one tab.
  if (section !== 'entry' && section !== 'plasmid' && window.LabTabs) LabTabs.noteShow(section);
  lnCurrentSection = section;
  lnDrawer(false);   // on a phone, choosing something puts the menu away
  document.querySelectorAll('.ln-section').forEach(function (s) { s.classList.remove('active'); });
  document.querySelectorAll('.ln-nav-item').forEach(function (n) { n.classList.remove('active'); });
  var sec = document.getElementById('ln-' + section); if (sec) sec.classList.add('active');
  /* The sequence workspace is a screenful in its own right: it asks for the
     shell to be the window rather than as tall as the menu down the side. */
  document.body.classList.toggle('ln-full', section === 'plasmid');
  if (window.plFitShell) window.plFitShell();
  document.querySelectorAll('.ln-nav-item').forEach(function (n) { var oc = n.getAttribute('onclick'), nav = section === 'entry' ? 'notebooks' : section === 'plasmid' ? 'inv-plasmids' : section;
    if (oc && oc.indexOf("'" + nav + "'") >= 0) n.classList.add('active'); });
  if (section === 'dashboard') renderDashboard();
  else if (section === 'protocols') renderProtocols();
  else if (section === 'notebooks') renderNotebooks();
  else if (section === 'presentations') renderPresentations();
  else if (section === 'webapps') renderWebapps();
  else if (section.indexOf('inv-') === 0) showInventoryPage(section.slice(4));
  else if (section === 'boxes') renderBoxes();
  else if (section === 'photos') renderPhotos();
  else if (section === 'finances') renderFinances();
  else if (section === 'admin') { renderAdmin(); refreshAdmin(); }
}
// pull fresh user list (catches new sign-ups), then re-render
async function refreshAdmin() {
  if (!DB.isAdmin()) return;
  try { await DB.refreshUsers(); renderAdmin(); } catch (e) { /* keep cached view */ }
}

// ── DASHBOARD ──────────────────────────────────────────────
/* Each stat card is a category; clicking it opens a breakdown underneath
   (presentations per lab member, protocols per category, ...). One open at
   a time; clicking a row goes to that page, filtered when it has a search. */
var dashOpen = null;
var DASH_INV_CATS = ['enzymes', 'primers', 'plasmids', 'stocks', 'cells', 'kits'];
var DASH_INV_NAMES = { enzymes: 'Restriction Enzymes', primers: 'Primers', plasmids: 'Plasmids', stocks: 'Glycerol Stocks', cells: 'Tissue Culture', kits: 'Kits & Reagents' };

// Count items by a free-text field, merging case and spacing differences.
// Names in `always` (lab members) are listed even with a count of zero.
function dashCountBy(items, field, always) {
  var rows = {}, order = [];
  function row(raw) {
    var name = String(raw || '').trim(), key = name.toLowerCase();
    if (!rows[key]) { rows[key] = { name: name || 'Not specified', query: name, count: 0 }; order.push(key); }
    return rows[key];
  }
  (always || []).forEach(function (n) { if (String(n || '').trim()) row(n); });
  items.forEach(function (it) { row(it[field]).count++; });
  return order.map(function (k) { return rows[k]; })
    // Most first; entries with no name go last whatever their count.
    .sort(function (a, b) { return (!a.query - !b.query) || b.count - a.count || a.name.localeCompare(b.name); });
}
function dashSearch(section, q) {
  lnShow(section);
  var box = document.querySelector('#ln-' + section + ' .ln-search');
  if (box) box.value = q;
  if (section === 'protocols') renderProtocols(q); else renderNotebooks(q);
}
function dashGroups() {
  var members = getApprovedUserNames(), inv = getInventory();
  var notebooks = getNotebooks();
  var active = notebooks.filter(function (n) { return !n.archived; });
  var archived = notebooks.length - active.length;
  return [
    { key: 'protocols', label: 'Protocols', by: 'by category', rows: dashCountBy(getProtocols(), 'category'),
      go: function (r) { dashSearch('protocols', r.query); } },
    { key: 'experiments', label: 'Active Experiments', by: 'by researcher', rows: dashCountBy(active, 'researcher', members),
      note: archived ? archived + ' archived experiment' + (archived === 1 ? '' : 's') + ' not counted' : '',
      go: function (r) { dashSearch('notebooks', r.query); } },
    { key: 'presentations', label: 'Presentations', by: 'by presenter', rows: dashCountBy(getPresentations(), 'presenter', members),
      go: function () { lnShow('presentations'); } },
    { key: 'inventory', label: 'Inventory Items', by: 'by inventory page',
      // Primers live in the Primer Generator, so list them only if the inventory holds any.
      rows: DASH_INV_CATS.filter(function (c) { return c !== 'primers' || (inv.primers || []).length; })
        .map(function (c) { return { name: DASH_INV_NAMES[c], query: c, count: (inv[c] || []).length }; }),
      go: function (r) { lnShow('inv-' + r.query); } }
  ].map(function (grp) {
    grp.total = grp.rows.reduce(function (a, r) { return a + r.count; }, 0);
    return grp;
  });
}
function toggleDash(key) { dashOpen = dashOpen === key ? null : key; renderDashboard(); }
function dashGo(key, i) {
  var grp = dashGroups().filter(function (x) { return x.key === key; })[0];
  if (grp && grp.rows[i] && grp.rows[i].query) grp.go(grp.rows[i]);
}

/* Entries somebody has @-mentioned you in.

   This is what "notify" amounts to without a mail server: the entries that
   name you, read out of the entries themselves. Nothing is stored about it,
   so it cannot say you were mentioned in something that no longer mentions
   you — a notification that outlives its reason is worse than none. */
function renderMentionsPanel() {
  var host = document.getElementById('ln-mentions-panel');
  if (!host) return;
  var me = currentUser();
  var hits = (window.LabMentions && me) ? LabMentions.mentioning(me.id) : [];
  if (!hits.length) { host.innerHTML = ''; host.hidden = true; return; }
  host.hidden = false;
  host.innerHTML = '<div class="ln-mentions-head">● You are mentioned in ' + hits.length +
      ' entr' + (hits.length === 1 ? 'y' : 'ies') + '</div>' +
    hits.slice(-6).reverse().map(function (n) {
      return '<button type="button" class="ln-mentions-row" onclick="openEntry(\'' + esc(n.id) + '\')">' +
        '<span class="ln-mentions-title">' + esc(n.title || 'Untitled entry') + '</span>' +
        '<span class="ln-mentions-meta">' + esc(n.researcher || '') +
        (n.date ? ' · ' + esc(n.date) : '') + '</span></button>';
    }).join('');
}

function renderDashboard() {
  var groups = dashGroups();
  document.getElementById('ln-stats-grid').innerHTML = groups.map(function (grp) {
    var open = dashOpen === grp.key;
    return '<button type="button" class="ln-stat-card' + (open ? ' open' : '') + '" aria-expanded="' + open + '" aria-controls="ln-dash-detail" onclick="toggleDash(\'' + grp.key + '\')">' +
      '<div class="ln-stat-num">' + grp.total + '</div><div class="ln-stat-label">' + grp.label + '</div>' +
      '<div class="ln-stat-by">' + grp.by + ' <span class="ln-stat-chev">' + (open ? '▴' : '▾') + '</span></div></button>';
  }).join('');

  var detail = document.getElementById('ln-dash-detail');
  var grp = groups.filter(function (x) { return x.key === dashOpen; })[0];
  if (!grp) { detail.innerHTML = ''; detail.hidden = true; }
  else {
    var max = grp.rows.reduce(function (m, r) { return Math.max(m, r.count); }, 0) || 1;
    detail.hidden = false;
    detail.innerHTML = '<div class="ln-dash-head"><strong>' + grp.label + '</strong> ' + grp.by + ' · ' + grp.total + ' total</div>' +
      (grp.rows.length ? grp.rows.map(function (r, i) {
        var inner = '<span class="ln-dash-name">' + esc(r.name) + '</span>' +
          '<span class="ln-dash-bar"><span style="width:' + Math.round(r.count / max * 100) + '%"></span></span>' +
          '<span class="ln-dash-count">' + r.count + '</span>';
        return r.query
          ? '<button type="button" class="ln-dash-row" onclick="dashGo(\'' + grp.key + '\',' + i + ')">' + inner + '</button>'
          : '<div class="ln-dash-row">' + inner + '</div>';
      }).join('') : '<div class="ln-empty" style="padding:.5rem 0;">Nothing here yet.</div>') +
      (grp.note ? '<div class="ln-dash-note">' + esc(grp.note) + '</div>' : '');
  }
  renderMentionsPanel();
  var rp = getProtocols().slice(-3).reverse();
  document.getElementById('ln-recent-protocols').innerHTML = rp.length ? rp.map(function (p) { return '<div class="ln-card" style="padding:1rem;margin-bottom:.6rem;"><div class="ln-card-title" style="font-size:14px;">' + esc(p.title) + '</div><div class="ln-card-meta">' + esc(p.category) + ' · ' + esc(p.date) + '</div></div>'; }).join('') : '<div class="ln-empty" style="padding:0;">No protocols yet.</div>';
  var rn = getNotebooks().filter(function (n) { return !n.archived; }).slice(-3).reverse();
  document.getElementById('ln-recent-notebooks').innerHTML = rn.length ? rn.map(function (n) { return '<div class="ln-card" style="padding:1rem;margin-bottom:.6rem;"><div class="ln-card-title" style="font-size:14px;">' + esc(n.title) + '</div><div class="ln-card-meta">' + esc(n.researcher) + ' · ' + esc(n.date) + '</div></div>'; }).join('') : '<div class="ln-empty" style="padding:0;">No experiments yet.</div>';
}

// ── FILE COLLECTION ────────────────────────────────────────
async function collectFiles(inputId) {
  var input = document.getElementById(inputId);
  if (!input || !input.files.length) return [];
  try { return await DB.uploadFiles(input.files); }
  catch (e) { alert(e.message); return null; }
}
function renderAttachments(files) {
  if (!files || !files.length) return '';
  return '<div class="ln-attachments">' + files.map(function (f) {
    if (f.type && f.type.indexOf('image/') === 0) return '<div style="width:100%;margin-top:.5rem;"><div style="font-size:12px;color:#888;margin-bottom:.3rem;">📎 ' + esc(f.name) + '</div><img src="' + f.data + '" class="ln-attachment-thumb" onclick="window.open(\'' + f.data + '\',\'_blank\')"></div>';
    return '<a href="' + f.data + '" download="' + esc(f.name) + '" class="ln-attachment-item">📎 ' + esc(f.name) + '</a>';
  }).join('') + '</div>';
}

// ── PROTOCOLS ──────────────────────────────────────────────
var CAT_COLORS = { 'Molecular Cloning': 'blue', 'Protein Purification': 'teal', 'Cell Culture': 'green', 'PCR & Sequencing': 'purple', 'Flow Cytometry': 'orange', 'NGS': 'blue', 'Western Blot': 'teal', 'Gene Editing': 'orange', 'Other': 'blue' };
function catColor(c) { return CAT_COLORS[c] || 'blue'; }

function renderProtocols(filter) {
  filter = filter || '';
  var protos = getProtocols();
  if (filter) protos = protos.filter(function (p) { return (p.title || '').toLowerCase().indexOf(filter.toLowerCase()) >= 0 || (p.category || '').toLowerCase().indexOf(filter.toLowerCase()) >= 0 || (p.author || '').toLowerCase().indexOf(filter.toLowerCase()) >= 0; });
  var el = document.getElementById('ln-protocols-list');
  if (!protos.length) { el.innerHTML = '<div class="ln-empty">No protocols yet. Click "+ Add Protocol" to get started.</div>'; return; }
  el.innerHTML = protos.slice().reverse().map(function (p) {
    return '<div class="ln-card" data-item-id="' + esc(p.id || '') + '"><div class="ln-card-header"><div><div class="ln-card-title">' + esc(p.title) + '</div>' +
      '<div class="ln-card-meta">📁 ' + esc(p.category) + ' · 👤 ' + esc(p.author) + ' · 📅 ' + esc(p.date) + (p.link ? ' · <a href="' + esc(p.link) + '" target="_blank" style="color:#0d6efd;">External Link ↗</a>' : '') + '</div></div>' +
      '<div class="ln-card-actions"><span class="ln-badge ' + catColor(p.category) + '">' + esc(p.category) + '</span>' +
      '<button class="ln-icon-btn" onclick="viewProtocol(\'' + p.id + '\')">View</button>' +
      '<button class="ln-icon-btn" onclick="openModal(\'protocol\',\'' + p.id + '\')">Edit</button>' +
      '<button class="ln-icon-btn primary" onclick="exportProtocolPDF(\'' + p.id + '\')">PDF</button>' +
      '<button class="ln-icon-btn primary" onclick="exportProtocolWord(\'' + p.id + '\')">DOC</button>' +
      '<button class="ln-icon-btn danger" onclick="deleteProtocol(\'' + p.id + '\')">✕</button></div></div>' +
      (p.summary ? '<div style="font-size:13px;color:#555;line-height:1.6;">' + esc(p.summary).slice(0, 150) + (p.summary.length > 150 ? '…' : '') + '</div>' : '') +
      renderAttachments(p.files) + '</div>';
  }).join('');
}
async function deleteProtocol(id) { if (confirm('Delete this protocol?')) { await DB.remove('protocols', id); renderProtocols(); renderDashboard(); } }

function viewProtocol(id) {
  var p = getProtocols().find(function (x) { return x.id === id; }); if (!p) return;
  var mc = document.getElementById('ln-modal-content');
  mc.innerHTML = '<button class="ln-close-btn" onclick="closeModal()">×</button><h3>' + esc(p.title) + '</h3>' +
    '<div style="font-size:12px;color:#888;margin-bottom:1.5rem;">📁 ' + esc(p.category) + ' · 👤 ' + esc(p.author) + ' · 📅 ' + esc(p.date) + (p.link ? ' · <a href="' + esc(p.link) + '" target="_blank" style="color:#0d6efd;">External Link ↗</a>' : '') + '</div>' +
    (p.summary ? '<p style="color:#555;margin-bottom:1.5rem;line-height:1.7;">' + esc(p.summary) + '</p>' : '') +
    (p.materials ? '<h4 style="margin-bottom:.5rem;">Materials &amp; Reagents</h4><pre style="white-space:pre-wrap;font-size:13px;color:#555;background:#f9f9f9;padding:1rem;border-radius:6px;margin-bottom:1.5rem;">' + esc(p.materials) + '</pre>' : '') +
    (p.steps ? '<h4 style="margin-bottom:.5rem;">Protocol Steps</h4><div class="ln-proto-steps">' + protoStepsHtml(p.steps) + '</div>' : '') +
    (p.notes ? '<h4 style="margin-bottom:.5rem;">Notes &amp; Troubleshooting</h4><pre style="white-space:pre-wrap;font-size:13px;color:#555;background:#f9f9f9;padding:1rem;border-radius:6px;margin-bottom:1.5rem;">' + esc(p.notes) + '</pre>' : '') +
    renderAttachments(p.files) +
    '<div class="ln-modal-actions"><button class="ln-modal-cancel" onclick="closeModal()">Close</button><button class="ln-modal-save" onclick="exportProtocolPDF(\'' + p.id + '\')">Export PDF</button><button class="ln-modal-save" onclick="exportProtocolWord(\'' + p.id + '\')">Export DOC</button></div>';
  document.getElementById('ln-modal-bg').classList.add('open');
  hydrateEntryFiles(mc);       // steps may hold images kept by path
}

async function exportProtocolPDF(id) {
  var p = getProtocols().find(function (x) { return x.id === id; }); if (!p) return;
  var stepsOut = await protoStepsOut(p);
  var win = window.open('', '_blank');
  var imgs = p.files ? p.files.filter(function (f) { return f.type && f.type.indexOf('image/') === 0; }).map(function (f) { return '<img src="' + f.data + '" style="max-width:100%;margin:8px 0;border-radius:4px;">'; }).join('') : '';
  var doc = '<!DOCTYPE html><html><head><title>' + esc(p.title) + '</title>';
  doc += '<style>body{font-family:Arial,sans-serif;max-width:800px;margin:40px auto;color:#333;padding:20px;}h1{color:#064e55;border-bottom:2px solid #064e55;padding-bottom:10px;}h2{color:#064e55;font-size:16px;margin-top:24px;}pre{white-space:pre-wrap;background:#f5f5f5;padding:12px;border-radius:4px;font-size:13px;}td,th{border:1px solid #ddd;padding:8px;}@media print{body{margin:0;}}</style></head><body>';
  doc += '<h1>' + esc(p.title) + '</h1><p><b>Category:</b> ' + esc(p.category) + ' &nbsp;|&nbsp; <b>Author:</b> ' + esc(p.author) + ' &nbsp;|&nbsp; <b>Date:</b> ' + esc(p.date) + '</p>';
  if (p.link) doc += '<p><b>Reference:</b> <a href="' + esc(p.link) + '">' + esc(p.link) + '</a></p>';
  if (p.summary) doc += '<h2>Summary</h2><p>' + esc(p.summary) + '</p>';
  if (p.materials) doc += '<h2>Materials &amp; Reagents</h2><pre>' + esc(p.materials) + '</pre>';
  if (p.steps) doc += '<h2>Protocol Steps</h2>' + stepsOut;
  if (p.notes) doc += '<h2>Notes &amp; Troubleshooting</h2><pre>' + esc(p.notes) + '</pre>';
  if (imgs) doc += '<h2>Attachments</h2>' + imgs;
  doc += '</body></html>';
  win.document.write(doc); win.document.close(); win.focus();
  setTimeout(function () { win.print(); }, 400);
}
async function exportProtocolWord(id) {
  var p = getProtocols().find(function (x) { return x.id === id; }); if (!p) return;
  var stepsOut = await protoStepsOut(p);
  var html = "<html xmlns:o='urn:schemas-microsoft-com:office:office' xmlns:w='urn:schemas-microsoft-com:office:word'><head><meta charset='utf-8'><style>body{font-family:Arial;font-size:12pt;}h1{color:#064e55;}h2{color:#064e55;font-size:14pt;}pre{font-family:Courier New;font-size:10pt;background:#f5f5f5;padding:8pt;}</style></head><body>" +
    '<h1>' + esc(p.title) + '</h1><p><b>Category:</b> ' + esc(p.category) + ' | <b>Author:</b> ' + esc(p.author) + ' | <b>Date:</b> ' + esc(p.date) + '</p>' +
    (p.link ? '<p><b>Reference:</b> ' + esc(p.link) + '</p>' : '') +
    (p.summary ? '<h2>Summary</h2><p>' + esc(p.summary) + '</p>' : '') +
    (p.materials ? '<h2>Materials &amp; Reagents</h2><pre>' + esc(p.materials) + '</pre>' : '') +
    (p.steps ? '<h2>Protocol Steps</h2>' + stepsOut : '') +
    (p.notes ? '<h2>Notes &amp; Troubleshooting</h2><pre>' + esc(p.notes) + '</pre>' : '') +
    '</body></html>';
  saveFile(p.title.replace(/[^a-z0-9]/gi, '_') + '.doc', '\ufeff' + html, 'application/msword');
}
/* Every file the notebook hands over goes through js/save-file.js, which
   knows what to do in a window that is not allowed to download. */
function saveFile(filename, text, type) {
  return window.LabSave.save(filename, text, type);
}

/* ---- importing a folder of protocols at once ----

   Typing twenty protocols in by hand is how a lab ends up with none of them
   written down. scripts/import_protocols.py reads a folder of protocol PDFs
   and writes one .json bundle; this reads that bundle, says what it is about
   to add, and adds it only when told to.

   Nothing is overwritten. A protocol whose title is already here is left
   alone and counted, so running the same bundle twice is safe and so is
   re-running it after adding a few more PDFs to the folder.

   The bundle is a file off disk, so it is checked rather than trusted: only
   the fields a protocol has are read, the category has to be one the form
   offers, and a link has to be http(s) — the cards put it straight into an
   href, where a javascript: URL would run. */
var PROTO_IMPORT_KIND = 'elias-lab-protocols';
var PROTO_FIELDS = ['title', 'category', 'author', 'date', 'link',
                    'summary', 'materials', 'steps', 'notes'];
var PROTO_IMPORT_MAX = 20 * 1024 * 1024;
var protoImportPlan = null;

function protoCategories() {
  // The categories the protocol form offers, which is what CAT_COLORS keys.
  return Object.keys(CAT_COLORS);
}

function cleanProtoLink(v) {
  var s = String(v == null ? '' : v).trim();
  return /^https?:\/\//i.test(s) ? s : '';
}

function cleanProtoRecord(raw) {
  if (!raw || typeof raw !== 'object') return null;
  var title = String(raw.title == null ? '' : raw.title).trim();
  if (!title) return null;
  var cats = protoCategories();
  var out = { title: title };
  PROTO_FIELDS.forEach(function (f) {
    if (f === 'title') return;
    out[f] = String(raw[f] == null ? '' : raw[f]).trim();
  });
  if (cats.indexOf(out.category) < 0) out.category = 'Other';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(out.date)) out.date = '';
  out.link = cleanProtoLink(out.link);
  out.files = [];
  return out;
}

/* new: what will be added. here: a title that already exists. skipped: a row
   with no title at all, which there is nothing useful to do with. */
function buildProtoImportPlan(data) {
  if (!data || data.kind !== PROTO_IMPORT_KIND || !Array.isArray(data.protocols))
    throw new Error('this is not a protocol bundle. Generate one with ' +
                    'scripts/import_protocols.py.');
  var existing = {};
  getProtocols().forEach(function (p) { existing[bulkKey(p.title)] = true; });
  var plan = { new: [], here: [], skipped: 0, references: 0 };
  data.protocols.forEach(function (row) {
    var rec = cleanProtoRecord(row);
    if (!rec) { plan.skipped++; return; }
    var key = bulkKey(rec.title);
    if (existing[key]) { plan.here.push(rec.title); return; }
    existing[key] = true;                       // and not twice from one file
    if (row && row.kind === 'reference') plan.references++;
    plan.new.push(rec);
  });
  return plan;
}

function openProtocolImportModal() {
  protoImportPlan = null;
  document.getElementById('ln-modal-content').innerHTML =
    '<button class="ln-close-btn" onclick="closeModal()">×</button><h3>Import protocols from a file</h3>' +
    '<p class="ln-bulk-intro">A folder of protocol PDFs at once, instead of one protocol at a time.</p>' +
    '<div class="ln-bulk-step"><span class="ln-bulk-num">1</span><div><strong>Make the bundle</strong>' +
      '<div class="hint">On the computer holding the PDFs:<br>' +
      '<code>python3 scripts/import_protocols.py --src &lt;folder&gt; --out ~/protocols-import.json</code><br>' +
      'It prints what it found, and what it left out and why.</div></div></div>' +
    '<div class="ln-bulk-step"><span class="ln-bulk-num">2</span><div><strong>Upload the bundle</strong>' +
      '<div class="hint">You will see what will be added before anything is saved. ' +
      'A protocol whose title is already here is left as it is.</div>' +
      '<input type="file" id="m-proto-file" accept=".json,application/json" onchange="previewProtocolImport(this)"></div></div>' +
    '<div id="ln-bulk-preview"></div>' +
    '<div class="ln-modal-actions"><button class="ln-modal-cancel" onclick="closeModal()">Cancel</button>' +
    '<button class="ln-modal-save" id="ln-bulk-save" disabled onclick="saveProtocolImport()">Add protocols</button></div>';
  document.getElementById('ln-modal-bg').classList.add('open');
}

async function previewProtocolImport(input) {
  var out = document.getElementById('ln-bulk-preview'), btn = document.getElementById('ln-bulk-save');
  protoImportPlan = null; btn.disabled = true; btn.textContent = 'Add protocols';
  var file = input.files && input.files[0];
  if (!file) { out.innerHTML = ''; return; }
  if (file.size > PROTO_IMPORT_MAX) {
    out.innerHTML = '<div class="ln-bulk-note error">That file is ' +
      Math.round(file.size / 1048576) + ' MB, which is far larger than a bundle of ' +
      'protocols should be. Check it is the right file.</div>';
    return;
  }
  out.innerHTML = '<div class="ln-bulk-note">Reading ' + esc(file.name) + '…</div>';
  try {
    protoImportPlan = buildProtoImportPlan(JSON.parse(await file.text()));
  } catch (e) {
    out.innerHTML = '<div class="ln-bulk-note error">Could not read this file: ' +
      esc(e.message) + '</div>';
    return;
  }
  var plan = protoImportPlan, notes = [];
  if (plan.references) notes.push(plan.references + ' of them a supplier’s own ' +
    'document, kept as a pointer rather than a copy');
  if (plan.here.length) notes.push(plan.here.length + ' already here, left alone: ' +
    esc(plan.here.slice(0, 5).join(', ')) + (plan.here.length > 5 ? '…' : ''));
  if (plan.skipped) notes.push(plan.skipped + ' with no title, skipped');
  var byCat = dashCountBy(plan.new, 'category');
  out.innerHTML = '<ul class="ln-bulk-list"><li><strong>' + plan.new.length +
    ' new protocol' + (plan.new.length === 1 ? '' : 's') + '</strong>' +
    (byCat.length ? '<div class="ln-bulk-sub">' + byCat.map(function (r) {
      return esc(r.name) + ': ' + r.count;
    }).join(' · ') + '</div>' : '') +
    (notes.length ? '<div class="ln-bulk-sub">' + notes.join('<br>') + '</div>' : '') +
    '</li></ul>';
  if (plan.new.length) {
    btn.disabled = false;
    btn.textContent = 'Add ' + plan.new.length + ' protocol' + (plan.new.length === 1 ? '' : 's');
  }
}

async function saveProtocolImport() {
  if (!protoImportPlan || !protoImportPlan.new.length) return;
  var btn = document.getElementById('ln-bulk-save'), out = document.getElementById('ln-bulk-preview');
  var items = protoImportPlan.new;
  btn.disabled = true; btn.textContent = 'Adding…';
  var done = 0, error = null;
  for (var i = 0; i < items.length; i++) {
    btn.textContent = 'Adding ' + (i + 1) + ' of ' + items.length + '…';
    try { await DB.upsert('protocols', items[i]); done++; }
    catch (e) { error = items[i].title + ': ' + e.message; break; }
  }
  protoImportPlan = null;
  renderProtocols(); renderDashboard();
  // Whatever happened, say how far it got: the ones already saved are saved,
  // and running the same bundle again will skip them by title.
  out.innerHTML = (done ? '<div class="ln-bulk-note ok">Added ' + done + ' protocol' +
      (done === 1 ? '' : 's') + '.</div>' : '') +
    (error ? '<div class="ln-bulk-note error">Stopped on ' + esc(error) + '</div>' : '');
  btn.textContent = 'Done'; btn.disabled = false; btn.onclick = closeModal;
  document.getElementById('m-proto-file').value = '';
}

// ── THE MENU, FOLDED OR OPEN ───────────────────────────────
/* Remembered per browser: somebody who works with the menu folded wants it
   folded tomorrow. Folded, each item is only its icon, so it is given its
   name as a tooltip. */
function lnApplyNav(collapsed) {
  var shell = document.querySelector('.ln-shell'), btn = document.getElementById('ln-nav-toggle');
  if (!shell || !btn) return;
  shell.classList.toggle('nav-collapsed', collapsed);
  btn.textContent = collapsed ? '»' : '«';
  btn.title = collapsed ? 'Open the menu' : 'Collapse the menu';
  btn.setAttribute('aria-label', btn.title);
  btn.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
  Array.prototype.forEach.call(shell.querySelectorAll('.ln-nav-item'), function (item) {
    if (collapsed) item.title = item.textContent.replace(/\s+/g, ' ').trim().replace(/^\S+\s/, '');
    else item.removeAttribute('title');
  });
  // Whatever is on the page has just been given, or lost, 200px.
  setTimeout(function () { window.dispatchEvent(new Event('resize')); }, 220);
}
function lnToggleNav() {
  var collapsed = !document.querySelector('.ln-shell').classList.contains('nav-collapsed');
  try { localStorage.setItem('elias_ln_nav', collapsed ? '1' : ''); } catch (e) { /* blocked */ }
  lnApplyNav(collapsed);
}
(function () {
  var kept = false;
  try { kept = localStorage.getItem('elias_ln_nav') === '1'; } catch (e) { /* blocked */ }
  function go() { if (kept) lnApplyNav(true); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', go); else go();
})();

// ── EXPERIMENT NOTEBOOKS ───────────────────────────────────
/* One notebook per person. The page used to be a single list of every
   entry anybody had written, newest first, and finding your own work meant
   reading past everyone else's. Now each researcher has a notebook of their
   own, listed down the left like the files in a project, and the entries
   inside it on the right. The notebook an entry belongs to is the
   researcher named on it, which every entry already carries — so nothing
   has to be filed by hand, and entries written before this are already in
   the right place. */
var nbOpen = null;      // the researcher whose notebook is open; '*' is everyone's
var nbNewFor = '';      // who a new entry is for, when started from a notebook
var nbFilter = '';
function nbOwner(n) { return (n.researcher || '').trim() || 'Unassigned'; }
function nbPick(i) {
  var names = nbNames();
  nbOpen = i < 0 ? '*' : names[i];
  renderNotebooks(nbFilter);
}
// Everybody with a notebook: you first, then the rest by name.
function nbNames() {
  var me = (currentUser() || {}).name || '', seen = {}, out = [];
  getNotebooks().forEach(function (n) { var o = nbOwner(n); if (!seen[o]) { seen[o] = true; out.push(o); } });
  out.sort(function (x, y) { return x.localeCompare(y); });
  if (me) out = [me].concat(out.filter(function (x) { return x !== me; }));
  return out;
}
// Used once: the next new entry started some other way is the writer's own.
function nbTakeNewFor() { var who = nbNewFor; nbNewFor = ''; return who; }
function nbNewEntry() {
  nbNewFor = nbOpen && nbOpen !== '*' && nbOpen !== 'Unassigned' ? nbOpen : '';
  openEntry();
}
function renderNotebooks(filter) {
  nbFilter = filter || '';
  var q = nbFilter.toLowerCase();
  var el = document.getElementById('ln-notebooks-list');
  var isAdmin = DB.isAdmin();
  var me = (currentUser() || {}).name || '';
  var all = getNotebooks();
  var names = nbNames();
  if (nbOpen === null || (nbOpen !== '*' && names.indexOf(nbOpen) < 0)) nbOpen = me || names[0] || '*';
  function hit(n) {
    return !q || (n.title || '').toLowerCase().indexOf(q) >= 0 || nbOwner(n).toLowerCase().indexOf(q) >= 0;
  }
  var counts = {};
  all.forEach(function (n) { if (hit(n)) counts[nbOwner(n)] = (counts[nbOwner(n)] || 0) + 1; });
  var total = all.filter(hit).length;

  var tree = '<button type="button" class="nb-file' + (nbOpen === '*' ? ' on' : '') + '" onclick="nbPick(-1)">' +
    '<span class="ic">🗂</span><span class="nm">All notebooks</span><span class="ct">' + total + '</span></button>' +
    '<div class="nb-tree-label">Notebooks</div>' +
    names.map(function (name, i) {
      return '<button type="button" class="nb-file' + (nbOpen === name ? ' on' : '') + '" onclick="nbPick(' + i + ')">' +
        '<span class="ic">📓</span><span class="nm">' + esc(name) + (name === me ? ' <em>(you)</em>' : '') + '</span>' +
        '<span class="ct">' + (counts[name] || 0) + '</span></button>';
    }).join('');

  var shown = all.filter(function (n) { return hit(n) && (nbOpen === '*' || nbOwner(n) === nbOpen); });
  // Newest experiment first; the date is the day it was done, not the day it was typed up.
  shown.sort(function (x, y) { return String(y.date || '').localeCompare(String(x.date || '')); });
  var mine = nbOpen === me;
  var head = '<div class="nb-head"><div><h3>' + (nbOpen === '*' ? 'All notebooks' : esc(nbOpen) + (mine ? ' — your notebook' : '')) + '</h3>' +
    '<p>' + shown.length + ' entr' + (shown.length === 1 ? 'y' : 'ies') + (q ? ' matching “' + esc(nbFilter) + '”' : '') + '</p></div>' +
    '<button class="ln-add-btn" onclick="nbNewEntry()">+ New entry' + (nbOpen !== '*' && !mine ? ' for ' + esc(nbOpen) : '') + '</button></div>';
  var rows = shown.map(function (n) {
    var nFiles = (n.files || []).length;
    return '<div class="nb-entry" style="' + (n.archived ? 'opacity:.65;' : '') + '">' +
      '<button type="button" class="nb-entry-main" onclick="openEntry(\'' + n.id + '\')">' +
        '<span class="ic">📄</span><span class="tx"><span class="ti">' + esc(n.title || 'Untitled') +
          (n.archived ? ' <span class="ln-badge archived">Archived</span>' : '') + '</span>' +
        '<span class="me">' + esc(n.date || 'no date') + (nbOpen === '*' ? ' · ' + esc(nbOwner(n)) : '') +
          (nFiles ? ' · 📎 ' + nFiles : '') +
          (n.hypothesis ? ' · ' + esc(n.hypothesis.slice(0, 90)) + (n.hypothesis.length > 90 ? '…' : '') : '') + '</span></span></button>' +
      '<div class="ln-card-actions">' +
        '<a class="ln-icon-btn" href="#entry/' + n.id + '" target="_blank" rel="noopener" title="Open in a new tab">↗</a>' +
        (isAdmin ? '<button class="ln-icon-btn" onclick="archiveNotebook(\'' + n.id + '\')">' + (n.archived ? 'Restore' : 'Archive') + '</button>' : '') +
        (isAdmin ? '<button class="ln-icon-btn danger" onclick="deleteNotebook(\'' + n.id + '\')">✕ Delete</button>' : '') +
      '</div></div>';
  }).join('');
  var empty = '<div class="ln-empty">' + (q ? 'Nothing here matches that search.'
    : mine ? 'Your notebook is empty. Start it with <strong>+ New entry</strong>.'
    : 'No entries in this notebook yet.') + '</div>';
  el.innerHTML = '<div class="nb-ws"><div class="nb-tree">' + tree + '</div>' +
    '<div class="nb-list">' + head + (rows || empty) + '</div></div>';
}
async function deleteNotebook(id) { if (!DB.isAdmin()) { alert('Only the PI can delete experiments.'); return; } if (confirm('Permanently delete this experiment entry?')) { await DB.remove('notebooks', id); renderNotebooks(); renderDashboard(); } }
async function archiveNotebook(id) { if (!DB.isAdmin()) { alert('Only the PI can archive experiments.'); return; } var n = getNotebooks().find(function (x) { return x.id === id; }); if (n) { n.archived = !n.archived; await DB.upsert('notebooks', n); renderNotebooks(); } }

// ── SAFE HTML ──────────────────────────────────────────────
/* Notebook pages and data tables are HTML that other members' browsers
   render, so every stored or pasted fragment goes through DOMPurify
   (vendor/purify.min.js) with a short allowlist: formatting, lists, tables,
   links and images. Scripts, event handlers, iframes and CSS beyond a few
   text styles are dropped. */
var SAFE_TAGS = ['p', 'br', 'div', 'span', 'h1', 'h2', 'h3', 'h4', 'b', 'strong', 'i', 'em', 'u', 's', 'strike', 'sub', 'sup', 'mark',
  'ul', 'ol', 'li', 'blockquote', 'pre', 'code', 'hr', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'img', 'a'];
var SAFE_CLASSES = { 'ln-checklist': true, 'checked': true, 'ln-calc': true, 'ln-file': true,
  'ln-plate': true, 'ln-tfx': true, 'ln-daymark': true, 'ln-mention': true, 'gone': true };
var SAFE_STYLES = ['color', 'background-color', 'text-align', 'font-weight', 'font-style', 'text-decoration'];
var safeHtmlReady = false;
function safeHtml(html) {
  if (!window.DOMPurify) { var d = document.createElement('div'); d.textContent = String(html || ''); return d.innerHTML; }
  if (!safeHtmlReady) {
    DOMPurify.addHook('uponSanitizeAttribute', function (node, data) {
      if (data.attrName === 'class') data.attrValue = data.attrValue.split(/\s+/).filter(function (c) { return SAFE_CLASSES[c]; }).join(' ');
      if (data.attrName === 'style') data.attrValue = data.attrValue.split(';').filter(function (decl) {
        return SAFE_STYLES.indexOf(decl.split(':')[0].trim().toLowerCase()) >= 0 && !/url\s*\(|expression|@import/i.test(decl);
      }).join(';');
    });
    DOMPurify.addHook('afterSanitizeAttributes', function (node) {
      if (node.tagName === 'A') {
        node.setAttribute('target', '_blank'); node.setAttribute('rel', 'noopener noreferrer');
        // data: links only as downloads (files attached in local mode), never to open.
        if (/^\s*data:/i.test(node.getAttribute('href') || '') && !node.hasAttribute('download')) node.removeAttribute('href');
      }
      // Images: https, or pasted/uploaded data URLs of plain image types only.
      if (node.tagName === 'IMG' && node.hasAttribute('src') && !/^(https:|data:image\/(png|jpe?g|gif|webp);)/i.test(node.getAttribute('src'))) node.removeAttribute('src');
    });
    safeHtmlReady = true;
  }
  return DOMPurify.sanitize(String(html || ''), {
    ALLOWED_TAGS: SAFE_TAGS,
    // data-kind/data-id carry what a mention points at; data-day the date on
    // a divider. All are read back only as an id or a date, never as markup.
    ALLOWED_ATTR: ['href', 'src', 'alt', 'download', 'data-path', 'data-calc', 'data-plate', 'data-tfx',
      'data-day', 'data-kind', 'data-id', 'class', 'style', 'colspan', 'rowspan'],
    ADD_DATA_URI_TAGS: ['a'],
    ALLOW_DATA_ATTR: false
  }).replace(/<img(?![^>]*\b(?:src|data-path)=)[^>]*>/gi, ''); // images whose source was unsafe
}

// Data tables are stored as a <table>'s inner HTML (thead/tbody). Out of a
// table those elements are dropped by the HTML parser, so clean them inside one.
function safeTableHtml(inner) {
  var t = document.createElement('template');
  t.innerHTML = safeHtml('<table>' + String(inner || '') + '</table>');
  var table = t.content.querySelector('table');
  return table ? table.innerHTML : '';
}

// ── EXPERIMENT ENTRY PAGE ──────────────────────────────────
/* An entry opens as its own page, addressed #entry/<id> (#entry/new for a
   new one), so it can also be opened in a separate browser tab. The built-in
   structure comes first; below it is a blank free-form page, like a paper
   notebook, for anything else: notes, checklists, tables, pasted images. */
var ENTRY_FIELDS = [
  ['hypothesis', 'Hypothesis', 'What are you testing and why?'],
  ['methods', 'Materials & Methods', 'Reagents, conditions, protocol used…'],
  ['results', 'Results & Observations', 'Data, observations, gel results…'],
  ['conclusions', 'Conclusions', 'What do the results mean?'],
  ['nextsteps', 'Next Steps', 'Follow-up experiments or actions…']
];
var entryId = null, entryDirty = false;

function viewNotebook(id) { openEntry(id); }
function openEntry(id) {
  var hash = '#entry/' + (id || 'new');
  if (location.hash === hash) routeHash(); else location.hash = hash;
}
// Show the entry named in the address bar, if any.
function routeHash() {
  if (/^#plasmid\//.test(location.hash)) { if (window.routePlasmid) routePlasmid(); return; }
  var m = /^#entry\/(.+)$/.exec(location.hash);
  if (!m || !currentUser()) return;
  var id = m[1] === 'new' ? null : decodeURIComponent(m[1]);
  if (lnCurrentSection === 'entry' && entryId === id && id) return;
  if (!leaveEntryOk()) { history.replaceState(null, '', entryId ? '#entry/' + entryId : '#entry/new'); return; }
  renderEntry(id);
  lnShow('entry');
  // Text boxes can only measure their content once the page is visible.
  document.querySelectorAll('#ln-paper textarea').forEach(autoGrow);
}
window.addEventListener('hashchange', routeHash);

if (window.LabTabs) {
  LabTabs.register('entry', {
    title: function (id, held) {
      if (lnCurrentSection === 'entry' && (entryId || 'new') === id) {
        var live = document.getElementById('e-title');
        if (live && live.value.trim()) return live.value.trim();
      } else if (held && held.values && (held.values['e-title'] || '').trim()) {
        return held.values['e-title'].trim();
      }
      if (!id || id === 'new') return 'New entry';
      var n = getNotebooks().filter(function (x) { return x.id === id; })[0];
      return n ? (n.title || 'Untitled entry') : 'Entry';
    },
    capture: entryCapture,
    restore: entryRestore,
    dirty: function () { return lnCurrentSection === 'entry' && entryDirty; }
  });
}
/* Kept for the paths that still ask, but moving between pages no longer
   loses anything: the tab holds what was typed until it is closed, and that
   is where the question is asked now. */
function leaveEntryOk() { return true; }

/* ---- what an entry tab is holding while it is not on screen ----
   The typed values and the page body, not the saved record — the record is
   redrawn from the data when the tab comes back, and this goes on top. A
   file chosen but not yet uploaded cannot be carried across, so the input is
   deliberately left out rather than half-restored. */
/* A calculation table or a plate keeps its numbers on the element, not in the
   markup — the markup is the form. Writing that state back into the data
   attribute before the page is copied is what lets the copy be rebuilt; the
   innerHTML on its own would come back as a form full of defaults. */
function syncBlockState(root) {
  root.querySelectorAll('.ln-calc').forEach(function (b) {
    if (b._calc) b.setAttribute('data-calc', JSON.stringify(b._calc));
  });
  root.querySelectorAll('.ln-plate').forEach(function (b) {
    if (b._plate) b.setAttribute('data-plate', JSON.stringify(b._plate));
  });
}
function entryCapture() {
  if (lnCurrentSection !== 'entry') return null;
  var body = document.getElementById('e-body');
  if (!body) return null;
  syncBlockState(body);
  var values = {};
  ['e-title', 'e-researcher', 'e-date'].concat(ENTRY_FIELDS.map(function (f) { return 'e-' + f[0]; }))
    .forEach(function (id) {
      var el = document.getElementById(id);
      if (el) values[id] = el.value;
    });
  var main = document.querySelector('.ln-main');
  return { values: values, body: body.innerHTML, dirty: entryDirty,
    protocols: entryProtocols.slice(), scroll: main ? main.scrollTop : 0 };
}
function entryRestore(st) {
  Object.keys(st.values || {}).forEach(function (id) {
    var el = document.getElementById(id);
    if (el) el.value = st.values[id];
  });
  var body = document.getElementById('e-body');
  if (body && typeof st.body === 'string') {
    body.innerHTML = safeHtml(st.body);
    blockHydrate(body);
    hydrateEntryFiles(body);
  }
  if (Array.isArray(st.protocols)) { entryProtocols = st.protocols.slice(); entryProtocolsRefresh(); }
  document.querySelectorAll('#ln-paper textarea').forEach(autoGrow);
  if (st.dirty) markEntryDirty();
  var main = document.querySelector('.ln-main');
  if (main && st.scroll) setTimeout(function () { main.scrollTop = st.scroll; }, 0);
}
window.addEventListener('beforeunload', function (e) {
  if (lnCurrentSection === 'entry' && entryDirty) { e.preventDefault(); e.returnValue = ''; }
});
document.addEventListener('keydown', function (e) {
  if (lnCurrentSection === 'entry' && (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') { e.preventDefault(); saveEntry(); }
});
/* ---- the rich editor, wherever it is ----

   There are two of them now: the notebook page of an experiment entry, and
   the steps of a protocol. They are the same editor with the same toolbar,
   so everything below works on whichever one the caret is in rather than on
   the entry's by name. Nothing else about them differs — a table pasted
   into a protocol is the same table as one pasted into a page. */
var activeEditor = null;
function pageEditor() {
  if (activeEditor && document.body.contains(activeEditor)) return activeEditor;
  return document.getElementById('e-body');
}
/* The handlers a rich editor needs, in one place so the two are wired the
   same way. `dirty` is what to call when something changes: the entry marks
   itself unsaved, while a protocol is a form that is saved by its button. */
function wirePageEditor(editor, dirty) {
  editor._dirty = dirty || function () {};
  editor.addEventListener('focus', function () {
    activeEditor = editor;
    document.execCommand('defaultParagraphSeparator', false, 'p');
  });
  editor.addEventListener('mousedown', function () { activeEditor = editor; });
  editor.addEventListener('click', toggleChecklistItem);
  editor.addEventListener('click', openPageFile);
  editor.addEventListener('paste', editorPaste);
  editor.addEventListener('drop', editorDrop);
  editor.addEventListener('input', function () { editor._dirty(); });
  hydrateEntryFiles(editor);
}
// What an edit means, for whichever editor it happened in.
function editorChanged() {
  var ed = pageEditor();
  if (ed && ed._dirty) ed._dirty(); else markEntryDirty();
}

function markEntryDirty() {
  if (entryDirty) return;
  entryDirty = true;
  var st = document.getElementById('ln-entry-status');
  if (st) { st.textContent = 'Unsaved changes'; st.className = 'ln-entry-status dirty'; }
  if (window.LabTabs) LabTabs.refresh();   // the tab gets its unsaved dot
}
function autoGrow(t) { t.style.height = 'auto'; t.style.height = (t.scrollHeight + 2) + 'px'; }

/* ---- the protocols an entry followed ----

   Kept as ids on the entry, never as titles: a protocol that gets renamed or
   revised should read correctly in every experiment that cited it, and a
   title copied into prose stops being a link the moment it is edited.

   The list lives under Materials & Methods because that is where somebody
   repeating the work looks first. It is the same set of protocols the @
   search offers; this is the version you can see at a glance without reading
   the page. */
var entryProtocols = [];

function entryProtocolsHtml(n) {
  entryProtocols = Array.isArray(n && n.protocols) ? n.protocols.slice() : [];
  return '<div class="ln-proto-used" id="e-protocols">' + entryProtocolsInner() + '</div>';
}
function entryProtocolsInner() {
  var all = (typeof getProtocols === 'function' && getProtocols()) || [];
  var chips = entryProtocols.map(function (pid) {
    var p = all.filter(function (x) { return x.id === pid; })[0];
    return '<span class="ln-proto-chip' + (p ? '' : ' gone') + '">' +
      (p ? '<button type="button" class="ln-proto-open" onclick="viewProtocol(\'' + esc(pid) + '\')">' +
             esc(p.title || 'Untitled protocol') + '</button>'
         : '<span>No longer in the lab’s protocols</span>') +
      '<button type="button" class="ln-proto-x" title="Remove" onclick="entryDropProtocol(\'' + esc(pid) + '\')">×</button>' +
      '</span>';
  }).join('');
  return '<div class="ln-proto-label">Protocols used</div>' +
    '<div class="ln-proto-chips">' + (chips ||
      '<span class="hint">None linked yet — add the protocol you followed.</span>') + '</div>' +
    (all.length
      ? '<select class="ln-proto-add" onchange="entryAddProtocol(this.value);this.value=\'\'">' +
          '<option value="">+ Link a protocol…</option>' +
          all.filter(function (p) { return entryProtocols.indexOf(p.id) < 0; })
             .map(function (p) {
               return '<option value="' + esc(p.id) + '">' + esc(p.title || 'Untitled') +
                 (p.category ? ' — ' + esc(p.category) : '') + '</option>';
             }).join('') + '</select>'
      : '<span class="hint">No protocols in the notebook yet.</span>');
}
function entryProtocolsRefresh() {
  var el = document.getElementById('e-protocols');
  if (el) el.innerHTML = entryProtocolsInner();
}
function entryAddProtocol(id) {
  if (!id || entryProtocols.indexOf(id) >= 0) return;
  entryProtocols.push(id);
  entryProtocolsRefresh();
  markEntryDirty();
}
function entryDropProtocol(id) {
  entryProtocols = entryProtocols.filter(function (x) { return x !== id; });
  entryProtocolsRefresh();
  markEntryDirty();
}

function renderEntry(id) {
  var el = document.getElementById('ln-entry-body');
  var n = id ? getNotebooks().filter(function (x) { return x.id === id; })[0] : null;
  if (id && !n) {
    entryId = null; entryDirty = false;
    el.innerHTML = '<div class="ln-entry-bar"><a href="#" class="ln-back-link" onclick="lnShow(\'notebooks\');return false;">\u2190 Experiment Notebooks</a></div>' +
      '<div class="ln-empty">This entry could not be found. It may have been deleted.</div>';
    return;
  }
  entryId = n ? n.id : null; entryDirty = false;
  var user = currentUser(), today = new Date().toISOString().split('T')[0];
  n = n || {};
  el.innerHTML =
    '<div class="ln-entry-bar">' +
      '<a href="#" class="ln-back-link" onclick="lnShow(\'notebooks\');return false;">\u2190 Experiment Notebooks</a>' +
      '<span id="ln-entry-status" class="ln-entry-status">' + (entryId ? 'Saved' : 'New entry \u2014 not saved yet') + '</span>' +
      '<div class="ln-header-actions">' +
        '<a id="ln-entry-newtab" class="ln-add-btn ghost ln-add-link" href="#entry/' + (entryId || 'new') + '" target="_blank" rel="noopener"' + (entryId ? '' : ' hidden') + '>Open in a browser window \u2197</a>' +
        '<button class="ln-add-btn ghost" onclick="window.print()">\ud83d\udda8 Print</button>' +
        '<button class="ln-add-btn" id="ln-entry-save" onclick="saveEntry()">Save</button>' +
      '</div></div>' +
    '<article class="ln-paper" id="ln-paper">' +
      '<input id="e-title" class="ln-paper-title" placeholder="Untitled experiment" value="' + esc(n.title || '') + '">' +
      '<div class="ln-paper-meta">' +
        '<div class="ln-paper-metaitem"><label>Researcher</label>' + userSelect('e-researcher', n.researcher || (!id && nbTakeNewFor()) || (user ? user.name : '')) + '</div>' +
        '<div class="ln-paper-metaitem"><label>Date</label><input type="date" id="e-date" value="' + esc(n.date || today) + '"></div>' +
        (n.archived ? '<span class="ln-badge archived">Archived</span>' : '') +
      '</div>' +
      ENTRY_FIELDS.map(function (f) {
        // Which protocols were followed belongs with the methods, not buried
        // in the prose: it is the first thing somebody repeating the work
        // looks for, and a named protocol is a link rather than a sentence.
        var after = f[0] === 'methods' ? entryProtocolsHtml(n) : '';
        return '<section class="ln-paper-field"><h3>' + esc(f[1]) + '</h3><textarea id="e-' + f[0] + '" rows="2" placeholder="' + esc(f[2]) + '">' + esc(n[f[0]] || '') + '</textarea>' + after + '</section>';
      }).join('') +
      '<section class="ln-paper-field ln-paper-tables"><h3>Data Tables</h3><div id="ln-tables-editor"></div><button class="tbl-btn" onclick="addTableToEditor()">+ Add Table</button></section>' +
      '<section class="ln-paper-field"><h3>Attachments</h3><div id="e-attachments">' + (renderAttachments(n.files) || '<div class="ln-paper-none">No attachments yet.</div>') + '</div>' +
        '<input type="file" id="e-files" multiple accept="image/*,.pdf,.fcs,.xlsx,.csv,.docx,.pptx"><div class="hint">Files are uploaded when you save.</div></section>' +
      '<section class="ln-paper-page"><h3>Notebook Page</h3>' + editorToolbarHtml('e-body') +
        '<div id="e-body" class="ln-page-editor" contenteditable="true" spellcheck="true" data-placeholder="A blank page \u2014 write freely: notes, observations, plate layouts, checklists, pasted images\u2026"></div>' +
      '</section>' +
    '</article>';

  var editor = document.getElementById('e-body');
  /* A notebook is established on a day, and that day is its first page: a new
     entry opens with the date already written across the top, so the days
     after it are added to something rather than counted from nothing. */
  var startBody = safeHtml(n.body || '');
  if (!entryId && !startBody.trim()) startBody = dayMarkHtml(today) + '<p><br></p>';
  editor.innerHTML = startBody;
  blockHydrate(editor);
  editor.addEventListener('input', calcHandle);
  editor.addEventListener('change', calcHandle);
  editor.addEventListener('click', calcHandle);
  editor.addEventListener('input', LabPlates.handle);
  editor.addEventListener('change', LabPlates.handle);
  editor.addEventListener('click', LabPlates.handle);
  ['input', 'change', 'click'].forEach(function (ev) { editor.addEventListener(ev, LabTransfect.handle); });
  LabMentions.attach(editor);
  wirePageEditor(editor, markEntryDirty);
  initTableEditor();
  loadTablesIntoEditor((n.tables || []).map(function (t) { return { label: t.label, html: safeTableHtml(t.html) }; }));
  var paper = document.getElementById('ln-paper');
  paper.querySelectorAll('textarea').forEach(autoGrow);
  paper.addEventListener('input', function (e) { if (e.target.tagName === 'TEXTAREA') autoGrow(e.target); markEntryDirty(); });
  paper.addEventListener('change', markEntryDirty);
  paper.addEventListener('click', function (e) { if (e.target.closest && e.target.closest('.tbl-btn')) markEntryDirty(); });
  /* Backdating a new entry moves its first day with it — the establishing
     date is one date, not two that can drift apart before the first save. */
  var dateEl = document.getElementById('e-date');
  if (!entryId && dateEl) dateEl.addEventListener('change', function () {
    var marks = editor.querySelectorAll('.ln-daymark[data-day]');
    var iso = String(dateEl.value || '').trim();
    if (marks.length !== 1 || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return;
    marks[0].setAttribute('data-day', iso);
    dayMarkHydrate(editor);
  });
  if (!entryId) setTimeout(function () { document.getElementById('e-title').focus(); }, 50);
  if (window.LabTabs) LabTabs.noteShow('entry', entryId || 'new');
  // Anything this tab was holding when it was last left goes back in now,
  // over the top of what was just drawn from the saved record.
  var held = window.LabTabs && LabTabs.takeState('entry/' + (entryId || 'new'));
  if (held) entryRestore(held);
  // Same reason as in routePlasmid: the strip was drawn while the flags still
  // belonged to the page being left.
  if (window.LabTabs) LabTabs.refresh();
}

// Pages store images and attached files by storage path; give them fresh
// signed links to show or open.
async function hydrateEntryFiles(root) {
  root.querySelectorAll('a.ln-file').forEach(function (a) { a.contentEditable = 'false'; });
  var els = Array.prototype.slice.call(root.querySelectorAll('img[data-path], a[data-path]'));
  if (!els.length) return;
  try {
    var urls = await DB.signPaths(els.map(function (el) { return el.getAttribute('data-path'); }));
    els.forEach(function (el) {
      var u = urls[el.getAttribute('data-path')];
      if (u) el.setAttribute(el.tagName === 'IMG' ? 'src' : 'href', u);
    });
  } catch (e) { /* they stay without a link; the next open retries */ }
}
function entryBodyForSave() {
  var live = document.getElementById('e-body');
  var clone = live.cloneNode(true);
  // Calculation tables and plates: save their state and a plain snapshot, not
  // the form. The clone is in the same order as the live page, so the live
  // state can be matched to it by position.
  var liveCalcs = live.querySelectorAll('.ln-calc'), cloneCalcs = clone.querySelectorAll('.ln-calc');
  Array.prototype.forEach.call(cloneCalcs, function (b, i) { if (liveCalcs[i] && liveCalcs[i]._calc) { b._calc = liveCalcs[i]._calc; calcSnapshot(b); } });
  var livePlates = live.querySelectorAll('.ln-plate'), clonePlates = clone.querySelectorAll('.ln-plate');
  Array.prototype.forEach.call(clonePlates, function (b, i) {
    if (livePlates[i] && livePlates[i]._plate) { b._plate = livePlates[i]._plate; LabPlates.snapshot(b); }
  });
  var liveTfx = live.querySelectorAll('.ln-tfx'), cloneTfx = clone.querySelectorAll('.ln-tfx');
  Array.prototype.forEach.call(cloneTfx, function (b, i) {
    if (liveTfx[i] && liveTfx[i]._tfx) { b._tfx = liveTfx[i]._tfx; LabTransfect.snapshot(b); }
  });
  // A mention keeps only what it points at; the name is drawn again on the
  // way back in, so renaming a plasmid renames every mention of it.
  clone.querySelectorAll('.ln-mention').forEach(function (m) { m.removeAttribute('contenteditable'); });
  clone.querySelectorAll('.ln-daymark').forEach(function (m) { m.removeAttribute('contenteditable'); });
  // Signed links expire, so stored images and files keep only their storage path.
  clone.querySelectorAll('img[data-path]').forEach(function (i) { i.removeAttribute('src'); });
  clone.querySelectorAll('a[data-path]').forEach(function (a) { a.removeAttribute('href'); });
  var html = safeHtml(clone.innerHTML);
  var probe = document.createElement('div'); probe.innerHTML = html;
  return probe.textContent.trim() || probe.querySelector('img,table,hr,ul.ln-checklist,.ln-calc,a.ln-file') ? html : '';
}

async function saveEntry() {
  var titleEl = document.getElementById('e-title');
  var title = (titleEl.value || '').trim();
  if (!title) { alert('Please give the entry a title.'); titleEl.focus(); return; }
  var btn = document.getElementById('ln-entry-save'), st = document.getElementById('ln-entry-status');
  btn.disabled = true; btn.textContent = 'Saving\u2026';
  try {
    var newFiles = await collectFiles('e-files');
    if (newFiles === null) return;
    var ex = entryId ? (getNotebooks().filter(function (x) { return x.id === entryId; })[0] || {}) : {};
    var obj = {
      id: entryId || undefined, title: title, researcher: getSelectOrManual('e-researcher'), date: g('e-date'),
      tables: serializeTables().map(function (t) { return { label: t.label, html: safeTableHtml(t.html) }; }),
      files: (ex.files || []).concat(newFiles), archived: ex.archived || false, body: entryBodyForSave(),
      protocols: entryProtocols.slice()
    };
    ENTRY_FIELDS.forEach(function (f) { obj[f[0]] = document.getElementById('e-' + f[0]).value; });
    var saved = await DB.upsert('notebooks', obj);
    entryId = saved.id; entryDirty = false;
    history.replaceState(null, '', '#entry/' + entryId);
    document.getElementById('e-files').value = '';
    document.getElementById('e-attachments').innerHTML = renderAttachments(saved.files) || '<div class="ln-paper-none">No attachments yet.</div>';
    var nt = document.getElementById('ln-entry-newtab'); nt.href = '#entry/' + entryId; nt.hidden = false;
    st.textContent = 'Saved \u2713 ' + new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    st.className = 'ln-entry-status saved';
  } catch (e) {
    st.textContent = 'Not saved'; st.className = 'ln-entry-status dirty';
    alert('Could not save the entry: ' + e.message);
  } finally {
    btn.disabled = false; btn.textContent = 'Save';
  }
}

// ── NOTEBOOK PAGE EDITOR ───────────────────────────────────
function editorToolbarHtml(forId, slim) {
  forId = forId || 'e-body';
  function b(cmd, label, title) { return '<button type="button" title="' + title + '" onmousedown="event.preventDefault()" onclick="editorCmd(\'' + cmd + '\')">' + label + '</button>'; }
  return '<div class="ln-editor-toolbar" role="toolbar" aria-label="Page formatting">' +
    '<select title="Text style" onchange="editorCmd(\'block\',this.value);this.value=\'\'"><option value="">Text style</option><option value="p">Normal text</option><option value="h2">Heading 1</option><option value="h3">Heading 2</option><option value="h4">Heading 3</option><option value="pre">Code / sequence</option></select>' +
    '<span class="sep"></span>' + b('bold', '<b>B</b>', 'Bold (Ctrl/Cmd+B)') + b('italic', '<i>I</i>', 'Italic (Ctrl/Cmd+I)') + b('underline', '<u>U</u>', 'Underline') + b('strikeThrough', '<s>S</s>', 'Strikethrough') +
    b('highlight', '<mark>H</mark>', 'Highlight') + b('subscript', 'x\u2082', 'Subscript') + b('superscript', 'x\u00b2', 'Superscript') +
    '<span class="sep"></span>' + b('insertUnorderedList', '\u2022 List', 'Bulleted list') + b('insertOrderedList', '1. List', 'Numbered list') + b('checklist', '\u2611 Checklist', 'Checklist') +
    b('quote', '\u275d', 'Quote') + b('insertHorizontalRule', '\u2015', 'Divider line') +
    '<span class="sep"></span>' + b('table', '\u229e Table', 'Insert a table') + b('tableRow', '+ Row', 'Add a row to the table you are in') + b('tableCol', '+ Col', 'Add a column to the table you are in') +
    b('file', '\ud83d\udcce File', 'Attach any file: images appear on the page, other files as a link (you can also paste or drop files)') +
    (slim ? '' :
      '<button type="button" class="ln-calc-btn" title="Insert a ready-made PCR, qPCR, transfection or electroporation table" onmousedown="event.preventDefault()" onclick="openCalcPicker()">\ud83e\uddee Calc table</button>' +
      '<button type="button" class="ln-calc-btn" title="Insert a culture plate you can write in: 1, 6, 12, 24, 48 or 96 wells" onmousedown="event.preventDefault()" onclick="openPlatePicker()">\u25a6 Plate</button>' +
      '<button type="button" class="ln-calc-btn" title="Start a new day on this page: a date and a line" onmousedown="event.preventDefault()" onclick="insertDayMark()">\ud83d\udcc5 New day</button>') +
    '<span class="sep"></span>' + b('removeFormat', 'Clear', 'Clear formatting') + b('undo', '\u21ba Undo', 'Undo (Ctrl/Cmd+Z)') + b('redo', '\u21bb Redo', 'Redo') +
    '<input type="file" id="' + forId + '-file-input" multiple hidden onchange="editorInsertFiles(this.files);this.value=\'\'">' +
    '</div>';
}
function editorSelectionNode() {
  var sel = window.getSelection();
  if (!sel.rangeCount) return null;
  var n = sel.getRangeAt(0).startContainer;
  var editor = pageEditor();
  return editor && editor.contains(n) ? (n.nodeType === 1 ? n : n.parentNode) : null;
}
function editorCmd(cmd, arg) {
  var editor = pageEditor();
  if (!editor) return;
  if (cmd !== 'file') editor.focus();
  var here = editorSelectionNode();
  if (cmd === 'block') { if (arg) document.execCommand('formatBlock', false, '<' + arg + '>'); }
  else if (cmd === 'quote') document.execCommand('formatBlock', false, '<blockquote>');
  else if (cmd === 'highlight') { if (!document.execCommand('hiliteColor', false, '#fff1a8')) document.execCommand('backColor', false, '#fff1a8'); }
  else if (cmd === 'checklist') {
    var ul = here && here.closest('ul');
    if (!ul) { document.execCommand('insertUnorderedList'); ul = (editorSelectionNode() || editor).closest('ul'); }
    if (ul) ul.classList.toggle('ln-checklist');
  }
  else if (cmd === 'table') {
    var cells = function (tag) { return '<tr>' + [0, 1, 2].map(function () { return '<' + tag + '><br></' + tag + '>'; }).join('') + '</tr>'; };
    document.execCommand('insertHTML', false, '<table><thead>' + cells('th') + '</thead><tbody>' + cells('td') + cells('td') + '</tbody></table><p><br></p>');
  }
  else if (cmd === 'tableRow' || cmd === 'tableCol') {
    var cell = here && here.closest('td,th');
    if (!cell) { alert('Click inside a table on the page first.'); return; }
    var table = cell.closest('table');
    if (cmd === 'tableRow') {
      var tr = cell.closest('tr'), row = document.createElement('tr');
      for (var i = 0; i < tr.cells.length; i++) { var td = document.createElement('td'); td.innerHTML = '<br>'; row.appendChild(td); }
      (tr.parentNode.tagName === 'THEAD' ? (table.tBodies[0] || table.createTBody()).insertBefore(row, (table.tBodies[0] || {}).firstChild || null) : tr.parentNode.insertBefore(row, tr.nextSibling));
    } else {
      var col = cell.cellIndex;
      Array.prototype.forEach.call(table.rows, function (r) { var c = document.createElement(r.parentNode.tagName === 'THEAD' ? 'th' : 'td'); c.innerHTML = '<br>'; r.insertBefore(c, r.cells[col + 1] || null); });
    }
  }
  else if (cmd === 'file') { document.getElementById(editor.id + '-file-input').click(); return; }
  else document.execCommand(cmd, false, null);
  editorChanged();
}
function toggleChecklistItem(e) {
  var li = e.target.closest && e.target.closest('ul.ln-checklist > li');
  if (!li) return;
  var box = li.getBoundingClientRect();
  if (e.clientX - box.left > 26) return; // only the checkbox area toggles
  li.classList.toggle('checked');
  editorChanged();
}
// Files go to storage (shared mode) or inline (local mode), then onto the
// page: images as pictures, everything else as a file chip with name and size.
var PAGE_IMAGE_TYPES = /^image\/(png|jpeg|gif|webp)$/;
function fmtBytes(n) { return n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : n >= 1024 ? Math.round(n / 1024) + ' KB' : (n || 0) + ' B'; }
async function editorInsertFiles(files) {
  files = Array.prototype.slice.call(files || []);
  if (!files.length) return;
  var st = document.getElementById('ln-entry-status');
  if (st) st.textContent = 'Uploading ' + (files.length === 1 ? files[0].name : files.length + ' files') + '\u2026';
  try {
    var up = await DB.uploadFiles(files);
    var editor = pageEditor();
    editor.focus();
    document.execCommand('insertHTML', false, up.map(function (f) {
      var path = f.path ? ' data-path="' + esc(f.path) + '"' : '';
      if (PAGE_IMAGE_TYPES.test(f.type)) return '<img src="' + esc(f.data) + '"' + path + ' alt="' + esc(f.name) + '">';
      return '<a class="ln-file" href="' + esc(f.data) + '"' + path + ' download="' + esc(f.name) + '">\ud83d\udcce ' + esc(f.name) + ' \u00b7 ' + fmtBytes(f.size) + '</a>&nbsp;';
    }).join('') + '<p><br></p>');
    editor.querySelectorAll('a.ln-file').forEach(function (a) { a.contentEditable = 'false'; });
    editorChanged();
    if (st && editor.id === 'e-body') { st.textContent = 'Unsaved changes'; st.className = 'ln-entry-status dirty'; }
  } catch (e) { alert(e.message); if (st) st.textContent = 'Unsaved changes'; }
}
// Links don't open on click inside an editable page, so open file chips here.
function openPageFile(e) {
  var a = e.target.closest && e.target.closest('a.ln-file');
  if (!a) return;
  e.preventDefault();
  var href = a.getAttribute('href');
  if (!href) { alert('This file\u2019s link is still loading. Try again in a moment.'); return; }
  var tmp = document.createElement('a');
  tmp.href = href; tmp.rel = 'noopener';
  if (/^data:/i.test(href)) tmp.download = a.getAttribute('download') || 'file'; else tmp.target = '_blank';
  document.body.appendChild(tmp); tmp.click(); document.body.removeChild(tmp);
}
function editorPaste(e) {
  if (e.target.closest && e.target.closest('.ln-calc')) return; // a calc table's own fields
  var cd = e.clipboardData;
  if (!cd) return;
  if (cd.files && cd.files.length) { e.preventDefault(); editorInsertFiles(cd.files); return; }
  var html = cd.getData('text/html');
  if (html) { e.preventDefault(); document.execCommand('insertHTML', false, safeHtml(html)); editorChanged(); }
}
function editorDrop(e) {
  if (e.target.closest && e.target.closest('.ln-calc')) return;
  if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) { e.preventDefault(); editorInsertFiles(e.dataTransfer.files); }
}

// ── CALCULATION TABLES ─────────────────────────────────────
/* Ready-made tables for the notebook page (PCR, qPCR, transfection,
   electroporation). A table is a non-editable block inside the page,
   <div class="ln-calc" data-calc="{state}">, that recalculates as the
   number of samples, replicates, controls, extra % or plate changes.
   The state (which recipe, the inputs and every component row) lives in
   data-calc; on save the block's contents become a plain snapshot table,
   and on open it is rebuilt from the state. Recipes are standard published
   ones; every amount can be edited per entry, and the lab defaults are the
   CALC_TEMPLATES below. */
var CALC_FORMATS = {
  tubes: { label: 'Tubes / strips', wells: 0 },
  '96': { label: '96-well plate', wells: 96 }, '384': { label: '384-well plate', wells: 384 },
  '6': { label: '6-well plate', wells: 6 }, '12': { label: '12-well plate', wells: 12 }, '24': { label: '24-well plate', wells: 24 },
  '10cm': { label: '10 cm dish', wells: 1 }, '15cm': { label: '15 cm dish', wells: 1 },
  lonza20: { label: 'Lonza 20 µL strip well', wells: 0 }, lonza100: { label: 'Lonza 100 µL cuvette', wells: 0 },
  cuv1: { label: '0.1 cm cuvette', wells: 0 }, cuv2: { label: '0.2 cm cuvette', wells: 0 },
  // Kept so a table saved before the lab moved to the 4D-Nucleofector still reads correctly.
  neon10: { label: 'Neon 10 µL tip', wells: 0 }, neon100: { label: 'Neon 100 µL tip', wells: 0 }
};
// kind 'mix': fixed reaction volume, water fills it up, amounts scale with the volume.
// kind 'perwell': amounts per well/reaction depend on the format (per: { format: amount }).
// `well: true` = added to each well/tube separately, not into the master mix.
var CALC_TEMPLATES = {
  hytiger: {
    name: 'PCR — Hy-Tiger XTaq Mix (×2)', source: 'ATZ Labs Hy-Tiger XTaq Mix (×2) #EZ-2031, 25 µL reaction (the insert’s own is 50 µL)',
    kind: 'mix', volume: 25, formats: ['tubes', '96'], format: 'tubes',
    labels: { samples: 'Samples', controls: 'No-template controls', reps: 'Replicates' },
    defaults: { samples: 8, reps: 1, controls: 1, extra: 10 },
    comps: [
      { name: 'Hy-Tiger Mix (×2)', stock: '2X', final: '1X', per: 12.5 },
      { name: 'Forward primer', stock: '10 µM', final: '0.4 µM', per: 1 },
      { name: 'Reverse primer', stock: '10 µM', final: '0.4 µM', per: 1 },
      { name: 'Template DNA', stock: '', final: '1–100 ng', per: 1, well: true },
      { name: 'Nuclease-free water', stock: '', final: '', fill: true }
    ],
    cycling: { label: 'Cycling', source: 'ATZ Labs Hy-Tiger XTaq Mix (×2) #EZ-2031 insert, “Basic PCR Protocol”',
      rows: [
        { step: 'Initial denaturation', temp: '95 °C', time: '3 min', cycles: '1' },
        { step: 'Denaturation', temp: '95 °C', time: '30 s', rep: true, cycles: '25–35' },
        { step: 'Annealing', temp: '55–68 °C', time: '30 s', rep: true },
        { step: 'Extension', temp: '72 °C', time: '2–5 min', rep: true },
        { step: 'Final extension', temp: '72 °C', time: '10 min', cycles: '1' },
        { step: 'Hold', temp: '4 °C', time: '—' }
      ],
      note: 'The insert puts the elongation rate at 1 kb/min, and asks for longer on a complex template — which is where its 2–5 min ' +
        'extension comes from. Anneal about 5 °C below the primer’s Tm, and raise it 1–2 °C at a time if the gel shows extra bands. ' +
        'A template this thin on copies may want 40 cycles.' },
    note: 'Laid out the way a 2× ready mix is used: half the reaction is mix, the rest is primers, template and water. The mix itself is ' +
      '0.4 U/µL XTaq (Taq plus a high-fidelity enzyme), 0.4 mM dNTPs and 4 mM MgSO4, with bromophenol blue, so it loads straight onto a gel. ' +
      'Primers anywhere from 0.1 to 1 µM. Template per 50 µL, so halve these here: human genomic 0.1–1 µg, plasmid 0.5–5 ng, ' +
      'phage 0.1–10 ng, E. coli genomic 10–100 ng. The product is mostly blunt with some 3′-dA, so TA cloning works but is not certain.'
  },
  hytaq: {
    name: 'PCR — Hy-Long Taq mix (×2)', source: 'ATZ Labs Hy-Long Taq mix (×2) #EZ-2061, 50 µL reaction — long and GC-rich templates',
    kind: 'mix', volume: 50, formats: ['tubes', '96'], format: 'tubes',
    labels: { samples: 'Samples', controls: 'No-template controls', reps: 'Replicates' },
    defaults: { samples: 8, reps: 1, controls: 1, extra: 10 },
    comps: [
      { name: 'Hy-Long Taq Mix (×2)', stock: '2X', final: '1X', per: 25 },
      { name: 'Forward primer', stock: '10 µM', final: '0.4 µM', per: 2 },
      { name: 'Reverse primer', stock: '10 µM', final: '0.4 µM', per: 2 },
      { name: 'PCR Enhancer (optimise, 4–16 µL)', stock: '', final: '', per: 4 },
      { name: 'Template DNA', stock: '', final: '10 pg–1 µg', per: 1, well: true },
      { name: 'Nuclease-free water', stock: '', final: '', fill: true }
    ],
    cycling: { label: 'Cycling', source: 'ATZ Labs Hy-Long Taq mix (×2) #EZ-2061 insert, “Basic PCR Protocol”',
      rows: [
        { step: 'Initial denaturation', temp: '94 °C', time: '3 min', cycles: '1' },
        { step: 'Denaturation', temp: '94 °C', time: '30 s', rep: true, cycles: '25–35' },
        { step: 'Annealing', temp: '55–68 °C', time: '30 s', rep: true },
        { step: 'Extension', temp: '72 °C', time: '1–10 min', rep: true },
        { step: 'Final extension', temp: '72 °C', time: '10 min', cycles: '1' },
        { step: 'Hold', temp: '4 °C', time: '—' }
      ],
      note: 'The extension is as long as the amplicon needs — this is the mix for 10 kb and up. The insert allows 1–5 min at 95 °C for the ' +
        'first denaturation on a GC-rich template, and up to 3–4 min of denaturation per cycle on a very GC-rich one. Anneal about 5 °C ' +
        'below the primer’s Tm; 40 cycles if the template is thin.' },
    note: 'The mix for a long or awkward amplicon: Taq blended with a high-fidelity enzyme, at 0.25 U/µL with 0.4 mM dNTPs and 3.2 mM MgCl2, ' +
      'good for 20 kb from phage DNA and up to 40 kb by the maker’s own account. The PCR Enhancer that comes with the kit is the part to ' +
      'optimise — anywhere from 4 to 16 µL in a 50 µL reaction, depending on the template. Template per 50 µL: human genomic 0.1–1 µg, ' +
      'plasmid 0.5–5 ng, phage 0.1–10 ng, E. coli genomic 10–100 ng. The product carries 3′-dA overhangs, so it goes straight into TA cloning.'
  },
  kapa: {
    name: 'PCR — KAPA HiFi HotStart ReadyMix', source: 'Roche KAPA HiFi HotStart ReadyMix (2X), 25 µL reaction',
    kind: 'mix', volume: 25, formats: ['tubes', '96'], format: 'tubes',
    labels: { samples: 'Samples', controls: 'No-template controls', reps: 'Replicates' },
    defaults: { samples: 8, reps: 1, controls: 1, extra: 10 },
    comps: [
      { name: 'KAPA HiFi HotStart ReadyMix (2X)', stock: '2X', final: '1X', per: 12.5 },
      { name: 'Forward primer', stock: '10 µM', final: '0.3 µM', per: 0.75 },
      { name: 'Reverse primer', stock: '10 µM', final: '0.3 µM', per: 0.75 },
      { name: 'Template DNA', stock: '', final: '10–100 ng genomic, 0.1–1 ng plasmid', per: 1, well: true },
      { name: 'Nuclease-free water', stock: '', final: '', fill: true }
    ],
    cycling: { label: 'Cycling', source: 'Roche KAPA HiFi HotStart ReadyMix PCR Kit technical data sheet v14.22, standard PCR protocol',
      rows: [
        { step: 'Initial denaturation', temp: '95 °C', time: '3 min (5 min above 70% GC)', cycles: '1' },
        { step: 'Denaturation', temp: '98 °C', time: '20 s', rep: true, cycles: '15–35' },
        { step: 'Annealing', temp: '60–75 °C', time: '15 s', rep: true },
        { step: 'Extension', temp: '72 °C', time: '15–60 s/kb', rep: true },
        { step: 'Final extension', temp: '72 °C', time: '1 min/kb', cycles: '1' }
      ],
      note: 'The high salt in this buffer raises the annealing temperature: run a 60–72 °C gradient for a new pair, or anneal at 65 °C as a ' +
        'first approach. 15 s of extension per cycle is enough up to 1 kb, 30–60 s/kb beyond it. Primers whose optimum is 68 °C or higher ' +
        'can go two-step, at 68–75 °C for 30 s/kb. For the highest fidelity stay at 25 cycles or fewer.' },
    note: 'Set these reactions up on ice: at room temperature the enzyme’s proofreading activity chews through the primers. The mix carries ' +
      '0.3 mM of each dNTP, 2.5 mM MgCl2 and 0.5 U of enzyme per 25 µL. 0.3 µM of each primer; template per 25 µL is 10–100 ng of ' +
      'genomic DNA or 0.1–1 ng of something simpler like a plasmid — excess template chelates the Mg2+. GC-rich amplicons take 5% DMSO ' +
      'or 1 M betaine. The product is blunt, so TA cloning needs A-tailing with Taq after a clean-up.'
  },
  taq: {
    name: 'PCR — Taq 2× Master Mix', source: 'NEB Taq 2X Master Mix (M0270), 25 µL reaction',
    kind: 'mix', volume: 25, formats: ['tubes', '96'], format: 'tubes',
    labels: { samples: 'Samples', controls: 'No-template controls', reps: 'Replicates' },
    defaults: { samples: 8, reps: 1, controls: 1, extra: 10 },
    comps: [
      { name: 'Taq 2X Master Mix', stock: '2X', final: '1X', per: 12.5 },
      { name: 'Forward primer', stock: '10 µM', final: '0.2 µM', per: 0.5 },
      { name: 'Reverse primer', stock: '10 µM', final: '0.2 µM', per: 0.5 },
      { name: 'Template DNA', stock: '', final: '< 1 µg', per: 1, well: true },
      { name: 'Nuclease-free water', stock: '', final: '', fill: true }
    ],
    cycling: { label: 'Cycling', source: 'NEB Taq 2X Master Mix (M0270) product protocol',
      rows: [
        { step: 'Initial denaturation', temp: '95 °C', time: '30 s', cycles: '1' },
        { step: 'Denaturation', temp: '95 °C', time: '15–30 s', rep: true, cycles: '30' },
        { step: 'Annealing', temp: '45–68 °C', time: '15–60 s', rep: true },
        { step: 'Extension', temp: '68 °C', time: '1 min/kb', rep: true },
        { step: 'Final extension', temp: '68 °C', time: '5 min', cycles: '1' },
        { step: 'Hold', temp: '4–10 °C', time: '—' }
      ] },
    note: 'Extension at 68 °C rather than 72 °C is deliberate — it is what NEB’s buffer asks for — and the annealing step takes ' +
      'almost any temperature from 45 to 68 °C. Taq leaves A overhangs, which suits TA cloning and rules out blunt ligation.'
  },
  phusion: {
    name: 'PCR — Phusion Hot Start II (HF)', source: 'Thermo Scientific Phusion Hot Start II High-Fidelity DNA Polymerase (#F-549), 50 µL reaction',
    kind: 'mix', volume: 50, formats: ['tubes', '96'], format: 'tubes',
    labels: { samples: 'Samples', controls: 'No-template controls', reps: 'Replicates' },
    defaults: { samples: 8, reps: 1, controls: 1, extra: 10 },
    comps: [
      { name: '5X Phusion HF Buffer', stock: '5X', final: '1X', per: 10 },
      { name: 'dNTPs', stock: '10 mM each', final: '200 µM each', per: 1 },
      { name: 'Forward primer', stock: '10 µM', final: '0.5 µM', per: 2.5 },
      { name: 'Reverse primer', stock: '10 µM', final: '0.5 µM', per: 2.5 },
      { name: 'DMSO (GC-rich amplicons only)', stock: '100%', final: '3%', per: 1.5 },
      { name: 'Phusion Hot Start II DNA Polymerase', stock: '2 U/µL', final: '0.02 U/µL', per: 0.5 },
      { name: 'Template DNA', stock: '', final: 'titrate', per: 1, well: true },
      { name: 'Nuclease-free water', stock: '', final: '', fill: true }
    ],
    cycling: { label: 'Cycling', source: 'Thermo Scientific user guide MAN0012401 Rev. C.00, Table 2 (3-step protocol)',
      rows: [
        { step: 'Initial denaturation', temp: '98 °C', time: '30 s (up to 3 min)', cycles: '1' },
        { step: 'Denaturation', temp: '98 °C', time: '5–10 s', rep: true, cycles: '25–35' },
        { step: 'Annealing', temp: 'see the Tm calculator', time: '10–30 s', rep: true },
        { step: 'Extension', temp: '72 °C', time: '15–30 s/kb', rep: true },
        { step: 'Final extension', temp: '72 °C', time: '5–10 min', cycles: '1' },
        { step: 'Hold', temp: '4 °C', time: '—' }
      ],
      note: 'Extension: 15 s/kb for plasmid and other low-complexity DNA, 30 s/kb for genomic DNA, up to 40 s/kb for some cDNA — never ' +
        'more than 1 min/kb. The annealing temperature is not the one a Taq protocol would use: take it from Thermo’s Tm calculator ' +
        '(thermofisher.com/tmcalculator) and run a gradient for a new pair, up to the extension temperature. Primers with a Tm of 69 °C ' +
        'or more (>20 nt), or 72 °C or more (≤20 nt), go in a 2-step protocol instead: 98 °C 5–10 s, then 72 °C 15–30 s/kb, 25–35 cycles.' },
    note: 'The maker’s own 50 µL reaction, in its order: water, buffer, dNTPs, primers, template, DMSO, enzyme. No setting up on ice and ' +
      'no activation step. The 0.5 µL of enzyme is 1 U per 50 µL, which is the usual amount (0.5–2 U; never over 2 U per 50 µL, ' +
      'especially above 5 kb). HF buffer is the default; GC buffer is for GC-rich or structured templates. DMSO belongs only in GC-rich ' +
      'amplicons — leave the row at 0 otherwise, and out of amplicons over 20 kb. Both buffers already carry 7.5 mM MgCl2. 200 µM of each ' +
      'dNTP, never dUTP. The manual gives no template amount, so titrate it. Phusion leaves blunt ends: blunt cloning, not TA.'
  },
  qpcr: {
    name: 'qRT-PCR — SYBR Green', source: '2X SYBR Green qPCR master mix (e.g. PowerUp, Luna, iTaq); 20 µL in 96-well, 10 µL in 384-well',
    kind: 'mix', volume: 20, volumeByFormat: { '96': 20, '384': 10 }, formats: ['96', '384'], format: '96', targets: true,
    labels: { samples: 'Samples (cDNA)', controls: 'NTC per target', reps: 'Technical replicates', targets: 'Targets (primer pairs)' },
    defaults: { samples: 6, reps: 3, controls: 1, extra: 10, targets: 2 },
    comps: [
      { name: '2X SYBR Green master mix', stock: '2X', final: '1X', per: 10 },
      { name: 'Forward primer', stock: '10 µM', final: '400 nM', per: 0.8 },
      { name: 'Reverse primer', stock: '10 µM', final: '400 nM', per: 0.8 },
      { name: 'cDNA (diluted)', stock: '', final: '', per: 2, well: true },
      { name: 'Nuclease-free water', stock: '', final: '', fill: true }
    ],
    cycling: { label: 'Cycling', unverified: true,
      source: 'Thermo PowerUp SYBR Green, standard mode (MAN0028468) — say which mix the lab uses and this becomes its own programme',
      rows: [
        { step: 'UDG activation (PowerUp only)', temp: '50 °C', time: '2 min', cycles: '1' },
        { step: 'Polymerase activation', temp: '95 °C', time: '2 min', cycles: '1' },
        { step: 'Denaturation', temp: '95 °C', time: '15 s', rep: true, cycles: '40' },
        { step: 'Annealing / extension', temp: '60 °C', time: '1 min', rep: true },
        { step: 'Melt curve', temp: '60 → 95 °C', time: 'instrument default' }
      ],
      note: 'Standard mode, which is the one to use for genomic DNA templates. Other mixes differ: Luna and iTaq have no UDG hold, ' +
        'and fast mode shortens the cycle to 95 °C 1–3 s and 60 °C 30 s depending on the instrument.' },
    note: 'One master mix per target (primer pair). Dispense the mix, then add cDNA (water for NTC). Include a reference gene among the targets.'
  },
  jetoptimus: {
    name: 'Transfection — jetOPTIMUS', source: 'Polyplus jetOPTIMUS DNA transfection reagent, amounts per well',
    kind: 'perwell', formats: ['96', '24', '12', '6', '10cm'], format: '24',
    labels: { samples: 'Conditions', controls: 'Mock / control wells', reps: 'Replicate wells' },
    defaults: { samples: 3, reps: 3, controls: 1, extra: 10 },
    comps: [
      { name: 'jetOPTIMUS buffer', unit: 'µL', per: { '96': 10, '24': 50, '12': 100, '6': 200, '10cm': 1000 } },
      { name: 'Plasmid DNA', unit: 'µg', per: { '96': 0.1, '24': 0.5, '12': 1, '6': 2, '10cm': 10 } },
      { name: 'jetOPTIMUS reagent', unit: 'µL', per: { '96': 0.1, '24': 0.5, '12': 1, '6': 2, '10cm': 10 } },
      { name: 'Growth medium already in the well', unit: 'µL', per: { '96': 100, '24': 500, '12': 1000, '6': 2000, '10cm': 10000 } }
    ],
    cycling: { label: 'Timing', source: 'Polyplus jetOPTIMUS protocol', heads: ['Step', 'Where', 'Time'],
      rows: [
        { step: 'Dilute the DNA in jetOPTIMUS buffer, vortex', temp: 'Room temperature', time: '—' },
        { step: 'Add the jetOPTIMUS reagent, vortex', temp: 'Room temperature', time: '10 s' },
        { step: 'Leave the complexes to form', temp: 'Room temperature', time: '10 min' },
        { step: 'Add dropwise onto the cells, rock the plate', temp: '37 °C incubator', time: '—' },
        { step: 'Read out — no medium change needed', temp: '37 °C incubator', time: '24–48 h' }
      ] },
    note: 'Dilute the DNA in jetOPTIMUS buffer — the kit\u2019s own buffer, not Opti-MEM — and vortex. Add the reagent, vortex 10 s, ' +
      'leave 10 min at room temperature, then add dropwise onto the cells and rock the plate. One µL of reagent per µg of DNA is the ' +
      'starting point; Polyplus suggests trying up to 1.5 µL per µg, and 0.5× to 1.5× the DNA. No medium change is needed.'
  },
  lonza4d: {
    name: 'Electroporation — Lonza 4D-Nucleofector', source: 'Lonza 4D-Nucleofector, 20 µL Nucleocuvette strip or 100 µL Nucleocuvette',
    kind: 'perwell', formats: ['lonza20', 'lonza100'], format: 'lonza20',
    labels: { samples: 'Conditions', controls: 'Controls (no DNA)', reps: 'Replicates' },
    defaults: { samples: 3, reps: 2, controls: 1, extra: 10 },
    comps: [
      { name: 'Cells', unit: 'cells', per: { lonza20: 200000, lonza100: 1000000 } },
      { name: 'Nucleofector Solution', unit: 'µL', per: { lonza20: 16.4, lonza100: 82 } },
      { name: 'Supplement 1', unit: 'µL', per: { lonza20: 3.6, lonza100: 18 } },
      { name: 'Plasmid DNA', unit: 'µg', per: { lonza20: 1, lonza100: 5 } },
      { name: 'Pre-warmed medium, no antibiotics (receiving well)', unit: 'µL', per: { lonza20: 500, lonza100: 2000 } }
    ],
    cycling: { label: 'Programme', missing: true,
      source: 'Lonza\u2019s Cell Line and Primary Cell database — the solution (SF, SE, SG, P1–P5) and the pulse programme are ' +
        'specific to the cell line, so there is no one programme to print here. Look your line up and write the programme code on the page.' },
    note: 'Solution and supplement go together 82 : 18 before use, which is what the two rows add up to. Keep the DNA under a tenth of ' +
      'the volume: at most 2 µL in a 20 µL strip well, 10 µL in a 100 µL cuvette. Which solution (SF, SE, SG, P1–P5) and which pulse ' +
      'programme are cell-type specific — take both from Lonza\u2019s database for your cell line. Add pre-warmed medium straight after ' +
      'the pulse and move the cells with the pipettes supplied, not a tip.'
  },
  heatshock: {
    name: 'Transformation — heat shock', source: 'Chemically competent E. coli, 42 °C heat shock',
    kind: 'perwell', formats: ['tubes'], format: 'tubes',
    labels: { samples: 'Transformations', controls: 'Controls (no DNA / uncut plasmid)', reps: 'Replicates' },
    defaults: { samples: 4, reps: 1, controls: 2, extra: 0 },
    comps: [
      { name: 'Chemically competent cells', unit: 'µL', per: 50 },
      { name: 'DNA (1–100 ng plasmid, or 1–5 µL of a ligation)', unit: 'µL', per: 2 },
      { name: 'SOC or LB recovery medium', unit: 'µL', per: 950 }
    ],
    cycling: { label: 'Programme', source: 'Standard chemically-competent protocol (NEB / Thermo inserts agree on these times)',
      rows: [
        { step: 'Thaw the cells, add the DNA, mix by flicking', temp: 'On ice', time: '—' },
        { step: 'Stand', temp: 'On ice', time: '30 min' },
        { step: 'Heat shock', temp: '42 °C', time: '45 s (30 s for high-efficiency cells)' },
        { step: 'Back on ice', temp: 'On ice', time: '2 min' },
        { step: 'Add the recovery medium, shake at 250 rpm', temp: '37 °C', time: '1 h' },
        { step: 'Plate 50–200 µL', temp: '37 °C', time: 'overnight' }
      ],
      note: 'The recovery hour can be skipped for ampicillin, but not for kanamycin or chloramphenicol.' },
    note: 'Mix by flicking, never by pipetting. The two controls worth running every time are a tube with no DNA and a tube with an ' +
      'uncut plasmid.'
  },
  ecoli: {
    name: 'Electroporation — E. coli', source: 'Electrocompetent E. coli, standard cuvette protocol',
    kind: 'perwell', formats: ['cuv1', 'cuv2'], format: 'cuv1',
    labels: { samples: 'Transformations', controls: 'Controls (no DNA / pUC19)', reps: 'Replicates' },
    defaults: { samples: 4, reps: 1, controls: 1, extra: 0 },
    comps: [
      { name: 'Electrocompetent cells', unit: 'µL', per: { cuv1: 50, cuv2: 80 } },
      { name: 'DNA (1–10 ng plasmid, or ≤ 2 µL desalted ligation)', unit: 'µL', per: { cuv1: 1, cuv2: 2 } },
      { name: 'SOC recovery medium', unit: 'µL', per: { cuv1: 950, cuv2: 920 } }
    ],
    cycling: { label: 'Pulse settings', source: 'Standard electrocompetent E. coli protocol', heads: ['Step', 'Voltage', 'Settings'],
      rows: [
        { step: 'Pulse — 0.1 cm cuvette', temp: '1.8 kV', time: '200 Ω, 25 µF' },
        { step: 'Pulse — 0.2 cm cuvette', temp: '2.5 kV', time: '200 Ω, 25 µF' },
        { step: 'Add SOC immediately, shake at 250 rpm', temp: '37 °C', time: '1 h' },
        { step: 'Plate', temp: '37 °C', time: 'overnight' }
      ] },
    note: 'Keep the cells and the cuvettes on ice until the pulse, and have the SOC open and ready: the delay between the pulse and the ' +
      'medium is what costs colonies. A time constant well under 5 ms usually means salt in the DNA.'
  }
};
var CALC_ORDER = ['hytiger', 'hytaq', 'kapa', 'taq', 'phusion', 'qpcr', 'jetoptimus', 'lonza4d', 'heatshock', 'ecoli'];

function calcNum(v, d) { var n = parseFloat(v); return isFinite(n) ? n : (d || 0); }

/* ---- the lab's own tables ----

   The recipes above are the ones the lab uses most, written into the page.
   Anything else somebody needs — a ligation, a digest, a staining mix — is
   added from the picker and kept in the shared inventory, so a table one
   person writes down is in everybody's picker from then on. Same shape as
   the built-in ones, so everything below treats them alike. */
var CALC_LABELS = { samples: 'Samples', controls: 'Controls', reps: 'Replicates', targets: 'Targets' };
function calcCustom() { return getInventory().calctables || []; }
function calcTplFromRow(r) {
  var kind = r.kind === 'mix' ? 'mix' : 'perwell';
  var formats = (Array.isArray(r.formats) ? r.formats : []).filter(function (f) { return CALC_FORMATS[f]; });
  if (!formats.length) formats = kind === 'mix' ? ['tubes', '96'] : ['tubes', '96', '24', '12', '6', '10cm'];
  return {
    name: r.name || 'Calculation table', source: r.source || 'Added by the lab', custom: true, id: r.id,
    kind: kind, volume: kind === 'mix' ? Math.max(1, calcNum(r.volume, 25)) : 0,
    formats: formats, format: formats[0], labels: CALC_LABELS,
    defaults: { samples: 4, reps: 1, controls: 1, extra: 10 },
    cycling: String(r.cycling || '').trim() ? { label: 'Cycling', source: 'Written down with the table', text: String(r.cycling).trim() } : null,
    comps: (Array.isArray(r.comps) ? r.comps : []).map(function (c) {
      return { name: c.name || '', stock: c.stock || '', final: c.final || '', unit: c.unit || 'µL',
        per: calcNum(c.per), well: !!c.well, fill: !!c.fill };
    }),
    note: r.note || ''
  };
}
function calcTpl(t) {
  if (CALC_TEMPLATES[t]) return CALC_TEMPLATES[t];
  var row = calcCustom().filter(function (x) { return x.id === t; })[0];
  return row ? calcTplFromRow(row) : null;
}
/* A table whose recipe has gone — a lab table somebody removed. The page
   kept every amount, so the block goes on working; only the name and the
   notes are lost, which beats the block disappearing out of an entry. */
function calcStub(st) {
  var f = CALC_FORMATS[st && st.format] ? st.format : 'tubes';
  return { name: 'Calculation table', source: 'The recipe this came from is no longer in the list', missing: true,
    kind: calcNum(st && st.volume) > 0 ? 'mix' : 'perwell', volume: calcNum(st && st.volume),
    formats: [f], format: f, labels: CALC_LABELS,
    defaults: { samples: 1, reps: 1, controls: 0, extra: 0 }, comps: [], note: '' };
}
function calcTplFor(st) { return calcTpl(st && st.t) || calcStub(st); }
function calcFmt(v, unit) {
  if (!isFinite(v)) return '—';
  if (unit === 'cells') {
    if (v < 1000) return String(Math.round(v));
    var e = Math.floor(Math.log10(v)), m = v / Math.pow(10, e);
    return (Math.round(m * 100) / 100) + ' × 10' + String(e).split('').map(function (d) { return '⁰¹²³⁴⁵⁶⁷⁸⁹'[+d]; }).join('');
  }
  var r = Math.abs(v) >= 100 ? Math.round(v) : Math.abs(v) >= 10 ? Math.round(v * 10) / 10 : Math.round(v * 100) / 100;
  return String(r);
}
// A fresh table state for a recipe.
function calcNew(t) {
  var tpl = calcTpl(t);
  if (!tpl) return null;
  var st = Object.assign({ t: t, title: '', format: tpl.format, volume: tpl.volume || 0, targets: 1 }, tpl.defaults);
  st.comps = calcCompsFor(tpl, st.format);
  return st;
}
function calcCompsFor(tpl, format) {
  return tpl.comps.map(function (c) {
    var per = typeof c.per === 'object' ? c.per[format] : c.per;
    return { name: c.name, stock: c.stock || '', final: c.final || '', unit: c.unit || 'µL', per: per == null ? 0 : per, well: !!c.well, fill: !!c.fill };
  });
}
// Rebuild a stored state defensively: it came from the page HTML.
function calcLoad(raw) {
  var st;
  try { st = JSON.parse(raw); } catch (e) { return null; }
  if (!st || !st.t) return null;
  var tpl = calcTplFor(st), d = tpl.defaults;
  var out = {
    t: st.t, title: String(st.title || '').slice(0, 120),
    format: tpl.formats.indexOf(st.format) >= 0 ? st.format : tpl.format,
    samples: Math.max(0, Math.round(calcNum(st.samples, d.samples))), reps: Math.max(1, Math.round(calcNum(st.reps, d.reps))),
    controls: Math.max(0, Math.round(calcNum(st.controls, d.controls))), extra: Math.max(0, calcNum(st.extra, d.extra)),
    targets: Math.max(1, Math.round(calcNum(st.targets, d.targets || 1))), volume: Math.max(0, calcNum(st.volume, tpl.volume || 0))
  };
  out.comps = Array.isArray(st.comps) ? st.comps.slice(0, 40).map(function (c) {
    c = c || {};
    return { name: String(c.name || '').slice(0, 120), stock: String(c.stock || '').slice(0, 40), final: String(c.final || '').slice(0, 40),
      unit: ['µL', 'µg', 'cells', 'ng', 'mL'].indexOf(c.unit) >= 0 ? c.unit : 'µL', per: Math.max(0, calcNum(c.per)), well: !!c.well, fill: !!c.fill };
  }) : calcCompsFor(tpl, out.format);
  return out;
}
function calcCompute(st) {
  var tpl = calcTplFor(st);
  var perTarget = (st.samples + st.controls) * st.reps;
  var targets = tpl.targets ? st.targets : 1;
  var wells = perTarget * targets;
  var n = Math.ceil(perTarget * (1 + st.extra / 100) - 1e-9);
  var fixed = 0, wellVol = 0;
  st.comps.forEach(function (c) {
    if (c.fill || c.unit !== 'µL') return;
    if (c.well) wellVol += c.per; else fixed += c.per;
  });
  var water = tpl.kind === 'mix' ? st.volume - fixed - wellVol : null;
  var cap = (CALC_FORMATS[st.format] || {}).wells || 0;
  return { tpl: tpl, perTarget: perTarget, targets: targets, wells: wells, n: n, water: water, mixPer: tpl.kind === 'mix' ? st.volume - wellVol : null, wellVol: wellVol, cap: cap };
}
function calcRowPer(st, c, k) { return c.fill ? k.water : c.per; }

function calcSummaryHtml(st, k) {
  var tpl = k.tpl, unitWord = tpl.kind === 'mix' || !k.cap ? 'reactions' : 'wells';
  var parts = [];
  if (tpl.targets) parts.push('<strong>' + k.targets + '</strong> master mix' + (k.targets === 1 ? '' : 'es') + ' (one per target), each for <strong>' + k.n + '</strong> reactions');
  else parts.push('Prepare for <strong>' + k.n + '</strong> ' + unitWord + ' (' + k.wells + ' + ' + calcFmt(st.extra) + '% extra)');
  parts.push('<strong>' + k.wells + '</strong> ' + (tpl.kind === 'mix' ? 'wells/tubes' : k.cap ? 'wells' : 'reactions') + ' in total');
  if (k.cap > 1) {
    var plates = Math.ceil(k.wells / k.cap);
    parts.push(plates <= 1 ? k.wells + ' of ' + k.cap + ' wells on one plate' : '<span class="warn">needs ' + plates + ' plates (' + k.cap + ' wells each)</span>');
  } else if (k.cap === 1) parts.push(k.wells + ' dish' + (k.wells === 1 ? '' : 'es'));
  if (k.water != null && k.water < 0) parts.push('<span class="warn">components exceed the ' + calcFmt(st.volume) + ' µL reaction volume</span>');
  return parts.join(' · ');
}
function calcFootHtml(st, k) {
  if (k.tpl.kind !== 'mix') return '';
  var wellComps = st.comps.filter(function (c) { return c.well && !c.fill; });
  return 'Per well/tube: <strong>' + calcFmt(k.mixPer) + ' µL</strong> master mix' +
    (wellComps.length ? ' + ' + wellComps.map(function (c) { return calcFmt(c.per, c.unit) + ' ' + c.unit + ' ' + esc(c.name); }).join(' + ') : '') +
    ' = ' + calcFmt(st.volume) + ' µL';
}

/* The programme that belongs with the amounts: cycling for a PCR, the pulse
   settings for an electroporation, the timing for a transfection. Where the
   lab has the maker’s specification these are its own numbers, and where it
   has not the box says so — a programme nobody can trace is worse on a bench
   than none. The numbers are the recipe’s, not the entry’s: a table is
   printed with the conditions it was run under. */
function calcCycTable(c, plain) {
  var rows = c.rows, hasCyc = rows.some(function (r) { return r.cycles; });
  var heads = (c.heads || ['Step', 'Temperature', 'Time']).slice(0, 3);
  var out = '', i = 0;
  while (i < rows.length) {
    var span = 1;
    if (rows[i].rep) { while (i + span < rows.length && rows[i + span].rep) span++; }
    for (var k = 0; k < span; k++) {
      var x = rows[i + k];
      out += '<tr' + (!plain && x.rep ? ' class="rep"' : '') + '><td>' + esc(x.step || '') + '</td><td>' + esc(x.temp || '') +
        '</td><td>' + esc(x.time || '') + '</td>' +
        (hasCyc && k === 0 ? '<td class="num"' + (span > 1 ? ' rowspan="' + span + '"' : '') + '>' + esc(x.cycles || '') + '</td>' : '') + '</tr>';
    }
    i += span;
  }
  return '<table class="ln-calc-cyctbl"><thead><tr>' + heads.map(function (h) { return '<th>' + esc(h) + '</th>'; }).join('') +
    (hasCyc ? '<th>Cycles</th>' : '') + '</tr></thead><tbody>' + out + '</tbody></table>';
}
function calcCycHtml(tpl, plain) {
  var c = tpl && tpl.cycling;
  if (!c) return '';
  var label = c.label || 'Cycling';
  var body = c.text ? '<p>' + esc(c.text) + '</p>' : (c.rows && c.rows.length ? calcCycTable(c, plain) : '');
  if (plain) {
    return '<p><strong>' + esc(label) + '</strong>' + (c.source ? ' — ' + esc(c.source) : '') + '</p>' + body +
      (c.note ? '<p>' + esc(c.note) + '</p>' : '');
  }
  return '<div class="ln-calc-cyc"><div class="ln-calc-cyc-head"><strong>' + esc(label) + '</strong>' +
    (c.unverified || c.missing ? '<em>no specification on file</em>' : '') +
    (c.source ? '<span>' + esc(c.source) + '</span>' : '') + '</div>' + body +
    (c.note ? '<div class="ln-calc-cyc-note">' + esc(c.note) + '</div>' : '') + '</div>';
}

// The interactive table, built from the state.
function calcRender(block) {
  var st = block._calc, k = calcCompute(st), tpl = k.tpl, L = tpl.labels;
  function num(key, label, step) {
    return '<label>' + esc(label) + '<input type="number" min="0" step="' + (step || 1) + '" data-k="' + key + '" value="' + esc(String(st[key])) + '"></label>';
  }
  var perHead = tpl.kind === 'mix' ? 'Per reaction' : 'Per well / reaction';
  var mixHead = tpl.kind === 'mix' ? (tpl.targets ? 'Master mix (each)' : 'Master mix') + ' ×' + k.n : 'Total ×' + k.n;
  block.innerHTML =
    '<div class="ln-calc-head"><div class="ln-calc-ti">' +
        '<input class="ln-calc-title" data-k="title" placeholder="Title for this table — e.g. “Colony PCR, clones 1–8”" value="' + esc(st.title || '') + '">' +
        '<strong>' + esc(tpl.name) + '</strong><span>' + esc(tpl.source) + '</span></div>' +
      '<button type="button" class="ln-calc-x" data-act="remove" title="Remove this table">✕</button></div>' +
    '<div class="ln-calc-ctrls">' +
      num('samples', L.samples) + num('reps', L.reps) + num('controls', L.controls) + (tpl.targets ? num('targets', L.targets) : '') +
      num('extra', 'Extra %', 1) +
      '<label>Format<select data-k="format">' + tpl.formats.map(function (f) { return '<option value="' + f + '"' + (f === st.format ? ' selected' : '') + '>' + CALC_FORMATS[f].label + '</option>'; }).join('') + '</select></label>' +
      (tpl.kind === 'mix' ? num('volume', 'Reaction volume (µL)', 0.5) : '') +
    '</div>' +
    '<div class="ln-calc-sum" data-out="sum">' + calcSummaryHtml(st, k) + '</div>' +
    '<div class="ln-calc-scroll"><table class="ln-calc-tbl"><thead><tr><th>Component</th>' + (tpl.kind === 'mix' ? '<th>Stock</th><th>Final</th>' : '') +
      '<th>' + perHead + '</th><th>' + mixHead + '</th><th></th></tr></thead><tbody>' +
    st.comps.map(function (c, i) {
      var per = calcRowPer(st, c, k);
      return '<tr' + (c.well ? ' class="well"' : '') + '><td><input data-ci="' + i + '" data-f="name" value="' + esc(c.name) + '"></td>' +
        (tpl.kind === 'mix' ? '<td><input class="sm" data-ci="' + i + '" data-f="stock" value="' + esc(c.stock) + '"></td><td><input class="sm" data-ci="' + i + '" data-f="final" value="' + esc(c.final) + '"></td>' : '') +
        '<td class="num">' + (c.fill ? '<span data-out="per' + i + '" class="' + (per < 0 ? 'warn' : '') + '">' + calcFmt(per) + '</span> µL <em>to ' + calcFmt(st.volume) + '</em>'
          : '<input type="number" min="0" step="any" class="num" data-ci="' + i + '" data-f="per" value="' + esc(String(c.per)) + '"> ' + esc(c.unit)) + '</td>' +
        '<td class="num total" data-out="tot' + i + '">' + calcTotalCell(st, c, k) + '</td>' +
        '<td><button type="button" class="ln-calc-x sm" data-act="del" data-ci="' + i + '" title="Remove row">✕</button></td></tr>';
    }).join('') +
    '</tbody></table></div>' +
    '<div class="ln-calc-foot"><span data-out="foot">' + calcFootHtml(st, k) + '</span>' +
      '<button type="button" class="tbl-btn" data-act="add">+ Component</button></div>' +
    calcCycHtml(tpl) +
    (tpl.note ? '<div class="ln-calc-note">' + esc(tpl.note) + '</div>' : '');
}
function calcTotalCell(st, c, k) {
  var per = calcRowPer(st, c, k);
  if (k.tpl.kind === 'mix' && c.well) return '<em>per well · ' + calcFmt(per * k.wells, c.unit) + ' ' + esc(c.unit) + ' total</em>';
  return '<strong>' + calcFmt(per * k.n, c.unit) + '</strong> ' + esc(c.unit);
}
// After typing in a field: update the numbers only, so the field keeps focus.
function calcRefresh(block) {
  var st = block._calc, k = calcCompute(st);
  block.querySelector('[data-out="sum"]').innerHTML = calcSummaryHtml(st, k);
  block.querySelector('[data-out="foot"]').innerHTML = calcFootHtml(st, k);
  st.comps.forEach(function (c, i) {
    var t = block.querySelector('[data-out="tot' + i + '"]'); if (t) t.innerHTML = calcTotalCell(st, c, k);
    var p = block.querySelector('[data-out="per' + i + '"]');
    if (p) { var per = calcRowPer(st, c, k); p.textContent = calcFmt(per); p.className = per < 0 ? 'warn' : ''; }
  });
  var head = block.querySelector('thead th:nth-last-child(2)');
  if (head) head.textContent = (k.tpl.kind === 'mix' ? (k.tpl.targets ? 'Master mix (each)' : 'Master mix') : 'Total') + ' ×' + k.n;
}
function calcHandle(e) {
  var block = e.target.closest && e.target.closest('.ln-calc');
  if (!block || !block._calc) return;
  var st = block._calc, el = e.target, tpl = calcTplFor(st);
  if (e.type === 'click') {
    var act = el.closest('[data-act]');
    if (!act) return;
    if (act.dataset.act === 'remove') { if (confirm('Remove this ' + tpl.name + ' table from the page?')) { block.remove(); markEntryDirty(); } return; }
    if (act.dataset.act === 'del') st.comps.splice(+act.dataset.ci, 1);
    if (act.dataset.act === 'add') st.comps.splice(st.comps.findIndex(function (c) { return c.fill; }) >= 0 ? st.comps.findIndex(function (c) { return c.fill; }) : st.comps.length, 0,
      { name: 'New component', stock: '', final: '', unit: 'µL', per: 0, well: false, fill: false });
    calcRender(block); markEntryDirty(); return;
  }
  if (el.dataset.k) {
    var key = el.dataset.k;
    if (key === 'title') { st.title = String(el.value).slice(0, 120); markEntryDirty(); return; }
    if (key === 'format') {
      st.format = el.value;
      if (tpl.kind === 'perwell') st.comps = calcCompsFor(tpl, st.format).map(function (c, i) { return st.comps[i] ? Object.assign({}, c, { name: st.comps[i].name }) : c; });
      else if (tpl.volumeByFormat && tpl.volumeByFormat[st.format]) calcScale(st, tpl.volumeByFormat[st.format]);
      calcRender(block); markEntryDirty(); return;
    }
    if (key === 'volume') {
      if (e.type !== 'change') return; // scale once the new volume is complete
      calcScale(st, Math.max(0, calcNum(el.value, st.volume)));
      calcRender(block); markEntryDirty(); return;
    }
    st[key] = key === 'extra' ? Math.max(0, calcNum(el.value)) : Math.max(key === 'reps' || key === 'targets' ? 1 : 0, Math.round(calcNum(el.value)));
  } else if (el.dataset.ci != null && el.dataset.f) {
    var c = st.comps[+el.dataset.ci];
    if (!c) return;
    c[el.dataset.f] = el.dataset.f === 'per' ? Math.max(0, calcNum(el.value)) : el.value;
  } else return;
  calcRefresh(block); markEntryDirty();
}
// New reaction volume: every amount keeps its proportion of the reaction.
function calcScale(st, vol) {
  var f = st.volume > 0 ? vol / st.volume : 1;
  st.comps.forEach(function (c) { if (!c.fill) c.per = Math.round(c.per * f * 1000) / 1000; });
  st.volume = vol;
}
// Turn stored blocks in a page into live tables.
function calcHydrate(root) {
  root.querySelectorAll('.ln-calc').forEach(function (block) {
    if (block._calc) return;
    var st = calcLoad(block.getAttribute('data-calc'));
    if (!st) return; // unreadable state: the stored snapshot stays as it is
    block._calc = st;
    block.setAttribute('contenteditable', 'false');
    calcRender(block);
  });
}
// For saving: the state, plus a plain table anyone can read without the app.
function calcSnapshot(block) {
  var st = block._calc, k = calcCompute(st), tpl = k.tpl;
  block.setAttribute('data-calc', JSON.stringify(st));
  block.removeAttribute('contenteditable');
  block.innerHTML = '<p><strong>' + esc(st.title || tpl.name) + '</strong> — ' + (st.title ? esc(tpl.name) + ' — ' : '') +
      calcSummaryHtml(st, k).replace(/<[^>]+>/g, '') + '</p>' +
    '<table><thead><tr><th>Component</th><th>Per reaction</th><th>Total</th></tr></thead><tbody>' +
    st.comps.map(function (c) { var per = calcRowPer(st, c, k); return '<tr><td>' + esc(c.name) + '</td><td>' + calcFmt(per, c.unit) + ' ' + esc(c.unit) + '</td><td>' + calcTotalCell(st, c, k).replace(/<[^>]+>/g, '') + '</td></tr>'; }).join('') +
    '</tbody></table>' + calcCycHtml(tpl, true);
}

// Picker: choose a recipe, insert it where the cursor was on the page.
var editorRange = null;
document.addEventListener('selectionchange', function () {
  var ed = document.getElementById('e-body'), sel = window.getSelection();
  if (ed && sel.rangeCount && ed.contains(sel.getRangeAt(0).startContainer)) editorRange = sel.getRangeAt(0).cloneRange();
});
function openCalcPicker() {
  document.getElementById('ln-modal-content').innerHTML = '<button class="ln-close-btn" onclick="closeModal()">×</button><h3>Insert a calculation table</h3>' +
    '<p class="ln-bulk-intro">Amounts update as you change the number of samples, replicates, controls or the plate. Every amount can be edited in the table.</p>' +
    '<div class="ln-calc-pick">' + CALC_ORDER.map(function (t) {
      var tpl = CALC_TEMPLATES[t];
      return '<button type="button" class="ln-box-card" onclick="insertCalc(\'' + t + '\')"><div class="ln-calc-pick-name">' + esc(tpl.name) + '</div><div class="ln-box-card-meta">' + esc(tpl.source) + '</div></button>';
    }).join('') +
    calcCustom().map(function (r) {
      return '<div class="ln-box-card ln-calc-own"><button type="button" onclick="insertCalc(\'' + esc(r.id) + '\')">' +
        '<div class="ln-calc-pick-name">' + esc(r.name || 'Calculation table') + '</div>' +
        '<div class="ln-box-card-meta">' + esc(r.source || 'Added by the lab') + '</div></button>' +
        '<button type="button" class="ln-icon-btn" title="Edit this table" onclick="openCalcBuilder(\'' + esc(r.id) + '\')">\u270e</button></div>';
    }).join('') +
    '<button type="button" class="ln-box-card ln-calc-wide" onclick="insertTransfect()">' +
      '<div class="ln-calc-pick-name">🧬 Transfection plan</div>' +
      '<div class="ln-box-card-meta">Three tables and the protocol: how many ng of each plasmid every group gets, ' +
        'what the preps measured at, and the volume to pipette from each — with as many plasmids and groups as the experiment needs</div></button>' +
    '<button type="button" class="ln-box-card ln-calc-new" onclick="openCalcBuilder()">' +
      '<div class="ln-calc-pick-name">+ A table of your own</div>' +
      '<div class="ln-box-card-meta">Write down a mix the lab uses — it stays in this list for everybody</div></button>' +
    '</div>';
  document.getElementById('ln-modal-bg').classList.add('open');
}
/* ---- writing a table of your own ---- */
var calcDraft = null;
function calcBlankComp() { return { name: '', stock: '', final: '', unit: 'µL', per: 0, well: false, fill: false }; }
function openCalcBuilder(id) {
  var row = id ? calcCustom().filter(function (x) { return x.id === id; })[0] : null;
  calcDraft = row ? JSON.parse(JSON.stringify(row)) : { kind: 'mix', volume: 25, name: '', source: '', note: '', cycling: '',
    comps: [calcBlankComp(), calcBlankComp(), calcBlankComp()] };
  calcDraft.comps = (calcDraft.comps || []).filter(function (c) { return !c.fill; });
  if (!calcDraft.comps.length) calcDraft.comps = [calcBlankComp()];
  document.getElementById('ln-modal-content').innerHTML = calcBuilderHtml();
  document.getElementById('ln-modal-bg').classList.add('open');
}
function calcBuilderRowsHtml() {
  var mix = calcDraft.kind === 'mix';
  return calcDraft.comps.map(function (c, i) {
    return '<div class="ln-cb-row">' +
      '<input id="cb-n' + i + '" placeholder="Component" value="' + esc(c.name || '') + '">' +
      (mix ? '<input id="cb-s' + i + '" class="sm" placeholder="Stock" value="' + esc(c.stock || '') + '">' +
             '<input id="cb-f' + i + '" class="sm" placeholder="Final" value="' + esc(c.final || '') + '">' : '') +
      '<input id="cb-p' + i + '" class="sm num" type="number" min="0" step="any" placeholder="0" value="' + esc(String(c.per == null ? '' : c.per)) + '">' +
      '<select id="cb-u' + i + '">' + ['µL', 'µg', 'ng', 'mL', 'cells'].map(function (u) {
        return '<option' + ((c.unit || 'µL') === u ? ' selected' : '') + '>' + u + '</option>'; }).join('') + '</select>' +
      (mix ? '<label class="ln-cb-well" title="Added to each tube on its own, not into the master mix">' +
             '<input type="checkbox" id="cb-w' + i + '"' + (c.well ? ' checked' : '') + '> per tube</label>' : '') +
      '<button type="button" class="ln-calc-x sm" title="Remove" onclick="calcBuilderDrop(' + i + ')">✕</button>' +
      '</div>';
  }).join('');
}
function calcBuilderHtml() {
  var d = calcDraft, mix = d.kind === 'mix';
  return '<button class="ln-close-btn" onclick="closeModal()">×</button>' +
    '<h3>' + (d.id ? 'Edit this table' : 'A calculation table of your own') + '</h3>' +
    '<p class="ln-bulk-intro">Write down a mix the lab uses and it joins the list for everybody. ' +
      'The amounts here are the starting point; every one of them can still be changed in the table itself.</p>' +
    '<div class="ln-form-row"><label>Name</label><input id="cb-name" value="' + esc(d.name || '') + '" placeholder="e.g. Ligation — T4 DNA ligase"></div>' +
    '<div class="ln-form-row"><label>Where it comes from</label><input id="cb-source" value="' + esc(d.source || '') + '" placeholder="e.g. NEB T4 DNA Ligase (M0202), 20 µL reaction"></div>' +
    '<div class="ln-form-grid">' +
      '<div class="ln-form-row"><label>How it is worked out</label><select id="cb-kind" onchange="calcBuilderKind(this.value)">' +
        '<option value="mix"' + (mix ? ' selected' : '') + '>A master mix — fixed reaction volume, water fills it up</option>' +
        '<option value="perwell"' + (mix ? '' : ' selected') + '>An amount per well or per tube</option></select></div>' +
      (mix ? '<div class="ln-form-row"><label>Reaction volume (µL)</label><input id="cb-volume" type="number" min="1" step="any" value="' + esc(String(d.volume || 25)) + '"></div>' : '') +
    '</div>' +
    '<div class="ln-form-section">Components</div>' +
    '<div id="cb-rows">' + calcBuilderRowsHtml() + '</div>' +
    '<button type="button" class="ln-icon-btn" onclick="calcBuilderAdd()">+ Component</button>' +
    (mix ? '<div class="hint">Water is added for you as the last row, filling the reaction up to its volume.</div>' : '') +
    '<div class="ln-form-row"><label>Cycling or programme</label><textarea id="cb-cyc" rows="2" placeholder="The programme this mix is run on — e.g. 37 °C 1 h, then 65 °C 10 min">' + esc(d.cycling || '') + '</textarea></div>' +
    '<div class="ln-form-row"><label>Note</label><textarea id="cb-note" rows="2" placeholder="Conditions, incubation, anything worth reading beside the amounts">' + esc(d.note || '') + '</textarea></div>' +
    '<div class="ln-modal-actions">' +
      (d.id && DB.isAdmin() ? '<button class="ln-modal-cancel" onclick="deleteCalcTemplate(\'' + esc(d.id) + '\')">Remove from the list</button>' : '') +
      '<button class="ln-modal-cancel" onclick="openCalcPicker()">Back</button>' +
      '<button class="ln-modal-save" onclick="saveCalcTemplate()">Save' + (d.id ? '' : ' and insert') + '</button></div>';
}
// What is on screen, back into the draft, so nothing typed is lost on a redraw.
function calcBuilderRead() {
  if (!calcDraft || !document.getElementById('cb-rows')) return;
  var d = calcDraft, mix = d.kind === 'mix';
  d.name = g('cb-name'); d.source = g('cb-source'); d.note = g('cb-note'); d.cycling = g('cb-cyc');
  if (mix) d.volume = calcNum(g('cb-volume'), 25);
  d.comps = d.comps.map(function (c, i) {
    function v(pre) { var el = document.getElementById('cb-' + pre + i); return el ? el.value : ''; }
    function on(pre) { var el = document.getElementById('cb-' + pre + i); return !!(el && el.checked); }
    return { name: v('n'), stock: mix ? v('s') : '', final: mix ? v('f') : '', unit: v('u') || 'µL',
      per: calcNum(v('p')), well: mix ? on('w') : false, fill: false };
  });
}
function calcBuilderRedraw() {
  calcBuilderRead();
  document.getElementById('ln-modal-content').innerHTML = calcBuilderHtml();
}
function calcBuilderAdd() { calcBuilderRead(); calcDraft.comps.push(calcBlankComp()); calcBuilderRedraw(); }
function calcBuilderDrop(i) { calcBuilderRead(); calcDraft.comps.splice(i, 1); if (!calcDraft.comps.length) calcDraft.comps = [calcBlankComp()]; calcBuilderRedraw(); }
function calcBuilderKind(kind) { calcBuilderRead(); calcDraft.kind = kind === 'mix' ? 'mix' : 'perwell'; calcBuilderRedraw(); }
async function saveCalcTemplate() {
  calcBuilderRead();
  var d = calcDraft;
  if (!String(d.name || '').trim()) { alert('Give the table a name.'); return; }
  var comps = d.comps.filter(function (c) { return String(c.name || '').trim(); });
  if (!comps.length) { alert('Write down at least one component.'); return; }
  var row = { name: d.name.trim(), source: String(d.source || '').trim() || 'Added by the lab',
    note: String(d.note || '').trim(), cycling: String(d.cycling || '').trim(), kind: d.kind, volume: d.kind === 'mix' ? Math.max(1, calcNum(d.volume, 25)) : 0,
    formats: d.kind === 'mix' ? ['tubes', '96'] : ['tubes', '96', '24', '12', '6', '10cm'],
    comps: comps };
  if (d.id) row.id = d.id;
  if (row.kind === 'mix') row.comps = row.comps.concat([{ name: 'Nuclease-free water', stock: '', final: '', unit: 'µL', per: 0, fill: true }]);
  var saved;
  try { saved = await DB.upsertInventory('calctables', row); }
  catch (e) { alert('Could not save the table: ' + e.message); return; }
  calcDraft = null;
  if (d.id) { openCalcPicker(); return; }
  insertCalc(saved.id);
}
async function deleteCalcTemplate(id) {
  if (!DB.isAdmin()) { alert('Only the PI can take a table out of the list.'); return; }
  if (!confirm('Take this table out of the list? Tables already written into an entry stay where they are.')) return;
  try { await DB.removeInventory('calctables', id); }
  catch (e) { alert('Could not remove it: ' + e.message); return; }
  calcDraft = null;
  openCalcPicker();
}

/* The transfection plan is its own block — three tables that feed each
   other and a protocol written from their numbers — so it is inserted the
   way a plate is rather than as one more recipe. */
function insertTransfect() {
  closeModal();
  var ed = document.getElementById('e-body');
  var holder = document.createElement('div');
  holder.className = 'ln-tfx';
  holder.setAttribute('data-tfx', JSON.stringify(LabTransfect.blank()));
  insertBlockAtCaret(ed, holder);
  LabTransfect.hydrate(ed);
  markEntryDirty();
}

function insertCalc(t) {
  var fresh = calcNew(t);
  if (!fresh) { alert('That table could not be found.'); return; }
  closeModal();
  var ed = document.getElementById('e-body');
  ed.focus();
  var sel = window.getSelection();
  if (editorRange && ed.contains(editorRange.startContainer)) { sel.removeAllRanges(); sel.addRange(editorRange); }
  else { sel.selectAllChildren(ed); sel.collapseToEnd(); }
  var holder = document.createElement('div');
  holder.className = 'ln-calc';
  holder.setAttribute('data-calc', JSON.stringify(fresh));
  document.execCommand('insertHTML', false, holder.outerHTML + '<p><br></p>');
  calcHydrate(ed);
  markEntryDirty();
}

/* Put a block on the page at the caret.

   Not execCommand('insertHTML'): a <div> dropped inside a <p> is invalid, so
   the browser unwraps it — the block vanishes and its text is left behind in
   the paragraph, which looks like nothing happened until you notice the date
   sitting in the middle of a sentence. Climbing to the editor's own child
   and inserting beside it puts the block where a block can actually live. */
function insertBlockAtCaret(ed, node) {
  ed.focus();
  var sel = window.getSelection();
  var range = (editorRange && ed.contains(editorRange.startContainer)) ? editorRange.cloneRange() : null;
  if (!range) { range = document.createRange(); range.selectNodeContents(ed); range.collapse(false); }
  var at = range.startContainer;
  while (at && at !== ed && at.parentNode !== ed) at = at.parentNode;
  if (at && at !== ed) ed.insertBefore(node, at.nextSibling);
  else ed.appendChild(node);
  // Somewhere to carry on typing, since the block itself is not editable.
  var p = document.createElement('p');
  p.appendChild(document.createElement('br'));
  ed.insertBefore(p, node.nextSibling);
  var after = document.createRange();
  after.setStart(p, 0); after.collapse(true);
  sel.removeAllRanges(); sel.addRange(after);
  editorRange = after.cloneRange();
}

// ── CULTURE PLATES ─────────────────────────────────────────
/* The block itself is js/plates.js; this is the picker and the insert, which
   work exactly like the calculation tables above so there is one way to put
   a block on a page rather than two. */
function openPlatePicker() {
  document.getElementById('ln-modal-content').innerHTML =
    '<button class="ln-close-btn" onclick="closeModal()">×</button><h3>Insert a culture plate</h3>' +
    '<p class="ln-bulk-intro">A box per well to write in — what was seeded, what was added, which condition. ' +
    'Wells are named the way the plate is printed and the way a plate reader exports them, so a map made here ' +
    'lines up with the data that comes back. The format can be changed afterwards.</p>' +
    '<div class="ln-calc-pick">' + LabPlates.ORDER.map(function (f) {
      var g = LabPlates.grid(f);
      return '<button type="button" class="ln-box-card" onclick="insertPlate(' + f + ')">' +
        '<div class="ln-calc-pick-name">' + esc(g.label) + '</div>' +
        '<div class="ln-box-card-meta">' + (f === 1 ? 'one dish' : g.rows + ' × ' + g.cols + ' wells') + '</div></button>';
    }).join('') + '</div>';
  document.getElementById('ln-modal-bg').classList.add('open');
}
function insertPlate(f) {
  closeModal();
  var ed = document.getElementById('e-body');
  var holder = document.createElement('div');
  holder.className = 'ln-plate';
  holder.setAttribute('data-plate', JSON.stringify(LabPlates.blank(f)));
  insertBlockAtCaret(ed, holder);
  LabPlates.hydrate(ed);
  markEntryDirty();
}

// ── DAY DIVIDERS ───────────────────────────────────────────
/* An experiment runs over days, and a page that records one is really
   several pages. A divider says where one day ends and the next begins, so
   "day 3" is something you can find rather than something you count down to.

   The date is stored as plain YYYY-MM-DD and written out in full, because a
   notebook read by somebody else should not need the reader to know whether
   03/04 is March or April. */
function dayLabel(iso) {
  var d = new Date(String(iso || '') + 'T00:00:00');
  if (isNaN(d.getTime())) return String(iso || '');
  return d.toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
}
function dayMarkHtml(iso) {
  return '<div class="ln-daymark" data-day="' + esc(iso) + '"><span>' + esc(dayLabel(iso)) + '</span></div>';
}
function insertDayMark() {
  var ed = document.getElementById('e-body');
  if (!ed) return;
  var last = lastDayOnPage(ed);
  var suggested = new Date().toISOString().slice(0, 10);
  var iso = prompt('Start a new day on this page.\n\nDate (YYYY-MM-DD)' +
    (last ? '\nThe last day on this page is ' + dayLabel(last) + '.' : ''), suggested);
  if (iso == null) return;
  iso = String(iso).trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso) || isNaN(new Date(iso + 'T00:00:00').getTime())) {
    alert('That is not a date. Use the form 2026-10-17.');
    return;
  }
  var mark = document.createElement('div');
  mark.className = 'ln-daymark';
  mark.setAttribute('data-day', iso);
  insertBlockAtCaret(ed, mark);
  dayMarkHydrate(ed);
  markEntryDirty();
}
function lastDayOnPage(root) {
  var marks = root.querySelectorAll('.ln-daymark[data-day]');
  return marks.length ? marks[marks.length - 1].getAttribute('data-day') : '';
}
/* Dividers are not editable text — clicking one asks for the date instead,
   so a stray keystroke cannot leave a page with half a date on it. */
function dayMarkHydrate(root) {
  root.querySelectorAll('.ln-daymark').forEach(function (el) {
    el.setAttribute('contenteditable', 'false');
    var iso = el.getAttribute('data-day') || '';
    el.innerHTML = '<span>' + esc(dayLabel(iso)) + '</span>';
    if (el._wired) return;
    el._wired = true;
    el.addEventListener('click', function () {
      var next = prompt('Date for this divider (YYYY-MM-DD), or leave empty to remove it:', el.getAttribute('data-day') || '');
      if (next == null) return;
      next = String(next).trim();
      if (!next) { el.remove(); markEntryDirty(); return; }
      if (!/^\d{4}-\d{2}-\d{2}$/.test(next) || isNaN(new Date(next + 'T00:00:00').getTime())) {
        alert('That is not a date. Use the form 2026-10-17.');
        return;
      }
      el.setAttribute('data-day', next);
      el.innerHTML = '<span>' + esc(dayLabel(next)) + '</span>';
      markEntryDirty();
    });
  });
}

/* Everything a page can hold that is more than text. One call, so a new kind
   of block is added in one place rather than in four. */
function blockHydrate(root) {
  calcHydrate(root);
  if (window.LabPlates) LabPlates.hydrate(root);
  if (window.LabTransfect) LabTransfect.hydrate(root);
  dayMarkHydrate(root);
  if (window.LabMentions) LabMentions.hydrate(root);
}

// ── TABLE EDITOR ───────────────────────────────────────────
var activeTables = [];
function initTableEditor() { activeTables = []; }
function addTableToEditor() {
  var idx = activeTables.length; activeTables.push({ label: '', rows: 2, cols: 3 });
  var cont = document.getElementById('ln-tables-editor');
  var div = document.createElement('div'); div.id = 'tbl-wrap-' + idx; div.style.marginBottom = '1.5rem';
  var heads = [0, 1, 2].map(function (c) { return '<th contenteditable="true">Column ' + (c + 1) + '</th>'; }).join('');
  var body = [0, 1].map(function () { return '<tr>' + [0, 1, 2].map(function () { return '<td contenteditable="true"></td>'; }).join('') + '</tr>'; }).join('');
  div.innerHTML = '<div style="display:flex;align-items:center;gap:.5rem;margin-bottom:.5rem;"><input placeholder="Table label (optional)" style="flex:1;padding:.4rem .7rem;border:1.5px solid #ddd;border-radius:6px;font-size:13px;" id="tbl-label-' + idx + '" value=""><button class="tbl-btn del" onclick="removeTable(' + idx + ')">✕ Remove Table</button></div>' +
    '<div class="exp-table-wrap"><table class="exp-tbl" id="tbl-' + idx + '"><thead><tr id="tbl-head-' + idx + '">' + heads + '</tr></thead><tbody id="tbl-body-' + idx + '">' + body + '</tbody></table></div>' +
    '<div style="margin-top:.4rem;"><button class="tbl-btn" onclick="addTblRow(' + idx + ')">+ Row</button><button class="tbl-btn" onclick="addTblCol(' + idx + ')">+ Column</button><button class="tbl-btn del" onclick="delTblRow(' + idx + ')">- Row</button><button class="tbl-btn del" onclick="delTblCol(' + idx + ')">- Column</button></div>';
  cont.appendChild(div);
}
function removeTable(idx) { var d = document.getElementById('tbl-wrap-' + idx); if (d) d.remove(); }
function addTblRow(idx) { var tb = document.getElementById('tbl-body-' + idx); if (!tb) return; var cols = (document.getElementById('tbl-head-' + idx) || { children: { length: 3 } }).children.length || 3; var tr = document.createElement('tr'); for (var i = 0; i < cols; i++) { var td = document.createElement('td'); td.contentEditable = 'true'; tr.appendChild(td); } tb.appendChild(tr); }
function addTblCol(idx) { var head = document.getElementById('tbl-head-' + idx); if (!head) return; var th = document.createElement('th'); th.contentEditable = 'true'; th.textContent = 'Column'; head.appendChild(th); document.querySelectorAll('#tbl-body-' + idx + ' tr').forEach(function (tr) { var td = document.createElement('td'); td.contentEditable = 'true'; tr.appendChild(td); }); }
function delTblRow(idx) { var tb = document.getElementById('tbl-body-' + idx); if (!tb) return; if (tb.rows.length > 1) tb.deleteRow(tb.rows.length - 1); }
function delTblCol(idx) { var head = document.getElementById('tbl-head-' + idx); if (!head || head.children.length <= 1) return; head.deleteCell(head.children.length - 1); document.querySelectorAll('#tbl-body-' + idx + ' tr').forEach(function (tr) { if (tr.cells.length > 0) tr.deleteCell(tr.cells.length - 1); }); }
function serializeTables() {
  var tables = [];
  document.querySelectorAll('[id^="tbl-wrap-"]').forEach(function (wrap) {
    var idx = wrap.id.replace('tbl-wrap-', '');
    var tbl = document.getElementById('tbl-' + idx);
    var labelEl = document.getElementById('tbl-label-' + idx);
    if (!tbl) return;
    tables.push({ label: labelEl ? labelEl.value : '', html: tbl.innerHTML });
  });
  return tables;
}
function loadTablesIntoEditor(tables) {
  if (!tables || !tables.length) return;
  tables.forEach(function (t, idx) {
    addTableToEditor();
    setTimeout(function () {
      var labelEl = document.getElementById('tbl-label-' + idx); if (labelEl) labelEl.value = t.label || '';
      var tbl = document.getElementById('tbl-' + idx);
      if (tbl) { tbl.innerHTML = t.html; tbl.querySelectorAll('th,td').forEach(function (c) { c.contentEditable = 'true'; }); }
    }, 50);
  });
}

// ── PRESENTATIONS ──────────────────────────────────────────
function renderPresentations() {
  var ps = getPresentations().slice().reverse();
  var el = document.getElementById('ln-presentations-list');
  if (!ps.length) { el.innerHTML = '<div class="ln-empty">No presentations yet.</div>'; return; }
  el.innerHTML = ps.map(function (p) {
    return '<div class="ln-card" data-item-id="' + esc(p.id || '') + '"><div class="ln-card-header"><div><div class="ln-card-title">' + esc(p.title) + '</div>' +
      '<div class="ln-card-meta">👤 ' + esc(p.presenter) + ' · 📅 ' + esc(p.date) + ' · 🏷️ ' + esc(p.venue) + '</div></div>' +
      '<div class="ln-card-actions">' + (p.link ? '<a href="' + esc(p.link) + '" target="_blank" class="ln-icon-btn">Open ↗</a>' : '') +
      '<button class="ln-icon-btn danger" onclick="deletePresentation(\'' + p.id + '\')">✕</button></div></div>' +
      (p.notes ? '<div style="font-size:13px;color:#555;">' + esc(p.notes) + '</div>' : '') + renderAttachments(p.files) + '</div>';
  }).join('');
}
async function deletePresentation(id) { if (confirm('Delete this presentation?')) { await DB.remove('presentations', id); renderPresentations(); } }

// ── WEBAPPS & TOOLS ────────────────────────────────────────
function renderWebapps() {
  // Full standalone apps. The Primer Generator is not here: it is the
  // Inventory -> Primers page.
  var custom = '' +
    // First, because the person most likely to open this page is the person
    // who has not used the notebook before.
    appCard('https://claude.ai/artifact/JRF9PbuxPvXxqeivBDzL14', '📖', 'Lab Notebook Guide',
      'How every module works, field by field — inventory, primers, plasmids and cloning, tissue culture, glycerol stocks',
      'Elias Lab · guide ↗') +
    // Full standalone apps, opened in their own tab
    appCard('tools/gibson-calculator.html', '⚙️', 'Gibson Assembly Calculator', 'Reaction volume calculator for NEB Gibson and EURx LigON kits, with protocol notes') +
    appCard('tools/genome-scan.html', '🧭', 'GenomeScan', 'Consensus / att-site finder across the human genome (BLAST + Open Targets)');
  document.getElementById('ln-custom-tools-grid').innerHTML = custom;

  var TOOLS = [
    { icon: '🧬', name: 'NCBI BLAST', url: 'https://blast.ncbi.nlm.nih.gov', desc: 'Sequence alignment & homology search' },
    { icon: '🔬', name: 'AlphaFold Server', url: 'https://alphafoldserver.com', desc: 'Protein structure prediction (AlphaFold3)' },
    { icon: '📊', name: 'Benchling', url: 'https://benchling.com', desc: 'Molecular biology ELN platform' },
    { icon: '🧪', name: 'SnapGene Viewer', url: 'https://www.snapgene.com/snapgene-viewer', desc: 'Plasmid visualization & cloning design' },
    { icon: '🌐', name: 'Addgene', url: 'https://www.addgene.org', desc: 'Plasmid repository & protocols' },
    { icon: '🔗', name: 'Primer3', url: 'https://primer3.ut.ee', desc: 'PCR primer design tool' },
    { icon: '📈', name: 'GraphPad Prism', url: 'https://www.graphpad.com', desc: 'Statistical analysis & graphing' },
    { icon: '🧫', name: 'UniProt', url: 'https://www.uniprot.org', desc: 'Protein sequence & function database' },
    { icon: '🔍', name: 'UCSC Genome Browser', url: 'https://genome.ucsc.edu', desc: 'Genomic sequence exploration' },
    { icon: '🏥', name: 'ClinicalTrials.gov', url: 'https://clinicaltrials.gov', desc: 'Gene therapy clinical trial registry' }
  ];
  document.getElementById('ln-webapp-grid').innerHTML = TOOLS.map(function (t) {
    return '<a href="' + t.url + '" target="_blank" rel="noopener" class="ln-webapp-card"><div class="ln-webapp-icon">' + t.icon + '</div><div class="ln-webapp-name">' + t.name + '</div><div class="ln-webapp-desc">' + t.desc + '</div></a>';
  }).join('');
}
// A full standalone tool, opened in its own tab. `label` is the line above
// the name; it defaults to the tool wording, because not everything the lab
// publishes here is a tool — the guide is a document.
function appCard(href, icon, name, desc, label) {
  return '<a href="' + href + '" target="_blank" rel="noopener" class="ln-webapp-card custom">' +
    '<div class="ln-webapp-custom-label">' + (label || 'Elias Lab Tool · full app ↗') + '</div>' +
    '<div class="ln-webapp-icon">' + icon + '</div>' +
    '<div class="ln-webapp-name">' + name + '</div>' +
    '<div class="ln-webapp-desc">' + desc + '</div></a>';
}

// ── INVENTORY ──────────────────────────────────────────────
var currentInvTab = 'enzymes';
var INV_LABELS = {
  enzymes:  { one: 'Restriction Enzyme', many: 'restriction enzymes' },
  primers:  { one: 'Primer',             many: 'primers' },
  plasmids: { one: 'Plasmid',            many: 'plasmids' },
  requests: { one: 'Request',            many: 'requests' },
  cdnas:    { one: 'cDNA',               many: 'cDNAs' },
  genes:    { one: 'Gene',               many: 'genes' },
  blocks:   { one: 'DNA block',          many: 'DNA blocks' },
  stocks:   { one: 'Glycerol Stock',     many: 'glycerol stocks' },
  cells:    { one: 'Cell Line',           many: 'cell lines' },
  kits:     { one: 'Kit / Reagent',      many: 'kits or reagents' }
};
/* Said under the Position field of anything that comes in aliquots: one
   tube is one square, and a reagent split into several takes several. */
var POSITION_HINT = '<div class="hint">One square per tube — A3, or 12. Something aliquoted can take a run of them: ' +
  '<strong>A2-A3</strong> for two tubes, <strong>A1-C3</strong> for a block of nine, <strong>1-12</strong> counting row by row, ' +
  'or a list like <strong>A1, B4</strong>. Leave it blank if the tube is not in a box.</div>';
var INV_CONFIG = {
  enzymes: { cols: ['Name', 'Supplier', 'Catalog #', 'Cut Site', 'Conc.', 'Qty', 'Storage', 'Box', 'Position', 'Added by'], fields: ['name', 'supplier', 'catalog', 'cutsite', 'conc', 'qty', 'storage', 'box', 'position', 'addedBy'] },
  primers: { cols: ['Name', "Sequence (5'→3')", 'Tm (°C)', 'Application', 'Storage', 'Added by'], fields: ['name', 'sequence', 'tm', 'application', 'storage', 'addedBy'] },
  plasmids: { cols: ['Name', 'Backbone', 'Insert', 'Resistance', 'Size (bp)', 'Conc.', 'Owner', 'Freezer', 'Box', 'Position', 'Location', 'Added by'], fields: ['name', 'backbone', 'insert', 'resistance', 'len', 'conc', 'owner', 'freezer', 'box', 'position', 'location', 'addedBy'] },
  requests: { cols: ['Status', 'Item', 'What for', 'Supplier', 'Catalog #', 'Qty', 'Est. cost', 'Urgency', 'Requested by', 'Needed by', 'Notes'], fields: ['status', 'name', 'purpose', 'supplier', 'catalog', 'qty', 'cost', 'urgency', 'addedBy', 'needBy', 'notes'] },
  // Same store as plasmids; different things are worth a column.
  cdnas: { cols: ['Name', 'Gene / insert', 'Species', 'Accession', 'In vector', 'Size (bp)', 'Conc.', 'Owner', 'Freezer', 'Box', 'Position', 'Added by'], fields: ['name', 'insert', 'species', 'accession', 'backbone', 'len', 'conc', 'owner', 'freezer', 'box', 'position', 'addedBy'] },
  genes: { cols: ['Gene', 'Species', 'Accession', 'Locus', 'Size (bp)', 'Source', 'Owner', 'Notes', 'Added by'], fields: ['name', 'species', 'accession', 'locus', 'len', 'source', 'owner', 'notes', 'addedBy'] },
  // A synthesised fragment: what it carries and who made it are what tell
  // two of them apart, and it has a tube in a box like a plasmid does.
  blocks: { cols: ['Name', 'Carries', 'Supplier / order', 'Size (bp)', 'Conc.', 'Owner', 'Freezer', 'Box', 'Position', 'Notes', 'Added by'], fields: ['name', 'insert', 'source', 'len', 'conc', 'owner', 'freezer', 'box', 'position', 'notes', 'addedBy'] },
  stocks: { cols: ['Serial #', 'Description', 'Resistance', 'Sequenced (QC)', 'Strain', 'Freezer (-80°C)', 'Rack_Shelf', 'Position on Drawer', 'Box', 'Position', 'Owner', 'Map', 'Notes'], fields: ['serial', 'description', 'resistance', 'qc', 'hostStrain', 'freezer', 'shelf', 'shelfPlace', 'box', 'position', 'owner', 'mapLink', 'notes'] },
  cells: { cols: ['Cell Line', 'Passage', 'Cells / Vial', 'Source', 'Growth Media', 'Banking Media', 'Liquid N₂ Tank', 'Rack', 'Box', 'Position', 'Notes', 'Added by'], fields: ['name', 'passage', 'amount', 'source', 'growthMedia', 'bankMedia', 'tank', 'rack', 'box', 'position', 'notes', 'addedBy'] },
  kits: { cols: ['Kit Name', 'Supplier', 'Catalog #', 'Qty Left', 'Aliquots', 'Volume each', 'Unit', 'Expiry', 'Storage', 'Box', 'Position', 'Added by'], fields: ['name', 'supplier', 'catalog', 'qty', 'aliquots', 'aliquotVol', 'aliquotUnit', 'expiry', 'storage', 'box', 'position', 'addedBy'] }
};
/* Reagents mostly arrive as one tube and are split the same day — twelve
   500 µL aliquots, so the stock is thawed once instead of twelve times.
   What people ask at the bench is "how many are left", so the count is a
   number the table can mark when it runs low rather than a phrase buried
   in "Qty Left".

   The unit is a list, not a text box, on purpose: µl, uL and ul are one
   volume and should not search, sort or read as three. */
var ALIQUOT_UNITS = ['µL', 'mL', 'L', 'µg', 'mg', 'g', 'U', 'preps', 'rxns', 'vials'];

function aliquotCount(item) {
  var n = parseInt(item && item.aliquots, 10);
  return (isNaN(n) || n < 0) ? null : n;
}
// "500 µL", or nothing when no volume was recorded.
function aliquotSize(item) {
  if (!item || !item.aliquotVol) return '';
  return String(item.aliquotVol) + (item.aliquotUnit ? ' ' + item.aliquotUnit : '');
}
/* What to say about a count — and mostly, nothing. The cell already shows
   the number, so a badge repeating it is noise; only the two states that
   should stop someone starting an experiment get one. */
function aliquotState(item) {
  var n = aliquotCount(item);
  if (n === null) return null;
  if (n === 0) return { cls: 'expired', note: 'none left' };
  if (n === 1) return { cls: 'expired', note: 'last one' };
  return null;
}
// E. coli strains the lab keeps glycerol stocks in; offered as suggestions, others can be typed.
var STOCK_STRAINS = ['DH5α', 'NEB Stable', 'Stbl3'];
var RESISTANCES = ['AmpR', 'KanR', 'CmR', 'SpecR', 'TetR', 'ZeoR'];

/* Each inventory category is its own page, reached from the sidebar.
   Primers is the Primer Generator app instead of a table; its iframe is
   loaded the first time the page is opened, not on every page load. */
function showInventoryPage(cat) {
  if (!INV_CONFIG[cat]) return;
  currentInvTab = cat;
  if (cat === 'primers') {
    var frame = document.getElementById('ln-primer-app');
    if (frame && !frame.getAttribute('src')) frame.setAttribute('src', frame.getAttribute('data-src'));
    return;
  }
  renderInventory(cat);
}
/* Kits carry an expiry date, so say something about it rather than printing
   it as one more column. Dates are plain YYYY-MM-DD, compared at local
   midnight so "expires today" is not already in the past. */
function expiryState(value) {
  if (!value) return null;
  var d = new Date(value + 'T00:00:00');
  if (isNaN(d.getTime())) return null;
  var today = new Date(); today.setHours(0, 0, 0, 0);
  var days = Math.round((d - today) / 86400000);
  if (days < 0) return { cls: 'expired', note: 'expired' };
  if (days === 0) return { cls: 'expired', note: 'expires today' };
  if (days <= 30) return { cls: 'soon', note: days + ' day' + (days === 1 ? '' : 's') + ' left' };
  return null;
}

/* Rows arrive from the database in the order they were added, which is
   nobody's reading order: a stock numbered 22 sits between 72 and 1 because
   that is when it was typed in. They are sorted here by the field that
   identifies the row — the serial for glycerol stocks, the name everywhere
   else, which is `fields[0]` in every category.

   Numeric-aware, because these identifiers are usually bare numbers and a
   plain string sort puts 100 before 22 before 5 — as unreadable as no sort
   at all. Intl.Collator with numeric:true also orders a padded scheme like
   GS-0007 correctly, and names that end in a number.

   A row whose identifying field is empty goes last. Blank rows happen —
   a bulk upload with trailing lines leaves them — and sorting them to the
   top would push the real stocks out of the first screen. */
var invCollator = (function () {
  try { return new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' }); }
  catch (e) { return null; }   // very old browser: localeCompare below still sorts
})();
function invCompare(a, b, key) {
  var x = String(a[key] == null ? '' : a[key]).trim();
  var y = String(b[key] == null ? '' : b[key]).trim();
  if (!x !== !y) return x ? -1 : 1;
  if (!x) return 0;
  return invCollator ? invCollator.compare(x, y) : x.localeCompare(y, undefined, { numeric: true });
}

/* Which fields decide the order, in priority order.

   Tissue culture is read off a freezer box, not off a list of names, so it
   sorts the way the vials are physically arranged: tank, then rack, then box,
   then position — A1, A2 … B1, B2. Position alone would not do, because A1
   exists in every box in the lab and sorting on it would interleave them.

   Everything else sorts by the field that names it, which is fields[0]. */
/* ---- Molecular Cloning: three views, one store ----

   Plasmids, cDNAs, genes and DNA blocks are all sequence records. They differ in what is
   worth writing down beside the sequence — a plasmid has a backbone and a
   resistance, a gene has a species and an accession — but not in what you do
   with them: the map, the digest, the PCR and the cloning tools apply to all
   three.

   So they share the `plasmids` store and differ by a `kind` field, and the
   three pages are three filtered views of it. The alternative, three real
   categories, would mean teaching the sequence page, the #plasmid/<id>
   route, the tab bar, @-mentions and the box maps about all three — a large
   change to the most complicated page in the notebook, for a distinction
   that is only ever about which columns to show.

   A record with no kind is a plasmid: that is what every record was before
   this existed, so nothing needs migrating. */
var INV_STORE = { cdnas: 'plasmids', genes: 'plasmids', blocks: 'plasmids' };
var INV_KIND = { plasmids: 'plasmid', cdnas: 'cdna', genes: 'gene', blocks: 'block' };
var CLONING_TABS = ['plasmids', 'cdnas', 'genes', 'blocks'];
// The page a record of this kind is listed on.
function cloningTab(kind) {
  return CLONING_TABS.filter(function (t) { return INV_KIND[t] === (kind || 'plasmid'); })[0] || 'plasmids';
}
function invStore(tab) { return INV_STORE[tab] || tab; }
function kindOf(item) { return (item && item.kind) || 'plasmid'; }
/* The records a view shows: its store, narrowed to its kind. */
function invItems(tab) {
  var all = getInventory()[invStore(tab)] || [];
  var want = INV_KIND[tab];
  if (!want || !INV_STORE[tab] && tab !== 'plasmids') return all;
  return all.filter(function (x) { return kindOf(x) === want; });
}

/* ---- ordering requests ----

   A request is a small workflow, not a thing on a shelf: somebody asks, the
   PI orders, it arrives. The states are deliberately four and no more — any
   more and people stop updating them, and a status nobody maintains is worse
   than none because it reads as true.

   Open requests sort to the top, urgent first, so the page opens on what
   needs doing rather than on the history. */
var REQ_STATES = ['requested', 'ordered', 'arrived', 'declined'];
var REQ_LABEL = { requested: 'Requested', ordered: 'Ordered', arrived: 'Arrived', declined: 'Declined' };
var REQ_OPEN = { requested: true, ordered: true };
var REQ_URGENCY = ['', 'routine', 'soon', 'urgent'];
function reqRank(item) {
  var s = item.status || 'requested';
  var open = REQ_OPEN[s] ? 0 : 1;
  var urgency = { urgent: 0, soon: 1, routine: 2 }[item.urgency] != null
    ? { urgent: 0, soon: 1, routine: 2 }[item.urgency] : 3;
  return open + '' + urgency + (s === 'requested' ? '0' : '1');
}

var INV_SORT = { cells: ['tank', 'rack', 'box', 'position'] };
function invSortKeys(cat, cfg) { return INV_SORT[cat] || [cfg.fields[0]]; }

/* What makes one slot in a freezer different from another.

   The whole location, not the box name alone: a lab that numbers its boxes
   within each rack has a "Box 1" in every rack, and matching on the name
   would call two different physical boxes the same one and refuse a position
   that is genuinely free. */
var INV_SLOT = {
  cells: ['tank', 'rack', 'box', 'position'],
  stocks: ['freezer', 'shelf', 'box', 'position'],
  plasmids: ['freezer', 'box', 'position'],
  // Enzymes and reagents record the shelf as free text under Storage, which
  // is the same thing a freezer name is here: what separates two boxes that
  // share a name.
  enzymes: ['storage', 'box', 'position'],
  kits: ['storage', 'box', 'position']
};
/* The values already in use for a field, to offer while somebody types.

   Box had this; Tank and Rack did not, and the cost showed. One vial ended
   up filed under "Room 206" / "3 (Gray)" while every other vial in the same
   physical rack said "Liquid N₂ Tank 206" / "3 (Grey)". Neither entry is
   wrong on its own, but nothing tells the app they mean the same shelf, so
   it sorts them apart and counts them as different places.

   Deduplicated the same way a clash is detected, so "3 (Grey)" and
   "3 grey" collapse to one suggestion rather than offering both. */
function invValuesFor(cat, field) {
  var seen = {}, out = [];
  (getInventory()[cat] || []).forEach(function (it) {
    var v = String(it[field] == null ? '' : it[field]).trim();
    if (!v || seen[bulkKey(v)]) return;
    seen[bulkKey(v)] = true;
    out.push(v);
  });
  return out.sort(function (a, b) {
    return invCollator ? invCollator.compare(a, b) : a.localeCompare(b, undefined, { numeric: true });
  });
}
/* Two names for one place.

   A freezer location is free text, so one shelf can be written two ways and
   the app has no way to know. The cost is not cosmetic: the two spellings
   sort apart, the box map counts them as separate places, and a vial is
   recorded somewhere it is not.

   The signal is a location holding a single vial while another holds many.
   Spelling on its own is not usable: labs number things in sequence, so
   "Tank 1" and "Tank 5" differ by one character and are two real tanks, as
   do "Rack A" and "Rack B". Flagging those would train everybody to ignore
   the warning. A lone vial off on its own is the thing worth a look, and it
   catches what spelling cannot — "Room 206" and "Liquid N₂ Tank 206" have
   no characters in common to compare.

   Where the two names are *also* near-identical, that is said, because it
   turns a question into near-certainty.

   None of it is proof, so this asks rather than asserts, and never edits.
   Only somebody who knows the freezer can say which name is right. */
function editDistance(a, b) {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > 2) return 99;   // nothing this far apart interests us
  var prev = [], cur = [], i, j;
  for (j = 0; j <= b.length; j++) prev[j] = j;
  for (i = 1; i <= a.length; i++) {
    cur[0] = i;
    for (j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur.slice();
  }
  return prev[b.length];
}
function locationClashes(cat, field) {
  var counts = {}, raw = {};
  (getInventory()[cat] || []).forEach(function (it) {
    var v = String(it[field] == null ? '' : it[field]).trim();
    if (!v) return;
    var k = bulkKey(v);
    counts[k] = (counts[k] || 0) + 1;
    if (!raw[k]) raw[k] = v;
  });
  var keys = Object.keys(counts);
  if (keys.length < 2) return [];
  var busiest = keys.reduce(function (m, k) { return counts[k] > counts[m] ? k : m; }, keys[0]);
  if (counts[busiest] < 3) return [];      // too few vials anywhere to call one of them odd
  return keys.filter(function (k) {
    return k !== busiest && counts[k] === 1;
  }).map(function (k) {
    return {
      a: raw[k], aCount: counts[k],
      b: raw[busiest], bCount: counts[busiest],
      why: editDistance(k, busiest) <= 2 ? 'and they are spelled almost the same' : 'while the rest sit together'
    };
  });
}

function invDatalist(id, cat, field) {
  return '<datalist id="' + id + '">' + invValuesFor(cat, field).map(function (v) {
    return '<option value="' + esc(v) + '">';
  }).join('') + '</datalist>';
}

function slotKey(cat, item) {
  var keys = INV_SLOT[cat];
  if (!keys) return null;
  var parts = keys.map(function (k) { return bulkKey(item[k]); });
  // No position means it has not been given a slot yet, so it clashes with
  // nothing — a vial can be recorded before anybody decides where it goes.
  return parts[parts.length - 1] ? parts.join('|') : null;
}
/* Whether this save is what puts the item in that position: a new vial, or
   one being moved. Editing a vial that already sat in a shared position must
   not be refused — the clash is older than the edit, and blocking the save
   would make it harder to correct rather than easier. */
function slotIsNew(cat, item) {
  if (!editingInvItem) return true;
  return slotKey(cat, item) !== slotKey(cat, editingInvItem);
}
/* Whether two records are in the same physical place.

   The box has to be filled in on both and agree, and the squares they take
   up have to overlap: that is what a box map draws, and two records it
   draws on one square are in one square whatever else their rows say. A
   record can take several squares, so this is an overlap and not an equal:
   a buffer in A2-A3 and a tube in A3 are in the same place, and comparing
   the two position fields as text would have said they were not.

   Everything above the box — the freezer, the tank, the rack, the shelf a
   reagent is on — only separates them when both records state it and the
   two differ. A blank is not a disagreement: a vial added from a box map
   knows its box and its position but not which shelf the box sits on, and
   an unrecorded shelf is no evidence of a different shelf. Treating it as
   one let a vial be filed on top of another from the map, which is the one
   place the clash would have been visible. */
function cellsOverlap(a, b) {
  var seen = {};
  a.forEach(function (p) { seen[p.r + ',' + p.c] = true; });
  return b.some(function (p) { return seen[p.r + ',' + p.c]; });
}
function sameSlot(cat, a, b, dims) {
  var keys = INV_SLOT[cat];
  if (!keys) return false;
  // Without the box's own layout, read the positions in a default box: a
  // caller with no dims to hand should still get the common cases right.
  dims = dims || BOX_LAYOUTS[BOX_DEFAULT_LAYOUT];
  var box = bulkKey(a.box);
  if (!box || box !== bulkKey(b.box)) return false;
  for (var j = 0; j < keys.length; j++) {
    if (keys[j] === 'box' || keys[j] === keys[keys.length - 1]) continue;
    var x = bulkKey(a[keys[j]]), y = bulkKey(b[keys[j]]);
    if (x && y && x !== y) return false;
  }
  return cellsOverlap(parsePositions(a.position, dims), parsePositions(b.position, dims));
}
/* How big the box is, so a position reads the same at the save as on the
   map: "12" is a different square in a 9×9 than in a 10×10. */
function boxDimsFor(cat, name) {
  var b = String(name == null ? '' : name).trim() ? findBox(boxKey(cat, name)) : null;
  return b ? b.dims : BOX_LAYOUTS[BOX_DEFAULT_LAYOUT];
}
/* The item already sitting where this one wants to go, if there is one. */
function slotTakenBy(cat, item) {
  if (!INV_SLOT[cat] || !slotKey(cat, item)) return null;
  var dims = boxDimsFor(cat, item.box);
  if (!parsePositions(item.position, dims).length) return null;
  return (getInventory()[cat] || []).filter(function (x) {
    return x.id !== item.id && sameSlot(cat, item, x, dims);
  })[0] || null;
}

/* One tube per square. The box map paints two records sharing a position in
   red, which is the right thing to do about one that already exists — but it
   should not be possible to make a new one, and refusing at the save is the
   only moment anybody is looking. Returns false having said what is there. */
function boxPositionOk(cat, item) {
  var there = slotIsNew(cat, item) && slotTakenBy(cat, item);
  if (!there) return true;
  alert('Position ' + item.position + ' in box ' + (item.box || '—') +
    ' already holds ' + (there.name || 'something else') + '.' +
    '\n\nUse a free position, or edit that one if this is the same tube.');
  return false;
}

/* A copy, not a sort in place: `items` is the app's own array, and drawing a
   table should not quietly reorder the state that the CSV export, the box
   maps and the dashboard all read. */
function sortInventory(items, cfg, cat) {
  // Requests sort by what still needs doing, not alphabetically.
  if ((cat || currentInvTab) === 'requests') {
    return items.slice().sort(function (a, b) {
      var d = reqRank(a).localeCompare(reqRank(b));
      return d || invCompare(a, b, 'name');
    });
  }
  var keys = invSortKeys(cat || currentInvTab, cfg);
  return items.slice().sort(function (a, b) {
    for (var i = 0; i < keys.length; i++) {
      var d = invCompare(a, b, keys[i]);
      if (d) return d;
    }
    return 0;
  });
}

function renderInventory(tab) {
  currentInvTab = tab || currentInvTab;
  var cfg = INV_CONFIG[currentInvTab];
  var el = document.getElementById('ln-invtable-' + currentInvTab);
  if (!el || !cfg) return;
  var all = invItems(currentInvTab);

  // The search box is the single source of truth, so a filter survives
  // leaving the page and coming back.
  var box = document.getElementById('ln-invsearch-' + currentInvTab);
  var q = (box && box.value || '').trim().toLowerCase();
  var items = !q ? all : all.filter(function (item) {
    for (var i = 0; i < cfg.fields.length; i++) {
      if (String(item[cfg.fields[i]] || '').toLowerCase().indexOf(q) >= 0) return true;
    }
    return false;
  });

  if (!all.length) { el.innerHTML = '<div class="ln-empty">No ' + INV_LABELS[currentInvTab].many + ' added yet.</div>'; return; }
  if (!items.length) { el.innerHTML = '<div class="ln-empty">Nothing here matches \u201c' + esc(q) + '\u201d.</div>'; return; }
  items = sortInventory(items, cfg);

  // Expiry summary, kits only.
  var banner = '';
  if (currentInvTab === 'kits') {
    var expired = 0, soon = 0;
    all.forEach(function (item) {
      var st = expiryState(item.expiry);
      if (st && st.cls === 'expired') expired++; else if (st) soon++;
    });
    if (expired || soon) {
      var parts = [];
      if (expired) parts.push('<strong>' + expired + '</strong> expired');
      if (soon) parts.push('<strong>' + soon + '</strong> expiring within 30 days');
      banner = '<div class="ln-inv-alert ' + (expired ? 'expired' : 'soon') + '">\u26a0 ' + parts.join(' \u00b7 ') + '</div>';
    }
    /* What has run out of aliquots, said at the top. Counted across the
       whole category rather than the filtered view, so a search does not
       make the lab look better stocked than it is. */
    var out = 0, last = 0;
    all.forEach(function (item) {
      var n = aliquotCount(item);
      if (n === 0) out++; else if (n === 1) last++;
    });
    if (out || last) {
      var aq = [];
      if (out) aq.push('<strong>' + out + '</strong> out of aliquots');
      if (last) aq.push('<strong>' + last + '</strong> down to the last one');
      banner += '<div class="ln-inv-alert ' + (out ? 'expired' : 'soon') + '">\u26a0 ' + aq.join(' \u00b7 ') +
        ' \u2014 worth an order request before somebody needs it.</div>';
    }
  }

  // What is still waiting on somebody, said at the top so the PI can see the
  // queue without reading the table.
  if (currentInvTab === 'requests') {
    var waiting = all.filter(function (r) { return REQ_OPEN[r.status || 'requested']; });
    var urgent = waiting.filter(function (r) { return r.urgency === 'urgent'; }).length;
    if (waiting.length) {
      banner = '<div class="ln-inv-alert ' + (urgent ? 'expired' : 'soon') + '">' +
        '<strong>' + waiting.length + '</strong> open request' + (waiting.length === 1 ? '' : 's') +
        (urgent ? ' · <strong>' + urgent + '</strong> marked urgent' : '') +
        ' · ' + all.filter(function (r) { return (r.status || 'requested') === 'requested'; }).length +
        ' not yet ordered</div>';
    }
  }

  /* Tissue culture: the lines that are down to their last vial.
     Counted across the whole category, not the filtered view \u2014 a search for
     "HEK" must not make a line look like its last vial because the others
     are hidden. Thawing the only vial of a line is how a line leaves the lab,
     so it is said at the top and marked on the row. */
  var lastVials = {};
  if (currentInvTab === 'cells') {
    var byLine = {};
    all.forEach(function (item) {
      var k = bulkKey(item.name);
      if (k) (byLine[k] = byLine[k] || []).push(item);
    });
    Object.keys(byLine).forEach(function (k) { if (byLine[k].length === 1) lastVials[k] = true; });
    var names = Object.keys(byLine).filter(function (k) { return lastVials[k]; })
      .map(function (k) { return byLine[k][0].name; }).sort();
    if (names.length) {
      banner = '<div class="ln-inv-alert expired">\u26a0 <strong>' + names.length + ' cell line' +
        (names.length === 1 ? '' : 's') + ' down to the last vial:</strong> ' +
        names.map(esc).join(', ') + ' \u2014 expand before thawing the last one.</div>';
    }
    // Locations that look like two names for one place. A question, not a
    // verdict: the app cannot know, and nothing is changed on their behalf.
    [['tank', 'tank'], ['rack', 'rack'], ['box', 'box']].forEach(function (f) {
      locationClashes('cells', f[0]).forEach(function (c) {
        banner += '<div class="ln-inv-alert soon">\u26a0 One vial is the only thing in ' + f[1] +
          ' <strong>' + esc(c.a) + '</strong>, ' + c.why + ' as <strong>' + esc(c.b) +
          '</strong> (' + c.bCount + ' vials). Same place? Edit the odd one to match \u2014 ' +
          'until then they are filed, sorted and mapped as two.</div>';
      });
    });
  }

  var count = q ? '<div class="ln-inv-count">' + items.length + ' of ' + all.length + ' shown</div>' : '';

  el.innerHTML = banner + count + '<div style="overflow-x:auto;"><table class="ln-table"><thead><tr>' +
    cfg.cols.map(function (c) { return '<th>' + c + '</th>'; }).join('') + '<th class="ln-row-actions">Actions</th></tr></thead><tbody>' +
    items.map(function (item) {
      // The id is on the row so an @-mention of this item can point straight
      // at it rather than leaving somebody to find it in the table.
      return '<tr data-item-id="' + esc(item.id || '') + '">' + cfg.fields.map(function (f) {
        var val = esc(item[f] || '\u2014');
        if (f === 'name' && CLONING_TABS.indexOf(currentInvTab) >= 0 && item.name) {
          val = '<a href="#plasmid/' + esc(item.id) + '" class="ln-box-link" onclick="openPlasmid(\'' + item.id + '\');return false;">' + esc(item.name) + '</a>';
        }
        if (f === 'expiry') {
          var st = expiryState(item[f]);
          if (st) val = '<span class="ln-exp ' + st.cls + '">' + val + ' \u00b7 ' + st.note + '</span>';
        }
        // The count is marked where it is read, not only in the banner.
        if (f === 'aliquots' && currentInvTab === 'kits') {
          var aq = aliquotState(item);
          if (aq) val = '<span class="ln-exp ' + aq.cls + '">' + val + ' \u00b7 ' + aq.note + '</span>';
        }
        // A request's status is the thing you change most, so it is a control
        // in the row rather than a trip through the edit form.
        if (f === 'status' && currentInvTab === 'requests') {
          var st = item.status || 'requested';
          val = '<select class="ln-req-status ' + esc(st) + '" onchange="setRequestStatus(\'' + esc(item.id) + '\',this.value)">' +
            REQ_STATES.map(function (s) {
              return '<option value="' + s + '"' + (s === st ? ' selected' : '') + '>' + REQ_LABEL[s] + '</option>';
            }).join('') + '</select>';
        }
        if (f === 'urgency' && currentInvTab === 'requests' && item.urgency) {
          val = '<span class="ln-req-urgency ' + esc(item.urgency) + '">' + esc(item.urgency) + '</span>';
        }
        // The only vial of its line, marked where the line is named.
        if (f === 'name' && currentInvTab === 'cells' && lastVials[bulkKey(item.name)]) {
          val += ' <span class="ln-exp expired">last vial</span>';
        }
        // A box name opens that box's map.
        if (f === 'box' && item.box && BOX_CATS.indexOf(currentInvTab) >= 0) {
          val = '<a href="#" class="ln-box-link" data-box="' + esc(item.box) + '" onclick="openBoxByName(this.dataset.box,\'' + currentInvTab + '\');return false;" title="Open box map">' + esc(item.box) + ' ▦</a>';
        }
        // Map links open in a new tab; only http(s), so a typed "javascript:" can't run.
        if (f === 'mapLink' && /^https?:\/\//i.test(item[f] || '')) {
          val = '<a href="' + esc(item[f]) + '" target="_blank" rel="noopener" class="ln-map-link">Map \u2197</a>';
        }
        var cls = f === 'notes' ? 'ln-notes-cell' : f === 'serial' ? 'ln-nowrap' : f === 'description' ? 'ln-wide-cell' : '';
        return '<td' + (cls ? ' class="' + cls + '"' : '') + '>' + val + '</td>';
      }).join('') +
      '<td class="ln-row-actions">' +
        (CLONING_TABS.indexOf(currentInvTab) >= 0 ? '<button class="ln-icon-btn" title="Open the sequence page" onclick="openPlasmid(\'' + item.id + '\')">Open</button>' +
          '<button class="ln-icon-btn" title="Make a copy of this ' + esc(INV_LABELS[currentInvTab].one) + '" onclick="copyPlasmid(\'' + item.id + '\')">\u29c9 Copy</button>' : '') +
        // Four vials of the same freeze differ only in where they sit, and
        // typing the other eight fields out four times is how they end up
        // disagreeing with each other.
        (currentInvTab === 'cells' ? '<button class="ln-icon-btn" title="Copy this vial to another position" onclick="copyInvItem(\'' + item.id + '\')">\u29c9</button>' : '') +
        // Taking an aliquot is the commonest thing that happens to a reagent.
        // Behind the edit form it would not get done, and a count nobody
        // decrements is worse than no count at all.
        (currentInvTab === 'kits' && aliquotCount(item) ? '<button class="ln-icon-btn" title="Took one aliquot \u2014 ' +
          (aliquotCount(item) - 1) + ' left after this" onclick="takeAliquot(\'' + item.id + '\')">\u22121</button>' : '') +
        '<button class="ln-icon-btn" title="Edit" onclick="openInventoryModal(\'' + item.id + '\')">\u270e</button>' +
        '<button class="ln-icon-btn danger" title="Remove" onclick="deleteInvItem(\'' + currentInvTab + '\',\'' + item.id + '\')">\u2715</button>' +
      '</td></tr>';
    }).join('') + '</tbody></table></div>';
}

/* Download one category as CSV, for ordering lists and audits. */
function exportInventoryCSV(cat) {
  var cfg = INV_CONFIG[cat], items = invItems(cat);
  if (!items.length) { alert('There is nothing in ' + INV_LABELS[cat].many + ' to export yet.'); return; }
  // In the same order as the page. A spreadsheet handed to somebody for an
  // order or an audit should not arrive shuffled by when each row was typed.
  items = sortInventory(items, cfg, cat);
  var rows = [cfg.cols].concat(items.map(function (item) {
    return cfg.fields.map(function (f) { return item[f] == null ? '' : String(item[f]); });
  }));
  var csv = rows.map(function (r) { return r.map(csvCell).join(','); }).join('\r\n');
  // BOM so Excel reads the UTF-8 in °C, 5'→3' and G↓AATTC correctly.
  saveFile('elias-lab-' + cat + '-' + new Date().toISOString().slice(0, 10) + '.csv', '\ufeff' + csv, 'text/csv;charset=utf-8');
}
function csvCell(v) {
  // A leading = + - or @ makes Excel treat the cell as a formula; prefix it.
  if (/^[=+\-@]/.test(v)) v = "'" + v;
  return '"' + v.replace(/"/g, '""') + '"';
}
/* One aliquot taken off the shelf.

   No confirmation: it is one click to undo by editing, and a dialog in
   front of something people do several times a day is how they stop doing
   it. Two people taking the last two at the same moment will each write
   their own number and one will win — the fix for that is a word at the
   bench, not a lock in a notebook.

   The tube leaves its square as well. The count used to drop on its own and
   the box map went on drawing a tube that had been used, so ten aliquots in
   C1-C5 and D1-D5 became nine aliquots in the same ten squares. The last
   square goes with the tube — D5 there — because a run is filled in order
   and emptied from the far end. */
async function takeAliquot(id) {
  var item = (getInventory().kits || []).filter(function (x) { return x.id === id; })[0];
  var n = aliquotCount(item);
  if (!item || !n) return;
  var next = Object.assign({}, item, { aliquots: String(n - 1) });
  if (String(item.box || '').trim() && String(item.position || '').trim()) {
    var box = findBox(boxKey('kits', item.box));
    var kept = positionsAfterTaking(item.position, n - 1, box ? box.dims : boxDims(null));
    if (kept !== null) next.position = kept;
  }
  try {
    await DB.upsertInventory('kits', next);
  } catch (e) {
    alert('Could not update the aliquot count: ' + e.message);
  }
  renderInventory('kits');
  if (lnCurrentSection === 'boxes') renderBoxes();
}
/* The squares that are left once the count has dropped to `left`.

   Never more squares than tubes: the ones past the count are given up, last
   first. That is one square for an ordinary take, and it is also what puts
   right a record whose count had already run ahead of its squares. Fewer
   squares than tubes is left alone — the tube that was taken may well have
   been one of those the map never knew about.

   null means "leave the position as it is": nothing to give up, or a
   position that names no square in this box, which is somebody's note and
   not ours to rewrite. */
function positionsAfterTaking(position, left, dims) {
  var cells = parsePositions(position, dims);
  if (!cells.length || cells.length <= left) return null;
  return formatPositions(cells.slice(0, Math.max(0, left)), dims, /^[\s\d,;.\-–—]+$/.test(String(position)));
}
/* Squares back into the words somebody would type: runs along a row, rows
   that hold the same run folded into a block, so nine squares come back as
   "A1-C3" and not as nine names. Numbered positions stay numbered. */
function formatPositions(cells, dims, numbered) {
  if (!cells.length) return '';
  var out = [], i;
  if (numbered) {
    var idx = cells.map(function (c) { return c.r * dims.cols + c.c + 1; }).sort(function (a, b) { return a - b; });
    for (i = 0; i < idx.length; i++) {
      var from = idx[i];
      while (i + 1 < idx.length && idx[i + 1] === idx[i] + 1) i++;
      out.push(from === idx[i] ? String(from) : from + '-' + idx[i]);
    }
    return out.join(', ');
  }
  var sorted = cells.slice().sort(function (x, y) { return x.r - y.r || x.c - y.c; });
  var runs = [];
  for (i = 0; i < sorted.length; i++) {
    var run = { r0: sorted[i].r, r1: sorted[i].r, c0: sorted[i].c, c1: sorted[i].c };
    while (i + 1 < sorted.length && sorted[i + 1].r === run.r0 && sorted[i + 1].c === run.c1 + 1) { i++; run.c1 = sorted[i].c; }
    var above = runs[runs.length - 1];
    // A single square is not folded into the one above it: "A1, B1" reads as
    // two tubes, "A1-B1" as a guess at what was meant.
    if (above && run.c1 > run.c0 && above.r1 === run.r0 - 1 && above.c0 === run.c0 && above.c1 === run.c1) above.r1 = run.r0;
    else runs.push(run);
  }
  return runs.map(function (b) {
    var a = cellName({ r: b.r0, c: b.c0 }), z = cellName({ r: b.r1, c: b.c1 });
    return a === z ? a : a + '-' + z;
  }).join(', ');
}

/* Moving a request along. Anybody can do it: the person who asked knows when
   it arrived, and the PI knows when it was ordered. */
async function setRequestStatus(id, status) {
  var item = (getInventory().requests || []).filter(function (x) { return x.id === id; })[0];
  if (!item || REQ_STATES.indexOf(status) < 0) return;
  var next = Object.assign({}, item, { status: status });
  // Stamp who moved it and when, so "ordered" is answerable later.
  var user = currentUser();
  next[status + 'By'] = user ? user.name : 'Unknown';
  next[status + 'On'] = new Date().toISOString().slice(0, 10);
  try {
    await DB.upsertInventory('requests', next);
  } catch (e) {
    alert('Could not update the request: ' + e.message);
  }
  renderInventory('requests');
}

async function deleteInvItem(tab, id) {
  if (!confirm('Remove this item?')) return;
  await DB.removeInventory(invStore(tab), id); renderInventory(tab);
  if (lnCurrentSection === 'boxes') renderBoxes();
}

// ── STORAGE BOXES ──────────────────────────────────────────
/* A box is an inventory item of category 'boxes': { name, cat, layout,
   freezer, notes }. Each box holds one inventory type (cat: plasmids, stocks
   or cells), so "Box 1" of glycerol stocks and "Box 1" of cell lines are two
   different boxes. Its vials are the items of that type whose Box matches the
   name (case and spacing ignored), placed by Position: "A3" style, or a
   number counted row by row (1-81 in a 9x9). A box name used by vials but
   never set up still shows, assumed 9x9.
   Set-ups saved before boxes had a type have no `cat`; they apply to every
   type using that name until edited, when they are saved with the type. */
var BOX_CATS = ['plasmids', 'stocks', 'cells', 'enzymes', 'kits'];
var BOX_TYPE_NAMES = {
  plasmids: 'Plasmid boxes', stocks: 'Glycerol stock boxes', cells: 'Tissue culture boxes',
  enzymes: 'Restriction enzyme boxes', kits: 'Kit and reagent boxes', general: 'General boxes'
};
/* A General box takes any tube: a miniprep, a primer, a PCR fragment, a
   DNA block. Most of those have no Box and Position of their own (primers
   live in the Primer Generator, PCR fragments nowhere at all), so a General
   box keeps its tubes on its own set-up as `tubes`, each { id, kind, name,
   position, conc, date, owner, notes }, and they are added and edited from
   the box map. */
var BOX_GENERAL = 'general';
var GENERAL_KINDS = ['Plasmid', 'Primer', 'PCR fragment', 'DNA block', 'Genomic DNA', 'RNA / cDNA', 'Other'];
var GENERAL_COLS = [
  { f: 'kind', label: 'Type' }, { f: 'name', label: 'Name' }, { f: 'conc', label: 'Conc.' },
  { f: 'date', label: 'Date' }, { f: 'owner', label: 'Owner' }, { f: 'notes', label: 'Notes' }
];
// The class a tube is drawn with, so a primer and a plasmid look different.
function generalKindClass(kind) {
  var i = GENERAL_KINDS.indexOf(kind);
  return 'gk' + (i < 0 ? GENERAL_KINDS.length - 1 : i);
}
function vialClass(v) { return v.cat === BOX_GENERAL ? BOX_GENERAL + ' ' + generalKindClass(v.item.kind) : v.cat; }
/* Where the box itself is, in each type's own words: the one field above the
   box that says which freezer, tank or shelf to walk to. A box takes it from
   its vials when its own is blank, and lends it back when a vial is added
   from the map. */
var BOX_WHERE = { plasmids: 'freezer', stocks: 'freezer', cells: 'tank', enzymes: 'storage', kits: 'storage', general: 'freezer' };
var BOX_LAYOUTS = { '9x9': { rows: 9, cols: 9 }, '10x10': { rows: 10, cols: 10 }, '5x5': { rows: 5, cols: 5 } };
var BOX_DEFAULT_LAYOUT = '9x9';
var boxView = null;      // key of the open box, or null for the list of boxes
var boxSelected = null;  // 'r,c' of the selected cell in the open box

/* Only the three types above have a Box and a Position, so only they can sit
   in a box map. A set-up saved with any other type is still a box somebody
   made: it is listed, says what it is, and can be retyped or deleted.

   It used to be built into the index and then rendered into no group at all,
   because the list had one group per type and the types were a fixed three.
   A box for restriction enzymes was therefore in the database, on no page,
   with nothing said about it — it had simply disappeared. Nothing reaches
   the page except through a group, so the list is grouped by the types the
   boxes actually claim, and anything left over is shown rather than dropped. */
function boxCanHold(cat) { return cat === BOX_GENERAL || BOX_CATS.indexOf(cat) >= 0; }
function boxCatOne(cat) { return cat === BOX_GENERAL ? 'General' : (INV_LABELS[cat] && INV_LABELS[cat].one) || String(cat); }
function boxCatMany(cat) { return cat === BOX_GENERAL ? 'general' : (INV_LABELS[cat] && INV_LABELS[cat].many) || String(cat); }
// What a box's tubes are called, one or many.
function vialNoun(v) { return v.cat === BOX_GENERAL ? (v.item.kind || 'Tube') : INV_LABELS[v.cat].one; }
// A box has to be nameable to be opened, renamed or deleted.
function boxLabel(b) { return b.name || 'Box with no name'; }
// What can be placed in a box, in a sentence, so adding a type updates every
// page that explains the rule rather than leaving one behind saying three.
function boxTypeList() {
  var names = BOX_CATS.map(boxCatMany);
  return names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1];
}
function boxGroupName(cat) {
  if (!cat) return 'Type not set';
  return BOX_TYPE_NAMES[cat] || (boxCatOne(cat) + ' boxes — not a box type');
}
// The three box types first, then any other type a stored box claims.
function boxGroupCats(shown) {
  var seen = {}, extra = [];
  shown.forEach(function (b) {
    if (!b.cat || boxCanHold(b.cat) || seen[b.cat]) return;
    seen[b.cat] = true; extra.push(b.cat);
  });
  return BOX_CATS.concat([BOX_GENERAL], extra.sort(), [null]);
}

function boxKey(cat, name) { return (cat || 'any') + ':' + bulkKey(name); }
function boxDims(def) { return BOX_LAYOUTS[def && def.layout] || BOX_LAYOUTS[BOX_DEFAULT_LAYOUT]; }
function boxTypeOne(cat) { return cat ? boxCatOne(cat).toLowerCase() : 'any'; }
function vialLabel(cat, it) {
  if (cat === 'stocks') return it.serial || it.description || 'Stock';
  return it.name || (cat === BOX_GENERAL ? it.kind || 'Tube' : INV_LABELS[cat].one);
}
/* The squares a position refers to.

   One tube is one square, but a reagent split into aliquots is several: the
   twelve tubes of a transfection buffer are one record and sit in a run of
   positions, and refusing to draw them because "A2-A3" is not a square
   meant the whole record fell out of the map. So a position is a list of
   squares — "A3", "A2-A3", "A1-C3", "1-12", or any of those separated by
   commas — and the record is drawn in every one of them.

   A lettered range is a block, the way a range of wells on a plate is:
   A1-C3 is the rectangle between those corners, nine squares. A numbered
   range is a run, because a number already counts row by row: 1-12 is the
   first twelve squares of the box. Anything that does not parse, or that
   lands outside the box, comes back empty, and the record is listed as
   needing a position rather than drawn somewhere it is not. */
function cellInside(r, c, dims) { return r >= 0 && c >= 0 && r < dims.rows && c < dims.cols; }
function parseOneCell(s, dims) {
  var r, c, m;
  if ((m = /^([A-Z])0*(\d{1,2})$/.exec(s))) { r = m[1].charCodeAt(0) - 65; c = +m[2] - 1; }
  else if ((m = /^0*(\d{1,3})$/.exec(s))) { var i = +m[1] - 1; r = Math.floor(i / dims.cols); c = i % dims.cols; }
  else return null;
  return cellInside(r, c, dims) ? { r: r, c: c } : null;
}
function cellsBetween(a, b, dims, linear) {
  var out = [], r, c, i;
  if (linear) {
    var i0 = a.r * dims.cols + a.c, i1 = b.r * dims.cols + b.c;
    if (i1 < i0) { i = i0; i0 = i1; i1 = i; }
    for (i = i0; i <= i1; i++) out.push({ r: Math.floor(i / dims.cols), c: i % dims.cols });
    return out;
  }
  for (r = Math.min(a.r, b.r); r <= Math.max(a.r, b.r); r++) {
    for (c = Math.min(a.c, b.c); c <= Math.max(a.c, b.c); c++) out.push({ r: r, c: c });
  }
  return out;
}
function cellsOfPart(part, dims) {
  var raw = String(part == null ? '' : part).trim().toUpperCase();
  if (!raw) return [];
  var strip = function (x) { return x.replace(/[\s_:]/g, ''); };
  var m = /^(.+?)\s*(?:-|–|—|\.\.)\s*(.+)$/.exec(raw);
  if (m) {
    var a = parseOneCell(strip(m[1]), dims), b = parseOneCell(strip(m[2]), dims);
    if (a && b) return cellsBetween(a, b, dims, /^\d+$/.test(strip(m[1])) && /^\d+$/.test(strip(m[2])));
  }
  // Not a range after all: "A-3" and "A_3" are how some people write A3.
  var one = parseOneCell(strip(raw).replace(/-/g, ''), dims);
  return one ? [one] : [];
}
function parsePositions(pos, dims) {
  var out = [], seen = {};
  String(pos == null ? '' : pos).split(/[,;]+/).forEach(function (part) {
    cellsOfPart(part, dims).forEach(function (cell) {
      var k = cell.r + ',' + cell.c;
      if (seen[k]) return;
      seen[k] = true;
      out.push(cell);
    });
  });
  return out.sort(function (x, y) { return x.r - y.r || x.c - y.c; });
}
// The first square, for the places that want one: null when nothing fits.
function parsePosition(pos, dims) { return parsePositions(pos, dims)[0] || null; }
function cellName(cell) { return String.fromCharCode(65 + cell.r) + (cell.c + 1); }

/* Every box: the set-up ones plus names vials use without a set-up box. */
function boxIndex() {
  var inv = getInventory(), boxes = {}, order = [];
  function get(cat, name) {
    var k = boxKey(cat, name);
    if (!boxes[k]) { boxes[k] = { key: k, cat: cat, name: String(name).trim(), def: null, vials: [] }; order.push(k); }
    return boxes[k];
  }
  var defs = inv.boxes || [];
  // A name is what vials match on, so a set-up without one holds nothing —
  // but it is still shown, because a row nobody can see is a row nobody can
  // delete either.
  defs.forEach(function (d) {
    if (!d.cat) return;
    var b = get(d.cat, d.name || '');
    b.def = d;
    if (d.cat === BOX_GENERAL) (d.tubes || []).forEach(function (t) { b.vials.push({ cat: BOX_GENERAL, item: t }); });
  });
  BOX_CATS.forEach(function (cat) {
    (inv[cat] || []).forEach(function (it) { if (String(it.box || '').trim()) get(cat, it.box).vials.push({ cat: cat, item: it }); });
  });
  // Untyped (older) set-ups: lend the layout to every type using the name.
  defs.forEach(function (d) {
    if (!d.name || d.cat) return;
    var used = BOX_CATS.filter(function (c) { return boxes[boxKey(c, d.name)]; });
    if (!used.length) { get(null, d.name).def = d; return; }
    used.forEach(function (c) {
      var b = boxes[boxKey(c, d.name)];
      if (!b.def) { b.def = d; b.sharedDef = used.length > 1; }
    });
  });
  return order.map(function (k) {
    var b = boxes[k];
    if (b.def && b.def.name) b.name = b.def.name;
    b.dims = boxDims(b.def);
    b.cells = {}; b.unplaced = [];
    b.vials.forEach(function (v) {
      // One record, every square it names: twelve aliquots of one buffer are
      // twelve squares and one row in the contents.
      var ps = parsePositions(v.item.position, b.dims);
      if (!ps.length) { b.unplaced.push(v); return; }
      ps.forEach(function (p) {
        (b.cells[p.r + ',' + p.c] = b.cells[p.r + ',' + p.c] || []).push(v);
      });
    });
    b.placed = Object.keys(b.cells).length;
    // Where it is: the box's own freezer, else what its vials say.
    b.where = (b.def && b.def.freezer) || (b.vials.map(function (v) { return v.item[BOX_WHERE[v.cat]] || ''; }).filter(Boolean)[0] || '');
    return b;
  }).sort(function (a, b) { return a.name.localeCompare(b.name, undefined, { numeric: true }); });
}
function findBox(key) { return boxIndex().filter(function (x) { return x.key === key; })[0] || null; }

function openBoxesPage() { boxView = null; boxSelected = null; lnShow('boxes'); }
function openBox(key) { boxView = key; boxSelected = null; lnShow('boxes'); }
function openBoxByName(name, cat) { openBox(boxKey(cat, name)); }
function renderBoxes() {
  var el = document.getElementById('ln-boxes-body');
  if (!el) return;
  var all = boxIndex();
  var box = boxView && all.filter(function (b) { return b.key === boxView; })[0];
  if (boxView && !box) boxView = null; // renamed or emptied
  el.innerHTML = box ? boxDetailHtml(box) : boxListHtml(all);
}

function boxListHtml(all) {
  var box = document.getElementById('ln-boxsearch');
  var q = box ? box.value : '';
  return '<div class="ln-section-header"><div><h2>Storage Boxes</h2><p>Freezer, liquid-nitrogen and bench boxes: open one to see what sits in every position</p></div>' +
    '<div class="ln-header-actions"><button class="ln-add-btn ghost" onclick="window.print()">\ud83d\udda8 Print</button><button class="ln-add-btn" onclick="openBoxModal()">+ New Box</button></div></div>' +
    '<input class="ln-search" id="ln-boxsearch" placeholder="🔍 Search boxes or freezers..." value="' + esc(q) + '" oninput="document.getElementById(\'ln-box-listbody\').innerHTML = boxListBody(boxIndex(), this.value)" style="margin-bottom:1.5rem;">' +
    '<div id="ln-box-listbody">' + boxListBody(all, q) + '</div>';
}
function boxListBody(all, q) {
  q = String(q || '').trim().toLowerCase();
  var shown = !q ? all : all.filter(function (b) { return (b.name + ' ' + b.where).toLowerCase().indexOf(q) >= 0; });
  if (!all.length) return '<div class="ln-empty">No boxes yet. Click "+ New Box", or give any of ' + esc(boxTypeList()) +
    ' a Box name and it appears here.</div>' + boxUnshownNote();
  if (!shown.length) return '<div class="ln-empty">No box matches “' + esc(q) + '”.</div>';
  // One group per type, so same-named boxes of different types sit apart.
  var placed = {}, out = '';
  boxGroupCats(shown).forEach(function (cat) {
    var group = shown.filter(function (b) { return b.cat === cat; });
    if (!group.length) return;
    group.forEach(function (b) { placed[b.key] = true; });
    out += '<h3 class="ln-box-group">' + esc(boxGroupName(cat)) + ' <span>' + group.length + '</span></h3>' +
      '<div class="ln-box-grid-list">' + group.map(boxCardHtml).join('') + '</div>';
  });
  // A box in the list but in no group is a box the page would lose in
  // silence, which is the one thing this list must not do.
  var left = shown.filter(function (b) { return !placed[b.key]; });
  if (left.length) out += '<h3 class="ln-box-group">Other boxes <span>' + left.length + '</span></h3>' +
    '<div class="ln-box-grid-list">' + left.map(boxCardHtml).join('') + '</div>';
  return out + boxUnshownNote();
}
/* A set-up with neither a name nor a type is not a box the page can draw:
   nothing can refer to it and there is nothing to label it with. Say how
   many there are instead of leaving them unseen in the database. */
function boxUnshownNote() {
  var n = (getInventory().boxes || []).filter(function (d) {
    return d && !String(d.name == null ? '' : d.name).trim() && !d.cat;
  }).length;
  if (!n) return '';
  return '<div class="ln-empty" style="margin-top:1.2rem;">' + n + ' saved box set-up' + (n === 1 ? '' : 's') +
    ' cannot be shown: no name and no type, so nothing in the lab can refer to ' + (n === 1 ? 'it' : 'them') + '.</div>';
}
function boxCardHtml(b) {
  var total = b.dims.rows * b.dims.cols, n = b.vials.length;
  var content = !b.cat ? '<span class="ln-vchip">empty · type not set</span>'
    : !boxCanHold(b.cat) ? '<span class="ln-vchip odd">' + esc(boxCatMany(b.cat)) + ' are not kept in boxes</span>'
    : b.cat === BOX_GENERAL ? generalChips(b)
    : '<span class="ln-vchip ' + b.cat + '">' + n + ' ' + (n === 1 ? INV_LABELS[b.cat].one.toLowerCase() : INV_LABELS[b.cat].many) + '</span>';
  return '<button type="button" class="ln-box-card" data-key="' + esc(b.key) + '" onclick="openBox(this.dataset.key)">' +
    '<div class="ln-box-card-name">' + esc(boxLabel(b)) + '</div>' +
    '<div class="ln-box-card-meta">' + (b.def ? esc(b.def.layout || BOX_DEFAULT_LAYOUT).replace('x', '×') : 'Layout not set') + (b.where ? ' · ' + esc(b.where) : '') + '</div>' +
    '<div class="ln-box-fill"><span style="width:' + Math.round(b.placed / total * 100) + '%"></span></div>' +
    '<div class="ln-box-card-count">' + b.placed + ' / ' + total + ' positions used' + (b.unplaced.length ? ' · <span class="warn">' + b.unplaced.length + ' without a position</span>' : '') + '</div>' +
    '<div class="ln-vchips">' + content + '</div></button>';
}

// A General box says what is in it, kind by kind: "3 primers, 1 plasmid".
function generalChips(b) {
  if (!b.vials.length) return '<span class="ln-vchip general">empty · any tube</span>';
  var counts = {};
  b.vials.forEach(function (v) { var k = v.item.kind || 'Other'; counts[k] = (counts[k] || 0) + 1; });
  return Object.keys(counts).map(function (k) {
    return '<span class="ln-vchip general ' + generalKindClass(k) + '">' + counts[k] + ' ' + esc(/^[A-Z][a-z]/.test(k) ? k.charAt(0).toLowerCase() + k.slice(1) : k) + (counts[k] === 1 || /s$/.test(k) ? '' : 's') + '</span>';
  }).join('');
}

function boxDetailHtml(b) {
  var d = b.dims, rowsHtml = '';
  var odd = !!(b.cat && !boxCanHold(b.cat));
  var type = !b.cat ? 'Box (type not set)' : boxCatOne(b.cat) + ' box' + (odd ? ' — not a box type' : '');
  var head = '<div class="ln-section-header"><div><a href="#" class="ln-back-link" onclick="openBoxesPage();return false;">← All boxes</a>' +
    '<h2>' + esc(boxLabel(b)) + '</h2><p>' + esc(type) + ' · ' + (b.def ? esc(b.def.layout || BOX_DEFAULT_LAYOUT).replace('x', '×') : 'layout not set (shown as 9×9)') +
    (b.where ? ' · ' + esc(b.where) : '') + ' · ' + b.placed + ' / ' + (d.rows * d.cols) + ' positions used</p></div>' +
    '<div class="ln-header-actions"><button class="ln-add-btn ghost" onclick="window.print()">\ud83d\udda8 Print</button>' +
      '<button class="ln-add-btn ghost" data-key="' + esc(b.key) + '" onclick="exportBoxCSV(this.dataset.key)">\u2193 CSV</button>' +
      '<button class="ln-add-btn ' + (b.def ? 'ghost' : '') + '" data-key="' + esc(b.key) + '" onclick="openBoxModal(this.dataset.key)">' + (b.def ? 'Edit box' : 'Set up this box') + '</button></div></div>' +
    (b.def && b.def.notes ? '<div class="ln-box-notes">' + esc(b.def.notes) + '</div>' : '') +
    /* One physical box can hold enzymes and master mixes at once, and each
       type is a map of its own: a tube is only ever drawn in the box of its
       own type, so looking for it in the other one finds an empty square.
       Say where the rest of the name's contents are rather than leaving
       somebody to conclude the record was lost. */
    boxSiblingsHtml(b) +
    (odd ? '<div class="ln-inv-alert expired">This box is set to hold ' + esc(boxCatMany(b.cat)) +
      ', which are not kept in boxes: only ' + esc(boxTypeList()) + ' have a Box and a Position to be placed by. ' +
      'Nothing can go in it until you change the type under “Edit box” — or delete it if the box is gone.</div>' : '');
  rowsHtml += '<div class="ln-bm-corner"></div>';
  for (var c = 0; c < d.cols; c++) rowsHtml += '<div class="ln-bm-colh">' + (c + 1) + '</div>';
  for (var r = 0; r < d.rows; r++) {
    rowsHtml += '<div class="ln-bm-rowh">' + String.fromCharCode(65 + r) + '</div>';
    for (c = 0; c < d.cols; c++) {
      var key = r + ',' + c, vs = b.cells[key], pos = String.fromCharCode(65 + r) + (c + 1);
      var sel = boxSelected === key ? ' selected' : '';
      if (!vs) { rowsHtml += '<button type="button" class="ln-bm-cell empty' + sel + '" title="' + pos + ' — empty" onclick="selectBoxCell(\'' + key + '\')"></button>'; continue; }
      var v = vs[0], label = vialLabel(v.cat, v.item);
      rowsHtml += '<button type="button" class="ln-bm-cell ' + vialClass(v) + (vs.length > 1 ? ' clash' : '') + sel + '" title="' + pos + ' — ' + esc(vs.map(function (x) { return vialLabel(x.cat, x.item); }).join(' / ')) + '" onclick="selectBoxCell(\'' + key + '\')">' +
        '<span class="ln-bm-label">' + esc(label) + '</span>' + (vs.length > 1 ? '<span class="ln-bm-badge">' + vs.length + '</span>' : '') + '</button>';
    }
  }
  var kindsHere = b.cat === BOX_GENERAL ? GENERAL_KINDS.filter(function (k) { return b.vials.some(function (v) { return (v.item.kind || 'Other') === k; }); }) : [];
  var legend = '<div class="ln-bm-legend">' + (b.cat === BOX_GENERAL ? kindsHere.map(function (k) {
      return '<span><i class="ln-bm-swatch general ' + generalKindClass(k) + '"></i>' + esc(k) + '</span>'; }).join('')
    : b.cat && boxCanHold(b.cat) ? '<span><i class="ln-bm-swatch ' + b.cat + '"></i>' + INV_LABELS[b.cat].one + '</span>' : '') +
    '<span><i class="ln-bm-swatch clash"></i>Two vials in one position</span></div>';
  var unplaced = b.unplaced.length ? '<div class="ln-bm-unplaced"><strong>' + b.unplaced.length + ' in this box without a usable position</strong>' +
    '<div class="ln-bm-unplaced-how">A position is a square — <strong>A3</strong> or <strong>12</strong> — a block of them for something aliquoted — ' +
      '<strong>A2-A3</strong>, <strong>A1-C3</strong>, <strong>1-12</strong> — or a list: <strong>A1, B4</strong>.</div>' +
    b.unplaced.map(function (v) {
      return '<button type="button" class="ln-bm-uitem ' + vialClass(v) + '" ' + vialEditAttrs(b, v) + '>' + esc(vialLabel(v.cat, v.item)) +
        ' <span>' + (v.item.position ? 'position “' + esc(v.item.position) + '” does not fit' : 'no position') + '</span></button>';
    }).join('') + '</div>' : '';
  return head + '<div class="ln-bm-wrap"><div class="ln-bm" style="grid-template-columns:22px repeat(' + d.cols + ',minmax(26px,1fr));">' + rowsHtml + '</div>' +
    '<div class="ln-bm-side">' + legend + boxCellPanel(b) + '</div></div>' + unplaced + boxMismatchHtml(b) + boxContentsHtml(b);
}

/* What to print in a Position cell: the square, or — for a record that takes
   several — what was written, with how many squares that came to, so a typo
   in a range shows up as a number nobody expected. */
function boxPositionLabel(item, cells) {
  if (cells.length === 1) return cellName(cells[0]);
  return String(item.position).trim() + ' (' + cells.length + ' positions)';
}

/* An aliquot count and a run of squares are two statements about the same
   tubes, made at different moments, and they drift apart in two different
   ways — so they are not one warning.

   Fewer aliquots than squares is what a count edited by hand leaves behind
   (the −1 button gives the square up with the tube). That is not a mistake
   to correct; it is space nobody knows is free, and saying so is the useful
   part. More
   aliquots than squares is the other way round: tubes the map does not
   account for, which are either somewhere else or were never written down.

   Neither refuses a save. A count that argues with the map is still the
   best information anybody has, and the fix belongs to whoever next opens
   the box with it in their hand. */
function aliquotPlaces(v, dims) {
  if (!v || v.cat !== 'kits') return null;
  var n = aliquotCount(v.item);
  if (n === null) return null;
  var cells = parsePositions(v.item.position, dims).length;
  if (!cells || n === cells) return null;
  return { n: n, cells: cells, spare: cells - n };
}
function plural(n, word) { return n + ' ' + word + (n === 1 ? '' : 's'); }
function aliquotPlacesNote(m) {
  if (!m.n) return 'none left, but still given ' + plural(m.cells, 'square');
  if (m.spare > 0) return plural(m.n, 'aliquot') + ' left across ' + plural(m.cells, 'square') +
    ' — up to ' + plural(m.spare, 'square') + ' may be free';
  return plural(m.n, 'aliquot') + ' but ' + plural(m.cells, 'square') + ' here — ' +
    (m.n - m.cells) + ' must be somewhere else';
}
function boxMismatchHtml(b) {
  var out = b.vials.map(function (v) {
    var m = aliquotPlaces(v, b.dims);
    return m ? '<button type="button" class="ln-bm-uitem ' + v.cat + '" onclick="editVial(\'' + v.cat + '\',\'' + v.item.id + '\')">' +
      esc(vialLabel(v.cat, v.item)) + ' <span>' + esc(aliquotPlacesNote(m)) + '</span></button>' : '';
  }).filter(Boolean);
  if (!out.length) return '';
  return '<div class="ln-bm-mismatch"><strong>' + (out.length === 1
    ? 'One reagent’s aliquot count does not match the squares it holds'
    : out.length + ' reagents’ aliquot counts do not match the squares they hold') +
    '</strong>' + out.join('') + '</div>';
}

/* The other boxes of this name, each a type of its own. */
function boxSiblingsHtml(b) {
  if (!b.name) return '';
  var others = boxIndex().filter(function (x) {
    return x.key !== b.key && bulkKey(x.name) === bulkKey(b.name) && x.vials.length;
  });
  if (!others.length) return '';
  return '<div class="ln-box-notes">A box of this name also holds ' +
    others.map(function (x) {
      return '<a href="#" class="ln-box-link" data-key="' + esc(x.key) + '" onclick="openBox(this.dataset.key);return false;">' +
        x.vials.length + ' ' + esc(x.vials.length === 1 ? boxCatOne(x.cat).toLowerCase() : boxCatMany(x.cat)) + ' ▦</a>';
    }).join(', ') + '. Each type has a map of its own, so a tube is only drawn in the box for what it is.</div>';
}

/* What is in a box, position by position: shown under the map, printed with
   it, and exported as CSV. Fields are the box type's columns minus Box. */
function boxContentRows(b) {
  var rows = [], seen = {};
  Object.keys(b.cells).forEach(function (k) {
    b.cells[k].forEach(function (v) {
      // A record across several squares is one thing in the box, so it is
      // one row, headed by what was written and how many squares it is.
      if (seen[v.item.id]) return;
      seen[v.item.id] = true;
      var ps = parsePositions(v.item.position, b.dims);
      rows.push({ r: ps[0].r, c: ps[0].c, pos: boxPositionLabel(v.item, ps), v: v });
    });
  });
  rows.sort(function (x, y) { return x.r - y.r || x.c - y.c; });
  b.unplaced.forEach(function (v) { rows.push({ pos: v.item.position ? v.item.position + ' (does not fit)' : '\u2014', v: v }); });
  return rows;
}
function boxContentCols(b) {
  if (b.cat === BOX_GENERAL) return GENERAL_COLS;
  var cat = b.cat || (b.vials[0] && b.vials[0].cat);
  var cfg = cat && INV_CONFIG[cat];
  if (!cfg) return [];
  return cfg.fields.map(function (f, i) { return { f: f, label: cfg.cols[i] }; })
    .filter(function (c) { return c.f !== 'box' && c.f !== 'position' && c.f !== 'addedBy'; });
}
function boxContentsHtml(b) {
  var rows = boxContentRows(b), cols = boxContentCols(b);
  if (!rows.length) return '';
  return '<h3 class="ln-box-group" style="margin-top:2rem;">Contents <span>' + rows.length + '</span></h3>' +
    '<div style="overflow-x:auto;"><table class="ln-table ln-box-contents"><thead><tr><th>Position</th>' +
    cols.map(function (c) { return '<th>' + esc(c.label) + '</th>'; }).join('') + '</tr></thead><tbody>' +
    rows.map(function (row) {
      return '<tr><td class="ln-nowrap"><strong>' + esc(row.pos) + '</strong></td>' + cols.map(function (c) { return '<td>' + esc(row.v.item[c.f] || '\u2014') + '</td>'; }).join('') + '</tr>';
    }).join('') + '</tbody></table></div>';
}
function exportBoxCSV(key) {
  var b = findBox(key);
  if (!b) return;
  var rows = boxContentRows(b), cols = boxContentCols(b);
  if (!rows.length) { alert('This box is empty, so there is nothing to export.'); return; }
  var lines = [['Box', 'Layout', 'Position'].concat(cols.map(function (c) { return c.label; }))].concat(rows.map(function (row) {
    return [b.name, (b.def && b.def.layout) || BOX_DEFAULT_LAYOUT, row.pos].concat(cols.map(function (c) { return String(row.v.item[c.f] == null ? '' : row.v.item[c.f]); }));
  }));
  var csv = lines.map(function (r) { return r.map(csvCell).join(','); }).join('\r\n');
  saveFile('elias-lab-box-' + b.name.replace(/[^a-z0-9]+/gi, '-').toLowerCase() + '-' + new Date().toISOString().slice(0, 10) + '.csv', '\ufeff' + csv, 'text/csv;charset=utf-8');
}

function selectBoxCell(key) { boxSelected = boxSelected === key ? null : key; renderBoxes(); }
// The panel beside the map: what is in the selected position, or how to fill it.
function boxCellPanel(b) {
  if (!boxSelected) return '<div class="ln-bm-panel muted">Click a position to see what is in it, or to add a vial there.</div>';
  var rc = boxSelected.split(','), pos = String.fromCharCode(65 + +rc[0]) + (+rc[1] + 1);
  var vs = b.cells[boxSelected];
  if (!vs) {
    // Offering "+ Restriction Enzyme" here would open a form with nowhere to
    // record the position, so a box that cannot hold anything says so.
    var can = b.cat ? (boxCanHold(b.cat) ? [b.cat] : []) : BOX_CATS;
    if (b.cat === BOX_GENERAL) return '<div class="ln-bm-panel"><div class="ln-bm-panel-pos">' + pos + ' · empty</div>' +
      '<div class="ln-bm-panel-add">Add here:<button type="button" class="ln-icon-btn" data-key="' + esc(b.key) + '" onclick="openTubeModal(this.dataset.key,null,\'' + pos + '\')">+ Tube</button></div></div>';
    return '<div class="ln-bm-panel"><div class="ln-bm-panel-pos">' + pos + ' · empty</div>' +
      (can.length ? '<div class="ln-bm-panel-add">Add here:' +
        can.map(function (c) { return '<button type="button" class="ln-icon-btn" data-key="' + esc(b.key) + '" onclick="addVialAt(\'' + c + '\',this.dataset.key,\'' + pos + '\')">+ ' + INV_LABELS[c].one + '</button>'; }).join('') + '</div>'
        : '<div class="ln-bm-panel-add">Nothing can be placed here while this box is set to hold ' + esc(boxCatMany(b.cat)) + '.</div>') +
      '</div>';
  }
  return '<div class="ln-bm-panel"><div class="ln-bm-panel-pos">' + pos + (vs.length > 1 ? ' · <span class="warn">' + vs.length + ' vials share this position</span>' : '') + '</div>' +
    vs.map(function (v) {
      var cfg = v.cat === BOX_GENERAL
        ? { fields: GENERAL_COLS.map(function (c) { return c.f; }), cols: GENERAL_COLS.map(function (c) { return c.label; }) }
        : INV_CONFIG[v.cat];
      // Where else this same record sits, so one of twelve aliquots does not
      // read as the whole of it.
      var spread = parsePositions(v.item.position, b.dims);
      var also = spread.length > 1
        ? '<div><span>All positions</span>' + esc(String(v.item.position).trim()) + ' (' + spread.length + ')</div>' : '';
      // Said here as well as under the map: this is where somebody who has
      // just looked in the square is reading.
      var m = aliquotPlaces(v, b.dims);
      if (m) also += '<div class="warn"><span>Count</span>' + esc(aliquotPlacesNote(m)) + '</div>';
      var rows = also + cfg.fields.map(function (f, i) {
        var val = v.item[f];
        if (!val || f === 'box' || f === 'position' || val === vialLabel(v.cat, v.item)) return '';
        if (f === 'mapLink' && /^https?:\/\//i.test(val)) return '<div><span>' + cfg.cols[i] + '</span><a href="' + esc(val) + '" target="_blank" rel="noopener" class="ln-map-link">Map ↗</a></div>';
        return '<div><span>' + cfg.cols[i] + '</span>' + esc(val) + '</div>';
      }).join('');
      return '<div class="ln-bm-vial"><span class="ln-vchip ' + vialClass(v) + '">' + esc(vialNoun(v)) + '</span>' +
        '<div class="ln-bm-vial-name">' + esc(vialLabel(v.cat, v.item)) + '</div><div class="ln-bm-fields">' + rows + '</div>' +
        '<button type="button" class="ln-icon-btn" ' + vialEditAttrs(b, v) + '>✎ Edit</button></div>';
    }).join('') + '</div>';
}
function editVial(cat, id) { currentInvTab = cat; openInventoryModal(id); }
// The onclick that edits a vial: its inventory form, or for a General box's
// tube, the tube form, which saves into the box.
function vialEditAttrs(b, v) {
  if (v.cat === BOX_GENERAL) return 'data-key="' + esc(b.key) + '" onclick="openTubeModal(this.dataset.key,\'' + esc(v.item.id) + '\')"';
  return 'onclick="editVial(\'' + v.cat + '\',\'' + v.item.id + '\')"';
}

/* A tube in a General box: what it is, where it sits, and the few things
   worth knowing about it. Saved into the box's own set-up. */
var editingTube = null;
function openTubeModal(key, id, pos) {
  var b = findBox(key);
  if (!b || !b.def) return;
  var t = id ? (b.def.tubes || []).filter(function (x) { return x.id === id; })[0] : null;
  editingTube = { key: key, id: t ? t.id : null };
  t = t || { position: pos || '', owner: currentUser() ? currentUser().name : '', date: new Date().toISOString().slice(0, 10) };
  var kind = t.kind || 'Plasmid';
  function field(idName, label, val, ph, type) {
    return '<div class="ln-form-row"><label>' + label + '</label><input id="m-t' + idName + '"' + (type ? ' type="' + type + '"' : '') +
      ' value="' + esc(val || '') + '"' + (ph ? ' placeholder="' + esc(ph) + '"' : '') + '></div>';
  }
  document.getElementById('ln-modal-content').innerHTML = '<button class="ln-close-btn" onclick="closeModal()">×</button>' +
    '<h3>' + (id ? 'Edit Tube' : 'Add Tube') + ' · ' + esc(boxLabel(b)) + '</h3>' +
    '<div class="ln-form-grid"><div class="ln-form-row"><label>Type</label><select id="m-tkind">' +
      GENERAL_KINDS.map(function (k) { return '<option' + (k === kind ? ' selected' : '') + '>' + esc(k) + '</option>'; }).join('') +
    '</select></div>' + field('name', 'Name', t.name, 'e.g. pUC19-HK022, or M13F') + '</div>' +
    '<div class="ln-form-grid">' + field('position', 'Position', t.position, 'e.g. A3') + field('conc', 'Conc.', t.conc, 'e.g. 100 µM, or 50 ng/µL') + '</div>' +
    POSITION_HINT +
    '<div class="ln-form-grid">' + field('date', 'Date', t.date, '', 'date') + field('owner', 'Owner', t.owner) + '</div>' +
    '<div class="ln-form-row"><label>Notes</label><textarea id="m-tnotes" placeholder="e.g. Gel-purified, 1.2 kb">' + esc(t.notes || '') + '</textarea></div>' +
    '<div class="ln-modal-actions">' + (id ? '<button class="ln-modal-cancel" style="margin-right:auto;color:#8f2a2a;" onclick="deleteTube()">Remove tube</button>' : '') +
    '<button class="ln-modal-cancel" onclick="closeModal()">Cancel</button><button class="ln-modal-save" onclick="saveTube()">Save tube</button></div>';
  document.getElementById('ln-modal-bg').classList.add('open');
}
async function saveTubes(b, tubes) {
  try { await DB.upsertInventory('boxes', Object.assign({}, b.def, { tubes: tubes })); }
  catch (e) { alert('Could not save the tube: ' + e.message); return false; }
  closeModal();
  renderBoxes();
  return true;
}
async function saveTube() {
  var b = editingTube && findBox(editingTube.key);
  if (!b || !b.def) return;
  var t = { id: editingTube.id || ('t' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6)),
    kind: g('m-tkind'), name: g('m-tname'), position: g('m-tposition'), conc: g('m-tconc'),
    date: g('m-tdate'), owner: g('m-towner'), notes: g('m-tnotes') };
  if (!t.name) { alert('Please give the tube a name.'); return; }
  if (t.position && !parsePositions(t.position, b.dims).length) {
    alert('Position “' + t.position + '” is not a square in this ' + b.dims.rows + ' × ' + b.dims.cols + ' box.'); return;
  }
  // One tube per square, as for every other box.
  var mine = {};
  parsePositions(t.position, b.dims).forEach(function (c) { mine[c.r + ',' + c.c] = true; });
  var there = b.vials.filter(function (v) {
    return v.item.id !== t.id && parsePositions(v.item.position, b.dims).some(function (c) { return mine[c.r + ',' + c.c]; });
  })[0];
  if (there) { alert('Position ' + t.position + ' already holds ' + vialLabel(there.cat, there.item) + '.\n\nUse a free position, or edit that tube.'); return; }
  var tubes = (b.def.tubes || []).filter(function (x) { return x.id !== t.id; }).concat([t]);
  await saveTubes(b, tubes);
}
async function deleteTube() {
  var b = editingTube && findBox(editingTube.key);
  if (!b || !b.def || !editingTube.id) return;
  if (!confirm('Remove this tube from the box?')) return;
  await saveTubes(b, (b.def.tubes || []).filter(function (x) { return x.id !== editingTube.id; }));
}

/* Another vial from the same freeze: everything carried over except where it
   sits, which is the one thing that differs and the one thing to fill in. */
function copyInvItem(id) {
  var src = invItems(currentInvTab).filter(function (x) { return x.id === id; })[0];
  if (!src) return;
  var prefill = {};
  INV_CONFIG[currentInvTab].fields.forEach(function (f) {
    if (f === 'position' || f === 'addedBy') return;
    if (src[f]) prefill[f] = src[f];
  });
  openInventoryModal(null, prefill);
  var pos = document.getElementById('m-position');
  if (pos) pos.focus();
}
function addVialAt(cat, key, pos) {
  var b = findBox(key);
  if (!b) return;
  currentInvTab = cat;
  var prefill = { box: b.name, position: pos };
  if (b.where) prefill[BOX_WHERE[cat] || 'freezer'] = b.where;
  openInventoryModal(null, prefill);
}

/* Set up or edit a box. The type is fixed once vials are in it, since they
   decide it. Renaming offers to move its vials, which find it by name. */
var editingBox = null;
function openBoxModal(key) {
  var b = key ? findBox(key) : null;
  editingBox = b;
  var def = (b && b.def) || {};
  var layout = def.layout || BOX_DEFAULT_LAYOUT;
  var typeLocked = !!(b && b.vials.length);
  var cat = (b && b.cat) || 'stocks';
  // A box saved with a type that cannot sit in a map keeps that type in the
  // list, so the dialog shows what is actually stored and changing it is a
  // choice rather than something that happens on the next save.
  var boxCats = BOX_CATS.concat([BOX_GENERAL]);
  var cats = boxCats.indexOf(cat) >= 0 ? boxCats : [cat].concat(boxCats);
  document.getElementById('ln-modal-content').innerHTML = '<button class="ln-close-btn" onclick="closeModal()">×</button><h3>' + (b && b.def ? 'Edit Box' : 'Set Up Box') + '</h3>' +
    '<div class="ln-form-grid"><div class="ln-form-row"><label>Box Name</label><input id="m-boxname" value="' + esc(b ? b.name : '') + '" placeholder="e.g. Box 1"></div>' +
    '<div class="ln-form-row"><label>Holds</label><select id="m-boxcat"' + (typeLocked ? ' disabled' : '') + '>' +
      cats.map(function (c) { return '<option value="' + c + '"' + (c === cat ? ' selected' : '') + '>' + esc(boxCatMany(c).replace(/^./, function (x) { return x.toUpperCase(); })) + (boxCanHold(c) ? '' : ' — not a box type') + '</option>'; }).join('') +
    '</select></div></div>' +
    '<div class="hint" style="margin:-.4rem 0 .9rem;font-size:12px;color:#7a877f;">' + (typeLocked ? 'The type is set by the vials already in this box. ' : '') +
      (boxCanHold(cat) ? '' : 'Only ' + esc(boxTypeList()) + ' have a Box and a Position, so this box cannot hold anything as it stands: pick one of those to use it, or delete it below. ') +
      'Vials of this type are placed here when their Box field matches the name. Boxes of different types can share a name. ' +
      '<strong>General</strong> takes any tube — plasmids, primers, PCR fragments — added straight from the box map.</div>' +
    '<div class="ln-form-grid"><div class="ln-form-row"><label>Layout</label><select id="m-boxlayout">' +
      Object.keys(BOX_LAYOUTS).map(function (k) { var d = BOX_LAYOUTS[k]; return '<option value="' + k + '"' + (k === layout ? ' selected' : '') + '>' + d.rows + ' × ' + d.cols + ' (' + d.rows * d.cols + ' positions)</option>'; }).join('') +
    '</select></div><div class="ln-form-row"><label>Freezer / Tank</label><input id="m-boxfreezer" value="' + esc(def.freezer || (b ? b.where : '')) + '" placeholder="e.g. -80°C Freezer A, or LN2 Tank 1"></div></div>' +
    '<div class="ln-form-row"><label>Notes</label><textarea id="m-boxnotes" placeholder="e.g. Lentiviral plasmids only">' + esc(def.notes || '') + '</textarea></div>' +
    '<div class="ln-modal-actions">' + (b && b.def ? '<button class="ln-modal-cancel" style="margin-right:auto;color:#8f2a2a;" onclick="deleteBox()">Delete box</button>' : '') +
    '<button class="ln-modal-cancel" onclick="closeModal()">Cancel</button><button class="ln-modal-save" onclick="saveBox()">Save box</button></div>';
  document.getElementById('ln-modal-bg').classList.add('open');
}
async function saveBox() {
  var name = g('m-boxname');
  if (!name) { alert('Please give the box a name.'); return; }
  var b = editingBox;
  var cat = b && b.vials.length ? b.cat : g('m-boxcat');
  var key = boxKey(cat, name);
  var clash = boxIndex().filter(function (x) { return x.key === key && x.def && x.def.cat && (!b || x.key !== b.key); })[0];
  if (clash) { alert('A ' + boxTypeOne(cat) + ' box called “' + clash.name + '” is already set up.'); return; }
  // An older set-up shared by several types: give this type its own copy.
  var base = b && b.def ? (b.sharedDef ? Object.assign({}, b.def, { id: undefined }) : b.def) : {};
  var def = Object.assign({}, base, { name: name, cat: cat, layout: g('m-boxlayout'), freezer: g('m-boxfreezer'), notes: g('m-boxnotes') });
  if (!def.id) delete def.id;
  if (!def.addedBy) def.addedBy = currentUser() ? currentUser().name : 'Unknown';
  // Fewer positions than before: say which vials would no longer fit.
  if (b && b.vials.length) {
    // A record can hold several squares, so shrinking the grid can take some
    // of them away without taking all: both are worth stopping for.
    var lost = b.vials.filter(function (v) {
      return parsePositions(v.item.position, boxDims(def)).length < parsePositions(v.item.position, b.dims).length;
    });
    if (lost.length && !confirm(lost.length + ' record(s) use positions outside a ' + def.layout.replace('x', '×') +
      ' grid and will lose them. Continue?')) return;
  }
  // A General box's tubes are part of its set-up, so they move with it.
  var renamed = b && b.vials.length && key !== b.key && cat !== BOX_GENERAL;
  if (renamed && !confirm('Move the ' + b.vials.length + ' vial(s) in “' + b.name + '” to the new name “' + name + '” as well?')) return;
  try {
    await DB.upsertInventory('boxes', def);
    if (renamed) for (var i = 0; i < b.vials.length; i++) {
      await DB.upsertInventory(b.vials[i].cat, Object.assign({}, b.vials[i].item, { box: name }));
    }
  } catch (e) { alert('Could not save the box: ' + e.message); return; }
  closeModal();
  if (boxView) boxView = key;
  renderBoxes();
}
async function deleteBox() {
  var b = editingBox;
  if (!b || !b.def) return;
  var msg = 'Delete the box set-up for “' + boxLabel(b) + '”?' +
    (b.vials.length ? ' Its ' + b.vials.length + ' vial(s) are not deleted and keep their Box name, so the box still appears with its layout unset.' : '') +
    (b.sharedDef ? ' This set-up is also used by the other boxes named “' + b.name + '”, which lose their layout too.' : '');
  if (!confirm(msg)) return;
  await DB.removeInventory('boxes', b.def.id);
  closeModal();
  if (!b.vials.length) boxView = null;
  renderBoxes();
}

// ── INVENTORY BULK UPLOAD ──────────────────────────────────
/* One spreadsheet covers every table category: the template has a sheet per
   category, headed with the same column names as the tables and the CSV
   export, so an exported CSV can be uploaded back as well. Primers live in
   the Primer Generator app, so they are not part of it. */
var BULK_CATS = ['enzymes', 'plasmids', 'stocks', 'cells', 'kits'];
var BULK_SHEETS = { enzymes: 'Restriction Enzymes', plasmids: 'Plasmids', stocks: 'Glycerol Stocks', cells: 'Tissue Culture', kits: 'Kits & Reagents' };
var BULK_DATE_FIELDS = { expiry: true };
/* Columns the template carries that the table on screen does not. A
   sequence is thousands of characters wide and belongs in a cell of a
   spreadsheet, not in a column of a table anybody reads; the glycerol stock
   a plasmid was prepped from is in the plasmid's own page but had nowhere to
   go in the template, which left the two sheets unable to refer to each
   other at all. */
var BULK_EXTRA = {
  plasmids: [{ field: 'stock', label: 'Source glycerol stock' }, { field: 'seq', label: 'Sequence' }],
  stocks: [{ field: 'seq', label: 'Sequence' }]
};
// Rows whose identity matches one already in the inventory can be updated
// rather than refused: the column that says "this is the same thing".
var BULK_IDENTITY = { enzymes: 'name', plasmids: 'name', stocks: 'serial', cells: 'name', kits: 'name' };
// A column whose value must not repeat within a category: rows reusing one are skipped.
var BULK_UNIQUE = { stocks: 'serial' };
var BULK_EXAMPLES = {
  enzymes: { name: 'EcoRI', supplier: 'NEB', catalog: 'R0101S', cutsite: 'G↓AATTC', conc: '20,000 U/mL', qty: '3 vials',
    storage: '-20°C Freezer A', box: 'Enzymes Box 1', position: 'A3 (or A2-A3 for a run)' },
  plasmids: { name: 'pUC19-HK022', backbone: 'pUC19', insert: 'HK022 integrase CDS', resistance: 'AmpR',
    conc: '285 ng/µL (write the unit)', owner: 'Blank = your name', freezer: 'Freezer A', box: 'Plasmid Box 1',
    position: 'A3 (or 1-81)', location: 'Any other location detail',
    stock: 'GS-0001 — the glycerol stock this prep came from', seq: 'ATGC… (the whole sequence; checked against the stock’s)' },
  stocks: { serial: 'GS-0001 (must be unique)', description: 'pUC19-HK022 attB, clone 3', resistance: 'AmpR', qc: 'Sequenced with M13F + M13R, correct', hostStrain: STOCK_STRAINS.join(', ') + ' or other', freezer: 'Freezer A', shelf: 'R2_S3', shelfPlace: 'Left, front', box: 'Box G1', position: 'A3', owner: 'Blank = your name', mapLink: 'https://benchling.com/...', notes: 'Any extra information',
    seq: 'ATGC… (the whole sequence; checked against the plasmid’s)' },
  cells: { name: 'HEK293T', passage: 'P12', source: 'ATCC CRL-3216', tank: 'LN2 Tank 1', rack: 'Rack 3', box: 'Box B', position: 'A4' },
  kits: { name: 'QIAprep Spin Miniprep Kit', supplier: 'QIAGEN', catalog: '27104', qty: '250 preps',
    aliquots: '12 (whole number, blank if not aliquoted)', aliquotVol: '500 (number only)',
    aliquotUnit: ALIQUOT_UNITS.join(' / '), expiry: '2027-01-31', storage: 'Room temp, Kit Shelf B',
    box: 'Reagents Box 1 (blank if it is not in a box)', position: 'A3, or A2-A3 for aliquots' }
};
// Other header spellings people are likely to type, keyed by field.
var BULK_ALIASES = {
  qty: ['quantity', 'quantityremaining'], expiry: ['expirydate', 'expires'],
  aliquots: ['numberofaliquots', 'noofaliquots', 'aliquotcount', 'aliquotsleft', 'tubes'],
  aliquotVol: ['volumeeach', 'volumeperaliquot', 'amountperaliquot', 'aliquotvolume', 'volumeperaliquot'],
  aliquotUnit: ['unit', 'units', 'amountunit', 'volumeunit', 'aliquotunit'],
  cutsite: ['recognitionsite', 'recognitioncutsite'], conc: ['concentration'],
  resistance: ['antibioticresistance'], location: ['boxlocation', 'storagelocation'], passage: ['passagenumber'],
  tank: ['ln2tank', 'liquidnitrogentank'], storage: ['storagelocation'],
  serial: ['serialnumber', 'serialno', 'serial', 'stocknumber', 'stockno'], description: ['desc'],
  qc: ['sequenced', 'sequencing', 'sequencingqc', 'qcprimers', 'sequencedwith'], hostStrain: ['strain', 'ecolistrain', 'bacterialstrain'],
  freezer: ['freezer', 'freezername', 'freezer80c', 'freezer80'], shelf: ['rack', 'rackshelf', 'shelf'],
  shelfPlace: ['positionondrawer', 'drawerposition', 'drawer', 'placeofshelf', 'placeonshelf', 'shelfplace', 'shelfposition'],
  owner: ['madeby'], mapLink: ['map', 'maplink', 'plasmidmap', 'link', 'mapurl'],
  seq: ['sequence', 'dnasequence', 'plasmidsequence', 'fullsequence', 'insertsequence', 'seq'],
  stock: ['sourceglycerolstock', 'glycerolstock', 'stockserial', 'sourcestock', 'fromstock']
};
/* A sequence as people paste it: wrapped, numbered, sometimes with its FASTA
   header still attached. Everything that is not a base is dropped, and what
   is left has to be bases — a cell holding a sentence is reported rather
   than silently stored as the letters in it. */
function bulkSeq(v) {
  var s = String(v == null ? '' : v).trim();
  if (!s) return { seq: '', bad: false };
  s = s.replace(/^\s*>[^\r\n]*/, '');                       // FASTA header
  var letters = s.replace(/[\s\d]/g, '').toUpperCase();
  if (!letters) return { seq: '', bad: false };
  return { seq: letters, bad: !/^[ACGTUNRYKMSWBDHV]+$/.test(letters) };
}
/* Two sequences are the same plasmid when they are the same circle, which a
   plain comparison misses: the same map exported twice can start at a
   different base. Doubling one and looking for the other in it answers that
   for a circular record; a linear one is compared as written. */
function sameSequence(a, b, circular) {
  if (!a || !b) return true;                                  // nothing to disagree about
  if (a === b) return true;
  if (a.length !== b.length) return false;
  return circular !== false && (a + a).indexOf(b) >= 0;
}

// SheetJS 0.20.3 reads .xlsx/.csv uploads. Served from this site (vendor/)
// rather than a CDN, which some networks and blockers stop, and pinned to a
// patched version (0.18.x on cdnjs has known file-parsing vulnerabilities).
// Loaded only when the bulk upload dialog opens.
var XLSX_SRC = 'vendor/xlsx.full.min.js';
var XLSX_SRI = 'sha384-EnyY0/GSHQGSxSgMwaIPzSESbqoOLSexfnSMN2AP+39Ckmn92stwABZynq1JyzdT';
// The template is a plain file so downloading it needs no script: generated
// documents are blocked by some browsers (in-app browsers, some Safari
// setups). Rebuild it after changing INV_CONFIG: node scripts/build-inventory-template.js
var BULK_TEMPLATE_URL = 'assets/elias-lab-inventory-template.xlsx';
var xlsxLoading = null;
function loadXlsx() {
  if (window.XLSX) return Promise.resolve(window.XLSX);
  if (!xlsxLoading) xlsxLoading = new Promise(function (resolve, reject) {
    var s = document.createElement('script');
    s.src = XLSX_SRC; s.integrity = XLSX_SRI;
    s.onload = function () { resolve(window.XLSX); };
    s.onerror = function () { xlsxLoading = null; reject(new Error('Could not load the spreadsheet reader. Check your internet connection and try again.')); };
    document.head.appendChild(s);
  });
  return xlsxLoading;
}

// Template columns: everything in the table except "Added by", which is filled
// in automatically. The first column (name / strain) is the required one.
function bulkColumns(cat) {
  var cfg = INV_CONFIG[cat];
  return cfg.fields.map(function (f, i) { return { field: f, label: cfg.cols[i] }; })
    .filter(function (c) { return c.field !== 'addedBy' && c.field !== 'len'; })   // len comes from the sequence
    .concat(BULK_EXTRA[cat] || []);
}
function bulkKey(s) { return String(s == null ? '' : s).normalize('NFKD').toLowerCase().replace(/[^a-z0-9]/g, ''); }
function bulkPad(n) { return (n < 10 ? '0' : '') + n; }

/* The template workbook. Only used by scripts/build-inventory-template.js to
   write BULK_TEMPLATE_URL, so the template always matches INV_CONFIG. */
function buildInventoryTemplate(XLSX) {
  var wb = XLSX.utils.book_new();
  var help = [
    ['Elias Lab inventory — bulk upload template'], [],
    ['1. Fill in the sheet for each category you want to add to. Leave the others empty.'],
    ['2. One item per row, starting under the header row. Keep the headers as they are.'],
    ['3. Write dates as YYYY-MM-DD (e.g. 2026-03-05) or as Excel dates.'],
    ['4. In the Lab Notebook, open any inventory page, click "Bulk upload" and choose this file.'],
    ['Rows missing the required (first) column are skipped, and so are rows identical to an item already in the inventory.'],
    ['TO UPDATE something already in the inventory: write its Name (or, for a glycerol stock, its Serial #) and only the columns you want to change.'],
    ['Leave the other columns empty — an empty cell keeps what the item already has. Tick "Update items that are already there" when you upload.'],
    ['If two items share the name you write, neither is touched: that row is reported instead, and they are edited in the notebook.'],
    ['Glycerol stock serial numbers must be unique. With updating off, a row reusing a serial that is already taken is skipped.'],
    ['The Sequence column takes the plain sequence, with or without a FASTA header; line breaks, spaces and numbering are ignored.'],
    ['A plasmid that names a Source glycerol stock is checked against that stock’s sequence, and a disagreement is reported before anything is saved.'],
    ['Primers are not included: add them in the Primer Generator.'], [],
    ['Sheet', 'Column', 'Required', 'Example']
  ];
  BULK_CATS.forEach(function (cat) {
    bulkColumns(cat).forEach(function (c, i) { help.push([BULK_SHEETS[cat], c.label, i === 0 ? 'yes' : '', BULK_EXAMPLES[cat][c.field] || '']); });
  });
  var hs = XLSX.utils.aoa_to_sheet(help);
  hs['!cols'] = [{ wch: 22 }, { wch: 18 }, { wch: 10 }, { wch: 34 }];
  XLSX.utils.book_append_sheet(wb, hs, 'Instructions');
  BULK_CATS.forEach(function (cat) {
    var cols = bulkColumns(cat);
    var ws = XLSX.utils.aoa_to_sheet([cols.map(function (c) { return c.label; })]);
    ws['!cols'] = cols.map(function (c) { return { wch: Math.max(16, c.label.length + 4) }; });
    XLSX.utils.book_append_sheet(wb, ws, BULK_SHEETS[cat]);
  });
  return wb;
}

/* Map a header row to fields of one category. Returns {cols: {index: field},
   score} or null when the category's required column is missing. */
function bulkMapHeader(cat, header) {
  var cfg = INV_CONFIG[cat], lookup = {};
  function known(label, f) {
    lookup[bulkKey(label)] = f; lookup[bulkKey(f)] = f;
    (BULK_ALIASES[f] || []).forEach(function (a) { if (!lookup[a]) lookup[a] = f; });
  }
  cfg.fields.forEach(function (f, i) { known(cfg.cols[i], f); });
  // The template's own extra columns are not in the table's field list, so
  // they have to be named here too or a Sequence column reads as noise.
  (BULK_EXTRA[cat] || []).forEach(function (c) { known(c.label, c.field); });
  var cols = {}, used = {}, score = 0;
  header.forEach(function (h, i) {
    var f = lookup[bulkKey(h)];
    if (f && !used[f]) { cols[i] = f; used[f] = true; score++; }
  });
  return used[cfg.fields[0]] ? { cols: cols, score: score } : null;
}
// Pick the category for a sheet: its name if it is one of ours, otherwise
// the category whose columns best match the header row.
function bulkPickCategory(sheetName, header) {
  var named = BULK_CATS.filter(function (c) { return bulkKey(sheetName) === bulkKey(BULK_SHEETS[c]) || bulkKey(sheetName) === c; })[0];
  if (named) { var m = bulkMapHeader(named, header); if (m) return { cat: named, cols: m.cols }; }
  var best = null, tie = false;
  BULK_CATS.forEach(function (c) {
    var m = bulkMapHeader(c, header);
    if (!m || m.score < 2) return;
    if (!best || m.score > best.score) { best = { cat: c, cols: m.cols, score: m.score }; tie = false; }
    else if (m.score === best.score) tie = true;
  });
  return best && !tie ? best : null;
}
function bulkCell(XLSX, v, field) {
  if (v == null) return '';
  if (typeof v === 'number' && BULK_DATE_FIELDS[field]) {
    var d = XLSX.SSF.parse_date_code(v);
    if (d && d.y) return d.y + '-' + bulkPad(d.m) + '-' + bulkPad(d.d);
  }
  var s = String(v).trim();
  if (/^'[=+\-@]/.test(s)) s = s.slice(1); // undo the CSV export's formula guard
  var iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
  if (BULK_DATE_FIELDS[field] && iso) s = iso[1] + '-' + bulkPad(+iso[2]) + '-' + bulkPad(+iso[3]);
  return s;
}
function bulkSignature(cat, item) {
  return bulkColumns(cat).map(function (c) { return String(item[c.field] || '').trim().toLowerCase(); }).join('\u0001');
}

/* Read a workbook or CSV into a plan: per category, the new items, the ones
   that match something already in the inventory, and what was skipped and
   why. Nothing is saved here.

   `update` is the answer to the usual way this gets used: download the
   template, change three cells, upload it again. Without it every one of
   those rows is either refused for reusing a serial or added a second time,
   and the only way to correct an item in bulk was to delete it first. With
   it, a row whose identity column matches exactly one record is an edit of
   that record: cells that were filled in win, cells left empty keep what the
   inventory already had, so a sheet with three columns in it is still a
   valid update of three columns. */
function buildBulkPlan(XLSX, wb, update) {
  var user = currentUser(), me = user ? user.name : 'Unknown';
  var plan = { cats: {}, ignored: [], total: 0, updates: 0, update: !!update, seqClashes: [] };
  var seqByStock = {};     // serial -> sequence, from the file and the inventory
  (getInventory().stocks || []).forEach(function (st) {
    if (st.serial && st.seq) seqByStock[bulkKey(st.serial)] = { seq: bulkSeq(st.seq).seq, where: 'already in the inventory' };
  });
  var plasmidSeqs = [];    // {name, stock, seq, row}

  wb.SheetNames.forEach(function (sheetName) {
    var rows = XLSX.utils.sheet_to_json(wb.Sheets[sheetName], { header: 1, raw: true, defval: '' });
    var h = 0;
    while (h < rows.length && !rows[h].some(function (v) { return String(v).trim() !== ''; })) h++;
    if (h >= rows.length) return; // empty sheet
    var pick = bulkPickCategory(sheetName, rows[h]);
    if (!pick) { if (bulkKey(sheetName) !== 'instructions') plan.ignored.push(sheetName); return; }
    var cat = pick.cat, nameField = INV_CONFIG[cat].fields[0], idField = BULK_IDENTITY[cat] || nameField;
    var p = plan.cats[cat] || (plan.cats[cat] = { items: [], updates: [], noName: [], dupes: 0, badDates: [], taken: [], badSeq: [], ambiguous: [] });
    var seen = {}, uniq = BULK_UNIQUE[cat], used = {};
    // Existing records by identity. A key held by more than one record cannot
    // be used to pick one of them out, so it is marked and left alone.
    var byId = {};
    (getInventory()[cat] || []).forEach(function (it) {
      seen[bulkSignature(cat, it)] = true;
      if (uniq && it[uniq]) used[bulkKey(it[uniq])] = true;
      var k = it[idField] ? bulkKey(it[idField]) : '';
      if (!k) return;
      if (byId[k]) byId[k] = 'many'; else byId[k] = it;
    });
    for (var r = h + 1; r < rows.length; r++) {
      var item = {}, any = false;
      Object.keys(pick.cols).forEach(function (i) {
        var f = pick.cols[i], v = bulkCell(XLSX, rows[r][i], f);
        if (v !== '') { item[f] = v; any = true; }
      });
      if (!any) continue;
      var rowNo = sheetName + ' row ' + (r + 1);
      if (!item[nameField]) { p.noName.push(rowNo); continue; }
      Object.keys(BULK_DATE_FIELDS).forEach(function (f) {
        if (item[f] && !/^\d{4}-\d{2}-\d{2}$/.test(item[f])) p.badDates.push(rowNo + ' (' + item[f] + ')');
      });
      // A sequence becomes the record's own sequence, and its length.
      if (item.seq) {
        var sq = bulkSeq(item.seq);
        if (sq.bad) { p.badSeq.push(rowNo); delete item.seq; }
        else if (sq.seq) {
          item.seq = sq.seq;
          if (cat === 'plasmids') item.len = sq.seq.length;
        } else delete item.seq;
      }
      if (cat === 'stocks' && item.serial && item.seq) seqByStock[bulkKey(item.serial)] = { seq: item.seq, where: rowNo };
      if (cat === 'plasmids' && item.seq) plasmidSeqs.push({ name: item.name, stock: item.stock || '', seq: item.seq, row: rowNo, topology: item.topology });

      var key = item[idField] ? bulkKey(item[idField]) : '';
      var match = update && key ? byId[key] : null;
      if (match === 'many') { p.ambiguous.push(rowNo + ' (' + item[idField] + ')'); continue; }
      if (match) {
        var merged = Object.assign({}, match, item);
        var changes = bulkChanges(cat, match, item);
        if (!changes.length) { p.dupes++; continue; }
        p.updates.push({ id: match.id, item: merged, label: item[idField], changes: changes, row: rowNo });
        plan.total++; plan.updates++;
        continue;
      }
      var sig = bulkSignature(cat, item);
      if (seen[sig]) { p.dupes++; continue; }
      if (uniq && used[bulkKey(item[uniq])]) { p.taken.push(rowNo + ' (' + item[uniq] + ')'); continue; }
      seen[sig] = true;
      if (uniq) used[bulkKey(item[uniq])] = true;
      if (key) byId[key] = 'many';   // a second row of the same name in one file is not an update of the first
      if (!item.addedBy) item.addedBy = me;
      if (cat === 'stocks' && !item.owner) item.owner = me;
      p.items.push(item); plan.total++;
    }
  });

  /* The same construct is filed twice: once as the plasmid prep and once as
     the glycerol stock it was prepped from. If both carry a sequence they
     should be the same sequence, and when they are not, one of the two is
     wrong — which is worth knowing before either is used to design anything.
     Nothing is blocked on it; it is said, with both rows named. */
  plasmidSeqs.forEach(function (x) {
    if (!x.stock) return;
    var st = seqByStock[bulkKey(x.stock)];
    if (!st || !st.seq) return;
    if (sameSequence(x.seq, st.seq, x.topology !== 'linear')) return;
    plan.seqClashes.push(x.name + ' (' + x.row + ') and glycerol stock ' + x.stock + ' (' + st.where + ')');
  });
  return plan;
}

/* What an upload would actually change about a record, as "column: old →
   new". A cell left empty is not a change: the template is filled in from
   what is already there and emptying a cell is how people leave a column
   alone, not how they clear it. */
function bulkChanges(cat, was, now) {
  var out = [];
  bulkColumns(cat).forEach(function (c) {
    if (!(c.field in now)) return;
    var a = String(was[c.field] == null ? '' : was[c.field]).trim();
    var b = String(now[c.field] == null ? '' : now[c.field]).trim();
    if (a === b) return;
    out.push({ field: c.field, label: c.label, from: a, to: b });
  });
  return out;
}

var bulkPlan = null, bulkWb = null, bulkUpdate = true;
function openBulkUploadModal() {
  bulkPlan = null; bulkWb = null;
  document.getElementById('ln-modal-content').innerHTML =
    '<button class="ln-close-btn" onclick="closeModal()">×</button><h3>Bulk upload inventory</h3>' +
    '<p class="ln-bulk-intro">Add many items at once, to any inventory category. The template has one sheet per category; a CSV exported from an inventory page works too.</p>' +
    '<div class="ln-bulk-step"><span class="ln-bulk-num">1</span><div><strong>Download the template</strong>' +
      '<div class="hint">Sheets for Restriction Enzymes, Plasmids, Glycerol Stocks, Tissue Culture and Kits &amp; Reagents, with an example for every column. Primers are added in the Primer Generator.</div>' +
      '<a class="ln-add-btn ghost ln-add-link" href="' + BULK_TEMPLATE_URL + '" download>↓ Download template (.xlsx)</a></div></div>' +
    '<div class="ln-bulk-step"><span class="ln-bulk-num">2</span><div><strong>Upload the filled-in file</strong>' +
      '<div class="hint">Excel (.xlsx) or CSV. You will see what will be added before anything is saved.</div>' +
      '<input type="file" id="m-bulk-file" accept=".xlsx,.xls,.csv" onchange="previewBulkUpload(this)"></div></div>' +
    '<label class="ln-bulk-opt"><input type="checkbox" id="m-bulk-update"' + (bulkUpdate ? ' checked' : '') +
      ' onchange="setBulkUpdate(this.checked)"><span><strong>Update items that are already there</strong>' +
      '<div class="hint">A row whose ' + esc(bulkIdentityList()) + ' matches an item in the inventory edits that item. ' +
      'Columns you leave empty keep what they have, so a sheet with three columns filled in changes three columns. ' +
      'Untick to add only, which is how this worked before.</div></span></label>' +
    '<div id="ln-bulk-preview"></div>' +
    '<div class="ln-modal-actions"><button class="ln-modal-cancel" onclick="closeModal()">Cancel</button><button class="ln-modal-save" id="ln-bulk-save" disabled onclick="saveBulkUpload()">Add items</button></div>';
  document.getElementById('ln-modal-bg').classList.add('open');
  loadXlsx().catch(function () { /* reported when a file is chosen */ }); // warm up while they pick a file
}

// The column that says "this row is that item", in the dialog's own words.
function bulkIdentityList() {
  var seen = [];
  BULK_CATS.forEach(function (c) {
    var f = BULK_IDENTITY[c] || INV_CONFIG[c].fields[0];
    var label = INV_CONFIG[c].cols[INV_CONFIG[c].fields.indexOf(f)] || f;
    if (seen.indexOf(label) < 0) seen.push(label);
  });
  return seen.join(' / ');
}
function setBulkUpdate(on) {
  bulkUpdate = !!on;
  if (bulkWb) renderBulkPlan();
}

async function previewBulkUpload(input) {
  var out = document.getElementById('ln-bulk-preview'), btn = document.getElementById('ln-bulk-save');
  bulkPlan = null; bulkWb = null; btn.disabled = true; btn.textContent = 'Add items';
  var file = input.files && input.files[0];
  if (!file) { out.innerHTML = ''; return; }
  out.innerHTML = '<div class="ln-bulk-note">Reading ' + esc(file.name) + '…</div>';
  try {
    var XLSX = await loadXlsx();
    var isCsv = /\.csv$/i.test(file.name);
    // CSV as text so UTF-8 (°C, ↓, ₂) survives; raw keeps catalog numbers like 0123 as typed.
    bulkWb = isCsv ? XLSX.read(await file.text(), { type: 'string', raw: true })
                   : XLSX.read(await file.arrayBuffer(), { type: 'array' });
  } catch (e) {
    out.innerHTML = '<div class="ln-bulk-note error">Could not read this file: ' + esc(e.message) + '</div>';
    return;
  }
  renderBulkPlan();
}

/* The plan, and what it would do, drawn from the workbook already read — so
   ticking "update" shows the difference straight away instead of asking for
   the file again. */
function renderBulkPlan() {
  var out = document.getElementById('ln-bulk-preview'), btn = document.getElementById('ln-bulk-save');
  bulkPlan = null; btn.disabled = true;
  if (!bulkWb || !window.XLSX) return;
  bulkPlan = buildBulkPlan(window.XLSX, bulkWb, bulkUpdate);
  // Untouched template sheets have no rows at all, so leave them out.
  var parts = BULK_CATS.filter(function (c) {
    var p = bulkPlan.cats[c];
    return p && (p.items.length || p.updates.length || p.dupes || p.noName.length || p.taken.length || p.badSeq.length || p.ambiguous.length);
  }).map(function (cat) {
    var p = bulkPlan.cats[cat], notes = [];
    if (p.updates.length) notes.push(bulkUpdateNote(p));
    if (p.ambiguous.length) notes.push(p.ambiguous.length + ' match more than one item of that name, so it is not clear which to update, skipped: ' + esc(p.ambiguous.slice(0, 5).join(', ')) + (p.ambiguous.length > 5 ? '…' : ''));
    if (p.badSeq.length) notes.push(p.badSeq.length + ' sequence cell(s) hold something that is not DNA, left out: ' + esc(p.badSeq.slice(0, 5).join(', ')) + (p.badSeq.length > 5 ? '…' : ''));
    if (p.dupes) notes.push(p.dupes + (bulkUpdate ? ' already in the inventory and unchanged, skipped' : ' already in the inventory, skipped'));
    if (p.noName.length) notes.push(p.noName.length + ' missing \u201c' + esc(INV_CONFIG[cat].cols[0]) + '\u201d, skipped (' + esc(p.noName.slice(0, 5).join(', ')) + (p.noName.length > 5 ? '…' : '') + ')');
    if (p.taken.length) notes.push(p.taken.length + ' reuse a ' + esc(INV_CONFIG[cat].cols[0]) + ' that is already taken, skipped: ' + esc(p.taken.slice(0, 5).join(', ')) + (p.taken.length > 5 ? '…' : ''));
    if (p.badDates.length) notes.push('dates not in YYYY-MM-DD, kept as written: ' + esc(p.badDates.slice(0, 5).join(', ')) + (p.badDates.length > 5 ? '…' : ''));
    return '<li><strong>' + esc(BULK_SHEETS[cat]) + '</strong> — ' + p.items.length + ' new' +
      (p.updates.length ? ', ' + p.updates.length + ' updated' : '') +
      (notes.length ? '<div class="ln-bulk-sub">' + notes.join('<br>') + '</div>' : '') + '</li>';
  });
  if (bulkPlan.seqClashes.length) {
    parts.push('<li class="warn"><strong>Sequences that do not match</strong><div class="ln-bulk-sub">' +
      esc(bulkPlan.seqClashes.slice(0, 5).join('; ')) + (bulkPlan.seqClashes.length > 5 ? '…' : '') +
      '<br>A plasmid and the glycerol stock it names carry different sequences. Both are saved as written — check which one is right.</div></li>');
  }
  if (bulkPlan.ignored.length) parts.push('<li class="muted">Not recognised as an inventory category, ignored: ' + esc(bulkPlan.ignored.join(', ')) + '</li>');
  if (!parts.length) parts.push('<li class="muted">No inventory rows found. Check that the header row matches the template.</li>');
  out.innerHTML = '<ul class="ln-bulk-list">' + parts.join('') + '</ul>';
  if (bulkPlan.total) {
    btn.disabled = false;
    var added = bulkPlan.total - bulkPlan.updates;
    btn.textContent = !bulkPlan.updates ? 'Add ' + added + ' item' + (added === 1 ? '' : 's')
      : !added ? 'Update ' + bulkPlan.updates + ' item' + (bulkPlan.updates === 1 ? '' : 's')
      : 'Add ' + added + ' and update ' + bulkPlan.updates;
  } else btn.textContent = 'Add items';
}

/* Which items change and how — shown before anything is saved, because an
   update overwrites what is there and "3 updated" is not enough to agree to. */
function bulkUpdateNote(p) {
  var lines = p.updates.slice(0, 4).map(function (u) {
    var cols = u.changes.slice(0, 3).map(function (c) {
      var from = c.from || '—', to = c.to;
      if (c.field === 'seq') { from = c.from ? c.from.length + ' bp' : '—'; to = c.to.length + ' bp'; }
      if (from.length > 24) from = from.slice(0, 24) + '…';
      if (to.length > 24) to = to.slice(0, 24) + '…';
      return esc(c.label) + ' ' + esc(from) + ' → ' + esc(to);
    });
    return '<em>' + esc(u.label) + '</em>: ' + cols.join(', ') +
      (u.changes.length > 3 ? ' and ' + (u.changes.length - 3) + ' more' : '');
  });
  return p.updates.length + ' updated — ' + lines.join('; ') +
    (p.updates.length > 4 ? '; and ' + (p.updates.length - 4) + ' more' : '');
}

async function saveBulkUpload() {
  if (!bulkPlan || !bulkPlan.total) return;
  var btn = document.getElementById('ln-bulk-save'), out = document.getElementById('ln-bulk-preview');
  btn.disabled = true; btn.textContent = 'Saving…';
  var done = [], changed = [], error = null;
  for (var i = 0; i < BULK_CATS.length && !error; i++) {
    var cat = BULK_CATS[i], p = bulkPlan.cats[cat];
    if (!p || (!p.items.length && !p.updates.length)) continue;
    try {
      if (p.items.length) {
        var n = await DB.addInventoryMany(cat, p.items);
        done.push(n + ' ' + (n === 1 ? INV_LABELS[cat].one.toLowerCase() : INV_LABELS[cat].many));
      }
      // One at a time: an update is an upsert of a record that already has an
      // id, and addInventoryMany is for records that do not.
      for (var u = 0; u < p.updates.length; u++) await DB.upsertInventory(cat, p.updates[u].item);
      if (p.updates.length) changed.push(p.updates.length + ' ' + (p.updates.length === 1 ? INV_LABELS[cat].one.toLowerCase() : INV_LABELS[cat].many));
    }
    catch (e) { error = INV_LABELS[cat].many + ': ' + e.message; }
  }
  bulkPlan = null; bulkWb = null;
  if (lnCurrentSection.indexOf('inv-') === 0) renderInventory();
  out.innerHTML = (done.length ? '<div class="ln-bulk-note ok">Added ' + esc(done.join(', ')) + '.</div>' : '') +
    (changed.length ? '<div class="ln-bulk-note ok">Updated ' + esc(changed.join(', ')) + '.</div>' : '') +
    (error ? '<div class="ln-bulk-note error">Stopped on ' + esc(error) + '</div>' : '');
  btn.textContent = 'Done'; btn.disabled = false; btn.onclick = closeModal;
  document.getElementById('m-bulk-file').value = '';
}

// ── ADMIN ──────────────────────────────────────────────────
// ── WHO MAY EDIT PRIMERS ───────────────────────────────────
/* Members ask from the Primers page; the PI answers here. The PI may also
   allow somebody who has not asked. See js/primer-store.js. */
function primerAccessOf(userId) {
  return (getInventory().primeraccess || []).filter(function (r) { return r.userId === userId; })[0] || null;
}
async function setPrimerAccess(userId, status) {
  if (!DB.isAdmin()) return;
  var u = getUsers().filter(function (x) { return x.id === userId; })[0];
  var had = primerAccessOf(userId);
  var row = Object.assign({}, had || {}, { userId: userId, name: u ? u.name : (had && had.name) || '',
    status: status, decidedAt: new Date().toISOString() });
  try { await DB.upsertInventory('primeraccess', row); }
  catch (e) { alert('Could not save that: ' + e.message); return; }
  renderAdmin();
  // The Primers page, if it is open, should know straight away.
  var app = document.getElementById('ln-primer-app');
  try { if (app && app.contentWindow && app.contentWindow.primerAccessChanged) app.contentWindow.primerAccessChanged(); } catch (e) { /* not loaded */ }
}

function renderAdmin() {
  if (!DB.isAdmin()) return;
  // mode-aware controls
  var addBtn = document.getElementById('ln-adduser-btn');
  if (addBtn) addBtn.style.display = DB.mode === 'local' ? 'inline-block' : 'none';
  var importBtn = document.getElementById('ln-import-btn');
  if (importBtn) importBtn.style.display = DB.mode === 'supabase' ? 'inline-block' : 'none';

  var users = getUsers();
  var asking = (getInventory().primeraccess || []).filter(function (r) { return r.status === 'pending'; }).length;
  var askNote = document.getElementById('ln-pa-note');
  if (askNote) {
    askNote.hidden = !asking;
    askNote.innerHTML = asking ? '\u270b <strong>' + asking + '</strong> member' + (asking === 1 ? ' is' : 's are') +
      ' asking to edit primers. Answer in the <em>Primers</em> column below.' : '';
  }
  var adminEmail = (window.ELIAS_CONFIG && ELIAS_CONFIG.ADMIN_EMAIL ? ELIAS_CONFIG.ADMIN_EMAIL : 'amere@braude.ac.il').toLowerCase();
  document.getElementById('ln-users-tbody').innerHTML = users.map(function (u) {
    var actions = (u.email !== adminEmail) ?
      ((u.status === 'pending' ? '<button class="ln-icon-btn" onclick="approveUser(\'' + u.id + '\')">✔ Approve</button>' : '') +
        (DB.mode === 'local' ? '<button class="ln-icon-btn" onclick="resetUserPw(\'' + u.id + '\')">🔑 Reset PW</button>' : '') +
        '<button class="ln-icon-btn danger" onclick="deleteUser(\'' + u.id + '\')">✕ Remove</button>')
      : '<span style="color:#aaa;font-size:12px;">PI Account</span>';
    var bday = lnBirthdayOf(u.id);
    var pa = primerAccessOf(u.id), paCell;
    if (u.role === 'admin') paCell = '<span class="muted">always</span>';
    else if (pa && pa.status === 'pending') paCell = '<span class="ln-pa-ask" title="' + esc(pa.note || '') + '">asked ' + esc((pa.requestedAt || '').split('T')[0]) + '</span>' +
      '<button class="ln-icon-btn primary" onclick="setPrimerAccess(\'' + u.id + '\',\'approved\')">Allow</button>' +
      '<button class="ln-icon-btn" onclick="setPrimerAccess(\'' + u.id + '\',\'declined\')">Decline</button>';
    else if (pa && pa.status === 'approved') paCell = '<span class="ln-approved-badge">allowed</span>' +
      '<button class="ln-icon-btn" onclick="setPrimerAccess(\'' + u.id + '\',\'declined\')">Revoke</button>';
    else paCell = (pa && pa.status === 'declined' ? '<span class="muted">declined</span> ' : '') +
      '<button class="ln-icon-btn" onclick="setPrimerAccess(\'' + u.id + '\',\'approved\')">Allow</button>';
    return '<tr><td><strong>' + esc(u.name) + '</strong></td><td>' + esc(u.email) + '</td>' +
      '<td><span class="ln-badge ' + (u.role === 'admin' ? 'orange' : 'blue') + '">' + esc(u.role) + '</span></td>' +
      '<td><span class="' + (u.status === 'approved' ? 'ln-approved-badge' : 'ln-pending-badge') + '">' + esc(u.status) + '</span></td>' +
      '<td class="ln-nowrap">' + (bday ? '\ud83c\udf82 ' + esc(lnBirthdayText(bday)) + ' ' : '') +
        '<button class="ln-icon-btn" onclick="openBirthdayModal(\'' + u.id + '\')">' + (bday ? '\u270e' : '+ Add') + '</button></td>' +
      '<td class="ln-pa-cell">' + paCell + '</td>' +
      '<td>' + esc(u.added || '—') + '</td><td style="display:flex;gap:.4rem;flex-wrap:wrap;">' + actions + '</td></tr>';
  }).join('');
}
async function approveUser(id) { await DB.setUserStatus(id, 'approved'); renderAdmin(); }
async function deleteUser(id) { if (!confirm('Remove this user?')) return; await DB.removeUser(id); renderAdmin(); }
async function resetUserPw(id) { var pw = prompt('Enter new password for this user:'); if (!pw) return; var r = await DB.resetUserPw(id, pw); alert(r.ok ? 'Password updated.' : r.error); }
async function runImport() {
  if (!confirm('Push this browser\'s local notebook data into the shared database?')) return;
  try { var msg = await DB.importLocalData(); await DB.loadAll(); alert(msg); lnShow('dashboard'); }
  catch (e) { alert('Import failed: ' + e.message); }
}

// ── MODALS ─────────────────────────────────────────────────
/* A dialog that widened itself for its own content — the gel is the one so
   far — hands the box back at its usual width, so the next thing to open in
   it is not wearing the last one's shape. */
function closeModal() {
  document.getElementById('ln-modal-bg').classList.remove('open');
  document.getElementById('ln-modal-content').className = 'ln-modal';
}

function userSelect(fieldId, selectedName) {
  var names = getApprovedUserNames();
  return '<select id="' + fieldId + '" style="width:100%;padding:.65rem .9rem;border:1.5px solid #ddd;border-radius:8px;font-size:14px;outline:none;">' +
    names.map(function (n) { return '<option ' + (n === selectedName ? 'selected' : '') + '>' + esc(n) + '</option>'; }).join('') +
    '<option ' + (!selectedName || names.indexOf(selectedName) < 0 ? 'selected' : '') + ' value="">-- Enter manually --</option></select>' +
    '<input id="' + fieldId + '-manual" placeholder="Or type name manually..." style="width:100%;margin-top:.3rem;padding:.5rem .9rem;border:1.5px solid #e5e7eb;border-radius:8px;font-size:13px;box-sizing:border-box;display:' + (names.length ? 'none' : 'block') + '" value="' + (selectedName || '') + '">';
}
function getSelectOrManual(fieldId) {
  var sel = document.getElementById(fieldId); var manual = document.getElementById(fieldId + '-manual');
  if (sel && sel.value && sel.value !== '') return sel.value;
  return manual ? manual.value : '';
}

function openModal(type, editId) {
  var bg = document.getElementById('ln-modal-bg'), mc = document.getElementById('ln-modal-content');
  var user = currentUser(), today = new Date().toISOString().split('T')[0];
  var existing = null;
  if (editId) {
    if (type === 'protocol') existing = getProtocols().find(function (p) { return p.id === editId; });
    else if (type === 'presentation') existing = getPresentations().find(function (p) { return p.id === editId; });
  }
  var ex = existing || {}, html = '';
  if (type === 'protocol') {
    html = '<button class="ln-close-btn" onclick="closeModal()">×</button><h3>' + (editId ? 'Edit' : 'New') + ' Protocol</h3>' +
      '<div class="ln-form-row"><label>Title</label><input id="m-title" value="' + esc(ex.title || '') + '" placeholder="e.g. HK022 Integrase Purification"></div>' +
      '<div class="ln-form-row"><label>Category</label><select id="m-category">' + ['Molecular Cloning', 'Protein Purification', 'Cell Culture', 'PCR & Sequencing', 'Flow Cytometry', 'NGS', 'Western Blot', 'Gene Editing', 'Other'].map(function (c) { return '<option ' + (c === (ex.category || '') ? ' selected' : '') + '>' + c + '</option>'; }).join('') + '</select></div>' +
      '<div class="ln-form-row"><label>Author</label>' + userSelect('m-author-sel', ex.author || (user ? user.name : '')) + '</div>' +
      '<div class="ln-form-row"><label>Date</label><input type="date" id="m-date" value="' + esc(ex.date || today) + '"></div>' +
      '<div class="ln-form-row"><label>External Protocol Link (URL, optional)</label><input id="m-link" type="url" value="' + esc(ex.link || '') + '" placeholder="https://www.protocols.io/..."></div>' +
      '<div class="ln-form-row"><label>Summary</label><textarea id="m-summary" placeholder="Brief description...">' + esc(ex.summary || '') + '</textarea></div>' +
      '<div class="ln-form-row"><label>Materials &amp; Reagents</label><textarea id="m-materials" placeholder="List all required materials...">' + esc(ex.materials || '') + '</textarea></div>' +
      /* Steps are written the way a notebook page is: numbered or not, with
         tables for conditions and screenshots of whatever was on the
         instrument. Paste an image straight in, or drop a file on it. */
      '<div class="ln-form-row"><label>Protocol Steps</label>' + editorToolbarHtml('m-steps', true) +
        '<div id="m-steps" class="ln-page-editor ln-steps-editor" contenteditable="true" spellcheck="true" ' +
        'data-placeholder="1. Step one&#10;2. Step two\u2026  \u2014 add a table for conditions, or paste a screenshot"></div>' +
        '<div class="hint">Tables, pasted screenshots and dropped images all work here, the same as on a notebook page.</div></div>' +
      '<div class="ln-form-row"><label>Notes &amp; Troubleshooting</label><textarea id="m-notes" placeholder="Tips, issues, variations...">' + esc(ex.notes || '') + '</textarea></div>' +
      '<div class="ln-form-row"><label>Upload Files (images, PDFs)</label><input type="file" id="m-files" multiple accept="image/*,.pdf,.doc,.docx,.xlsx"><div class="hint">Existing files are preserved when editing.</div></div>' +
      '<div class="ln-modal-actions"><button class="ln-modal-cancel" onclick="closeModal()">Cancel</button><button class="ln-modal-save" onclick="saveProtocol(\'' + (editId || '') + '\')">Save Protocol</button></div>';
  } else if (type === 'presentation') {
    html = '<button class="ln-close-btn" onclick="closeModal()">×</button><h3>' + (editId ? 'Edit' : 'Add') + ' Presentation</h3>' +
      '<div class="ln-form-row"><label>Title</label><input id="m-title" value="' + esc(ex.title || '') + '" placeholder="Presentation title"></div>' +
      '<div class="ln-form-row"><label>Presenter</label>' + userSelect('m-presenter-sel', ex.presenter || (user ? user.name : '')) + '</div>' +
      '<div class="ln-form-row"><label>Date</label><input type="date" id="m-date" value="' + esc(ex.date || today) + '"></div>' +
      '<div class="ln-form-row"><label>Venue / Event</label><input id="m-venue" value="' + esc(ex.venue || '') + '" placeholder="e.g. Lab Meeting, ASGCT Annual Meeting"></div>' +
      '<div class="ln-form-row"><label>Link (Google Slides, PDF URL)</label><input id="m-link" type="url" value="' + esc(ex.link || '') + '" placeholder="https://..."></div>' +
      '<div class="ln-form-row"><label>Upload Presentation File (PDF, PPTX)</label><input type="file" id="m-files" multiple accept=".pdf,.pptx,.ppt,image/*"><div class="hint">Existing files are preserved when editing.</div></div>' +
      '<div class="ln-form-row"><label>Notes</label><textarea id="m-notes" placeholder="Summary or key takeaways...">' + esc(ex.notes || '') + '</textarea></div>' +
      '<div class="ln-modal-actions"><button class="ln-modal-cancel" onclick="closeModal()">Cancel</button><button class="ln-modal-save" onclick="savePresentation(\'' + (editId || '') + '\')">Save</button></div>';
  } else if (type === 'adduser') {
    html = '<button class="ln-close-btn" onclick="closeModal()">×</button><h3>Add Lab Member</h3>' +
      '<div class="ln-form-row"><label>Full Name</label><input id="m-name" placeholder="e.g. Dr. Sarah Cohen"></div>' +
      '<div class="ln-form-row"><label>Email</label><input id="m-email" type="email" placeholder="member@university.edu"></div>' +
      '<div class="ln-form-row"><label>Temporary Password</label><input id="m-pw" type="password" placeholder="They can change this later"></div>' +
      '<div class="ln-form-row"><label>Role</label><select id="m-role"><option value="member">Lab Member</option><option value="admin">Admin</option></select></div>' +
      '<div class="ln-modal-actions"><button class="ln-modal-cancel" onclick="closeModal()">Cancel</button><button class="ln-modal-save" onclick="saveNewUser()">Add &amp; Approve</button></div>';
  }
  mc.innerHTML = html; bg.classList.add('open');
  if (type === 'protocol') {
    var steps = document.getElementById('m-steps');
    steps.innerHTML = protoStepsHtml(ex.steps || '');
    wirePageEditor(steps, function () { /* a form: saved by its own button */ });
  }
}

/* Protocol steps used to be plain text in a <pre>, and most of them still
   are. Anything written since can hold the same markup a notebook page
   does, so what is stored is read as HTML when it looks like HTML and as
   text otherwise — no column to add, no protocol to convert, and one
   written years ago still reads exactly as it did. */
function protoStepsIsHtml(v) { return /<(p|div|ul|ol|li|table|thead|tbody|tr|td|th|img|h[1-4]|br|strong|em|b|i|blockquote|pre|a)\b/i.test(String(v || '')); }
function protoStepsHtml(v) {
  if (!v) return '';
  if (protoStepsIsHtml(v)) return safeHtml(v);
  return '<p>' + esc(String(v)).replace(/\r?\n/g, '<br>') + '</p>';   // plain text, line for line
}
// What to store: the markup, with expiring links taken back out of it.
function protoStepsForSave() {
  var ed = document.getElementById('m-steps');
  if (!ed) return '';
  var clone = ed.cloneNode(true);
  clone.querySelectorAll('img[data-path]').forEach(function (i) { i.removeAttribute('src'); });
  clone.querySelectorAll('a[data-path]').forEach(function (a) { a.removeAttribute('href'); });
  var html = safeHtml(clone.innerHTML);
  var probe = document.createElement('div'); probe.innerHTML = html;
  return probe.textContent.trim() || probe.querySelector('img,table,hr,a.ln-file') ? html : '';
}
/* For the exports: the steps with any stored image given a link that works
   for as long as it takes to print, since what is stored is only its path. */
async function protoStepsOut(p) {
  if (!p.steps) return '';
  if (!protoStepsIsHtml(p.steps)) return '<pre>' + esc(p.steps) + '</pre>';
  var box = document.createElement('div');
  box.innerHTML = safeHtml(p.steps);
  try { await hydrateEntryFiles(box); } catch (e) { /* print it without them */ }
  return box.innerHTML;
}

// ── SAVE FUNCTIONS ─────────────────────────────────────────
async function saveProtocol(editId) {
  var title = (document.getElementById('m-title').value || '').trim();
  if (!title) { alert('Please enter a title.'); return; }
  var author = getSelectOrManual('m-author-sel');
  var newFiles = await collectFiles('m-files'); if (newFiles === null) return;
  var ex = editId ? (getProtocols().find(function (p) { return p.id === editId; }) || {}) : {};
  var obj = { id: editId || undefined, title: title, category: g('m-category'), author: author, date: g('m-date'), link: g('m-link'), summary: g('m-summary'), materials: g('m-materials'), steps: protoStepsForSave(), notes: g('m-notes'), files: (ex.files || []).concat(newFiles) };
  await DB.upsert('protocols', obj); closeModal(); renderProtocols(); renderDashboard();
}
async function savePresentation(editId) {
  var title = (document.getElementById('m-title').value || '').trim();
  if (!title) { alert('Please enter a title.'); return; }
  var presenter = getSelectOrManual('m-presenter-sel');
  var newFiles = await collectFiles('m-files'); if (newFiles === null) return;
  var ex = editId ? (getPresentations().find(function (p) { return p.id === editId; }) || {}) : {};
  var obj = { id: editId || undefined, title: title, presenter: presenter, date: g('m-date'), venue: g('m-venue'), link: g('m-link'), notes: g('m-notes'), files: (ex.files || []).concat(newFiles) };
  await DB.upsert('presentations', obj); closeModal(); renderPresentations();
}
async function saveNewUser() {
  var name = g('m-name'), email = g('m-email'), pw = g('m-pw'), role = g('m-role');
  if (!name || !email || !pw) { alert('Please fill in all fields.'); return; }
  var r = await DB.addUser({ name: name, email: email, pw: pw, role: role });
  if (!r.ok) { alert(r.error); return; }
  closeModal(); renderAdmin();
}

/* Suggest the next glycerol stock serial: the highest existing number plus
   one, keeping its prefix and zero padding (GS-0041 -> GS-0042). */
function nextStockSerial() {
  var best = null;
  getInventory().stocks.forEach(function (x) {
    var m = /^(.*?)(\d+)$/.exec(String(x.serial || '').trim());
    if (m && (!best || +m[2] > best.n)) best = { prefix: m[1], n: +m[2], width: m[2].length };
  });
  if (!best) return '';
  var next = String(best.n + 1);
  while (next.length < best.width) next = '0' + next;
  return best.prefix + next;
}

/* Called with no argument to add, or with an item id to edit it. `prefill`
   sets fields on a new item, e.g. the box and position clicked on a box map. */
var editingInvItem = null;
function openInventoryModal(id, prefill) {
  // Plasmids have a page of their own: maps, sequence and the molecular tools.
  // All three Molecular Cloning pages open the sequence page, which is where
  // a sequence record is actually edited.
  if (CLONING_TABS.indexOf(currentInvTab) >= 0) {
    if (id) openPlasmid(id); else newPlasmid(INV_KIND[currentInvTab]);
    return;
  }
  editingInvItem = id ? invItems(currentInvTab).filter(function (x) { return x.id === id; })[0] || null : null;
  var bg = document.getElementById('ln-modal-bg'), mc = document.getElementById('ln-modal-content');
  var user = currentUser(), today = new Date().toISOString().split('T')[0];
  var forms = {
    enzymes: '<div class="ln-form-row"><label>Enzyme Name</label><input id="m-name" placeholder="e.g. EcoRI"></div><div class="ln-form-row"><label>Supplier</label><input id="m-supplier" placeholder="e.g. NEB"></div><div class="ln-form-row"><label>Catalog #</label><input id="m-catalog"></div><div class="ln-form-row"><label>Recognition / Cut Site</label><input id="m-cutsite" placeholder="e.g. G↓AATTC"></div><div class="ln-form-row"><label>Concentration</label><input id="m-conc" placeholder="e.g. 20,000 U/mL"></div><div class="ln-form-row"><label>Quantity</label><input id="m-qty" placeholder="e.g. 3 vials"></div>' +
      /* Storage is the shelf — which freezer, which drawer. Box and Position
         are the box map: fill both in and the tube has a square of its own,
         leave them and the enzyme is still recorded, just not drawn. */
      '<div class="ln-form-section">Location</div>' +
      '<div class="ln-form-row"><label>Storage Location</label><input id="m-storage" list="ln-storage-list" placeholder="e.g. -20°C Freezer A"></div>' +
      '<div class="ln-form-grid">' +
        '<div class="ln-form-row"><label>Box</label><input id="m-box" list="ln-box-list" placeholder="e.g. Enzymes Box 1"></div>' +
        '<div class="ln-form-row"><label>Position</label><input id="m-position" placeholder="e.g. A3, or A2-A3"></div>' +
      '</div>' + POSITION_HINT,
    primers: '<div class="ln-form-row"><label>Primer Name</label><input id="m-name" placeholder="e.g. HK022_attB_F"></div><div class="ln-form-row"><label>Sequence (5\'→3\')</label><input id="m-sequence" placeholder="ATCGATCG..."></div><div class="ln-form-row"><label>Tm (°C)</label><input id="m-tm" type="number" placeholder="60"></div><div class="ln-form-row"><label>Application</label><input id="m-application" placeholder="e.g. Genotyping HK022 locus"></div><div class="ln-form-row"><label>Storage</label><input id="m-storage" placeholder="e.g. -20°C Primers Box A"></div>',
    cells: '<div class="ln-note-tip">Before banking: look up the <strong>cells per vial</strong> and the <strong>banking medium</strong> recommended for this line — both differ by cell line, and a vial frozen at the wrong density or in the wrong medium usually does not come back.</div>' +
      '<div class="ln-form-row"><label>Cell Line</label><input id="m-name" placeholder="e.g. HEK293T"></div>' +
      '<div class="ln-form-row"><label>Passage Number</label><input id="m-passage" placeholder="e.g. P12"></div>' +
      '<div class="ln-form-row"><label>Cells per vial</label><input id="m-amount" placeholder="e.g. 1×10⁶ in 1 mL"></div>' +
      '<div class="ln-form-row"><label>Source</label><input id="m-source" placeholder="e.g. ATCC CRL-3216, or a collaborator"></div>' +
      '<div class="ln-form-row"><label>Growth medium</label><input id="m-growthMedia" placeholder="e.g. DMEM + 10% FBS + 1% P/S"></div>' +
      '<div class="ln-form-row"><label>Banking medium</label><input id="m-bankMedia" placeholder="e.g. 90% FBS + 10% DMSO"></div>' +
      '<div class="ln-form-row"><label>Liquid N₂ Tank</label><input id="m-tank" list="ln-tank-list" placeholder="e.g. LN2 Tank 1"></div>' +
      '<div class="ln-form-row"><label>Rack</label><input id="m-rack" list="ln-rack-list" placeholder="e.g. Rack 3"></div>' +
      '<div class="ln-form-row"><label>Box</label><input id="m-box" list="ln-box-list" placeholder="e.g. Box B"></div>' +
      '<div class="ln-form-row"><label>Position</label><input id="m-position" placeholder="e.g. A4"></div>' +
      '<div class="ln-form-row"><label>Notes</label><textarea id="m-notes" rows="2" placeholder="Anything the next person should know before thawing this vial"></textarea></div>',
    requests: '<div class="ln-note-tip">Ask for anything the lab needs to order. The PI sees open requests first, with the urgent ones at the top.</div>' +
      '<div class="ln-form-row"><label>What do you need?</label><input id="m-name" placeholder="e.g. Q5 High-Fidelity polymerase"></div>' +
      '<div class="ln-form-row"><label>What is it for?</label><input id="m-purpose" placeholder="e.g. cloning the ATP7B constructs"></div>' +
      '<div class="ln-form-grid">' +
        '<div class="ln-form-row"><label>Supplier</label><input id="m-supplier" placeholder="e.g. NEB"></div>' +
        '<div class="ln-form-row"><label>Catalog #</label><input id="m-catalog" placeholder="e.g. M0491S"></div>' +
      '</div><div class="ln-form-grid">' +
        '<div class="ln-form-row"><label>Quantity</label><input id="m-qty" placeholder="e.g. 2 \u00d7 500 U"></div>' +
        '<div class="ln-form-row"><label>Estimated cost</label><input id="m-cost" placeholder="e.g. 1200"></div>' +
      '</div><div class="ln-form-grid">' +
        '<div class="ln-form-row"><label>Urgency</label><select id="m-urgency">' +
          REQ_URGENCY.map(function (u) { return '<option value="' + u + '">' + (u ? u.charAt(0).toUpperCase() + u.slice(1) : '\u2014') + '</option>'; }).join('') +
        '</select></div>' +
        '<div class="ln-form-row"><label>Needed by</label><input type="date" id="m-needBy"></div>' +
      '</div>' +
      '<div class="ln-form-row"><label>Notes</label><textarea id="m-notes" rows="2" placeholder="A link, a size, or an alternative that would do"></textarea></div>',
    /* Glycerol stocks are filed by serial number, so the serial comes first
       and is the one field that must be there. The freezer, shelf and box
       offer what is already in use: one shelf written two ways is one shelf
       that sorts into two places and is searched for twice. */
    stocks: '<div class="ln-form-grid">' +
      '<div class="ln-form-row"><label>Serial #</label><input id="m-serial" placeholder="e.g. GS-0001"></div>' +
      '<div class="ln-form-row"><label>Strain</label><input id="m-hostStrain" list="ln-strain-list" placeholder="e.g. ' + STOCK_STRAINS[0] + '"></div></div>' +
      '<div class="ln-form-row"><label>Description</label><input id="m-description" placeholder="e.g. pUC19-HK022 attB, clone 3"></div>' +
      '<div class="ln-form-grid">' +
      '<div class="ln-form-row"><label>Resistance</label><input id="m-resistance" list="ln-resistance-list" placeholder="e.g. AmpR"></div>' +
      '<div class="ln-form-row"><label>Owner</label><input id="m-owner"></div></div>' +
      '<div class="ln-form-row"><label>Sequenced (QC)</label><input id="m-qc" placeholder="Primers used, e.g. M13F + M13R, sequence correct"></div>' +
      '<div class="ln-form-section">Location</div><div class="ln-form-grid">' +
      '<div class="ln-form-row"><label>Freezer (-80°C)</label><input id="m-freezer" list="ln-freezer-list" placeholder="e.g. Freezer A"></div>' +
      '<div class="ln-form-row"><label>Rack_Shelf</label><input id="m-shelf" list="ln-shelf-list" placeholder="e.g. R2_S3"></div>' +
      '<div class="ln-form-row"><label>Position on Drawer</label><input id="m-shelfPlace" placeholder="e.g. Left, front"></div>' +
      '<div class="ln-form-row"><label>Box</label><input id="m-box" list="ln-box-list" placeholder="e.g. Box G1"></div>' +
      '<div class="ln-form-row"><label>Position</label><input id="m-position" placeholder="e.g. A3"></div></div>' +
      '<div class="ln-form-row"><label>Map Link</label><input id="m-mapLink" type="url" placeholder="https://… (Benchling, SnapGene, Drive)"></div>' +
      '<div class="ln-form-row"><label>Notes</label><textarea id="m-notes" rows="2"></textarea></div>' +
      '<datalist id="ln-strain-list">' + STOCK_STRAINS.map(function (s) { return '<option value="' + esc(s) + '">'; }).join('') + '</datalist>' +
      '<datalist id="ln-resistance-list">' + RESISTANCES.map(function (s) { return '<option value="' + esc(s) + '">'; }).join('') + '</datalist>',
    kits: '<div class="ln-form-row"><label>Kit Name</label><input id="m-name" placeholder="e.g. QIAprep Spin Miniprep Kit"></div>' +
      '<div class="ln-form-row"><label>Supplier</label><input id="m-supplier" placeholder="e.g. QIAGEN"></div>' +
      '<div class="ln-form-row"><label>Catalog #</label><input id="m-catalog"></div>' +
      '<div class="ln-form-row"><label>Quantity Remaining</label><input id="m-qty" placeholder="e.g. 250 preps"></div>' +
      '<div class="ln-form-section">Aliquots</div>' +
      '<div class="hint">For anything split into single-use tubes: how many there are, and how much is in each. ' +
        'Leave blank if it is kept as one tube — the table only counts what you fill in here.</div>' +
      // The volume and its unit sit together: they are one answer, and a
      // two-column grid would otherwise strand the unit on a row of its own.
      '<div class="ln-form-row"><label>Number of aliquots</label><input id="m-aliquots" type="number" min="0" step="1" placeholder="e.g. 12"></div>' +
      '<div class="ln-form-grid">' +
        '<div class="ln-form-row"><label>Volume each</label><input id="m-aliquotVol" type="number" min="0" step="any" placeholder="e.g. 500"></div>' +
        '<div class="ln-form-row"><label>Unit</label><select id="m-aliquotUnit">' +
          ALIQUOT_UNITS.map(function (u) { return '<option value="' + esc(u) + '">' + esc(u) + '</option>'; }).join('') +
        '</select></div>' +
      '</div>' +
      '<div class="ln-form-row"><label>Expiry Date</label><input type="date" id="m-expiry"></div>' +
      '<div class="ln-form-section">Location</div>' +
      '<div class="ln-form-row"><label>Storage</label><input id="m-storage" list="ln-storage-list" placeholder="e.g. Room temp, Kit Shelf B"></div>' +
      '<div class="ln-form-grid">' +
        '<div class="ln-form-row"><label>Box</label><input id="m-box" list="ln-box-list" placeholder="e.g. Reagents Box 1"></div>' +
        '<div class="ln-form-row"><label>Position</label><input id="m-position" placeholder="e.g. A3, or A2-A3"></div>' +
      '</div>' + POSITION_HINT
  };
  /* A category with no form here cannot be filled in, and the modal would
     open empty or not at all. That happened once: the glycerol stock form
     was deleted with the plasmid form it sat next to, and adding a stock
     stayed broken until somebody tried the box map. Say so instead. */
  if (!forms[currentInvTab]) {
    alert('There is no form for ' + (INV_LABELS[currentInvTab] ? INV_LABELS[currentInvTab].many : currentInvTab) +
      ' in this version of the notebook. Please report this — nothing is wrong with your data.');
    return;
  }
  var tabLabel = INV_LABELS[currentInvTab].one;
  var editing = !!editingInvItem;
  var credit = editing ? (editingInvItem.addedBy || editingInvItem.owner || '') : (user ? user.name : '');
  mc.innerHTML = '<button class="ln-close-btn" onclick="closeModal()">×</button><h3>' + (editing ? 'Edit ' : 'Add ') + tabLabel + '</h3>' + forms[currentInvTab] +
    '<datalist id="ln-box-list">' + boxIndex().filter(function (b) { return !b.cat || b.cat === currentInvTab; }).map(function (b) { return '<option value="' + esc(b.name) + '">'; }).join('') + '</datalist>' +
    // Offer the tanks and racks already in use, so one shelf does not end up
    // recorded under two spellings and sorted into two places.
    (currentInvTab === 'cells'
      ? invDatalist('ln-tank-list', 'cells', 'tank') + invDatalist('ln-rack-list', 'cells', 'rack')
      : '') +
    (currentInvTab === 'stocks'
      ? invDatalist('ln-freezer-list', 'stocks', 'freezer') + invDatalist('ln-shelf-list', 'stocks', 'shelf')
      : '') +
    // Same reason: "-20°C Freezer A" and "-20 freezer A" are one shelf, and
    // a box map that believes them to be two is wrong about the lab.
    (currentInvTab === 'enzymes' || currentInvTab === 'kits'
      ? invDatalist('ln-storage-list', currentInvTab, 'storage')
      : '') +
    '<div style="margin-top:.75rem;font-size:12px;color:#888;">' + (editing ? 'Originally added by' : 'Added by') + ': <strong>' + esc(credit) + '</strong></div>' +
    '<div class="ln-modal-actions"><button class="ln-modal-cancel" onclick="closeModal()">Cancel</button><button class="ln-modal-save" onclick="saveInvItem()">' + (editing ? 'Save changes' : 'Add to Inventory') + '</button></div>';
  // Pre-fill from the item being edited; fields without an input are skipped.
  if (editing) {
    INV_CONFIG[currentInvTab].fields.forEach(function (f) {
      var input = document.getElementById('m-' + f);
      if (input && editingInvItem[f] != null) input.value = editingInvItem[f];
    });
  } else if (currentInvTab === 'stocks') {
    document.getElementById('m-serial').value = nextStockSerial();
    document.getElementById('m-owner').value = user ? user.name : '';
  }
  if (!editing && prefill) Object.keys(prefill).forEach(function (f) {
    var input = document.getElementById('m-' + f);
    if (input && prefill[f]) input.value = prefill[f];
  });
  bg.classList.add('open');
}
async function saveInvItem() {
  var user = currentUser(), addedBy = user ? user.name : 'Unknown', today = new Date().toISOString().split('T')[0], tab = currentInvTab;
  // Editing keeps the item's id and who originally added it.
  var item = editingInvItem ? Object.assign({}, editingInvItem) : { id: uid(), addedBy: addedBy };
  if (tab === 'enzymes') {
    Object.assign(item, { name: g('m-name'), supplier: g('m-supplier'), catalog: g('m-catalog'),
      cutsite: g('m-cutsite'), conc: g('m-conc'), qty: g('m-qty'),
      storage: g('m-storage'), box: g('m-box'), position: g('m-position') });
    if (!boxPositionOk(tab, item)) return;
  }
  else if (tab === 'primers') Object.assign(item, { name: g('m-name'), sequence: g('m-sequence'), tm: g('m-tm'), application: g('m-application'), storage: g('m-storage') });
  else if (tab === 'stocks') {
    INV_CONFIG.stocks.fields.forEach(function (f) { item[f] = g('m-' + f); });
    if (!item.serial) { alert('Please fill in the serial number.'); return; }
    var clash = getInventory().stocks.filter(function (x) { return x.id !== item.id && bulkKey(x.serial) === bulkKey(item.serial); })[0];
    if (clash) { alert('Serial number ' + item.serial + ' is already used by another glycerol stock' + (clash.description ? ' (' + clash.description + ')' : '') + '.'); return; }
    // One vial per position here too. The box map already paints two vials
    // in one position red; it should not have been possible to make one.
    var there = slotIsNew('stocks', item) && slotTakenBy('stocks', item);
    if (there) {
      alert('Position ' + item.position + ' in box ' + (item.box || '—') +
        ' already holds ' + (there.serial || there.description || 'a vial') + '.' +
        '\n\nUse a free position, or edit that vial if this is the same one.');
      return;
    }
  }
  else if (tab === 'cells') {
    Object.assign(item, { name: g('m-name'), passage: g('m-passage'), amount: g('m-amount'),
      source: g('m-source'), growthMedia: g('m-growthMedia'), bankMedia: g('m-bankMedia'),
      tank: g('m-tank'), rack: g('m-rack'), box: g('m-box'), position: g('m-position'), notes: g('m-notes') });
    // One vial per position. Filing a second vial where one already sits is
    // how a tank ends up disagreeing with its own records, and it used to be
    // allowed silently.
    var sitting = slotIsNew('cells', item) && slotTakenBy('cells', item);
    if (sitting) {
      alert('Position ' + item.position + ' in box ' + (item.box || '—') +
        ' already holds ' + (sitting.name || 'a vial') +
        (sitting.passage ? ' (' + sitting.passage + ')' : '') +
        '.\n\nUse a free position, or edit that vial if this is the same one.');
      return;
    }
  }
  else if (tab === 'kits') {
    Object.assign(item, { name: g('m-name'), supplier: g('m-supplier'), catalog: g('m-catalog'),
      qty: g('m-qty'), aliquots: g('m-aliquots'), aliquotVol: g('m-aliquotVol'),
      aliquotUnit: g('m-aliquotUnit'), expiry: g('m-expiry'), storage: g('m-storage'),
      box: g('m-box'), position: g('m-position') });
    if (!boxPositionOk(tab, item)) return;
    // The number input stops most of this, but a bulk upload or an older
    // browser can still get a word in here, and half an aliquot is not a
    // thing you can take off a shelf.
    if (item.aliquots && !/^\d+$/.test(item.aliquots)) {
      alert('The number of aliquots should be a whole number — 12, not "12 tubes" or "a dozen".\n\n' +
        'Put anything else in Quantity Remaining.');
      return;
    }
    if (item.aliquotVol && !(parseFloat(item.aliquotVol) >= 0)) {
      alert('The volume in each aliquot should be a number — 500, with the unit chosen beside it.');
      return;
    }
    // A unit with nothing to measure is noise in the table and the export.
    if (!item.aliquots && !item.aliquotVol) item.aliquotUnit = '';
  }
  else if (tab === 'requests') {
    Object.assign(item, { name: g('m-name'), purpose: g('m-purpose'), supplier: g('m-supplier'),
      catalog: g('m-catalog'), qty: g('m-qty'), cost: g('m-cost'), urgency: g('m-urgency'),
      needBy: g('m-needBy'), notes: g('m-notes') });
    // A new request starts as requested; editing one never resets where it
    // has got to.
    if (!item.status) item.status = 'requested';
  }
  if (tab !== 'stocks' && !item.name) { alert('Please fill in the item name.'); return; }
  await DB.upsertInventory(invStore(tab), item); editingInvItem = null; closeModal(); renderInventory(tab);
  if (lnCurrentSection === 'boxes') renderBoxes();
}

// ── LAB PHOTOS ─────────────────────────────────────────────
/* Uploads for the gallery under Team on the public site.

   Everything here is said plainly about one thing: these go on the open
   internet. The bucket is public, so an image is readable by anyone with
   its URL whether or not they came through the website. Anybody in a photo
   should be happy with that before it goes up, and the page says so rather
   than leaving it to be discovered. */
var PHOTO_CATS = [
  { key: 'daily', label: 'Day to day' },
  { key: 'occasions', label: 'Occasions' },
  { key: 'conferences', label: 'Conferences' }
];
var photoList = [];

async function renderPhotos() {
  var el = document.getElementById('ln-photos-body');
  if (!el) return;
  if (DB.mode !== 'supabase') {
    el.innerHTML = '<div class="ln-empty">The gallery needs the shared database. ' +
      'In local mode there is no public site for it to appear on.</div>';
    return;
  }
  el.innerHTML = '<div class="ln-empty">Loading…</div>';
  try {
    photoList = await DB.listPhotos();
  } catch (e) {
    el.innerHTML = '<div class="ln-inv-alert expired">' + esc(e.message) + '</div>';
    return;
  }
  var byCat = {};
  photoList.forEach(function (p) { (byCat[p.category || 'daily'] = byCat[p.category || 'daily'] || []).push(p); });
  el.innerHTML =
    '<div class="ln-note-tip"><strong>These are public.</strong> Anything here appears under Team on the lab’s ' +
      'website and can be opened by anyone with the link — the images are not behind the notebook’s login. ' +
      'Check that everybody in a photo is happy with that.</div>' +
    (photoList.length
      ? PHOTO_CATS.filter(function (c) { return byCat[c.key]; }).map(function (c) {
          return '<div class="ln-form-section">' + esc(c.label) + ' · ' + byCat[c.key].length + '</div>' +
            '<div class="ln-photo-grid">' + byCat[c.key].map(function (p) {
              return '<figure class="ln-photo">' +
                '<img src="' + esc(DB.photoUrl(p.path)) + '" alt="' + esc(p.caption || '') + '" loading="lazy">' +
                '<figcaption>' + esc(p.caption || 'No caption') +
                  (p.taken_on ? '<span>' + esc(p.taken_on) + '</span>' : '') + '</figcaption>' +
                '<button type="button" class="ln-photo-x" title="Remove from the website" ' +
                  'onclick="removePhoto(\'' + esc(p.id) + '\')">✕</button>' +
                '</figure>';
            }).join('') + '</div>';
        }).join('')
      : '<div class="ln-empty">No photos yet. The gallery stays off the website until there is one.</div>');
}

function openPhotoModal() {
  if (DB.mode !== 'supabase') { alert('The gallery needs the shared database.'); return; }
  document.getElementById('ln-modal-content').innerHTML =
    '<button class="ln-close-btn" onclick="closeModal()">×</button><h3>Add photos</h3>' +
    '<div class="ln-note-tip">They go on the public website, readable by anyone with the link.</div>' +
    '<div class="ln-form-row"><label>Photos</label><input type="file" id="m-photo-files" accept="image/*" multiple></div>' +
    '<div class="ln-form-grid">' +
      '<div class="ln-form-row"><label>Where these belong</label><select id="m-photo-cat">' +
        PHOTO_CATS.map(function (c) { return '<option value="' + c.key + '">' + c.label + '</option>'; }).join('') +
      '</select></div>' +
      '<div class="ln-form-row"><label>Taken on</label><input type="date" id="m-photo-date" value="' +
        new Date().toISOString().slice(0, 10) + '"></div>' +
    '</div>' +
    '<div class="ln-form-row"><label>Caption</label><input id="m-photo-caption" placeholder="e.g. Lab retreat, Haifa"></div>' +
    '<div class="hint">The caption and date apply to every file in this batch — upload separately if they need ' +
      'different ones. Keep files under 10 MB; the public page has to load them.</div>' +
    '<div id="ln-photo-progress"></div>' +
    '<div class="ln-modal-actions"><button class="ln-modal-cancel" onclick="closeModal()">Cancel</button>' +
      '<button class="ln-modal-save" id="ln-photo-save" onclick="savePhotos()">Upload</button></div>';
  document.getElementById('ln-modal-bg').classList.add('open');
}

async function savePhotos() {
  var input = document.getElementById('m-photo-files');
  var files = input && input.files ? Array.prototype.slice.call(input.files) : [];
  if (!files.length) { alert('Choose at least one image.'); return; }
  var btn = document.getElementById('ln-photo-save'), out = document.getElementById('ln-photo-progress');
  var meta = { caption: g('m-photo-caption'), category: g('m-photo-cat'), taken_on: g('m-photo-date') };
  btn.disabled = true;
  // Once for the batch: an expired sign-in would refuse every file alike.
  try { await DB.requireSession(); }
  catch (e) {
    btn.disabled = false;
    out.innerHTML = '<div class="ln-inv-alert expired">Nothing was uploaded. ' + esc(e.message) + '</div>';
    return;
  }
  var done = 0, failed = [];
  for (var i = 0; i < files.length; i++) {
    out.innerHTML = '<div class="hint">Uploading ' + (i + 1) + ' of ' + files.length + '…</div>';
    try { await DB.addPhoto(files[i], meta); done++; }
    catch (e) { failed.push(files[i].name + ': ' + e.message); }
  }
  btn.disabled = false;
  // Partial success is the normal case with a bad file in the middle, so say
  // exactly what went up and what did not rather than one verdict for all.
  if (failed.length) {
    out.innerHTML = '<div class="ln-inv-alert expired">' + done + ' uploaded. ' +
      failed.length + ' did not:<br>' + failed.map(esc).join('<br>') + '</div>';
  } else {
    closeModal();
  }
  renderPhotos();
}

async function removePhoto(id) {
  var p = photoList.filter(function (x) { return x.id === id; })[0];
  if (!p) return;
  if (!confirm('Take this photo off the website?')) return;
  try { await DB.removePhoto(p); } catch (e) { alert('Could not remove it: ' + e.message); }
  renderPhotos();
}

// ── LAB FINANCES ───────────────────────────────────────────
/* Grants and what has been spent against them.

   Two records: a grant (what was awarded) and an expense (what went out,
   charged to one grant). Both live in the inventory store as their own
   categories, so they need no new table.

   The one rule worth stating: money is never added across currencies. A
   grant carries its own, an expense inherits the grant's, and totals are
   per grant. Where a figure covers several grants it is shown per currency
   rather than converted — there is no rate in here, and a converted number
   would look exact while being a guess. */
var MONEY_CURRENCIES = ['₪', '$', '€', '£'];

/* The budget headings the lab reports its spending under.

   In Hebrew, because that is what the funding bodies and the college's
   finance office use: translating them here would mean translating them
   back every time a report is filed, and a heading that has been through
   two translations is no longer the heading anyone can look up.

   The Hebrew text is what gets stored on the expense, not an internal
   code. It is also what people will have in the spreadsheets they import,
   so the file and the notebook speak the same words. `key` exists only for
   CSS and for matching a few English spellings on import. */
var EXPENSE_CATS = [
  { key: 'scholarships', he: 'מלגות' },
  { key: 'consumables', he: 'חומרים וציוד מתכלה' },
  { key: 'other', he: 'הוצאות אחרות' },
  { key: 'personnel', he: 'כח אדם (לא כולל סטודנט מתמחה)' },
  { key: 'unrestricted', he: 'אין הגבלה' }
];
// English spellings accepted when a file is imported; the Hebrew is matched
// on its own text. Everything here is compared through bulkKey().
var EXPENSE_CAT_ALIASES = {
  scholarships: ['scholarship', 'scholarships', 'stipend', 'stipends', 'fellowship', 'fellowships'],
  consumables: ['consumables', 'consumable', 'materials', 'reagents', 'supplies', 'materialsandconsumables'],
  other: ['other', 'otherexpenses', 'misc', 'miscellaneous'],
  personnel: ['personnel', 'staff', 'salary', 'salaries', 'manpower', 'labour', 'labor'],
  unrestricted: ['unrestricted', 'nolimit', 'unlimited']
};
/* Compare two pieces of text as the same words.

   Not bulkKey(): that keeps only a-z0-9, which is right for inventory names
   written in English but erases Hebrew completely — every one of the
   headings above would reduce to the empty string, and so match each
   other. This keeps letters and digits of any script and drops case,
   spaces and punctuation, so "כח אדם (לא כולל סטודנט מתמחה)" survives and
   still matches itself however it was spaced. */
function textKey(s) {
  return String(s == null ? '' : s).normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
}
/* The category an expense is filed under, as one of ours — or null when it
   is something else. Expenses recorded before these headings existed keep
   whatever was typed; they are shown as they are rather than guessed at. */
function expenseCat(value) {
  var k = textKey(value);
  if (!k) return null;
  return EXPENSE_CATS.filter(function (c) {
    return textKey(c.he) === k || c.key === k || (EXPENSE_CAT_ALIASES[c.key] || []).indexOf(k) >= 0;
  })[0] || null;
}

function money(n) {
  var v = Math.round((Number(n) || 0) * 100) / 100;
  return v.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 2 });
}
/* Amounts are typed by people, so "1,200", "₪1200" and "1200.50" all arrive.
   Anything that is not a number reads as zero rather than NaN, which would
   poison every total it touched. */
function amount(v) {
  var n = parseFloat(String(v == null ? '' : v).replace(/[^0-9.\-]/g, ''));
  return isFinite(n) ? n : 0;
}
function grants() { return getInventory().grants || []; }
function expenses() { return getInventory().expenses || []; }

function grantSummary() {
  return grants().map(function (gr) {
    var spent = expenses().filter(function (e) { return e.grant === gr.id; })
      .reduce(function (t, e) { return t + amount(e.cost); }, 0);
    var awarded = amount(gr.awarded);
    return { grant: gr, cur: gr.currency || '₪', awarded: awarded, spent: spent,
      left: awarded - spent, pct: awarded > 0 ? Math.min(100, spent / awarded * 100) : 0 };
  });
}

/* Spending by budget heading, split across the grants it was charged to.

   One table rather than one per grant, because the question this answers is
   nearly always comparative: how much of each heading has gone, and out of
   which grant. Rows that are not one of the lab's headings are still listed
   — an expense filed under something else is exactly what someone needs to
   see, not something to leave out of the total.

   Grants may be held in different currencies, so each column is totalled in
   its own grant's currency and the row total is only shown when they all
   agree. A column of numbers that silently adds shekels to dollars is worse
   than no column. */
function categoriesHtml() {
  var gs = grants(), exp = expenses();
  if (!exp.length) return '';
  var cols = gs.map(function (gr) { return { id: gr.id, name: gr.name || 'Untitled grant', cur: gr.currency || '₪' }; });
  var known = {};
  gs.forEach(function (gr) { known[gr.id] = true; });
  var hasLoose = exp.some(function (e) { return !e.grant || !known[e.grant]; });
  var curs = {};
  gs.forEach(function (gr) { curs[gr.currency || '₪'] = true; });
  var oneCur = Object.keys(curs);
  var sameCur = oneCur.length <= 1 ? (oneCur[0] || '₪') : null;
  // An unassigned expense has no grant to take a currency from. When every
  // grant is in one currency that is safe to assume; when they are not, the
  // number is shown bare rather than labelled with a guess.
  if (hasLoose) cols.push({ id: '', name: 'Not charged to a grant', cur: sameCur || '', loose: true });

  // rows: the lab's headings first, in their own order, then anything else
  var rows = EXPENSE_CATS.map(function (c) { return { label: c.he, key: c.key, match: c }; });
  var extra = {};
  exp.forEach(function (e) {
    if (expenseCat(e.category)) return;
    var label = String(e.category || '').trim() || '— no category —';
    if (!extra[label]) extra[label] = { label: label, key: 'none', match: null, raw: label };
  });
  Object.keys(extra).forEach(function (k) { rows.push(extra[k]); });

  function cell(row, col) {
    return exp.filter(function (e) {
      var inCol = col.loose ? (!e.grant || !known[e.grant]) : e.grant === col.id;
      if (!inCol) return false;
      var c = expenseCat(e.category);
      return row.match ? c === row.match
        : (!c && (String(e.category || '').trim() || '— no category —') === row.label);
    }).reduce(function (t, e) { return t + amount(e.cost); }, 0);
  }

  var byId = {};
  gs.forEach(function (gr) { byId[gr.id] = gr; });
  // What this grant allows under this heading, or null when it is not capped.
  function allowed(row, col) {
    if (!row.match || col.loose) return null;
    var v = grantBudget(byId[col.id])[row.match.key];
    return String(v == null ? '' : v).trim() === '' ? null : amount(v);
  }

  var body = rows.map(function (row) {
    var vals = cols.map(function (col) { return cell(row, col); });
    var caps = cols.map(function (col) { return allowed(row, col); });
    // A heading with an allowance is worth a row even before anything is
    // spent against it: nothing spent of ₪40,000 is the useful fact.
    if (!vals.some(function (v) { return v; }) && !caps.some(function (c) { return c != null; })) return '';
    var total = vals.reduce(function (a, b) { return a + b; }, 0);
    return '<tr><td dir="auto"><strong>' + esc(row.label) + '</strong>' +
      (row.match ? '' : ' <span class="ln-cat-flag">not a lab heading</span>') + '</td>' +
      vals.map(function (v, i) {
        var cap = caps[i], over = cap != null && v > cap;
        if (!v && cap == null) return '<td class="ln-nowrap"><span class="muted">—</span></td>';
        return '<td class="ln-nowrap' + (over ? ' over' : '') + '">' +
          esc(cols[i].cur) + money(v) +
          (cap == null ? ''
            : '<span class="ln-cat-cap">' + (over
                ? 'over by ' + esc(cols[i].cur) + money(v - cap)
                : esc(cols[i].cur) + money(cap - v) + ' left of ' + esc(cols[i].cur) + money(cap)) + '</span>') +
          '</td>';
      }).join('') +
      (sameCur ? '<td class="ln-nowrap"><strong>' + esc(sameCur) + money(total) + '</strong></td>' : '') +
      '</tr>';
  }).join('');
  if (!body) return '';

  var foot = cols.map(function (col) {
    var t = rows.reduce(function (a, row) { return a + cell(row, col); }, 0);
    return '<td class="ln-nowrap"><strong>' + esc(col.cur) + money(t) + '</strong></td>';
  }).join('');
  var grand = exp.reduce(function (t, e) { return t + amount(e.cost); }, 0);

  return '<div class="ln-form-section">By category</div>' +
    (sameCur ? '' : '<div class="hint">The grants are held in different currencies, so each column is totalled in its own. ' +
      'There is no row total for that reason.</div>') +
    '<div style="overflow-x:auto;"><table class="ln-table ln-cat-table"><thead><tr><th>Category</th>' +
      cols.map(function (c) { return '<th dir="auto"' + (c.loose ? ' class="muted"' : '') + '>' + esc(c.name) + '</th>'; }).join('') +
      (sameCur ? '<th>Total</th>' : '') +
    '</tr></thead><tbody>' + body + '</tbody>' +
    '<tfoot><tr><td><strong>Spent</strong></td>' + foot +
      (sameCur ? '<td class="ln-nowrap"><strong>' + esc(sameCur) + money(grand) + '</strong></td>' : '') +
    '</tr></tfoot></table></div>';
}

/* Finances are the PI's. The database decides it — the policy on
   inventory_items hands a member no grant or expense rows at all — and this
   is the app agreeing with it out loud. Without this a member who reached
   the page some other way would see an empty page and conclude the lab has
   no grants, rather than that this is not theirs to look at. */
function financesAllowed() { return DB.isAdmin(); }

/* The order of the expense list, chosen by clicking a column heading: once
   to order by it, again to turn it round. Newest first until somebody
   chooses otherwise, and whatever was chosen is kept in this browser. */
var finSort = { key: 'date', dir: -1 };
try { var finSortKept = JSON.parse(localStorage.getItem('elias_fin_sort') || 'null'); if (finSortKept && finSortKept.key) finSort = finSortKept; } catch (e) { /* blocked */ }
function finSortBy(key) {
  // Dates and amounts are most often wanted biggest first; words A to Z.
  if (finSort.key === key) finSort.dir = -finSort.dir;
  else finSort = { key: key, dir: key === 'date' || key === 'amount' ? -1 : 1 };
  try { localStorage.setItem('elias_fin_sort', JSON.stringify(finSort)); } catch (e) { /* blocked */ }
  renderFinances();
}
function sortExpenses(list, byId) {
  function val(e) {
    switch (finSort.key) {
      case 'amount': return amount(e.cost);
      case 'grant': return byId[e.grant] ? (byId[e.grant].name || '') : '';
      case 'category': return String(e.category || '');
      case 'name': return String(e.name || '');
      case 'addedBy': return String(e.addedBy || '');
      default: return String(e.date || '');
    }
  }
  return list.slice().sort(function (a, b) {
    var x = val(a), y = val(b), c;
    // Blank goes last whichever way round, so it never hides the real ones.
    if (x === '' && y !== '') return 1;
    if (y === '' && x !== '') return -1;
    c = typeof x === 'number' ? x - y : x.localeCompare(y, undefined, { numeric: true, sensitivity: 'base' });
    // Ties fall back to newest first, so the order is the same every time.
    return c * finSort.dir || String(b.date || '').localeCompare(String(a.date || ''));
  });
}

function renderFinances() {
  var el = document.getElementById('ln-finances-body');
  if (!el) return;
  if (!financesAllowed()) {
    el.innerHTML = '<div class="ln-empty">Lab finances are visible to the PI only. ' +
      'The grants and expenses are not sent to this page for anybody else.</div>';
    return;
  }
  var rows = grantSummary();
  var loose = expenses().filter(function (e) { return !e.grant || !grants().some(function (gr) { return gr.id === e.grant; }); });

  // Unassigned expenses have no currency of their own to trust, so they are
  // counted and shown, never folded into a grant's figures.
  var cards = rows.length ? rows.map(function (r) {
    var over = r.left < 0;
    return '<div class="ln-fin-card' + (over ? ' over' : '') + '" data-item-id="' + esc(r.grant.id || '') + '">' +
      '<div class="ln-fin-name">' + esc(r.grant.name || 'Untitled grant') +
        (r.grant.agency ? '<span>' + esc(r.grant.agency) + '</span>' : '') + '</div>' +
      '<div class="ln-fin-left">' + esc(r.cur) + money(r.left) + ' <em>left</em></div>' +
      '<div class="ln-fin-bar"><span style="width:' + r.pct.toFixed(1) + '%"></span></div>' +
      '<div class="ln-fin-meta">' + esc(r.cur) + money(r.spent) + ' spent of ' + esc(r.cur) + money(r.awarded) +
        (over ? ' · <strong>over by ' + esc(r.cur) + money(-r.left) + '</strong>' : '') + '</div>' +
      // Whether the award has been broken down by heading, and how much of
      // it has not been. Only once there is a breakdown to talk about.
      (function () {
        if (!hasBudget(r.grant)) return '';
        var b = grantBudget(r.grant), alloc = 0;
        EXPENSE_CATS.forEach(function (c) { if (b[c.key]) alloc += amount(b[c.key]); });
        var spare = r.awarded - alloc;
        return '<div class="ln-fin-meta">' + esc(r.cur) + money(alloc) + ' allocated by category' +
          (!r.awarded ? '' : spare > 0 ? ' · ' + esc(r.cur) + money(spare) + ' not under a heading'
            : spare < 0 ? ' · <strong>' + esc(r.cur) + money(-spare) + ' more than the award</strong>' : '') +
          '</div>';
      })() +
      '<div class="ln-fin-acts"><button class="ln-icon-btn" onclick="openGrantModal(\'' + esc(r.grant.id) + '\')">✎</button>' +
        '<button class="ln-icon-btn danger" onclick="deleteFinance(\'grants\',\'' + esc(r.grant.id) + '\')">✕</button></div>' +
      '</div>';
  }).join('') : '<div class="ln-empty">No grants yet. Add one, then record expenses against it.</div>';

  var byId = {};
  grants().forEach(function (gr) { byId[gr.id] = gr; });
  var exp = sortExpenses(expenses(), byId);
  function th(key, label, cls) {
    var on = finSort.key === key;
    return '<th' + (cls ? ' class="' + cls + '"' : '') + ' aria-sort="' + (on ? (finSort.dir > 0 ? 'ascending' : 'descending') : 'none') + '">' +
      '<button type="button" class="ln-sort-btn' + (on ? ' on' : '') + '" onclick="finSortBy(\'' + key + '\')" title="Order by ' + label.toLowerCase() + '">' +
      label + '<span class="ln-sort-arrow">' + (on ? (finSort.dir > 0 ? '\u25b2' : '\u25bc') : '\u21c5') + '</span></button></th>';
  }

  el.innerHTML =
    '<div class="ln-fin-cards">' + cards + '</div>' +
    (loose.length ? '<div class="ln-inv-alert soon">⚠ <strong>' + loose.length + '</strong> expense' +
      (loose.length === 1 ? ' is' : 's are') + ' not charged to any grant, so ' +
      (loose.length === 1 ? 'it is' : 'they are') + ' in no total above.</div>' : '') +
    categoriesHtml() +
    '<div class="ln-form-section">Expenses</div>' +
    (exp.length ? '<div style="overflow-x:auto;"><table class="ln-table"><thead><tr>' +
      th('date', 'Date') + th('name', 'What') + th('grant', 'Grant') + th('category', 'Category') +
      th('amount', 'Amount', 'ln-nowrap') + th('addedBy', 'Recorded by') + '<th class="ln-row-actions">Actions</th>' +
      '</tr></thead><tbody>' + exp.map(function (e) {
        var gr = byId[e.grant];
        return '<tr data-item-id="' + esc(e.id || '') + '"><td class="ln-nowrap">' + esc(e.date || '—') + '</td>' +
          '<td>' + esc(e.name || '—') + '</td>' +
          '<td>' + (gr ? esc(gr.name) : '<span class="ln-req-urgency urgent">unassigned</span>') + '</td>' +
          '<td dir="auto">' + esc(e.category || '—') + '</td>' +
          // amount() first: a typed "1,200" is NaN to Number(), and would
          // print as 0 beside a total that counted it correctly.
          '<td class="ln-nowrap"><strong>' + esc(gr ? (gr.currency || '₪') : '') + money(amount(e.cost)) + '</strong></td>' +
          '<td>' + esc(e.addedBy || '—') + '</td>' +
          '<td class="ln-row-actions"><button class="ln-icon-btn" onclick="openExpenseModal(\'' + esc(e.id) + '\')">✎</button>' +
            '<button class="ln-icon-btn danger" onclick="deleteFinance(\'expenses\',\'' + esc(e.id) + '\')">✕</button></td></tr>';
      }).join('') + '</tbody></table></div>'
      : '<div class="ln-empty">Nothing recorded yet.</div>');
}

/* A grant's allowance per heading, keyed by the category's stable key
   rather than its Hebrew: this map lives inside the record and is never a
   column heading anybody reads, so there is nothing to gain from storing
   the words, and a label edited later would strand every figure under it.
   Grants saved before this existed have none, which reads as untracked. */
function grantBudget(gr) {
  return (gr && gr.budget && typeof gr.budget === 'object') ? gr.budget : {};
}
// Has this grant been given an allowance under at least one heading?
function hasBudget(gr) {
  var b = grantBudget(gr);
  return EXPENSE_CATS.some(function (c) { return String(b[c.key] || '').trim() !== ''; });
}
/* Live under the inputs while the form is open: the headings together
   against the award. Over the award is worth saying at once rather than
   after saving; under it is perfectly normal and is just stated. */
function grantBudgetTotal() {
  var out = document.getElementById('ln-gbudget-sum');
  if (!out) return;
  var sum = 0, any = false;
  EXPENSE_CATS.forEach(function (c) {
    var el = document.getElementById('m-gb-' + c.key);
    if (el && String(el.value).trim() !== '') { sum += amount(el.value); any = true; }
  });
  if (!any) { out.innerHTML = ''; out.className = 'hint'; return; }
  var cur = (document.getElementById('m-gcur') || {}).value || '₪';
  var awarded = amount((document.getElementById('m-gawarded') || {}).value);
  var left = awarded - sum;
  out.className = 'hint' + (awarded && left < 0 ? ' warn' : '');
  out.innerHTML = esc(cur) + money(sum) + ' allocated' +
    (!awarded ? '' : left > 0 ? ' · ' + esc(cur) + money(left) + ' of the award not yet under a heading'
      : left < 0 ? ' · <strong>' + esc(cur) + money(-left) + ' more than the award</strong>'
      : ' · the whole award');
}

/* What has been charged to this grant under each heading, from the expenses
   already recorded. Kept beside each allowance in the grant form so the
   allowance and what is left of it are read together. */
function grantSpentByCat(id) {
  var out = {};
  if (!id) return out;
  expenses().forEach(function (e) {
    if (e.grant !== id) return;
    var c = expenseCat(e.category);
    if (c) out[c.key] = (out[c.key] || 0) + amount(e.cost);
  });
  return out;
}
// The line beside one heading: what is spent, and what is left of what was typed.
function grantLeftHtml(key, spent, capText, cur) {
  var capped = String(capText == null ? '' : capText).trim() !== '';
  var cap = capped ? amount(capText) : 0, left = cap - spent;
  if (!capped) return spent ? esc(cur) + money(spent) + ' spent' : '';
  return '<span class="' + (left < 0 ? 'over' : 'ok') + '">' +
    (left < 0 ? 'over by ' + esc(cur) + money(-left) : esc(cur) + money(left) + ' left') + '</span>' +
    '<em>' + esc(cur) + money(spent) + ' spent</em>';
}
function grantBudgetLeft(key) {
  var el = document.getElementById('m-gl-' + key), input = document.getElementById('m-gb-' + key);
  if (!el || !input) return;
  var cur = (document.getElementById('m-gcur') || {}).value || '\u20aa';
  el.innerHTML = grantLeftHtml(key, +el.getAttribute('data-spent') || 0, input.value, cur);
}

function openGrantModal(id) {
  if (!financesAllowed()) { alert('Lab finances are the PI\u2019s to edit.'); return; }
  var gr = id ? grants().filter(function (x) { return x.id === id; })[0] : null;
  var spentBy = grantSpentByCat(id), gcur = (gr && gr.currency) || '\u20aa';
  document.getElementById('ln-modal-content').innerHTML =
    '<button class="ln-close-btn" onclick="closeModal()">×</button><h3>' + (gr ? 'Edit grant' : 'Add grant') + '</h3>' +
    '<div class="ln-form-row"><label>Grant name</label><input id="m-gname" value="' + esc(gr && gr.name || '') + '" placeholder="e.g. ISF 1234/26"></div>' +
    '<div class="ln-form-grid">' +
      '<div class="ln-form-row"><label>Agency</label><input id="m-gagency" value="' + esc(gr && gr.agency || '') + '" placeholder="e.g. Israel Science Foundation"></div>' +
      '<div class="ln-form-row"><label>Reference</label><input id="m-gref" value="' + esc(gr && gr.ref || '') + '" placeholder="grant number"></div>' +
    '</div><div class="ln-form-grid">' +
      '<div class="ln-form-row"><label>Amount awarded</label><input id="m-gawarded" value="' + esc(gr && gr.awarded || '') + '" placeholder="e.g. 750000"></div>' +
      '<div class="ln-form-row"><label>Currency</label><select id="m-gcur" onchange="grantBudgetTotal();EXPENSE_CATS.forEach(function (c) { grantBudgetLeft(c.key); })">' +
        MONEY_CURRENCIES.map(function (c) { return '<option value="' + c + '"' + ((gr && gr.currency || '₪') === c ? ' selected' : '') + '>' + c + '</option>'; }).join('') +
      '</select></div>' +
    '</div><div class="ln-form-grid">' +
      '<div class="ln-form-row"><label>Starts</label><input type="date" id="m-gstart" value="' + esc(gr && gr.start || '') + '"></div>' +
      '<div class="ln-form-row"><label>Ends</label><input type="date" id="m-gend" value="' + esc(gr && gr.end || '') + '"></div>' +
    '</div>' +
    /* What the award allows under each heading. Optional, one at a time: a
       grant that caps three headings and leaves the rest open is normal, and
       a heading left blank is simply not tracked rather than tracked as
       zero — which would read as "nothing may be spent here". */
    '<div class="ln-form-section">Budget by category</div>' +
    '<div class="hint">What this grant allows under each heading. Leave one blank if it is not capped. ' +
      'Beside each is what is left of it after the expenses recorded so far.</div>' +
    '<div class="ln-gbudget">' +
      (id ? '<div class="ln-gbudget-row ln-gbudget-head"><span></span><span>Allowed</span><span>Remaining</span></div>' : '') +
      EXPENSE_CATS.map(function (c) {
        var cap = grantBudget(gr)[c.key] || '', spent = spentBy[c.key] || 0;
        return '<div class="ln-gbudget-row' + (id ? '' : ' new') + '"><label dir="auto" for="m-gb-' + c.key + '">' + esc(c.he) + '</label>' +
          '<input id="m-gb-' + c.key + '" inputmode="decimal" oninput="grantBudgetTotal();grantBudgetLeft(\'' + c.key + '\')" value="' +
          esc(cap) + '" placeholder="—">' +
          (id ? '<div class="ln-gbudget-left" id="m-gl-' + c.key + '" data-spent="' + spent + '">' + grantLeftHtml(c.key, spent, cap, gcur) + '</div>' : '') +
          '</div>';
      }).join('') +
    '</div><div id="ln-gbudget-sum" class="hint"></div>' +
    '<div class="ln-form-row"><label>Notes</label><textarea id="m-gnotes" rows="2">' + esc(gr && gr.notes || '') + '</textarea></div>' +
    '<div class="ln-modal-actions"><button class="ln-modal-cancel" onclick="closeModal()">Cancel</button>' +
      '<button class="ln-modal-save" onclick="saveGrant(' + (id ? '\'' + esc(id) + '\'' : '') + ')">Save</button></div>';
  document.getElementById('ln-modal-bg').classList.add('open');
}
async function saveGrant(id) {
  var was = id ? grants().filter(function (x) { return x.id === id; })[0] : null;
  var user = currentUser();
  var name = g('m-gname');
  if (!name) { alert('Please give the grant a name.'); return; }
  // Only headings that were actually given a figure are stored. A blank is
  // "not capped", which is not the same as a cap of nothing.
  var budget = {};
  EXPENSE_CATS.forEach(function (c) {
    var v = g('m-gb-' + c.key);
    if (v !== '') budget[c.key] = v;
  });
  var item = Object.assign({}, was || { id: uid(), addedBy: user ? user.name : 'Unknown' }, {
    name: name, agency: g('m-gagency'), ref: g('m-gref'),
    awarded: g('m-gawarded'), currency: g('m-gcur'),
    start: g('m-gstart'), end: g('m-gend'), notes: g('m-gnotes'),
    budget: budget
  });
  try { await DB.upsertInventory('grants', item); } catch (e) { alert('Could not save: ' + e.message); return; }
  closeModal(); renderFinances();
}

function openExpenseModal(id) {
  if (!financesAllowed()) { alert('Lab finances are the PI\u2019s to edit.'); return; }
  var e = id ? expenses().filter(function (x) { return x.id === id; })[0] : null;
  var gs = grants();
  document.getElementById('ln-modal-content').innerHTML =
    '<button class="ln-close-btn" onclick="closeModal()">×</button><h3>' + (e ? 'Edit expense' : 'Record expense') + '</h3>' +
    (gs.length ? '' : '<div class="ln-note-tip">Add a grant first, so the expense has something to come out of.</div>') +
    '<div class="ln-form-row"><label>What was bought</label><input id="m-ename" value="' + esc(e && e.name || '') + '" placeholder="e.g. Q5 polymerase"></div>' +
    '<div class="ln-form-grid">' +
      '<div class="ln-form-row"><label>Charged to</label><select id="m-egrant">' +
        '<option value="">— not assigned —</option>' +
        gs.map(function (gr) { return '<option value="' + esc(gr.id) + '"' + (e && e.grant === gr.id ? ' selected' : '') + '>' + esc(gr.name) + '</option>'; }).join('') +
      '</select></div>' +
      '<div class="ln-form-row"><label>Amount</label><input id="m-ecost" value="' + esc(e && e.cost || '') + '" placeholder="e.g. 1200"></div>' +
    '</div><div class="ln-form-grid">' +
      '<div class="ln-form-row"><label>Date</label><input type="date" id="m-edate" value="' + esc(e && e.date || new Date().toISOString().slice(0, 10)) + '"></div>' +
      // The budget heading. An expense recorded before these existed keeps
      // whatever it had: it is offered as an extra option rather than being
      // silently rewritten to one of ours on the next save.
      '<div class="ln-form-row"><label>Category</label><select id="m-ecategory" dir="auto">' +
        '<option value="">— none —</option>' +
        EXPENSE_CATS.map(function (c) {
          return '<option value="' + esc(c.he) + '"' + (e && expenseCat(e.category) === c ? ' selected' : '') + '>' + esc(c.he) + '</option>';
        }).join('') +
        (e && e.category && !expenseCat(e.category)
          ? '<option value="' + esc(e.category) + '" selected>' + esc(e.category) + ' (as recorded)</option>' : '') +
      '</select></div>' +
    '</div>' +
    '<div class="hint">“Charged to” is what keeps each grant’s remaining balance separate — an expense left ' +
      'unassigned is counted in no grant’s total.</div>' +
    '<div class="ln-form-row"><label>Notes</label><textarea id="m-enotes" rows="2">' + esc(e && e.notes || '') + '</textarea></div>' +
    '<div class="ln-modal-actions"><button class="ln-modal-cancel" onclick="closeModal()">Cancel</button>' +
      '<button class="ln-modal-save" onclick="saveExpense(' + (id ? '\'' + esc(id) + '\'' : '') + ')">Save</button></div>';
  document.getElementById('ln-modal-bg').classList.add('open');
}
async function saveExpense(id) {
  var was = id ? expenses().filter(function (x) { return x.id === id; })[0] : null;
  var user = currentUser();
  var name = g('m-ename');
  if (!name) { alert('Please say what was bought.'); return; }
  var item = Object.assign({}, was || { id: uid(), addedBy: user ? user.name : 'Unknown' }, {
    name: name, grant: g('m-egrant'), cost: g('m-ecost'),
    date: g('m-edate'), category: g('m-ecategory'), notes: g('m-enotes')
  });
  try { await DB.upsertInventory('expenses', item); } catch (err) { alert('Could not save: ' + err.message); return; }
  closeModal(); renderFinances();
}

async function deleteFinance(cat, id) {
  if (!confirm(cat === 'grants'
    ? 'Remove this grant? Expenses charged to it stay, but become unassigned.'
    : 'Remove this expense?')) return;
  try { await DB.removeInventory(cat, id); } catch (e) { alert('Could not remove: ' + e.message); return; }
  renderFinances();
}

/* One row per expense, with the grant and currency spelled out, because a
   column of bare numbers from two grants in two currencies is not a column
   anybody should add up. */
/* ---- importing a file of expenses ----

   A term's spending arrives as one spreadsheet from the finance office, not
   as forty people typing forty rows, so it goes in as a file. The same
   reader as the inventory upload (SheetJS, served from this site), and the
   same shape: read, show exactly what will happen, save only on confirming.

   Column headings are matched in English or Hebrew, because the file will
   usually come in Hebrew. A grant is matched by its name or its reference
   number; a row naming a grant that does not exist here is still imported,
   left unassigned and listed, rather than dropped — an expense nobody can
   see is worse than one filed in the wrong place. */
var EXPENSE_IMPORT_COLS = [
  { field: 'date', label: 'Date', alias: ['date', 'תאריך', 'תאריךהוצאה'] },
  { field: 'name', label: 'What was bought', alias: ['what', 'whatwasbought', 'item', 'description', 'desc', 'details', 'פריט', 'תיאור', 'מה', 'פרטים'] },
  { field: 'grant', label: 'Grant', alias: ['grant', 'chargedto', 'fund', 'budget', 'מענק', 'קרן', 'תקציב'] },
  { field: 'category', label: 'Category', alias: ['category', 'heading', 'budgetheading', 'קטגוריה', 'סעיף', 'סעיףתקציבי'] },
  { field: 'cost', label: 'Amount', alias: ['amount', 'cost', 'sum', 'price', 'total', 'סכום', 'עלות', 'מחיר'] },
  { field: 'notes', label: 'Notes', alias: ['notes', 'note', 'comment', 'comments', 'הערות', 'הערה'] }
];

function expenseSignature(e) {
  return [String(e.date || '').trim(), textKey(e.name), amount(e.cost).toFixed(2), String(e.grant || '')].join('\u0001');
}

function buildExpensePlan(XLSX, wb) {
  var user = currentUser(), me = user ? user.name : 'Unknown';
  var gs = grants(), byName = {};
  gs.forEach(function (gr) {
    if (gr.name) byName[textKey(gr.name)] = gr.id;
    if (gr.ref) byName[textKey(gr.ref)] = gr.id;
  });
  var plan = { items: [], noAmount: [], noName: [], dupes: 0, unknownGrant: {}, unknownCat: {}, sheets: 0 };
  var seen = {};
  expenses().forEach(function (e) { seen[expenseSignature(e)] = true; });

  var lookup = {};
  EXPENSE_IMPORT_COLS.forEach(function (c) {
    lookup[textKey(c.label)] = c.field;
    c.alias.forEach(function (a) { if (!lookup[textKey(a)]) lookup[textKey(a)] = c.field; });
  });

  wb.SheetNames.forEach(function (sheetName) {
    var rows = XLSX.utils.sheet_to_json(wb.Sheets[sheetName], { header: 1, raw: true, defval: '' });
    var h = 0;
    while (h < rows.length && !rows[h].some(function (v) { return String(v).trim() !== ''; })) h++;
    if (h >= rows.length) return;
    var cols = {}, used = {};
    rows[h].forEach(function (cell, i) {
      var f = lookup[textKey(cell)];
      if (f && !used[f]) { cols[i] = f; used[f] = true; }
    });
    // A sheet has to carry at least something to buy and something to pay.
    if (!used.cost || !used.name) return;
    plan.sheets++;

    for (var r = h + 1; r < rows.length; r++) {
      var raw = {}, any = false;
      Object.keys(cols).forEach(function (i) {
        var v = rows[r][i];
        if (v == null || String(v).trim() === '') return;
        raw[cols[i]] = v; any = true;
      });
      if (!any) continue;
      var where = sheetName + ' row ' + (r + 1);

      var date = '';
      if (raw.date != null) {
        if (typeof raw.date === 'number') {
          var d = XLSX.SSF.parse_date_code(raw.date);
          if (d && d.y) date = d.y + '-' + bulkPad(d.m) + '-' + bulkPad(d.d);
        }
        if (!date) {
          var s = String(raw.date).trim();
          var iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
          // dd/mm/yyyy is how the finance office writes it
          var dmy = /^(\d{1,2})[./-](\d{1,2})[./-](\d{4})$/.exec(s);
          date = iso ? iso[1] + '-' + bulkPad(+iso[2]) + '-' + bulkPad(+iso[3])
            : dmy ? dmy[3] + '-' + bulkPad(+dmy[2]) + '-' + bulkPad(+dmy[1]) : s;
        }
      }

      var name = String(raw.name == null ? '' : raw.name).trim();
      if (!name) { plan.noName.push(where); continue; }
      if (amount(raw.cost) === 0) { plan.noAmount.push(where + ' (' + String(raw.cost == null ? '' : raw.cost) + ')'); continue; }

      var grantId = '';
      if (raw.grant != null && String(raw.grant).trim()) {
        var g0 = String(raw.grant).trim();
        grantId = byName[textKey(g0)] || '';
        if (!grantId) plan.unknownGrant[g0] = (plan.unknownGrant[g0] || 0) + 1;
      }

      var catText = String(raw.category == null ? '' : raw.category).trim();
      var cat = expenseCat(catText);
      if (catText && !cat) plan.unknownCat[catText] = (plan.unknownCat[catText] || 0) + 1;

      var item = {
        id: uid(), name: name, grant: grantId,
        cost: String(raw.cost).trim(), date: date,
        category: cat ? cat.he : catText,
        notes: String(raw.notes == null ? '' : raw.notes).trim(),
        addedBy: me
      };
      var sig = expenseSignature(item);
      if (seen[sig]) { plan.dupes++; continue; }
      seen[sig] = true;
      plan.items.push(item);
    }
  });
  return plan;
}

var expensePlan = null;
function openExpenseImportModal() {
  if (!financesAllowed()) { alert('Lab finances are the PI\u2019s to edit.'); return; }
  expensePlan = null;
  var gs = grants();
  document.getElementById('ln-modal-content').innerHTML =
    '<button class="ln-close-btn" onclick="closeModal()">×</button><h3>Import expenses</h3>' +
    '<p class="ln-bulk-intro">A whole file at once instead of one row at a time. Excel (.xlsx) or CSV, ' +
      'with a heading row. Nothing is saved until you have seen what it will add.</p>' +
    '<div class="ln-bulk-step"><span class="ln-bulk-num">1</span><div><strong>Start from the template</strong>' +
      '<div class="hint">Columns: Date, What was bought, Grant, Category, Amount, Notes. Hebrew headings ' +
        '(תאריך, פריט, מענק, קטגוריה, סכום, הערות) are understood too, and so is a CSV exported from this page.</div>' +
      '<button class="ln-add-btn ghost" onclick="downloadExpenseTemplate()">↓ Download template (.csv)</button></div></div>' +
    '<div class="ln-bulk-step"><span class="ln-bulk-num">2</span><div><strong>Upload the filled-in file</strong>' +
      '<div class="hint">' + (gs.length
        ? 'Write the grant’s name or reference in the Grant column and the expense is charged to it.'
        : 'There are no grants yet, so everything will come in unassigned. You can add grants first and re-import.') +
      '</div><input type="file" id="m-exp-file" accept=".xlsx,.xls,.csv" onchange="previewExpenseImport(this)"></div></div>' +
    '<div id="ln-exp-preview"></div>' +
    '<div class="ln-modal-actions"><button class="ln-modal-cancel" onclick="closeModal()">Cancel</button>' +
      '<button class="ln-modal-save" id="ln-exp-save" disabled onclick="saveExpenseImport()">Add expenses</button></div>';
  document.getElementById('ln-modal-bg').classList.add('open');
  loadXlsx().catch(function () { /* reported when a file is chosen */ });
}

function downloadExpenseTemplate() {
  var gs = grants();
  var rows = [EXPENSE_IMPORT_COLS.map(function (c) { return c.label; })];
  // One filled row per heading, so the spelling of the categories is there
  // to copy rather than to retype.
  EXPENSE_CATS.forEach(function (c, i) {
    rows.push([new Date().toISOString().slice(0, 10),
      i === 0 ? 'e.g. PhD stipend, March' : '',
      gs.length ? gs[0].name : '', c.he, '', '']);
  });
  var csv = rows.map(function (r) { return r.map(csvCell).join(','); }).join('\r\n');
  saveFile('elias-lab-expenses-template.csv', '\ufeff' + csv, 'text/csv;charset=utf-8');
}

async function previewExpenseImport(input) {
  var out = document.getElementById('ln-exp-preview'), btn = document.getElementById('ln-exp-save');
  expensePlan = null; btn.disabled = true; btn.textContent = 'Add expenses';
  var file = input.files && input.files[0];
  if (!file) { out.innerHTML = ''; return; }
  out.innerHTML = '<div class="ln-bulk-note">Reading ' + esc(file.name) + '…</div>';
  try {
    var XLSX = await loadXlsx();
    var isCsv = /\.csv$/i.test(file.name);
    // As text for CSV so the Hebrew survives; raw so amounts stay as typed.
    var wb = isCsv ? XLSX.read(await file.text(), { type: 'string', raw: true })
                   : XLSX.read(await file.arrayBuffer(), { type: 'array' });
    expensePlan = buildExpensePlan(XLSX, wb);
  } catch (e) {
    out.innerHTML = '<div class="ln-bulk-note error">Could not read this file: ' + esc(e.message) + '</div>';
    return;
  }
  var p = expensePlan, notes = [];
  if (!p.sheets) {
    out.innerHTML = '<div class="ln-bulk-note error">No sheet here has both a “What was bought” and an “Amount” column. ' +
      'Check the heading row against the template.</div>';
    return;
  }
  var charged = p.items.filter(function (e) { return e.grant; }).length;
  if (charged) notes.push(charged + ' charged to a grant, ' + (p.items.length - charged) + ' unassigned');
  if (p.dupes) notes.push(p.dupes + ' already recorded, skipped');
  if (p.noAmount.length) notes.push(p.noAmount.length + ' with no amount, skipped (' + esc(p.noAmount.slice(0, 4).join(', ')) + (p.noAmount.length > 4 ? '…' : '') + ')');
  if (p.noName.length) notes.push(p.noName.length + ' with nothing in “What was bought”, skipped');
  var ug = Object.keys(p.unknownGrant);
  if (ug.length) notes.push('no grant here is called ' + esc(ug.slice(0, 4).map(function (n) { return '“' + n + '”'; }).join(', ')) +
    (ug.length > 4 ? '…' : '') + ' — those rows come in unassigned');
  var uc = Object.keys(p.unknownCat);
  if (uc.length) notes.push('not one of the lab’s headings: ' + esc(uc.slice(0, 4).map(function (n) { return '“' + n + '”'; }).join(', ')) +
    (uc.length > 4 ? '…' : '') + ' — kept exactly as written');
  var sum = p.items.reduce(function (t, e) { return t + amount(e.cost); }, 0);

  out.innerHTML = '<ul class="ln-bulk-list"><li><strong>' + p.items.length + ' new expense' +
    (p.items.length === 1 ? '' : 's') + '</strong>' + (p.items.length ? ', ' + money(sum) + ' in all' : '') +
    (notes.length ? '<div class="ln-bulk-sub">' + notes.join('<br>') + '</div>' : '') + '</li></ul>';
  if (p.items.length) { btn.disabled = false; btn.textContent = 'Add ' + p.items.length + ' expense' + (p.items.length === 1 ? '' : 's'); }
}

async function saveExpenseImport() {
  if (!expensePlan || !expensePlan.items.length) return;
  var btn = document.getElementById('ln-exp-save'), out = document.getElementById('ln-exp-preview');
  btn.disabled = true; btn.textContent = 'Adding…';
  try {
    var n = await DB.addInventoryMany('expenses', expensePlan.items);
    out.innerHTML = '<div class="ln-bulk-note ok">Added ' + n + ' expense' + (n === 1 ? '' : 's') + '.</div>';
  } catch (e) {
    out.innerHTML = '<div class="ln-bulk-note error">Could not save: ' + esc(e.message) + '</div>';
    btn.disabled = false; btn.textContent = 'Try again';
    return;
  }
  expensePlan = null;
  renderFinances();
  btn.textContent = 'Done'; btn.disabled = false; btn.onclick = closeModal;
  var f = document.getElementById('m-exp-file'); if (f) f.value = '';
}

function exportFinancesCSV() {
  var byId = {};
  grants().forEach(function (gr) { byId[gr.id] = gr; });
  var rows = [['Date', 'What', 'Grant', 'Agency', 'Category', 'Currency', 'Amount', 'Recorded by', 'Notes']];
  expenses().slice().sort(function (a, b) { return String(a.date || '').localeCompare(String(b.date || '')); })
    .forEach(function (e) {
      var gr = byId[e.grant];
      rows.push([e.date || '', e.name || '', gr ? gr.name : 'unassigned', gr ? (gr.agency || '') : '',
        e.category || '', gr ? (gr.currency || '₪') : '', String(amount(e.cost)), e.addedBy || '', e.notes || '']);
    });
  if (rows.length === 1) { alert('No expenses recorded yet.'); return; }
  var csv = rows.map(function (r) { return r.map(csvCell).join(','); }).join('\r\n');
  saveFile('elias-lab-finances-' + new Date().toISOString().slice(0, 10) + '.csv', '\ufeff' + csv, 'text/csv;charset=utf-8');
}

// ── BOOT ───────────────────────────────────────────────────
document.addEventListener('click', function (e) {
  if (e.target && e.target.id === 'ln-modal-bg') closeModal();
});
document.addEventListener('DOMContentLoaded', async function () {
  lnAuthMode('signin');
  try {
    var user = await DB.init();
    if (user && user.status === 'approved') lnShowApp(user);
    else showLoginScreen();
  } catch (e) { console.error(e); showLoginScreen(); }
});
