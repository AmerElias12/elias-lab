/* ============================================================
   Elias Lab — renders the Team section from js/team-data.js
   You should not need to edit this file; edit team-data.js.
   ============================================================ */
(function () {
  'use strict';

  var T = window.ELIAS_TEAM;
  if (!T) return;

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  // "Dr. Sarah Cohen" -> "SC"  (titles ignored)
  function initials(name) {
    var parts = String(name || '').replace(/\b(Dr|Prof|Mr|Ms|Mrs)\.?\s+/gi, '').trim().split(/\s+/);
    if (!parts[0]) return '?';
    return (parts[0][0] + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase();
  }

  // Only allow real LinkedIn profile URLs — never inject arbitrary markup.
  // Accepts what you'd copy from the address bar, with or without https://
  function safeLinkedIn(url) {
    var u = String(url || '').trim();
    if (!u) return '';
    u = u.replace(/^https?:\/\//i, '');          // drop any scheme
    if (!/^([a-z]{2,3}\.)?linkedin\.com\/.+/i.test(u)) return '';
    if (/^linkedin\.com\//i.test(u)) u = 'www.' + u;   // skip a redirect hop
    return 'https://' + u;
  }

  var LI_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">' +
    '<path d="M4.98 3.5a2.5 2.5 0 1 1 0 5 2.5 2.5 0 0 1 0-5zM3 9h4v12H3zM9 9h3.8v1.7h.05c.53-.95 1.83-1.95 3.77-1.95 4.03 0 4.78 2.5 4.78 5.76V21h-4v-5.6c0-1.34-.03-3.07-1.95-3.07-1.96 0-2.26 1.46-2.26 2.97V21H9z"/></svg>';

  function linkedInLink(url, name, cls) {
    var u = safeLinkedIn(url);
    if (!u) return '';
    return '<a class="' + cls + '" href="' + esc(u) + '" target="_blank" rel="noopener noreferrer"' +
      ' aria-label="' + esc(name) + ' on LinkedIn" title="' + esc(name) + ' on LinkedIn">' + LI_ICON + '</a>';
  }

  var MAIL_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">' +
    '<path d="M3 5h18a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1zm1 2.3V17h16V7.3l-8 5.6zM5.4 7l6.6 4.6L18.6 7z"/></svg>';

  // Only a plain address becomes a mailto: link; anything else shows nothing.
  function emailLink(addr, name, cls) {
    var a = String(addr || '').trim();
    if (!/^[^\s@<>"]+@[^\s@<>"]+\.[a-z]{2,}$/i.test(a)) return '';
    return '<a class="' + cls + '" href="mailto:' + esc(a) + '"' +
      ' aria-label="Email ' + esc(name) + '" title="' + esc(a) + '">' + MAIL_ICON + '</a>';
  }

  /* Avatar. With a second image supplied it becomes a hover swap: the real
     photo sits underneath, the alternate fades in over it on hover/focus.
     Any missing file degrades to the initials circle. */
  function avatar(person, cls) {
    var name = person.name;
    var ini = esc(initials(name));
    var photo = (person.photo || '').trim();
    var hover = (person.photoHover || '').trim();

    var fallbackAttr = 'onerror="this.replaceWith(Object.assign(document.createElement(\'div\'),' +
      '{className:\'' + cls + ' avatar-fallback\',textContent:\'' + ini + '\'}))"';

    if (!photo) return '<div class="' + cls + ' avatar-fallback">' + ini + '</div>';

    var base = '<img class="' + cls + '" src="assets/team/' + esc(photo) + '" alt="' + esc(name) + '" ' + fallbackAttr + '>';
    if (!hover) return base;

    // Two stacked images inside a sized wrapper; CSS handles the crossfade.
    return '<span class="avatar-swap ' + cls + '-swap" tabindex="0" ' +
      'aria-label="' + esc(name) + ' — hover to see the illustrated portrait">' +
      base +
      '<img class="' + cls + ' avatar-alt" src="assets/team/' + esc(hover) + '" alt="" aria-hidden="true" ' +
      'onerror="this.remove()">' +
      '</span>';
  }

  /* ---- PI ---- */
  var pi = T.pi || {};
  var piEl = document.getElementById('team-pi');
  if (piEl && pi.name) {
    piEl.innerHTML =
      '<div class="pi-photo reveal">' + avatar(pi, 'pi-avatar') + '</div>' +
      '<div class="team-bio reveal">' +
        '<h3>' + esc(pi.name) + linkedInLink(pi.linkedin, pi.name, 'li-link li-inline') + '</h3>' +
        '<p class="team-title">' + esc(pi.role || '') + '</p>' +
        (pi.bio || []).map(function (p) { return '<p>' + esc(p) + '</p>'; }).join('') +
      '</div>';
  }

  /* ---- Members ---- */
  var list = (T.members || []).filter(function (m) { return m && m.name && m.name.trim(); });
  var grid = document.getElementById('team-grid');
  if (grid) {
    if (!list.length) {
      grid.style.display = 'none';           // nothing to show yet — stay tidy
    } else {
      grid.style.display = '';
      grid.innerHTML = list.map(function (m) {
        return '<div class="member-card reveal">' +
          avatar(m, 'member-avatar') +
          '<h4>' + esc(m.name) + '</h4>' +
          (m.role ? '<div class="member-role">' + esc(m.role) + '</div>' : '') +
          (m.note ? '<p>' + esc(m.note) + '</p>' : '') +
          (linkedInLink(m.linkedin, m.name, 'li-link li-card') ||
           emailLink(m.email, m.name, 'li-link li-card mail-link')) +
          '</div>';
      }).join('');
    }
  }

  // Newly injected cards still need the scroll-reveal treatment.
  var reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var fresh = document.querySelectorAll('#team-pi .reveal, #team-grid .reveal');
  if (reduce || !('IntersectionObserver' in window)) {
    fresh.forEach(function (el) { el.classList.add('in'); });
  } else {
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (e) { if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); } });
    }, { threshold: 0.12, rootMargin: '0px 0px -8% 0px' });
    fresh.forEach(function (el) { io.observe(el); });
  }
})();
