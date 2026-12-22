/* ============================================================
   Elias Lab Notebook — data layer
   Dual mode:
     • SUPABASE  — shared, backed-up, real auth (when config set)
     • LOCAL     — browser localStorage fallback (config blank)
   The UI (notebook.js) reads from an in-memory cache via the
   sync accessors (getProtocols(), etc.) and writes through the
   async DB.* mutators, which persist + update the cache.
   ============================================================ */
(function () {
  'use strict';

  var CFG = window.ELIAS_CONFIG || {};
  var ADMIN_EMAIL = (CFG.ADMIN_EMAIL || 'amere@braude.ac.il').toLowerCase();
  var hasSupabase = !!(CFG.SUPABASE_URL && CFG.SUPABASE_ANON_KEY);

  // ---- in-memory cache (what the UI renders from) ----
  var state = {
    currentUser: null,
    users: [],
    protocols: [],
    notebooks: [],
    presentations: [],
    inventory: { enzymes: [], primers: [], plasmids: [], stocks: [], cells: [], kits: [], boxes: [] }
  };
  // 'boxes' holds storage box set-ups (name, layout, freezer); the rest are vials and reagents.
  /* Every category the inventory table holds. cDNAs and genes are not here:
     they live in `plasmids` and differ by a `kind`, because they are the same
     record with different columns. requests, grants and expenses are their
     own, because they are not. */
  // 'enzymesets' holds named groups of restriction enzymes somebody picked
  // once and wants back — a name and a list of enzyme names, nothing else.
  // 'birthdays' holds a day and a month per lab member — no year — so the
  // notebook can say happy birthday. Kept here rather than on the member's
  // profile so that no change to the database was needed to add it.
  var INV_CATS = ['enzymes', 'primers', 'plasmids', 'stocks', 'cells', 'kits', 'boxes',
    'requests', 'grants', 'expenses', 'enzymesets', 'birthdays', 'primeraccess', 'calctables'];
  // 'calctables' holds calculation tables the lab wrote itself (js/notebook.js).
  // 'primeraccess' is who may edit or delete primers besides the PI: one row
  // per member who asked, pending, approved or declined (js/primer-store.js).

  /* An inventory saved before a category existed has no array for it, so
     adding the first item of a new category would throw. Fill in whatever is
     missing on load; this keeps working for any category added later. */
  function withAllCategories(inv) {
    var out = (inv && typeof inv === 'object') ? inv : {};
    INV_CATS.forEach(function (c) { if (!Array.isArray(out[c])) out[c] = []; });
    out.stocks = out.stocks.map(upgradeStock);
    return out;
  }

  /* Glycerol stocks used to be { strain (the clone's name), plasmid, date,
     box, madeBy }. Show those under the current columns; the item is saved
     in the new shape the next time someone edits it. */
  function upgradeStock(item) {
    if (!item || !('strain' in item || 'plasmid' in item || 'date' in item || 'madeBy' in item)) return item;
    var out = Object.assign({}, item);
    var desc = [item.strain, item.plasmid].filter(Boolean).join(' \u2014 ');
    if (!out.description && desc) out.description = desc;
    if (!out.owner && item.madeBy) out.owner = item.madeBy;
    if (item.date) out.notes = (out.notes ? out.notes + ' \u00b7 ' : '') + 'Prepared ' + item.date;
    delete out.strain; delete out.plasmid; delete out.date; delete out.madeBy;
    return out;
  }
  var COLLECTIONS = { protocols: 'protocols', notebooks: 'notebooks', presentations: 'presentations' };

  // ---- small helpers shared with the UI ----
  function uid() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    // fallback uuid-v4-ish
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (c) {
      var r = Math.random() * 16 | 0, v = c === 'x' ? r : (r & 0x3 | 0x8);
      return v.toString(16);
    });
  }
  function esc(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
  function g(id) { var el = document.getElementById(id); return el && el.value ? el.value.trim() : ''; }
  function djb2(s) { var h = 5381; for (var i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) & 0xFFFFFFFF; return (h >>> 0).toString(16); }

  /* ---- concentrations ----
     A concentration is stored as one string — "350 ng/µL" — because that is
     what every table, CSV and template column already carries, and a number
     with its unit split across two columns reads as two facts when it is one.
     The form writes that string from a number box and a unit list; everything
     that has to calculate with it comes back through here.

     µg/mL and ng/µL are the same number, which is exactly the sort of thing
     nobody should have to remember at the bench, so the conversion is here
     and not in anybody's head. A bare number is read as ng/µL, which is what
     it has always meant in this notebook, but the form no longer lets a new
     one be saved that way. */
  var CONC_UNITS = ['ng/µL', 'µg/µL', 'µg/mL', 'ng/mL', 'mg/mL', 'g/L'];
  // Everything in ng/µL, which is what a transfection is planned in.
  var CONC_FACTOR = { 'ng/ul': 1, 'ug/ul': 1000, 'ug/ml': 1, 'ng/ml': 0.001, 'mg/ml': 1000, 'g/l': 1000 };
  function concUnitKey(u) {
    return String(u == null ? '' : u).toLowerCase().replace(/\s+/g, '')
      .replace(/[\u00b5\u03bc]/g, 'u')      // micro sign and Greek mu are the same unit
      .replace(/^mcg/, 'ug').replace(/\/mcl$/, '/ul')
      .replace(/litre|liter/g, 'l');
  }
  /* What somebody typed, read back. Returns null when there is no number in
     it at all; `unit` is '' when none was written, and `assumed` says so. */
  function parseConc(raw) {
    var s = String(raw == null ? '' : raw).trim();
    if (!s) return null;
    var m = /(-?\d+(?:[.,]\d+)?)\s*(.*)$/.exec(s);
    if (!m) return null;
    var n = parseFloat(m[1].replace(',', '.'));
    if (!isFinite(n)) return null;
    var key = concUnitKey(m[2]), f = CONC_FACTOR[key];
    var unit = f ? CONC_UNITS.filter(function (u) { return concUnitKey(u) === key; })[0] : '';
    return { n: n, unit: unit, raw: s, assumed: !unit, ngul: n * (f || 1) };
  }
  // The stored form: a number and a unit, with no trailing space when there
  // is no unit to put after it.
  function formatConc(n, unit) {
    var v = parseFloat(String(n == null ? '' : n).replace(',', '.'));
    if (!isFinite(v)) return '';
    var key = concUnitKey(unit);
    var u = CONC_FACTOR[key] ? CONC_UNITS.filter(function (x) { return concUnitKey(x) === key; })[0] : '';
    return String(v) + (u ? ' ' + u : '');
  }

  // expose helpers globally (UI uses them directly)
  window.uid = uid; window.esc = esc; window.g = g;
  window.CONC_UNITS = CONC_UNITS; window.parseConc = parseConc; window.formatConc = formatConc;

  // ---- sync accessors (read cache) ----
  window.currentUser = function () { return state.currentUser; };
  window.getUsers = function () { return state.users; };
  window.getProtocols = function () { return state.protocols; };
  window.getNotebooks = function () { return state.notebooks; };
  window.getPresentations = function () { return state.presentations; };
  window.getInventory = function () { return state.inventory; };
  window.getApprovedUserNames = function () { return state.users.filter(function (u) { return u.status === 'approved'; }).map(function (u) { return u.name; }); };

  // ===========================================================
  // LOCAL-MODE storage (mirrors the original localStorage layer)
  // ===========================================================
  var hasLS = (function () { try { var t = '__ln__'; localStorage.setItem(t, '1'); localStorage.removeItem(t); return true; } catch (e) { return false; } })();
  var mem = {};
  function lsGet(k) { var key = 'elias_ln_' + k; try { var raw = hasLS ? localStorage.getItem(key) : mem[key]; return JSON.parse(raw || 'null'); } catch (e) { return null; } }
  function lsSet(k, v) { var key = 'elias_ln_' + k; var str = JSON.stringify(v); try { if (hasLS) localStorage.setItem(key, str); else mem[key] = str; } catch (e) { mem[key] = str; } }
  function ssGet(k) { try { return JSON.parse((hasLS ? sessionStorage.getItem('elias_lns_' + k) : mem['s_' + k]) || 'null'); } catch (e) { return null; } }
  function ssSet(k, v) { try { if (hasLS) sessionStorage.setItem('elias_lns_' + k, JSON.stringify(v)); else mem['s_' + k] = JSON.stringify(v); } catch (e) { mem['s_' + k] = JSON.stringify(v); } }
  function ssDel(k) { try { if (hasLS) sessionStorage.removeItem('elias_lns_' + k); else delete mem['s_' + k]; } catch (e) { } }

  function localSeedAdmin() {
    var users = lsGet('users') || [];
    if (!users.find(function (u) { return u.email === ADMIN_EMAIL; })) {
      users.unshift({ id: uid(), name: 'Dr. Amer Elias', email: ADMIN_EMAIL, pwHash: djb2('eliaslab'), role: 'admin', status: 'approved', added: today() });
      lsSet('users', users);
    }
    return users;
  }
  function today() { return new Date().toISOString().split('T')[0]; }

  // ===========================================================
  // Supabase client (loaded lazily from CDN)
  // ===========================================================
  var sb = null;
  async function ensureSb() {
    if (sb) return sb;
    var mod = await import('https://esm.sh/@supabase/supabase-js@2');
    sb = mod.createClient(CFG.SUPABASE_URL, CFG.SUPABASE_ANON_KEY);
    return sb;
  }
  function profileFromRow(r) { return { id: r.id, name: r.name, email: r.email, role: r.role, status: r.status, added: (r.created_at || '').split('T')[0] }; }

  // ===========================================================
  // Attachments (shared mode)
  // The lab-files bucket is private, so records store each file's storage
  // `path`, and `data` holds a signed link that is regenerated on every
  // load. Signed links never reach the database; they expire after
  // SIGNED_URL_TTL, and the UI reloads well before that.
  // ===========================================================
  var SIGNED_URL_TTL = 2 * 60 * 60; // seconds

  // Storage path of an attachment. Files uploaded while the bucket was public
  // only stored their public URL, so recover the path from it. Inline
  // base64 files (imported from local mode) have no path.
  function filePath(f) {
    if (!f) return null;
    if (f.path) return f.path;
    var m = /\/object\/public\/lab-files\/(.+)$/.exec(f.data || '');
    return m ? decodeURIComponent(m[1]) : null;
  }
  /* A column the table does not have.

     PostgREST answers that with PGRST204 and a message naming the column, and
     it means one thing: this project's database was created before the column
     was added to supabase/schema.sql. Nothing is wrong with the app, and the
     driver's own wording ("Could not find the 'body' column … in the schema
     cache") reads like a fault to somebody who is mid-experiment and has just
     lost a save.

     So name the column, say the work is still on screen, and give the fix.
     The fix is always the same and is always the whole file rather than one
     ALTER: schema.sql is safe to re-run — every create is guarded with "if
     not exists" and the only drops are of policies and triggers it recreates
     on the next line — so running it repairs any drift, not just this one
     column, and does not need whoever is helping to know which. */
  function schemaDriftMessage(err) {
    var m = /Could not find the '([^']+)' column of '([^']+)'/.exec((err && err.message) || '');
    if (!m) return null;
    return 'The lab database is missing the “' + m[1] + '” column on ' + m[2] + ', ' +
      'so this cannot be saved yet.\n\n' +
      'Nothing you typed is lost — leave this page open and ask a lab admin to fix it. ' +
      'It takes one minute, once: in Supabase, SQL Editor → New query → paste all of ' +
      'supabase/schema.sql → Run. It is safe to re-run.\n\n' +
      'Then press Save again on this page.';
  }

  function filesForDb(files) {
    return (files || []).map(function (f) {
      var p = filePath(f);
      return p ? { name: f.name, type: f.type, size: f.size, path: p } : f;
    });
  }
  async function signFiles(records) {
    var files = [];
    records.forEach(function (r) {
      (r.files || []).forEach(function (f) { var p = filePath(f); if (p) { f.path = p; files.push(f); } });
    });
    if (!files.length) return;
    var paths = files.map(function (f) { return f.path; }).filter(function (p, i, a) { return a.indexOf(p) === i; });
    var r = await sb.storage.from('lab-files').createSignedUrls(paths, SIGNED_URL_TTL);
    if (r.error || !r.data) return; // links stay as they were; the next refresh retries
    var urls = {};
    r.data.forEach(function (d) { if (d.signedUrl) urls[d.path] = d.signedUrl; });
    files.forEach(function (f) { if (urls[f.path]) f.data = urls[f.path]; });
  }

  // ===========================================================
  // Public DB API
  // ===========================================================
  var DB = {
    mode: hasSupabase ? 'supabase' : 'local',
    isAdmin: function () { return state.currentUser && state.currentUser.role === 'admin'; },

    /* Establish mode + restore any existing session. Returns the
       restored user (or null). Sets a banner in local/error mode. */
    init: async function () {
      var banner = document.getElementById('ln-mode-banner');
      if (this.mode === 'local') {
        localSeedAdmin();
        if (banner) {
          banner.className = 'local';
          // Only reveal the demo credentials when running locally — never on a
          // public URL, where they would be visible to anyone.
          var isLocal = location.protocol === 'file:' ||
            /^(localhost|127\.0\.0\.1|\[::1\]|.*\.local)$/i.test(location.hostname);
          banner.innerHTML = 'Local mode — data is saved only in this browser and is not shared. ' +
            'Configure Supabase (see DEPLOY.md) to enable the shared lab notebook.' +
            (isLocal ? ' &nbsp;(Demo PI login: ' + ADMIN_EMAIL + ' / eliaslab)' : '');
        }
        return this.restoreSession();
      }
      try {
        await ensureSb();
        return await this.restoreSession();
      } catch (e) {
        this.mode = 'local';
        localSeedAdmin();
        if (banner) { banner.className = 'error'; banner.textContent = 'Could not reach Supabase — falling back to local mode. ' + (e.message || ''); }
        return null;
      }
    },

    restoreSession: async function () {
      if (this.mode === 'local') {
        var u = ssGet('user');
        if (u) { state.currentUser = u; await this.loadAll(); }
        return u;
      }
      var res = await sb.auth.getSession();
      var session = res.data.session;
      if (!session) return null;
      return await hydrateProfile(session.user);
    },

    signUp: async function (name, email, pw) {
      email = (email || '').toLowerCase().trim();
      if (this.mode === 'local') {
        var users = lsGet('users') || [];
        if (users.find(function (u) { return u.email === email; })) return { ok: false, error: 'An account with this email already exists.' };
        var nu = { id: uid(), name: name, email: email, pwHash: djb2(pw), role: 'member', status: 'pending', added: today() };
        users.push(nu); lsSet('users', users);
        if (state.users && state.users.length) state.users.push(nu); // keep cache fresh for a logged-in admin
        return { ok: true, pending: true };
      }
      var r = await sb.auth.signUp({ email: email, password: pw, options: { data: { name: name } } });
      if (r.error) return { ok: false, error: r.error.message };
      return { ok: true, pending: true };
    },

    signIn: async function (email, pw) {
      email = (email || '').toLowerCase().trim();
      if (this.mode === 'local') {
        var users = lsGet('users') || [];
        var u = users.find(function (x) { return x.email === email; });
        if (!u) return { ok: false, error: 'No account found with this email.' };
        if (u.pwHash !== djb2(pw)) return { ok: false, error: 'Incorrect password.' };
        if (u.status === 'pending') return { ok: false, error: 'Your account is pending approval.' };
        if (u.status === 'disabled') return { ok: false, error: 'Your account has been disabled.' };
        state.currentUser = u; ssSet('user', u); await this.loadAll();
        return { ok: true, user: u };
      }
      var r = await sb.auth.signInWithPassword({ email: email, password: pw });
      if (r.error) return { ok: false, error: r.error.message };
      var prof = await hydrateProfile(r.data.user);
      if (!prof) return { ok: false, error: 'Profile not found.' };
      if (prof.status === 'pending') { await sb.auth.signOut(); state.currentUser = null; return { ok: false, error: 'Your account is pending approval by the PI.' }; }
      if (prof.status === 'disabled') { await sb.auth.signOut(); state.currentUser = null; return { ok: false, error: 'Your account has been disabled.' }; }
      return { ok: true, user: prof };
    },

    /* The signed-in person's Supabase access token, or null.

       js/science-api.js sends this to the molecular tools service, which
       verifies it and refuses the publishable key (see
       backend/app/auth_light.py). Nothing else needs it: every query here
       goes through the Supabase client, which attaches it itself.

       Null in local mode — there is no session to speak of — and null when
       nobody is signed in. Reading it refreshes an expired session, which is
       what the client does on any other call too. */
    accessToken: async function () {
      if (this.mode !== 'supabase' || !sb) return null;
      try {
        var res = await sb.auth.getSession();
        var session = res && res.data ? res.data.session : null;
        return session ? session.access_token : null;
      } catch (e) { return null; }
    },

    /* Throws, in plain words, when there is no live session to write with.

       A lapsed session does not stop the client: it carries on as an
       anonymous visitor, and the write comes back as "new row violates
       row-level security policy", which says nothing about signing in.
       A refresh that failed for want of a network is not an expiry, so it
       gets its own message. */
    requireSession: async function () {
      if (this.mode !== 'supabase') return;
      var res = await sb.auth.getSession();
      if (res.data && res.data.session) return;
      if (res.error && res.error.name === 'AuthRetryableFetchError') {
        throw new Error('Could not reach the server to check your sign-in. Check your connection and try again.');
      }
      throw new Error('Your sign-in has expired. Reload the page, sign in again, and then upload.');
    },

    signOut: async function () {
      if (this.mode === 'supabase') { try { await sb.auth.signOut(); } catch (e) { } }
      else ssDel('user');
      state.currentUser = null;
    },

    /* Load all collections into the cache. With keepOnError, a failed query
       throws instead of emptying the cache (used by background refreshes). */
    loadAll: async function (opts) {
      if (this.mode === 'local') {
        state.users = lsGet('users') || [];
        state.protocols = lsGet('protocols') || [];
        state.notebooks = lsGet('notebooks') || [];
        state.presentations = lsGet('presentations') || [];
        state.inventory = withAllCategories(lsGet('inventory'));
        return;
      }
      // supabase
      var q = await Promise.all([
        sb.from('profiles').select('*').order('created_at'),
        sb.from('protocols').select('*').order('created_at'),
        sb.from('notebooks').select('*').order('created_at'),
        sb.from('presentations').select('*').order('created_at'),
        sb.from('inventory_items').select('*').order('created_at')
      ]);
      var failed = q.filter(function (r) { return r.error; })[0];
      if (failed && opts && opts.keepOnError) throw new Error(failed.error.message);
      await signFiles((q[1].data || []).concat(q[2].data || [], q[3].data || []));
      state.users = (q[0].data || []).map(profileFromRow);
      state.protocols = q[1].data || [];
      state.notebooks = q[2].data || [];
      state.presentations = q[3].data || [];
      var inv = {};
      (q[4].data || []).forEach(function (r) {
        var item = Object.assign({ id: r.id, addedBy: r.added_by }, r.data || {});
        (inv[r.category] = inv[r.category] || []).push(item);
      });
      state.inventory = withAllCategories(inv);
    },

    /* Re-fetch everything so edits by other members show up. Shared mode
       only; returns false when there is nothing to refresh. */
    refresh: async function () {
      if (this.mode !== 'supabase' || !state.currentUser || state.currentUser.status !== 'approved') return false;
      await this.loadAll({ keepOnError: true });
      return true;
    },

    /* Insert or update one record in a collection. */
    upsert: async function (collection, obj) {
      if (!obj.id) obj.id = uid();
      if (this.mode === 'local') {
        var arr = state[collection];
        var i = arr.findIndex(function (x) { return x.id === obj.id; });
        if (i >= 0) arr[i] = obj; else arr.push(obj);
        lsSet(collection, arr);
        return obj;
      }
      var row = Object.assign({}, obj, { created_by: state.currentUser ? state.currentUser.id : null });
      if (row.files) row.files = filesForDb(row.files);
      var r = await sb.from(COLLECTIONS[collection]).upsert(row).select().single();
      if (r.error) throw new Error(schemaDriftMessage(r.error) || r.error.message);
      await signFiles([r.data]);
      var arr2 = state[collection];
      var j = arr2.findIndex(function (x) { return x.id === r.data.id; });
      if (j >= 0) arr2[j] = r.data; else arr2.push(r.data);
      return r.data;
    },

    remove: async function (collection, id) {
      if (this.mode === 'local') {
        state[collection] = state[collection].filter(function (x) { return x.id !== id; });
        lsSet(collection, state[collection]);
        return;
      }
      var r = await sb.from(COLLECTIONS[collection]).delete().eq('id', id);
      if (r.error) throw new Error(r.error.message);
      state[collection] = state[collection].filter(function (x) { return x.id !== id; });
    },

    upsertInventory: async function (category, item) {
      if (!item.id) item.id = uid();
      if (this.mode === 'local') {
        var arr = state.inventory[category];
        var i = arr.findIndex(function (x) { return x.id === item.id; });
        if (i >= 0) arr[i] = item; else arr.push(item);
        lsSet('inventory', state.inventory);
        return item;
      }
      var data = Object.assign({}, item); delete data.id; delete data.addedBy;
      var row = { id: item.id, category: category, data: data, added_by: item.addedBy || null };
      var r = await sb.from('inventory_items').upsert(row).select().single();
      if (r.error) throw new Error(schemaDriftMessage(r.error) || r.error.message);
      var arr2 = state.inventory[category];
      var j = arr2.findIndex(function (x) { return x.id === item.id; });
      if (j >= 0) arr2[j] = item; else arr2.push(item);
      return item;
    },

    /* Add many new items to one category at once (bulk upload). Shared mode
       sends them in batches; if a batch fails, the batches before it are
       already saved and the error says how many. */
    addInventoryMany: async function (category, items) {
      items.forEach(function (item) { if (!item.id) item.id = uid(); });
      if (this.mode === 'local') {
        state.inventory[category] = state.inventory[category].concat(items);
        lsSet('inventory', state.inventory);
        return items.length;
      }
      var BATCH = 500, saved = 0;
      for (var i = 0; i < items.length; i += BATCH) {
        var chunk = items.slice(i, i + BATCH);
        var rows = chunk.map(function (item) {
          var data = Object.assign({}, item); delete data.id; delete data.addedBy;
          return { id: item.id, category: category, data: data, added_by: item.addedBy || null };
        });
        var r = await sb.from('inventory_items').insert(rows);
        if (r.error) throw new Error((saved ? saved + ' items were saved before this error: ' : '') +
          (schemaDriftMessage(r.error) || r.error.message));
        state.inventory[category] = state.inventory[category].concat(chunk);
        saved += chunk.length;
      }
      return saved;
    },

    removeInventory: async function (category, id) {
      if (this.mode === 'local') {
        state.inventory[category] = state.inventory[category].filter(function (x) { return x.id !== id; });
        lsSet('inventory', state.inventory);
        return;
      }
      var r = await sb.from('inventory_items').delete().eq('id', id);
      if (r.error) throw new Error(r.error.message);
      state.inventory[category] = state.inventory[category].filter(function (x) { return x.id !== id; });
    },

    // ---- user management (admin) ----
    refreshUsers: async function () {
      if (this.mode === 'local') { state.users = lsGet('users') || []; return; }
      var r = await sb.from('profiles').select('*').order('created_at');
      if (!r.error) state.users = (r.data || []).map(profileFromRow);
    },
    addUser: async function (u) {
      // Only supported in local mode (Supabase users self-register).
      if (this.mode !== 'local') return { ok: false, error: 'In shared mode, members sign up on the login screen and you approve them here.' };
      var users = lsGet('users') || [];
      if (users.find(function (x) { return x.email === u.email.toLowerCase(); })) return { ok: false, error: 'A user with this email already exists.' };
      var nu = { id: uid(), name: u.name, email: u.email.toLowerCase(), pwHash: djb2(u.pw), role: u.role, status: 'approved', added: today() };
      users.push(nu); lsSet('users', users); state.users = users;
      return { ok: true };
    },
    setUserStatus: async function (id, status) {
      if (this.mode === 'local') {
        var users = lsGet('users') || []; var u = users.find(function (x) { return x.id === id; });
        if (u) { u.status = status; lsSet('users', users); state.users = users; }
        return;
      }
      var r = await sb.from('profiles').update({ status: status }).eq('id', id);
      if (r.error) throw new Error(r.error.message);
      var c = state.users.find(function (x) { return x.id === id; }); if (c) c.status = status;
    },
    removeUser: async function (id) {
      if (this.mode === 'local') {
        state.users = (lsGet('users') || []).filter(function (x) { return x.id !== id; });
        lsSet('users', state.users); return;
      }
      var r = await sb.from('profiles').delete().eq('id', id);
      if (r.error) throw new Error(r.error.message);
      state.users = state.users.filter(function (x) { return x.id !== id; });
    },
    resetUserPw: async function (id, pw) {
      if (this.mode !== 'local') return { ok: false, error: 'In shared mode, the member resets their own password via the "Forgot password" email.' };
      var users = lsGet('users') || []; var u = users.find(function (x) { return x.id === id; });
      if (u) { u.pwHash = djb2(pw); lsSet('users', users); state.users = users; }
      return { ok: true };
    },

    /* Signed links for storage paths (images placed in a notebook page).
       Returns { path: url }; local mode has no paths, so it is empty. */
    signPaths: async function (paths) {
      var out = {};
      if (this.mode !== 'supabase' || !paths.length) return out;
      var r = await sb.storage.from('lab-files').createSignedUrls(paths, SIGNED_URL_TTL);
      (r.data || []).forEach(function (d) { if (d.signedUrl) out[d.path] = d.signedUrl; });
      return out;
    },

    // ---- file uploads ----
    uploadFiles: async function (fileList) {
      var out = [];
      for (var i = 0; i < fileList.length; i++) {
        var f = fileList[i];
        if (this.mode === 'local') {
          if (f.size > 3 * 1024 * 1024) throw new Error('"' + f.name + '" exceeds the 3 MB local-mode limit. Configure Supabase for larger uploads.');
          out.push(await readAsDataURL(f));
        } else {
          if (f.size > 50 * 1024 * 1024) throw new Error('"' + f.name + '" exceeds 50 MB.');
          var path = (state.currentUser ? state.currentUser.id : 'anon') + '/' + Date.now() + '-' + f.name.replace(/[^a-zA-Z0-9._-]/g, '_');
          var up = await sb.storage.from('lab-files').upload(path, f, { upsert: false });
          if (up.error) throw new Error(up.error.message);
          var signed = await sb.storage.from('lab-files').createSignedUrl(path, SIGNED_URL_TTL);
          out.push({ name: f.name, type: f.type, path: path, data: signed.data ? signed.data.signedUrl : '', size: f.size });
        }
      }
      return out;
    },

    /* ---- the public photo gallery ----

       A different bucket from lab-files, and a public one: these are shown
       on the marketing page by plain URL, with no signed link and no expiry.
       Kept apart so nothing private can be put in the public place by
       accident — the two never share a path.

       Local mode has no gallery. There is no public site to show it on, and
       a data URL in localStorage would not reach one. */
    listPhotos: async function () {
      if (this.mode !== 'supabase') return [];
      var r = await sb.from('lab_photos').select('*').order('taken_on', { ascending: false });
      if (r.error) throw new Error(schemaDriftMessage(r.error) || r.error.message);
      return r.data || [];
    },
    addPhoto: async function (file, meta) {
      if (this.mode !== 'supabase') throw new Error('The gallery needs the shared database. It is off in local mode.');
      if (!/^image\//.test(file.type)) throw new Error('"' + file.name + '" is not an image.');
      if (file.size > 10 * 1024 * 1024) throw new Error('"' + file.name + '" is over 10 MB. Resize it first — the public page has to load it.');
      var path = (state.currentUser ? state.currentUser.id : 'anon') + '/' +
        Date.now() + '-' + file.name.replace(/[^a-zA-Z0-9._-]/g, '_');
      var up = await sb.storage.from('lab-photos').upload(path, file, { upsert: false });
      if (up.error) throw new Error(up.error.message);
      var row = { path: path, caption: meta.caption || '', category: meta.category || 'daily',
        taken_on: meta.taken_on || null, created_by: state.currentUser ? state.currentUser.id : null };
      var r = await sb.from('lab_photos').insert(row).select().single();
      if (r.error) {
        // Do not leave the image behind with no row pointing at it.
        try { await sb.storage.from('lab-photos').remove([path]); } catch (e) { /* best effort */ }
        throw new Error(schemaDriftMessage(r.error) || r.error.message);
      }
      return r.data;
    },
    removePhoto: async function (photo) {
      if (this.mode !== 'supabase') return;
      var r = await sb.from('lab_photos').delete().eq('id', photo.id);
      if (r.error) throw new Error(r.error.message);
      try { await sb.storage.from('lab-photos').remove([photo.path]); } catch (e) { /* the row is gone; the object is orphaned at worst */ }
    },
    photoUrl: function (path) {
      if (this.mode !== 'supabase') return '';
      return sb.storage.from('lab-photos').getPublicUrl(path).data.publicUrl;
    },

    /* Best-effort migration: push this browser's localStorage data
       into Supabase (admin only). Returns a summary string. */
    importLocalData: async function () {
      if (this.mode !== 'supabase') return 'Only available in shared mode.';
      var n = 0;
      var p = lsGet('protocols') || []; for (var i = 0; i < p.length; i++) { await this.upsert('protocols', p[i]); n++; }
      var nb = lsGet('notebooks') || []; for (var j = 0; j < nb.length; j++) { await this.upsert('notebooks', nb[j]); n++; }
      var pr = lsGet('presentations') || []; for (var k = 0; k < pr.length; k++) { await this.upsert('presentations', pr[k]); n++; }
      var inv = lsGet('inventory') || {}; for (var c = 0; c < INV_CATS.length; c++) { var cat = INV_CATS[c]; var items = inv[cat] || []; for (var m = 0; m < items.length; m++) { await this.upsertInventory(cat, items[m]); n++; } }
      return 'Imported ' + n + ' records from this browser into the shared database.';
    }
  };

  async function hydrateProfile(authUser) {
    var r = await sb.from('profiles').select('*').eq('id', authUser.id).single();
    if (r.error || !r.data) return null;
    var prof = profileFromRow(r.data);
    state.currentUser = prof;
    if (prof.status === 'approved') await DB.loadAll();
    return prof;
  }

  function readAsDataURL(file) {
    return new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onload = function (e) { resolve({ name: file.name, type: file.type, data: e.target.result, size: file.size }); };
      reader.onerror = function () { reject(new Error('Failed to read file.')); };
      reader.readAsDataURL(file);
    });
  }

  window.DB = DB;
})();
