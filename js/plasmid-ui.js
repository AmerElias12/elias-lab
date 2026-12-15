/* ============================================================
   Elias Lab Notebook — plasmid page
   ------------------------------------------------------------
   One plasmid as a full page at #plasmid/<id>: where it is kept and
   how it was made, a circular and a linear map, the sequence, and
   the feature list. The maths and file reading live in js/plasmid.js.

   The map is drawn by SeqViz through js/vector-viewer.js, and files are read
   by js/plasmid-import.js. Both are loaded before this file.
   ============================================================ */
(function () {
  'use strict';
  var P = window.Plasmid;
  var VV = window.VectorViewer;

  var plId = null;            // the plasmid being shown
  var plDraft = null;         // a working copy: edits only reach the inventory on Save
  var plDirty = false;
  var plSel = null;           // { start, end } of the selected bases, 0-based
  var plOpts = { wrap: 60, find: '', enzymes: 'unique', frame: 'off', enzymeNames: [], cds: true, history: false };
  var plImport = null;        // files waiting in the import dialog

  // The record being edited. Everything on the page changes this copy, so
  // leaving without saving cannot alter what the rest of the notebook shows.
  function rec() { return plDraft; }
  function stored() { return (getInventory().plasmids || []).filter(function (x) { return x.id === plId; })[0] || null; }
  function startDraft() {
    var it = stored();
    plDraft = it ? JSON.parse(JSON.stringify(it)) : null;
  }
  // The plasmid in the shape js/plasmid.js works with.
  function asPlasmid(it) {
    return { name: it.name || 'Untitled plasmid', seq: P.clean(it.seq || ''),
      topology: it.topology === 'linear' ? 'linear' : 'circular',
      features: (it.features || []).map(function (f) { return P.normFeature(f, P.clean(it.seq || '').length); }).filter(Boolean),
      definition: it.insert || '' };
  }

  // ---------- getting here ----------
  function openPlasmid(id) {
    var hash = '#plasmid/' + (id || 'new');
    if (location.hash === hash) routePlasmid(); else location.hash = hash;
  }
  function routePlasmid() {
    var m = /^#plasmid\/(.+)$/.exec(location.hash);
    if (!m || !currentUser()) return;
    var id = decodeURIComponent(m[1]);
    if (id === 'new') { lnShow('inv-plasmids'); return; }   // a typed address, not a real plasmid
    if (lnCurrentSection === 'plasmid' && plId === id) return;
    // Noted before the state is touched, so the tab being left gets a chance
    // to pick up what is still on the page.
    if (window.LabTabs) LabTabs.noteShow('plasmid', id);
    var held = window.LabTabs && LabTabs.takeState('plasmid/' + id);
    plId = id;
    if (held) {
      plRestore(held);
    } else {
      plSel = null; plDirty = false; plAnnOffer = null;
      plCaret = 0; plAnchor = 0; plNote = ''; plUndo = []; plRedo = [];
      startDraft();
      recomputeSites();
    }
    renderPlasmid();
    lnShow('plasmid');
    // The strip was drawn by noteShow above, while the flags still belonged to
    // the page being left — so an incoming clean tab would wear the outgoing
    // one's unsaved dot. Draw it again now that this page is the live one.
    if (window.LabTabs) LabTabs.refresh();
    if (held && held.scroll) {
      var main = document.querySelector('.ln-main');
      if (main) setTimeout(function () { main.scrollTop = held.scroll; }, 0);
    }
  }
  /* Everything that makes this plasmid's page *this* plasmid's page, so a tab
     comes back exactly as it was left: the working copy with its unsaved
     edits, what was selected, where the caret was, and the undo history —
     losing the undo stack on a tab switch would make the tabs a trap rather
     than a convenience. The viewers are not kept; they are redrawn, which is
     quick and avoids holding two SeqViz instances per open plasmid. */
  /* The metadata boxes — name, backbone, where it is kept — only reach the
     draft when Save is pressed, so they have to be read off the page or a
     half-typed name would vanish on the way to another tab. Read by prefix
     rather than from a list, so a field added to the form later is carried
     without anybody having to remember this function exists. */
  function plFields() {
    var out = {}, body = document.getElementById('ln-plasmid-body');
    if (!body) return out;
    body.querySelectorAll('input[id^="pl-"],select[id^="pl-"],textarea[id^="pl-"]').forEach(function (el) {
      if (el.type === 'file' || el.type === 'checkbox' || el.type === 'radio') return;
      out[el.id] = el.value;
    });
    return out;
  }
  function plCapture() {
    if (lnCurrentSection !== 'plasmid' || !plDraft) return null;
    var main = document.querySelector('.ln-main');
    return { draft: plDraft, dirty: plDirty, sel: plSel, caret: plCaret, anchor: plAnchor,
      note: plNote, undo: plUndo, redo: plRedo, opts: JSON.parse(JSON.stringify(plOpts)),
      fields: plFields(), scroll: main ? main.scrollTop : 0 };
  }
  function plRestore(st) {
    plDraft = st.draft; plDirty = st.dirty; plSel = st.sel;
    plCaret = st.caret; plAnchor = st.anchor; plNote = st.note;
    plUndo = st.undo || []; plRedo = st.redo || [];
    if (st.opts) plOpts = st.opts;
    plPendingFields = st.fields || null;
    recomputeSites();
  }
  // Put back after renderPlasmid has drawn the boxes to put them back into.
  var plPendingFields = null;
  function plApplyFields() {
    if (!plPendingFields) return;
    var vals = plPendingFields;
    plPendingFields = null;
    Object.keys(vals).forEach(function (id) {
      var el = document.getElementById(id);
      if (el) el.value = vals[id];
    });
  }
  /* Moving between pages no longer loses an edit — the tab holds it, and the
     question is asked when the tab is closed. */
  function leavePlasmidOk() { return true; }
  function markPlDirty() {
    if (plDirty) return;
    plDirty = true;
    var st = document.getElementById('ln-pl-status');
    if (st) { st.textContent = 'Unsaved changes'; st.className = 'ln-entry-status dirty'; }
    if (window.LabTabs) LabTabs.refresh();   // the tab gets its unsaved dot
  }

  if (window.LabTabs) {
    LabTabs.register('plasmid', {
      title: function (id, held) {
        // The name as typed, so renaming a plasmid renames its tab straight
        // away — from the live box for the tab on screen, and from what was
        // put aside for the ones that are not.
        if (id === plId) {
          var live = document.getElementById('pl-name');
          if (live && live.value.trim()) return live.value.trim();
          if (plDraft) return plDraft.name || 'Untitled plasmid';
        } else if (held && held.fields && (held.fields['pl-name'] || '').trim()) {
          return held.fields['pl-name'].trim();
        }
        var it = (getInventory().plasmids || []).filter(function (x) { return x.id === id; })[0];
        return it ? (it.name || 'Untitled plasmid') : 'Plasmid';
      },
      capture: plCapture,
      restore: plRestore,
      dirty: function () { return lnCurrentSection === 'plasmid' && plDirty; },
      // Closing the tab of the plasmid on screen drops the working copy, so a
      // later reopen reads the saved record rather than the discarded edits.
      discard: function (id, wasCurrent) {
        if (wasCurrent && id === plId) { plDirty = false; plDraft = null; plId = null; }
      }
    });
  }

  // ---------- the workspace around it ----------
  /* Which panel is open beside the sequence. Remembered per browser, as a
     convenience only: somebody who always works with the feature list open
     gets it back. `null` is the sequence alone. */
  var plSide = null;
  try { var plSideKept = localStorage.getItem('elias_pl_side'); if (plSideKept !== null) plSide = plSideKept || null; } catch (e) { /* blocked */ }
  // What can actually be shown for this record: a linear one has no ring.
  function plSideFor(ring, hasHistory) {
    if (plSide === 'map') return null;                    // the ring is a view of its own now
    if (plSide === 'history' && !hasHistory) return null;
    return plSide;
  }
  /* Which drawing has the screen: the bases, or the ring. They used to sit
     side by side, which gave neither enough room — the ring's labels ran
     into one another and the sequence showed fifty bases a row. One at a
     time, each gets the whole width. */
  var plView = 'seq';
  function plViewPick(view) {
    var ws = document.querySelector('.pl-ws'); if (!ws) return;
    plView = view;
    ws.setAttribute('data-view', view);
    Array.prototype.forEach.call(ws.querySelectorAll('.pl-view-btn'), function (b) {
      var on = b.getAttribute('data-view') === view;
      b.classList.toggle('on', on); b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    // A viewer drawn while its box was hidden measured nothing; draw it again.
    var it = rec();
    if (it) {
      if (view === 'map') mountRing(asPlasmid(it));
      else { window.dispatchEvent(new Event('resize')); schedulePrimerPaint(); paintCaret(); }
    }
  }
  function plSidePick(key) {
    var ws = document.querySelector('.pl-ws'); if (!ws) return;
    plSide = ws.getAttribute('data-side') === key ? null : key;
    try { localStorage.setItem('elias_pl_side', plSide || ''); } catch (e) { /* blocked */ }
    if (plSide) ws.setAttribute('data-side', plSide); else ws.removeAttribute('data-side');
    Array.prototype.forEach.call(ws.querySelectorAll('.pl-rail-btn'), function (b) {
      b.classList.toggle('on', b.getAttribute('data-side') === plSide);
    });
    plApplySideW();
    // The viewers measure the box they are in; both boxes have just changed.
    window.dispatchEvent(new Event('resize'));
    schedulePrimerPaint();
  }
  /* The workspace is exactly as tall as the room under the tab strip, so the
     sequence scrolls inside it and the bars stay put. On a narrow screen it
     goes back to being an ordinary page. */
  /* How much of the width the panel beside the sequence takes. It was a
     fixed share of the window, a little under half, which left the bases a
     narrow column with the panel mostly empty beside them: the panel is
     glanced at, the sequence is worked in all day. So it starts narrower,
     and the border between the two can be dragged — with the arrow keys as
     well as the pointer, since it is a separator in the tab order. Kept per
     browser, like which panel is open, and clamped on the way out so a
     width saved on a wide screen cannot squeeze the sequence on a small one. */
  var PL_SIDE_MIN = 240, PL_SEQ_MIN = 420;
  var plSideW = 0;
  try { plSideW = Math.max(0, parseInt(localStorage.getItem('elias_pl_sidew'), 10) || 0); } catch (e) { /* blocked */ }
  function plSideRoom() {
    /* The panel and the drawing share whatever the rail and the grip leave,
       so the room is what those two hold between them. Measuring the whole
       row instead handed the sequence the rail's 66 px as well, and dragging
       the panel all the way out left the bases below their floor. */
    var pane = document.querySelector('.pl-ws-sidepane');
    var ws = document.querySelector('.pl-ws');
    var box = ws && ws.getAttribute('data-view') === 'map'
      ? document.querySelector('.pl-ws-map') : document.querySelector('.pl-ws-seq');
    if (!pane || !box) return 2000;
    return Math.max(PL_SIDE_MIN, pane.offsetWidth + box.offsetWidth - PL_SEQ_MIN);
  }
  function plApplySideW() {
    var pane = document.querySelector('.pl-ws-sidepane');
    if (!pane) return;
    // Below the breakpoint the panel is stacked under the sequence and owns
    // the width; a dragged number there would be meaningless.
    if (!plSideW || (window.matchMedia && window.matchMedia('(max-width: 900px)').matches)) { pane.style.width = ''; return; }
    pane.style.width = Math.round(Math.min(plSideRoom(), Math.max(PL_SIDE_MIN, plSideW))) + 'px';
  }
  function plSetSideW(px, keep) {
    plSideW = Math.round(Math.min(plSideRoom(), Math.max(PL_SIDE_MIN, px)));
    plApplySideW();
    if (keep) { try { localStorage.setItem('elias_pl_sidew', String(plSideW)); } catch (e) { /* blocked */ } }
    window.dispatchEvent(new Event('resize'));   // SeqViz re-wraps to the new width
    schedulePrimerPaint();
    paintCaret();
  }
  function plGripDown(ev) {
    if (ev.button != null && ev.button !== 0) return;
    var pane = document.querySelector('.pl-ws-sidepane'); if (!pane) return;
    var startX = ev.clientX, startW = pane.getBoundingClientRect().width;
    ev.preventDefault();
    document.body.classList.add('pl-resizing');
    function at(e) { return startW + (startX - e.clientX); }   // drag left, panel grows
    function move(e) { plSetSideW(at(e), false); }
    function up(e) {
      document.removeEventListener('pointermove', move);
      document.removeEventListener('pointerup', up);
      document.body.classList.remove('pl-resizing');
      plSetSideW(at(e), true);
    }
    document.addEventListener('pointermove', move);
    document.addEventListener('pointerup', up);
  }
  function plGripKey(ev) {
    var pane = document.querySelector('.pl-ws-sidepane'); if (!pane) return;
    var step = ev.shiftKey ? 64 : 16, w = pane.getBoundingClientRect().width;
    if (ev.key === 'ArrowLeft') plSetSideW(w + step, true);
    else if (ev.key === 'ArrowRight') plSetSideW(w - step, true);
    else return;
    ev.preventDefault();
  }
  window.addEventListener('resize', plApplySideW);

  function plNarrow() {
    return !!(window.matchMedia && window.matchMedia('(max-width: 900px)').matches);
  }
  /* The notebook's shell is a row: the menu down the side and the page beside
     it, each as tall as it needs to be. The menu is the taller of the two, so
     with the sequence open the row ran a few hundred pixels past the bottom
     of the workspace — blank, and enough to make the whole page scroll, which
     is what made the sequence look like a letterbox with nothing under it.
     While the workspace is the page being shown, the row is the window and
     the menu scrolls inside itself. */
  function fitShell() {
    var shell = document.querySelector('.ln-shell');
    if (!shell) return;
    if (!document.body.classList.contains('ln-full') || plNarrow()) { shell.style.height = ''; return; }
    var top = shell.getBoundingClientRect().top + (document.scrollingElement ? document.scrollingElement.scrollTop : 0);
    shell.style.height = Math.max(520, window.innerHeight - top) + 'px';
  }

  /* How tall the bases are drawn. Nothing, the usual case, means the window:
     the workspace ends where the screen does. A number means the reader has
     dragged the bar under the sequence down — a plasmid is read by scrolling
     through it, and on a long stretch it is worth more than a screenful at a
     time — and then the workspace is as tall as it was asked to be and the
     page scrolls to the rest of it. */
  var PL_SEQ_MIN_H = 260;
  var plSeqH = 0;
  try { plSeqH = Math.max(0, parseInt(localStorage.getItem('elias_pl_seqh'), 10) || 0); } catch (e) { /* blocked */ }
  function plSeqBox() { return document.querySelector('.pl-ws-seq .ln-pl-seqmap'); }
  function plApplySeqH() {
    var box = plSeqBox();
    if (!box) return;
    if (!plSeqH || plNarrow()) { box.style.flex = ''; box.style.height = ''; }
    else { box.style.flex = 'none'; box.style.height = Math.max(PL_SEQ_MIN_H, plSeqH) + 'px'; }
  }
  function plSetSeqH(px, keep) {
    plSeqH = Math.max(PL_SEQ_MIN_H, Math.round(px));
    plApplySeqH();
    fitWs();
    if (keep) { try { localStorage.setItem('elias_pl_seqh', String(plSeqH)); } catch (e) { /* blocked */ } }
    window.dispatchEvent(new Event('resize'));
    schedulePrimerPaint();
    paintCaret();
  }
  // Back to the window, which is where it starts.
  function plSeqFit() {
    plSeqH = 0;
    try { localStorage.removeItem('elias_pl_seqh'); } catch (e) { /* blocked */ }
    plApplySeqH();
    fitWs();
    window.dispatchEvent(new Event('resize'));
    schedulePrimerPaint();
    paintCaret();
  }
  function plVGripDown(ev) {
    if (ev.button != null && ev.button !== 0) return;
    var box = plSeqBox(); if (!box) return;
    var startY = ev.clientY, startH = box.getBoundingClientRect().height;
    ev.preventDefault();
    document.body.classList.add('pl-rowsizing');
    function at(e) { return startH + (e.clientY - startY); }
    function move(e) { plSetSeqH(at(e), false); }
    function up(e) {
      document.removeEventListener('pointermove', move);
      document.removeEventListener('pointerup', up);
      document.body.classList.remove('pl-rowsizing');
      plSetSeqH(at(e), true);
    }
    document.addEventListener('pointermove', move);
    document.addEventListener('pointerup', up);
  }
  function plVGripKey(ev) {
    var box = plSeqBox(); if (!box) return;
    var step = ev.shiftKey ? 120 : 40, h = box.getBoundingClientRect().height;
    if (ev.key === 'ArrowDown') plSetSeqH(h + step, true);
    else if (ev.key === 'ArrowUp') plSetSeqH(h - step, true);
    else if (ev.key === 'Enter' || ev.key === ' ') plSeqFit();
    else return;
    ev.preventDefault();
  }

  function fitWs() {
    fitShell();
    var ws = document.querySelector('.pl-ws'); if (!ws) return;
    var main = ws.closest('.ln-main');
    if (!main || plNarrow()) { ws.style.height = ''; return; }
    /* Asked to be taller than the window, the workspace takes the height it
       was given and the page scrolls through it. */
    if (plSeqH) { ws.style.height = ''; return; }
    /* Where its top edge sits when nothing is scrolled, whichever of the
       window and the main column turns out to be the one that scrolls. */
    var top = ws.getBoundingClientRect().top + main.scrollTop + (document.scrollingElement ? document.scrollingElement.scrollTop : 0);
    var h = window.innerHeight - top;
    ws.style.height = Math.max(440, h) + 'px';
  }
  window.addEventListener('resize', fitWs);
  /* The tools, gathered into three menus the way the work divides: making
     something on the sequence, asking a question of it, and building a new
     construct out of it. */
  var PL_MENUS = {
    create: [['Feature from selection', 'plFeatureModal(-1)'], ['Primer from selection', 'plNewPrimerModal()'],
      ['Attach lab primers…', 'openPrimerModal()'], ['Find ORFs…', 'openOrfs()'],
      ['Auto-annotate…', 'openAnnotate()'], ['Import sequence file…', 'plImportIntoThis()']],
    analyze: [['Restriction enzymes…', 'openEnzymePanel()'], ['Virtual gel', 'plGelFromHere()'],
      ['Expected PCR', 'openPcr()'], ['CRISPR guides…', 'openGuides()'], ['Check sequencing reads…', 'openSeqCheck()']],
    assemble: [['Restriction cloning…', 'openClone()'], ['Gibson assembly…', 'openGibson()'], ['Golden Gate…', 'openGoldenGate()']]
  };
  function plToolMenu(btn, which) {
    var old = document.getElementById('pl-tool-menu');
    if (old) { var same = old.getAttribute('data-which') === which; old.remove(); if (same) return; }
    var menu = document.createElement('div');
    menu.id = 'pl-tool-menu';
    menu.className = 'ln-pl-menu';
    menu.setAttribute('data-which', which);
    menu.innerHTML = PL_MENUS[which].map(function (o) {
      return '<button type="button" onclick="this.parentNode.remove();' + o[1] + '">' + o[0] + '</button>';
    }).join('');
    dropMenu(btn, menu);
  }

  // ---------- the page ----------
  function renderPlasmid() {
    var el = document.getElementById('ln-plasmid-body');
    if (!el) return;
    var it = rec();
    if (!it) {
      el.innerHTML = '<div class="ln-entry-bar"><a href="#" class="ln-back-link" onclick="lnShow(\'inv-plasmids\');return false;">← Plasmids</a></div>' +
        '<div class="ln-empty">This plasmid could not be found. It may have been removed.</div>';
      return;
    }
    var p = asPlasmid(it), len = p.seq.length;
    var ring = !!len && p.topology === 'circular';
    var hist = historyHtml(it);
    var side = plSideFor(ring, !!hist);
    function railBtn(key, icon, label, title) {
      return '<button type="button" class="pl-rail-btn' + (side === key ? ' on' : '') + '" data-side="' + key + '" title="' + title +
        '" onclick="plSidePick(\'' + key + '\')"><span class="ic">' + icon + '</span><span class="lb">' + label + '</span></button>';
    }
    /* A workspace rather than a page. The sequence is what you work in, so
       it has the screen; the ring, the feature list, the primers, the
       history and the record's details each open beside it from the rail on
       the right, one at a time, and the bar under the bases says what is
       selected. Nothing scrolls except the thing you are reading. Every
       panel stays in the page while hidden, so the form fields, the map and
       the tables behave exactly as they did when they were stacked. */
    el.innerHTML =
      '<div class="pl-ws" data-view="' + (ring ? plView : 'seq') + '"' + (side ? ' data-side="' + side + '"' : '') + '>' +
      '<div class="pl-ws-top">' +
        '<a href="#" class="ln-back-link" onclick="lnShow(\'inv-' + cloningTab(it.kind) + '\');return false;">← ' +
          { plasmids: 'Plasmids', cdnas: 'cDNAs', genes: 'Genes', blocks: 'DNA Blocks' }[cloningTab(it.kind)] + '</a>' +
        '<h2 class="ln-pl-name">' + esc(it.name || 'Untitled plasmid') + '</h2>' +
        (ring ? '<div class="pl-viewtabs" role="group" aria-label="Map view">' +
          [['seq', 'Sequence map'], ['map', 'Plasmid map']].map(function (o) {
            var on = plView === o[0];
            return '<button type="button" class="pl-view-btn' + (on ? ' on' : '') + '" data-view="' + o[0] + '" aria-pressed="' + on +
              '" onclick="plViewPick(\'' + o[0] + '\')">' + o[1] + '</button>';
          }).join('') + '</div>' : '') +
        '<span id="ln-pl-status" class="ln-entry-status">' + (plDirty ? 'Unsaved changes' : 'Saved') + '</span>' +
        '<div class="ln-pl-stats">' + statsHtml(p, it) + '</div>' +
        '<div class="ln-header-actions">' +
          '<a class="ln-add-btn ghost ln-add-link" title="Open in a browser window" href="#plasmid/' + esc(it.id) + '" target="_blank" rel="noopener">↗ Window</a>' +
          '<button class="ln-add-btn ghost" onclick="window.print()">🖨 Print</button>' +
          '<button class="ln-add-btn ghost" title="Make a copy of this record, named “' + esc(it.name || 'Untitled') + ' copy”" onclick="plCopyThis()">⧉ Copy</button>' +
          '<button class="ln-add-btn ghost" onclick="plExportMenu(this)">↓ Export</button>' +
          '<button class="ln-add-btn" id="ln-pl-save" onclick="savePlasmid()">Save</button>' +
        '</div></div>' +
      '<div class="pl-ws-main">' +
        '<div class="pl-ws-seq">' + seqPanelHtml(p) + '</div>' +
        (ring ? '<div class="pl-ws-map"><div class="ln-pl-mapbox" id="pl-map"></div>' +
          '<div class="ln-pl-mapsel" id="pl-map-selection">Click a feature on the ring to select it.</div></div>' : '') +
        '<div class="pl-ws-grip" role="separator" aria-orientation="vertical" tabindex="0" aria-label="Resize the panel" ' +
          'title="Drag, or use the arrow keys, to give the sequence more room" onpointerdown="plGripDown(event)" onkeydown="plGripKey(event)"></div>' +
        '<div class="pl-ws-sidepane">' +
          '<div class="pl-side" data-side="features">' + featuresHtml(p) + '</div>' +
          '<div class="pl-side" data-side="primers">' + primersHtml(p) + '</div>' +
          '<div class="pl-side" data-side="history">' + hist + '</div>' +
          '<div class="pl-side" data-side="info"><div class="ln-pl-meta-wrap wide">' + metaHtml(it) + '</div></div>' +
        '</div>' +
        '<div class="pl-ws-rail" role="toolbar" aria-label="Panels">' +
          railBtn('features', '▤', 'Features', 'Annotations on this sequence') +
          railBtn('primers', '⇄', 'Primers', 'Primers attached to this sequence') +
          (hist ? railBtn('history', '⏱', 'History', 'How this construct was made') : '') +
          railBtn('info', 'ⓘ', 'Details', 'Name, storage, notes and the rest of the record') +
        '</div>' +
      '</div></div>';
    fitWs();
    plApplySideW();
    plApplySeqH();
    setTimeout(fitWs, 0);
    wire();
    plApplyFields();
    mountMap(p);
  }

  // ---------- the map ----------
  /* SeqViz draws both of them, through js/vector-viewer.js. It renders SVG
     rather than a bitmap, so every base, annotation and cut site stays a DOM
     node you can click, which is the whole reason the sequence is drawn this
     way instead of as a grid of characters.

     Two viewers, in two places, because they answer two questions. The ring
     at the top of the page is the overview: where things sit relative to one
     another. The linear one lives in the Sequence panel, where the bases are
     actually read, and it is the one that carries the enzyme sites and the
     search. They keep separate state, so a selection in one does not light up
     in the other; the readout under each says what that view has selected,
     and both feed the page's own selection. */
  var plMap = null, plSeqMap = null;

  function unmountMap() {
    stopWatchingRows();
    [plMap, plSeqMap].forEach(function (v) { if (v) { try { v.destroy(); } catch (e) {} } });
    plMap = null; plSeqMap = null;
  }
  /* The origin shading is drawn, never stored: it is a way of looking at the
     record, not an annotation somebody made, and writing it into the feature
     list would put six made-up features into every GenBank file this plasmid
     ever exports. */
  function mapPayload(p) {
    var feats = p.features;
    if (plOpts.history) {
      var extra = historyAnnotations(rec());
      if (extra.length) feats = extra.concat(feats);
    }
    return { name: p.name, seq: p.seq, topology: p.topology, features: feats };
  }
  // The enzymes the menu is asking for, by name, for SeqViz to mark.
  function shownEnzymeNames() {
    var seen = {}, out = [];
    shownSites().forEach(function (h) {
      if (seen[h.name]) return;
      seen[h.name] = true; out.push(h.name);
    });
    return out;
  }
  // The Frame menu, as the reading frames SeqViz translates.
  /* Amino acids under every coding feature, which is the thing you are
     really reading a CDS for: whether the fusion is in frame, and where the
     stop actually falls. Having to pick the right frame off a menu first
     means knowing the answer before you can see it.

     Only features that do not cross the origin, because a translation that
     wraps has no single span to hand the viewer, and only the first dozen —
     a plasmid annotated with thirty genes would otherwise be a wall of
     letters with the bases lost somewhere inside it.

     The Frame menu still works and sits on top of this: it is for reading a
     stretch that nobody has annotated yet. */
  function cdsTranslations(p) {
    if (!plOpts.cds) return [];
    return (p.features || []).filter(function (f) {
      return /^(cds|gene)$/i.test(f.type) && !P.wraps(f) && P.featureLen(f, p.seq.length) >= 3;
    }).slice(0, 12).map(function (f) {
      return { start: f.start, end: f.end, direction: f.strand === -1 ? -1 : 1 };
    });
  }
  function shownTranslations(p) {
    var fs = frameSpec(p);
    var out = cdsTranslations(p);
    return fs ? out.concat([{ start: fs.from, end: fs.to, direction: fs.strand }]) : out;
  }
  function seqViewOpts(p) {
    return { enzymes: shownEnzymeNames(), search: plOpts.find || '', translations: shownTranslations(p),
      primers: primerRowsFor(primerGlyphs(p)) };
  }

  /* ---- primers, drawn as primers ----

     An annotated primer used to be one more ribbon under the sequence, the
     same as a promoter. It is drawn now as what it is: its own bases in a
     box against the strand it anneals to, with an arrow at the 3' end, and
     any 5' tail that does not anneal lifted clear of the sequence — so a
     primer that adds a site or an overlap shows which of its bases are on
     the template and which are along for the ride.

     SeqViz has primer rows but draws only a blank bar in them, with no bases
     and no idea of a tail. So it is asked for the room and nothing else: each
     primer is handed over three times, which stacks into a band three rows
     deep beside the right strand, its own bars are hidden in the stylesheet,
     and the primer is painted into that band here. The paint goes with every
     redraw, like the caret, so it is put back whenever the rows change. */
  var GLYPH_ROWS = 3, GLYPH_ROW_H = 16;
  var plGlyphs = [];
  function reverseStr(x) { return x.split('').reverse().join(''); }
  /* What the lab's list says about a primer, by its sequence. A primer that
     has only been designed, or ordered and not yet delivered, anneals just
     as well on paper as one in the freezer — which is the trouble: a plan
     gets laid around a primer nobody can pipette tomorrow. The map draws
     those pale and dashed, so the map itself says what can be used today.

     A primer the list has never heard of is not shaded: unknown is not the
     same as unavailable, and shading it would cry wolf. */
  var PL_PENDING = { designed: 'designed', ordered: 'ordered', requested: 'requested', ordering: 'on order',
    'in design': 'in design', pending: 'pending', planned: 'planned' };
  function primerStock() {
    var out = {};
    try {
      ((window.PrimerStore && window.PrimerStore.flat()) || []).forEach(function (r) {
        var seq = P.clean(r && r.seq);
        if (seq && out[seq] == null) out[seq] = String((r && r.status) || '');
      });
    } catch (e) { /* no list to read: nothing is shaded */ }
    return out;
  }
  function pendingWord(status) {
    return PL_PENDING[String(status || '').trim().toLowerCase()] || '';
  }
  function primerGlyphs(p) {
    var len = p.seq.length, binds = primerBindings(p), out = [], stock = primerStock();
    p.features.forEach(function (f, fi) {
      if (f.type !== 'primer_bind' || f.strand === 0 || f.end <= f.start) return;   // across the origin stays a ribbon
      /* The attached primer this annotation is, if it still is one: the
         same name, strand and 3' end. Where it lies is then taken from the
         primer, not from the annotation — an annotation made before
         mismatches were bridged covers only the 3' part. */
      var hit = null, hitPr = null, fwd = f.strand === 1;
      binds.forEach(function (b) {
        b.hits.forEach(function (h) {
          if (h.strand !== f.strand || (fwd ? h.end !== f.end : h.start !== f.start)) return;
          if (!hit || b.primer.name === f.name) { hit = h; hitPr = b.primer; }
        });
      });
      var a0 = hit ? hit.start : f.start, a1 = hit ? hit.end : f.end;
      if (a1 <= a0) { a0 = f.start; a1 = f.end; hit = null; }
      // The tail, from the primer if it is still attached, else from the note
      // the annotation was given — which is what survives a GenBank file.
      var tail = P.clean(hit ? hit.tail : ((/tail not annealed:\s*([A-Za-z]+)/.exec(f.note || '') || [])[1] || ''));
      var from = fwd ? Math.max(0, a0 - tail.length) : a0;
      var to = fwd ? a1 : Math.min(len, a1 + tail.length);
      /* Left to right as it lies on the page: the primer's own bases, so a
         mismatched one shows what the primer has there. A forward primer
         reads 5'→3' that way, tail first. A reverse one lies on the bottom
         strand, so it reads 3'→5': its bases backwards, then its tail. */
      var own = hit ? hit.anneal : (fwd ? p.seq.slice(a0, a1) : P.revcomp(p.seq.slice(a0, a1)));
      var shown = fwd ? tail.slice(tail.length - (a0 - from)) + own
        : reverseStr(own) + reverseStr(tail).slice(0, to - a1);
      var mm = {};
      (hit ? hit.mismatches : []).forEach(function (pos) { mm[pos] = true; });
      var waiting = hitPr ? pendingWord(stock[P.clean(hitPr.seq)]) : '';
      out.push({ feature: fi, name: f.name, from: from, to: to, a0: a0, a1: a1, dir: f.strand, mm: mm,
        shown: shown.toLowerCase(), waiting: waiting });
    });
    plGlyphs = out;
    return out;
  }
  function primerRowsFor(glyphs) {
    var out = [];
    glyphs.forEach(function (d, i) {
      for (var k = 0; k < GLYPH_ROWS; k++) out.push({ name: 'plp-' + i + '-' + k, start: d.from, end: d.to, direction: d.dir });
    });
    return out;
  }
  // The sequence view's features: everything but what is drawn as a primer.
  function seqPayload(p) {
    var drawn = {};
    primerGlyphs(p).forEach(function (d) { drawn[d.feature] = true; });
    return { name: p.name, seq: p.seq, topology: p.topology,
      features: p.features.filter(function (f, n) { return !drawn[n]; }) };
  }
  function svgEl(tag, attrs, text) {
    var el = document.createElementNS('http://www.w3.org/2000/svg', tag);
    Object.keys(attrs || {}).forEach(function (k) { el.setAttribute(k, attrs[k]); });
    if (text != null) el.textContent = text;
    return el;
  }
  function paintPrimers() {
    var host = document.getElementById('pl-seq-map');
    if (!host) return;
    stopWatchingRows();
    Array.prototype.forEach.call(host.querySelectorAll('.pl-primer-glyph'), function (x) { x.remove(); });
    var rows = plGlyphs.length ? seqRows() : null;
    if (rows) {
      var seq = edSeq();
      rows.blocks.forEach(function (block) {
        var text = block.querySelector('text.la-vz-seq');
        var index = parseInt(String(block.id).replace(/^\D*/, ''), 10);
        if (!text || !isFinite(index)) return;
        var first = index * rows.per, count = text.textContent.length;
        // The same check the caret makes: draw nothing against bases that
        // are not the ones this row is thought to hold.
        if (seq.substr(first, count) !== text.textContent) return;
        var spans = text.querySelectorAll('tspan');
        var cw = spans.length > 1 ? parseFloat(spans[1].getAttribute('x')) - parseFloat(spans[0].getAttribute('x'))
          : parseFloat(block.getAttribute('width')) / rows.per;
        if (!(cw > 0)) return;
        plGlyphs.forEach(function (d, i) {
          if (d.to <= first || d.from >= first + count) return;
          var bars = block.querySelectorAll('g[id^="primerplp-' + i + '-"]');
          if (!bars.length) return;
          var top = Infinity;
          Array.prototype.forEach.call(bars, function (bar) {
            var m = bar.getCTM && bar.getCTM();
            if (m) top = Math.min(top, m.f);
          });
          if (!isFinite(top)) return;
          block.appendChild(primerGlyph(d, first, count, cw, top - 1));
        });
      });
    }
    watchRows(host);
  }
  /* One primer's share of one row. `top` is the top of its band; the side
     of the band nearest the sequence is the bottom for a forward primer and
     the top for a reverse one, and everything is laid out from that side. */
  function primerGlyph(d, first, count, cw, top) {
    var fwd = d.dir === 1, band = GLYPH_ROWS * GLYPH_ROW_H, boxH = 19, lift = 9;
    var near = fwd ? top + band - boxH - 2 : top + 2;          // the annealed box
    var far = fwd ? near - lift : near + lift;                 // the tail's box
    var lo = Math.max(d.from, first), hi = Math.min(d.to, first + count);
    function x(pos) { return (pos - first) * cw; }
    var gEl = svgEl('g', { 'class': 'pl-primer-glyph' + (fwd ? '' : ' rev') + (d.waiting ? ' waiting' : ''),
      'data-a0': d.a0, 'data-a1': d.a1 });
    gEl.appendChild(svgEl('title', {}, d.name + (d.waiting ? ' — ' + d.waiting + ', not in the freezer yet' : '')));

    // the tail: the part of the footprint outside the annealed stretch
    var t0 = fwd ? lo : Math.max(lo, d.a1), t1 = fwd ? Math.min(hi, d.a0) : hi;
    if (t1 > t0) gEl.appendChild(svgEl('rect', { 'class': 'pl-primer-tail', x: x(t0), y: far, width: x(t1) - x(t0), height: boxH }));

    var b0 = Math.max(lo, d.a0), b1 = Math.min(hi, d.a1);
    if (b1 > b0) {
      var l = x(b0), r = x(b1), w = r - l, y0 = near, y1 = near + boxH, path;
      var tip = fwd ? d.a1 <= first + count : d.a0 >= first;     // is the 3' end on this row?
      if (tip && w > 30 && fwd) {
        path = 'M' + l + ' ' + y0 + ' L' + (r - 22) + ' ' + y0 + ' L' + (r - 28) + ' ' + (y0 - 7) + ' L' + (r - 11) + ' ' + (y0 - 7) +
          ' L' + r + ' ' + (y0 + 5) + ' L' + r + ' ' + y1 + ' L' + l + ' ' + y1 + ' Z';
      } else if (tip && w > 30) {
        path = 'M' + l + ' ' + y0 + ' L' + r + ' ' + y0 + ' L' + r + ' ' + y1 + ' L' + (l + 22) + ' ' + y1 + ' L' + (l + 28) + ' ' + (y1 + 7) +
          ' L' + (l + 11) + ' ' + (y1 + 7) + ' L' + l + ' ' + (y1 - 5) + ' Z';
      } else {
        path = 'M' + l + ' ' + y0 + ' L' + r + ' ' + y0 + ' L' + r + ' ' + y1 + ' L' + l + ' ' + y1 + ' Z';
      }
      gEl.appendChild(svgEl('path', { 'class': 'pl-primer-body', d: path }));
      // the name, once, on the row where the annealed stretch begins
      if (d.a0 >= first) {
        var label = d.name + (d.waiting ? ' · ' + d.waiting : '');
        var name = label.length > 34 ? label.slice(0, 33) + '…' : label;
        var lw = name.length * 6.4 + 14, total = count * cw;
        var cx = Math.max(lw / 2, Math.min(total - lw / 2, (l + r) / 2));
        var ly = fwd ? top + 1 : top + band - 15;
        gEl.appendChild(svgEl('rect', { 'class': 'pl-primer-tag', x: cx - lw / 2, y: ly, width: lw, height: 14, rx: 7 }));
        gEl.appendChild(svgEl('text', { 'class': 'pl-primer-name', x: cx, y: ly + 7.5, 'text-anchor': 'middle', 'dominant-baseline': 'central' }, name));
      }
    }
    // the bases, each over the base it pairs with (or would)
    function letters(a, b, y) {
      if (b <= a) return;
      var xs = [];
      for (var pos = a; pos < b; pos++) xs.push((x(pos) + cw / 2).toFixed(2));
      gEl.appendChild(svgEl('text', { 'class': 'pl-primer-bases', x: xs.join(' '), y: y + boxH / 2 + 0.5,
        'text-anchor': 'middle', 'dominant-baseline': 'central' }, d.shown.slice(a - d.from, b - d.from)));
    }
    letters(t0, t1, far);
    /* A base that disagrees with the template is lifted out of the box, to
       where the tail sits, and the bases either side of it stay down: the
       primer is annealed on both sides of a mismatch, and only the mismatch
       itself is not paired. */
    var run = b0;
    for (var pos = b0; pos <= b1; pos++) {
      if (pos < b1 && !(d.mm && d.mm[pos])) continue;
      letters(run, pos, near);
      if (pos < b1) {
        gEl.appendChild(svgEl('rect', { 'class': 'pl-primer-gap', x: x(pos), y: near - 1.5, width: cw, height: boxH + 3 }));
        gEl.appendChild(svgEl('rect', { 'class': 'pl-primer-tail pl-primer-mm', x: x(pos), y: far, width: cw, height: boxH }));
        letters(pos, pos + 1, far);
      }
      run = pos + 1;
    }
    return gEl;
  }
  /* SeqViz only keeps the rows that are on screen, and makes new ones as the
     view scrolls, so the paint has to follow it. Watching is paused while
     painting, or the paint would be the change that asks for a paint. */
  var plRowWatch = null, plGlyphTimer = null;
  function stopWatchingRows() { if (plRowWatch) { plRowWatch.disconnect(); plRowWatch = null; } }
  function watchRows(host) {
    if (typeof MutationObserver !== 'function') return;
    plRowWatch = new MutationObserver(function (list) {
      var ours = list.every(function (m) {
        return Array.prototype.every.call(m.addedNodes, isOurs) && Array.prototype.every.call(m.removedNodes, isOurs);
      });
      if (!ours) schedulePrimerPaint();
    });
    plRowWatch.observe(host, { childList: true, subtree: true });
  }
  function isOurs(n) {
    var c = n.nodeType === 1 && n.getAttribute('class') || '';
    return /pl-primer-glyph|pl-seqcaret/.test(c);
  }
  function schedulePrimerPaint() {
    clearTimeout(plGlyphTimer);
    plGlyphTimer = setTimeout(paintPrimers, 30);
  }
  function mountMap(p) {
    unmountMap();
    if (!p.seq.length || !VV) return;
    var payload = mapPayload(p);
    function put(id, view, extra) {
      var el = document.getElementById(id);
      if (!el) return null;
      try {
        return VV.createViewer(el, payload, Object.assign(
          { view: view, log: false, onSelect: onMapSelect }, extra || {}));
      } catch (e) {
        el.innerHTML = '<div class="ln-pl-maperr">' + esc('This could not be drawn: ' + e.message) + '</div>';
        return null;
      }
    }
    plMap = put('pl-map', 'circular');
    payload = seqPayload(p);
    plSeqMap = put('pl-seq-map', 'linear', seqViewOpts(p));
    paintCaret();
    schedulePrimerPaint();
  }
  // The ring alone, when its view is brought to the front.
  function mountRing(p) {
    if (plMap) { try { plMap.destroy(); } catch (e) {} plMap = null; }
    var el = document.getElementById('pl-map');
    if (!el || !VV || !p.seq.length) return;
    try {
      plMap = VV.createViewer(el, mapPayload(p), { view: 'circular', log: false, onSelect: onMapSelect });
    } catch (e) {
      el.innerHTML = '<div class="ln-pl-maperr">' + esc('This could not be drawn: ' + e.message) + '</div>';
    }
  }
  // The sequence view alone, after the panel around it was rebuilt.
  function mountSeqMap() {
    var it = rec(); if (!it) return;
    if (plSeqMap) { try { plSeqMap.destroy(); } catch (e) {} plSeqMap = null; }
    var el = document.getElementById('pl-seq-map');
    if (!el || !VV) return;
    var p = asPlasmid(it);
    if (!p.seq.length) return;
    try {
      plSeqMap = VV.createViewer(el, seqPayload(p), Object.assign(
        { view: 'linear', log: false, onSelect: onMapSelect }, seqViewOpts(p)));
    } catch (e) {
      el.innerHTML = '<div class="ln-pl-maperr">' + esc('The sequence could not be drawn: ' + e.message) + '</div>';
    }
    paintCaret();
    schedulePrimerPaint();
  }
  /* After an edit: the bases have changed but the panel has not, so the
     viewer is handed the new sequence rather than being rebuilt — a remount
     on every keystroke would be both slow and jumpy. The caret is drawn into
     the SVG, so it goes with the redraw and has to be put back. */
  function refreshSeqMap() {
    var it = rec(); if (!it) return;
    var p = asPlasmid(it);
    if (!plSeqMap) { mountSeqMap(); return; }
    try { plSeqMap.update(seqPayload(p)); } catch (e) {}
    try { plSeqMap.setOptions(seqViewOpts(p)); } catch (e) {}
    paintCaret();
    schedulePrimerPaint();
  }
  // Marking a different set of enzymes, searching, or changing the frame.
  function seqMapOptions() {
    var it = rec(); if (!it || !plSeqMap) return;
    try { plSeqMap.setOptions(seqViewOpts(asPlasmid(it))); } catch (e) {}
    paintSelection();
    schedulePrimerPaint();
  }
  /* After an edit the sequence has changed but the page has not, so the map is
     handed the new sequence instead of being torn down and rebuilt. When there
     is no map there is nothing to refresh: a plasmid that started empty has no
     map at all, and gains one the next time the whole page is drawn, which is
     what it did before SeqViz as well. */
  function refreshMap(p) {
    if (plMap) { try { plMap.update(mapPayload(p)); } catch (e) {} }
  }
  /* SeqViz reports a selection as 0-based half-open coordinates, which is the
     convention js/plasmid.js already uses, so nothing is translated on the
     way in. The line under the map is written by vector-viewer, which knows
     how to print a selection that runs across the origin; the editor's own
     selection is a plain { start, end } and cannot hold one of those, so for
     a wrapping selection it is left where it was. */
  function onMapSelect(d) {
    var line = document.getElementById('pl-map-selection');
    if (line) line.textContent = VV.formatSelection(d);
    if (!d.length || d.crossesOrigin) return;
    var end = d.end === 0 ? edLen() : d.end;
    if (end <= d.start) return;
    plSel = { start: d.start, end: end };
    plAnchor = d.start; plCaret = end; plNote = '';
    paintSelection();
  }

  function statsHtml(p, it) {
    var len = p.seq.length;
    if (!len) return '<span class="ln-pl-stat warn">No sequence yet — import a file or paste one below</span>';
    return [
      ['Length', len.toLocaleString() + ' bp'],
      ['Topology', p.topology === 'circular' ? 'Circular' : 'Linear'],
      ['GC', P.gc(p.seq).toFixed(1) + '%'],
      ['Mass', (P.molWeight(p.seq, p.topology) / 1e6).toFixed(2) + ' MDa'],
      ['Features', String(p.features.length)]
    ].map(function (s) { return '<span class="ln-pl-stat"><em>' + s[0] + '</em>' + s[1] + '</span>'; }).join('');
  }

  var KITS = ['QIAprep Spin Miniprep', 'QIAGEN Plasmid Midi', 'QIAGEN Plasmid Maxi', 'Monarch Miniprep (NEB)',
    'ZymoPURE II Midiprep', 'NucleoSpin Plasmid (Macherey-Nagel)', 'PureLink HiPure Midiprep', 'Home-made alkaline lysis'];
  function metaHtml(it) {
    var stocks = (getInventory().stocks || []).filter(function (s) { return s.serial; });
    function row(id, label, value, hint) {
      return '<div class="ln-form-row"><label>' + label + '</label><input id="' + id + '" value="' + esc(value || '') + '"' +
        (hint ? ' placeholder="' + esc(hint) + '"' : '') + '></div>';
    }
    /* The same page serves plasmids, cDNAs, genes and DNA blocks. Only the identity
       block differs: a gene has a species and an accession where a plasmid
       has a backbone and a resistance. Everything below — preparation,
       storage, the maps, the tools — is the same question whatever the
       record is. */
    var kind = it.kind || 'plasmid';
    var identity;
    if (kind === 'gene') {
      identity = row('pl-name', 'Gene', it.name, 'e.g. ATP7B') +
        '<div class="ln-form-grid">' + row('pl-species', 'Species', it.species, 'e.g. Homo sapiens') +
          row('pl-accession', 'Accession', it.accession, 'e.g. NM_000053.4') + '</div>' +
        '<div class="ln-form-grid">' + row('pl-locus', 'Locus', it.locus, 'e.g. 13q14.3') +
          row('pl-source', 'Source', it.source, 'e.g. Ensembl, or a collaborator') + '</div>';
    } else if (kind === 'block') {
      identity = row('pl-name', 'DNA block name', it.name, 'e.g. gBlock HK022 attB') +
        '<div class="ln-form-grid">' + row('pl-insert', 'Carries', it.insert, 'e.g. attB site with homology arms') +
          row('pl-source', 'Supplier / order', it.source, 'e.g. IDT gBlock, order 12345') + '</div>';
    } else if (kind === 'cdna') {
      identity = row('pl-name', 'cDNA name', it.name, 'e.g. ATP7B cDNA') +
        '<div class="ln-form-grid">' + row('pl-insert', 'Gene / insert', it.insert, 'e.g. ATP7B CDS') +
          row('pl-species', 'Species', it.species, 'e.g. Homo sapiens') + '</div>' +
        '<div class="ln-form-grid">' + row('pl-accession', 'Accession', it.accession, 'e.g. NM_000053.4') +
          row('pl-backbone', 'In vector', it.backbone, 'e.g. pDONR221') + '</div>';
    } else {
      identity = row('pl-name', 'Plasmid name', it.name, 'e.g. pLenti-CMV-GFP') +
        '<div class="ln-form-grid">' + row('pl-backbone', 'Backbone', it.backbone, 'e.g. pUC19') +
          row('pl-insert', 'Insert', it.insert, 'e.g. HK022 integrase CDS') + '</div>';
    }
    return '<div class="ln-pl-meta">' +
      '<div class="ln-form-section">Identity</div>' + identity +
      '<div class="ln-form-grid">' +
        (kind === 'plasmid' ? row('pl-resistance', 'Resistance', it.resistance, 'e.g. AmpR') : '') +
        '<div class="ln-form-row"><label>Topology</label><select id="pl-topology">' +
          ['circular', 'linear'].map(function (t) { return '<option value="' + t + '"' + (it.topology === t || (t === 'circular' && !it.topology) ? ' selected' : '') + '>' + t.charAt(0).toUpperCase() + t.slice(1) + '</option>'; }).join('') +
        '</select></div></div>' +

      '<div class="ln-form-section">Preparation</div>' +
      /* A row of its own: the number and its unit together need more width
         than half of this panel, and a concentration shown as "1" where 1.3
         is stored is worse than the text box it replaced. */
      concRow(it.conc) +
      '<div class="ln-form-row"><label>Extraction kit</label><input id="pl-kit" list="pl-kit-list" value="' + esc(it.kit || '') + '" placeholder="e.g. QIAprep Spin Miniprep">' +
        '<datalist id="pl-kit-list">' + KITS.map(function (k) { return '<option value="' + esc(k) + '">'; }).join('') + '</datalist></div>' +
      '<div class="ln-form-grid">' +
        '<div class="ln-form-row"><label>Source glycerol stock</label><input id="pl-stock" list="pl-stock-list" value="' + esc(it.stock || '') + '" placeholder="e.g. GS-0007">' +
          '<datalist id="pl-stock-list">' + stocks.map(function (s) { return '<option value="' + esc(s.serial) + '">' + esc(s.description || '') + '</option>'; }).join('') + '</datalist>' +
          (it.stock ? stockNote(it.stock) : '') + '</div>' +
        '<div class="ln-form-row"><label>Owner</label>' + userSelect('pl-owner', it.owner || (currentUser() ? currentUser().name : '')) + '</div></div>' +

      '<div class="ln-form-section">Storage</div>' +
      '<div class="ln-form-grid">' + row('pl-freezer', 'Freezer', it.freezer, 'e.g. Freezer A') +
        '<div class="ln-form-row"><label>Box</label><input id="pl-box" list="ln-box-list" value="' + esc(it.box || '') + '" placeholder="e.g. Plasmid Box 1">' +
          (it.box ? '<div class="hint"><a href="#" onclick="openBoxByName(\'' + esc(it.box).replace(/'/g, "\\'") + '\',\'plasmids\');return false;">Open box map ▦</a></div>' : '') + '</div></div>' +
      '<div class="ln-form-grid">' + row('pl-position', 'Position', it.position, 'e.g. A3') +
        row('pl-location', 'Other location detail', it.location, 'optional') + '</div>' +
      '<datalist id="ln-box-list">' + (window.boxIndex ? boxIndex().filter(function (b) { return !b.cat || b.cat === 'plasmids'; }).map(function (b) { return '<option value="' + esc(b.name) + '">'; }).join('') : '') + '</datalist>' +

      '<div class="ln-form-section">Reference</div>' +
      row('pl-mapLink', 'Map link', it.mapLink, 'https://… (Addgene, Benchling, SnapGene)') +
      '<div class="ln-form-row"><label>Notes</label><textarea id="pl-notes">' + esc(it.notes || '') + '</textarea></div>' +
      '</div>';
  }
  /* The concentration is a number and a unit, not a sentence. It was one
     text box, and what came out of it was "350" as often as "350 ng/µL" —
     which reads fine on the page and is useless to anything that has to
     calculate with it, the transfection planner above all. A value that was
     saved before this, or typed as something other than a number, is kept
     exactly as it is until somebody puts a number in the box. */
  function concRow(value) {
    var units = window.CONC_UNITS || ['ng/µL'];
    var p = window.parseConc ? window.parseConc(value) : null;
    var unit = (p && p.unit) || units[0];
    var keep = !p && value ? value : '';
    return '<div class="ln-form-row"><label>Concentration</label><div class="pl-conc-pair">' +
      '<input type="number" id="pl-conc" min="0" step="any" value="' + esc(p ? String(p.n) : '') + '"' +
        (keep ? ' data-raw="' + esc(keep) + '"' : '') + ' placeholder="e.g. 285">' +
      '<select id="pl-conc-unit">' + units.map(function (u) {
        return '<option value="' + esc(u) + '"' + (u === unit ? ' selected' : '') + '>' + esc(u) + '</option>';
      }).join('') + '</select></div>' +
      (keep ? '<div class="hint">Saved as “' + esc(keep) + '”, which is not a number. Type one to replace it.</div>'
            : (p && p.assumed ? '<div class="hint">Recorded without a unit; it will be saved as ' + esc(unit) + '.</div>' : '')) +
      '</div>';
  }
  function stockNote(serial) {
    var s = (getInventory().stocks || []).filter(function (x) { return String(x.serial || '').toLowerCase() === String(serial).toLowerCase(); })[0];
    if (!s) return '<div class="hint">No glycerol stock with this serial yet.</div>';
    return '<div class="hint">' + esc(s.description || '') + (s.box ? ' · ' + esc(s.box) + ' ' + esc(s.position || '') : '') + '</div>';
  }

  // ---------- features ----------
  function featuresHtml(p) {
    var len = p.seq.length;
    var rows = P.sortFeatures(p.features, len).map(function (f) {
      var i = p.features.indexOf(f);
      return '<tr><td><span class="pl-swatch" style="background:' + esc(f.color) + '"></span>' + esc(f.name) + '</td>' +
        '<td>' + esc(f.type) + '</td>' +
        '<td class="ln-nowrap">' + (f.start + 1) + '–' + f.end + (P.wraps(f) ? ' <em>(crosses origin)</em>' : '') + '</td>' +
        '<td class="ln-nowrap">' + P.featureLen(f, len) + ' bp</td>' +
        '<td>' + (f.strand === -1 ? '← reverse' : f.strand === 0 ? '—' : '→ forward') + '</td>' +
        '<td class="ln-row-actions"><button class="ln-icon-btn" onclick="plFeatureModal(' + i + ')">✎</button>' +
        '<button class="ln-icon-btn danger" onclick="plDeleteFeature(' + i + ')">✕</button></td></tr>';
    }).join('');
    return '<div class="ln-pl-panel" id="pl-features"><div class="ln-pl-panel-head"><h3>Features <span>' + p.features.length + '</span></h3>' +
      '<div class="ln-header-actions">' +
        '<button class="ln-add-btn ghost" onclick="openAnnotate()">✨ Annotate</button>' +
        '<button class="ln-add-btn ghost" onclick="openOrfs()">Find ORFs</button>' +
        '<button class="ln-add-btn ghost" onclick="plFeatureModal(-1)">+ Add feature</button></div></div>' +
      (p.features.length ? '<div style="overflow-x:auto;"><table class="ln-table"><thead><tr><th>Name</th><th>Type</th><th>Position</th><th>Length</th><th>Strand</th><th class="ln-row-actions">Actions</th></tr></thead><tbody>' + rows + '</tbody></table></div>'
        : '<div class="ln-empty" style="padding:1rem 0;">No features yet. Import a GenBank or SnapGene file to bring its annotations in, or add one by hand.</div>') +
      '</div>';
  }
  var FEATURE_TYPES = ['CDS', 'gene', 'promoter', 'terminator', 'rep_origin', 'primer_bind', 'protein_bind',
    'regulatory', 'polyA_signal', 'LTR', 'sig_peptide', 'misc_RNA', 'intron', 'exon', 'enhancer', 'RBS',
    'repeat_region', 'tag', 'misc_feature'];
  function plFeatureModal(index) {
    var it = rec(); if (!it) return;
    var p = asPlasmid(it), len = p.seq.length;
    if (!len) { alert('Add a sequence before adding features.'); return; }
    var f = index >= 0 ? p.features[index] : null;
    var start = f ? f.start + 1 : (plSel ? plSel.start + 1 : 1);
    var end = f ? f.end : (plSel ? plSel.end : Math.min(len, 100));
    document.getElementById('ln-modal-content').innerHTML =
      '<button class="ln-close-btn" onclick="closeModal()">×</button><h3>' + (f ? 'Edit' : 'Add') + ' feature</h3>' +
      '<div class="ln-form-row"><label>Name</label><input id="f-name" value="' + esc(f ? f.name : '') + '" placeholder="e.g. AmpR"></div>' +
      '<div class="ln-form-grid">' +
        '<div class="ln-form-row"><label>Type</label><input id="f-type" list="f-type-list" oninput="plTypeColor()" value="' + esc(f ? f.type : 'misc_feature') + '">' +
          '<datalist id="f-type-list">' + FEATURE_TYPES.map(function (t) { return '<option value="' + t + '">'; }).join('') + '</datalist></div>' +
        '<div class="ln-form-row"><label>Strand</label><select id="f-strand">' +
          [[1, 'Forward →'], [-1, 'Reverse ←'], [0, 'Neither']].map(function (s) { return '<option value="' + s[0] + '"' + (f && f.strand === s[0] ? ' selected' : '') + '>' + s[1] + '</option>'; }).join('') +
        '</select></div></div>' +
      '<div class="ln-form-grid">' +
        '<div class="ln-form-row"><label>Start (first base)</label><input type="number" id="f-start" min="1" max="' + len + '" value="' + start + '"></div>' +
        '<div class="ln-form-row"><label>End (last base)</label><input type="number" id="f-end" min="1" max="' + len + '" value="' + end + '"></div></div>' +
      '<div class="hint" style="margin:-.4rem 0 .8rem;">Positions count from 1 and include both ends. On a circular plasmid an end before the start means the feature crosses the origin.</div>' +
      '<div class="ln-form-grid">' +
        '<div class="ln-form-row"><label>Colour</label><input type="color" id="f-color" onchange="this.dataset.auto=\'0\'"' +
          ' data-auto="' + (!f || f.color === P.colorFor(f.type) ? '1' : '0') + '" value="' + esc(f ? f.color : P.colorFor('misc_feature')) + '"></div>' +
        '<div class="ln-form-row"><label>Note</label><input id="f-note" value="' + esc(f ? f.note : '') + '"></div></div>' +
      '<div class="ln-modal-actions"><button class="ln-modal-cancel" onclick="closeModal()">Cancel</button>' +
      '<button class="ln-modal-save" onclick="plSaveFeature(' + index + ')">' + (f ? 'Save feature' : 'Add feature') + '</button></div>';
    document.getElementById('ln-modal-bg').classList.add('open');
  }
  /* The colour follows the type until someone picks one themselves. */
  function plTypeColor() {
    var col = document.getElementById('f-color');
    if (col && col.dataset.auto !== '0') col.value = P.colorFor(g('f-type') || 'misc_feature');
  }
  function plSaveFeature(index) {
    var it = rec(); if (!it) return;
    var len = P.clean(it.seq || '').length;
    var name = g('f-name');
    if (!name) { alert('Please give the feature a name.'); return; }
    var start = Math.round(Number(document.getElementById('f-start').value)) - 1;
    var end = Math.round(Number(document.getElementById('f-end').value));
    var f = P.normFeature({ name: name, type: g('f-type') || 'misc_feature', start: start, end: end,
      strand: Number(document.getElementById('f-strand').value), color: document.getElementById('f-color').value,
      note: g('f-note') }, len);
    if (!f) { alert('Those positions are not inside this plasmid.'); return; }
    var features = (it.features || []).slice();
    if (index >= 0) features[index] = f; else features.push(f);
    it.features = features;
    closeModal(); markPlDirty(); renderPlasmid();
  }
  function plDeleteFeature(index) {
    var it = rec(); if (!it) return;
    var f = (it.features || [])[index];
    if (!f || !confirm('Remove the feature “' + f.name + '”?')) return;
    it.features = it.features.filter(function (x, i) { return i !== index; });
    markPlDirty(); renderPlasmid();
  }

  // ---------- the sequence editor ----------
  /* The sequence is a grid of monospace cells, so every position is worked out
     from the character width rather than from one span per base. Each block of
     bases shows, from the top: the enzymes cutting there, the two strands, and
     a ribbon per feature. The caret and the selection are ours, not the
     browser's, which keeps typing, clicking and the feature coordinates in
     step. */
  var plCaret = 0;          // 0..len, sitting before the base at this index
  var plAnchor = 0;         // where a drag or shift-select started
  var plSites = [];         // restriction sites, recomputed when typing pauses
  var plUndo = [], plRedo = [];
  var plSitesTimer = null, plPanelTimer = null, plNote = '';

  function edLen() { var it = rec(); return it ? P.clean(it.seq || '').length : 0; }
  function edSeq() { var it = rec(); return it ? P.clean(it.seq || '') : ''; }
  function clampPos(x) { return Math.max(0, Math.min(edLen(), Math.round(x))); }

  function recomputeSites() {
    var it = rec();
    if (!it) { plSites = []; return; }
    plSites = P.findSites(P.clean(it.seq || ''), it.topology === 'linear' ? 'linear' : 'circular');
  }
  function scheduleSites() {
    clearTimeout(plSitesTimer);
    plSitesTimer = setTimeout(function () { recomputeSites(); seqMapOptions(); }, 220);
  }
  // The maps, figures and feature table cost more to draw, so they follow once
  // typing stops rather than on every keystroke.
  function schedulePanels() {
    clearTimeout(plPanelTimer);
    plPanelTimer = setTimeout(function () {
      var it = rec(); if (!it) return;
      var p = asPlasmid(it);
      var stats = document.querySelector('.ln-pl-stats');
      if (stats) stats.innerHTML = statsHtml(p, it);
      refreshMap(p);
      var feats = document.getElementById('pl-features');
      if (feats) feats.outerHTML = featuresHtml(p);
    }, 400);
  }

  function pushUndo() {
    var it = rec(); if (!it) return;
    plUndo.push({ seq: it.seq || '', features: JSON.parse(JSON.stringify(it.features || [])), caret: plCaret });
    if (plUndo.length > 40) plUndo.shift();
    plRedo.length = 0;
  }
  function restore(stack, other) {
    var it = rec(), snap = stack.pop();
    if (!it || !snap) return;
    dropEditBurst();
    other.push({ seq: it.seq || '', features: JSON.parse(JSON.stringify(it.features || [])), caret: plCaret });
    it.seq = snap.seq; it.features = snap.features;
    plCaret = clampPos(snap.caret); plSel = null; plNote = '';
    markPlDirty(); recomputeSites(); renderSequenceOnly(); schedulePanels();
  }

  /* One edit: take out `del` bases at `pos` and put `ins` in their place. The
     features move with it; any that lose every base are reported. */
  function edEdit(pos, del, ins) {
    var it = rec(); if (!it) return;
    ins = P.clean(ins);
    if (!del && !ins) return;
    var len = edLen();
    pos = Math.max(0, Math.min(len, pos));
    del = Math.max(0, Math.min(len - pos, del));
    beginEditBurst(it);
    pushUndo();
    var r = P.applyEdit(asPlasmid(it), { pos: pos, del: del, ins: ins });
    it.seq = r.seq; it.features = r.features;
    plNote = r.dropped.length ? r.dropped.length + ' feature(s) removed: ' + r.dropped.slice(0, 3).join(', ') : '';
    plCaret = pos + ins.length; plSel = null;
    markPlDirty(); scheduleSites(); refreshSeqMap(); paintSelection(); schedulePanels();
    scheduleEditConfirm();
  }
  function edDeleteSelection() {
    if (!plSel) return false;
    edEdit(plSel.start, plSel.end - plSel.start, '');
    return true;
  }

  /* ---- an edit has to be approved before it stands ----
     A key pressed by accident while the editor had focus used to change the
     sequence with nothing said about it, and a plasmid is not something you
     want quietly one base different from what you think it is.

     Approval is asked once per burst of typing rather than once per
     keystroke: pasting or typing a 300 base insert should not mean 300
     dialogs. The edit is applied as it is typed, so the editor still behaves
     like an editor, and the question comes once typing stops — which for the
     single stray keypress this exists to catch is straight away. Cancel puts
     the sequence and the features back exactly as they were before the burst
     began, including the undo stack.

     A click in the sequence ends a burst early, so two edits in different
     places are never described as one edit spanning everything between. */
  var plEditBurst = null, plEditTimer = null, plEditPending = null;
  var EDIT_SETTLE_MS = 700;

  function beginEditBurst(it) {
    if (plEditBurst) return;
    plEditBurst = { seq: P.clean(it.seq || ''),
      features: JSON.parse(JSON.stringify(it.features || [])),
      caret: plCaret, undoDepth: plUndo.length };
  }
  function scheduleEditConfirm() {
    clearTimeout(plEditTimer);
    plEditTimer = setTimeout(askEditConfirm, EDIT_SETTLE_MS);
  }
  function flushEditConfirm() {
    if (!plEditBurst) return;
    clearTimeout(plEditTimer);
    askEditConfirm();
  }
  // Undo and redo do not go through edEdit, so a burst waiting to be asked
  // about would describe a sequence that no longer exists.
  function dropEditBurst() {
    clearTimeout(plEditTimer);
    plEditBurst = null;
  }

  /* What actually changed, whatever order the keystrokes arrived in: the
     bases both versions share at each end are not part of the edit. */
  function diffSeq(before, after) {
    var max = Math.min(before.length, after.length), a = 0, b = 0;
    while (a < max && before.charAt(a) === after.charAt(a)) a++;
    while (b < max - a && before.charAt(before.length - 1 - b) === after.charAt(after.length - 1 - b)) b++;
    return { at: a, removed: before.slice(a, before.length - b), inserted: after.slice(a, after.length - b) };
  }
  function shortBases(x) {
    return x.length > 60 ? x.slice(0, 30) + '…' + x.slice(-30) : x;
  }
  function editHeadline(d) {
    var at = d.at + 1;
    if (!d.removed.length) return 'Insert ' + d.inserted.length + ' base' + (d.inserted.length === 1 ? '' : 's') + ' at ' + at;
    if (!d.inserted.length) return 'Delete ' + d.removed.length + ' base' + (d.removed.length === 1 ? '' : 's') + ' at ' + at;
    return 'Replace ' + d.removed.length + ' base' + (d.removed.length === 1 ? '' : 's') +
      ' at ' + at + ' with ' + d.inserted.length;
  }
  function askEditConfirm() {
    var it = rec(), burst = plEditBurst;
    if (!it || !burst) return;
    var now = P.clean(it.seq || '');
    var d = diffSeq(burst.seq, now);
    // Typed and taken back again before the question was asked.
    if (!d.removed.length && !d.inserted.length) { dropEditBurst(); return; }
    /* Filling an empty record is not a change to a sequence, it is the
       sequence arriving. The question exists to stop a stray keystroke
       quietly rewriting a plasmid somebody already has; with nothing there
       before, there is nothing to protect and nothing to undo to, and
       asking turns the ordinary way of starting a record — paste it in —
       into a dialog. */
    if (!burst.seq.length) { dropEditBurst(); return; }
    plEditPending = { burst: burst, diff: d };
    plEditBurst = null;
    document.getElementById('ln-modal-content').innerHTML =
      '<h3>Approve this change to the sequence?</h3>' +
      '<p class="ln-bulk-intro">' + esc(editHeadline(d)) + '. The plasmid is ' +
      burst.seq.length.toLocaleString() + ' bp before and ' + now.length.toLocaleString() + ' bp after.</p>' +
      (d.removed.length ? '<div class="ln-form-row"><label>Bases removed</label>' +
        '<code class="pl-seq-out">' + esc(shortBases(d.removed)) + '</code></div>' : '') +
      (d.inserted.length ? '<div class="ln-form-row"><label>Bases inserted</label>' +
        '<code class="pl-seq-out">' + esc(shortBases(d.inserted)) + '</code></div>' : '') +
      '<div class="ln-modal-actions"><button class="ln-modal-cancel" onclick="plEditCancel()">Cancel the edit</button>' +
      '<button class="ln-modal-save" onclick="plEditApprove()">Approve edit</button></div>';
    document.getElementById('ln-modal-bg').classList.add('open');
  }
  function plEditCancel() {
    var it = rec(), pend = plEditPending;
    plEditPending = null;
    closeModal();
    if (!it || !pend) return;
    it.seq = pend.burst.seq;
    it.features = pend.burst.features;
    plUndo.length = pend.burst.undoDepth;      // the burst's own steps go with it
    plRedo.length = 0;
    plCaret = clampPos(pend.burst.caret); plSel = null; plNote = 'Edit cancelled.';
    markPlDirty(); recomputeSites(); renderPlasmid();
  }
  function plEditApprove() {
    var it = rec(), pend = plEditPending;
    plEditPending = null;
    if (!it || !pend) { closeModal(); return; }
    var outcomes = featureOutcomes(pend.burst.features, it.features || [],
      pend.burst.seq.length, P.clean(it.seq || '').length);
    if (outcomes.length) { askFeatureFix(outcomes); return; }
    closeModal();
  }

  /* ---- features the edit landed on ----
     applyEdit has already moved every feature and dropped the ones that lost
     all their bases. What it cannot decide is whether a feature that is now
     a different length is still the same thing: cutting 60 bases out of a
     CDS leaves something that is no longer that CDS, and the name should
     probably say so.

     Pairing up before and after by walking both lists in order: applyEdit
     keeps the order and only ever drops, so a mismatch means the feature at
     that point is gone. */
  function featureOutcomes(before, after, lenBefore, lenAfter) {
    var out = [], j = 0;
    (before || []).forEach(function (f) {
      var g = (after || [])[j];
      if (g && g.name === f.name && g.type === f.type) {
        var lb = P.featureLen(f, lenBefore), la = P.featureLen(g, lenAfter);
        if (la !== lb) out.push({ index: j, name: f.name, type: f.type, before: lb, after: la, gone: false });
        j++;
      } else {
        out.push({ index: -1, name: f.name, type: f.type, before: P.featureLen(f, lenBefore), after: 0, gone: true });
      }
    });
    return out;
  }
  var plFeatureFixes = [];
  function askFeatureFix(outcomes) {
    plFeatureFixes = outcomes;
    var changed = outcomes.filter(function (o) { return !o.gone; });
    var gone = outcomes.filter(function (o) { return o.gone; });
    document.getElementById('ln-modal-content').innerHTML =
      '<h3>' + (changed.length ? 'These features changed length' : 'Features removed') + '</h3>' +
      '<p class="ln-bulk-intro">The edit went through. ' +
      (changed.length ? 'Each of these covered a stretch the edit touched, so it is no longer what it was. Say what should happen to it.' : '') +
      '</p>' +
      (gone.length ? '<div class="ln-bulk-note">Lost every base and ' +
        (gone.length === 1 ? 'was' : 'were') + ' removed: ' + esc(gone.map(function (o) { return o.name; }).join(', ')) + '</div>' : '') +
      changed.map(function (o, n) {
        var grew = o.after > o.before;
        return '<div class="pl-ff"><div class="pl-ff-head"><strong>' + esc(o.name) + '</strong> ' +
          '<span class="hint">' + esc(o.type) + ' · ' + o.before + ' bp → ' + o.after + ' bp (' +
          (grew ? '+' : '−') + Math.abs(o.after - o.before) + ')</span></div>' +
          '<label><input type="radio" name="ff' + n + '" value="keep" checked onchange="plFeatureFixMode(' + n + ')"> Keep it as it is</label>' +
          '<label><input type="radio" name="ff' + n + '" value="rename" onchange="plFeatureFixMode(' + n + ')"> Give it a new name</label>' +
          '<input id="ff-name-' + n + '" class="pl-ff-name" value="' + esc(o.name) + '" disabled>' +
          '<label><input type="radio" name="ff' + n + '" value="delete" onchange="plFeatureFixMode(' + n + ')"> Delete the feature</label></div>';
      }).join('') +
      '<div class="ln-modal-actions"><button class="ln-modal-save" onclick="plFeatureFixApply()">Done</button></div>';
    document.getElementById('ln-modal-bg').classList.add('open');
  }
  // The name box only matters when renaming was chosen.
  function plFeatureFixMode(n) {
    var picked = document.querySelector('input[name="ff' + n + '"]:checked');
    var box = document.getElementById('ff-name-' + n);
    if (!picked || !box) return;
    box.disabled = picked.value !== 'rename';
    if (!box.disabled) box.focus();
  }
  function plFeatureFixApply() {
    var it = rec();
    var fixes = plFeatureFixes;
    plFeatureFixes = [];
    closeModal();
    if (!it || !fixes.length) return;
    var remove = [];
    fixes.forEach(function (o, n) {
      if (o.gone) return;
      var picked = document.querySelector('input[name="ff' + n + '"]:checked');
      var choice = picked ? picked.value : 'keep';
      if (choice === 'delete') { remove.push(o.index); return; }
      if (choice !== 'rename') return;
      var box = document.getElementById('ff-name-' + n);
      var name = box && box.value.trim();
      if (name && it.features[o.index]) it.features[o.index].name = name.slice(0, 200);
    });
    // Highest index first, so removing one does not shift the next.
    remove.sort(function (a, b) { return b - a; }).forEach(function (i) { it.features.splice(i, 1); });
    markPlDirty(); recomputeSites(); renderPlasmid();
  }

  // ---- drawing ----
  // The pieces of a feature that fall on this block of bases.
  /* Enzyme labels are put on as few rows as will hold them without overlapping. */

  /* The reading frame to show. "atg" means: start at the first ATG at or
     after the selection and stop at its stop codon, which is the frame people
     actually want to read. */
  function frameSpec(p) {
    var mode = plOpts.frame, len = p.seq.length;
    if (!mode || mode === 'off' || !len) return null;
    if (mode === 'atg') {
      var from = plSel ? plSel.start : 0;
      var at = p.seq.indexOf('ATG', from);
      if (at < 0) at = p.seq.indexOf('ATG');
      if (at < 0) return null;
      var to = len;
      for (var i = at; i + 2 < len; i += 3) {
        if ((P.CODONS[p.seq.substr(i, 3)] || 'X') === '*') { to = i + 3; break; }
      }
      return { frame: at % 3, strand: 1, from: at, to: to, label: 'from the ATG at ' + (at + 1) };
    }
    var n = parseInt(mode, 10);
    return { frame: (Math.abs(n) - 1) % 3, strand: n < 0 ? -1 : 1, from: 0, to: len, label: 'frame ' + mode };
  }
  /* Which cut sites the sequence shows: by how often the enzyme cuts, or a
     list chosen by hand in the enzyme dialog. */
  function shownSites() {
    if (plOpts.enzymes === 'none') return [];
    if (plOpts.enzymes === 'custom') {
      var want = plOpts.enzymeNames;
      return plSites.filter(function (h) { return want.indexOf(h.name) >= 0; });
    }
    return P.filterSites(plSites, plOpts.enzymes);
  }
  /* ---- the sequence ----------------------------------------------------
     SeqViz draws it and the editing is ours. It is a viewer, not an editor,
     so three things had to be built on top of what it renders:

       the caret   SeqViz reports a drag but says nothing at all about a
                   plain click, so there is no insertion point to be had from
                   it. The click is turned into a base offset with the SVG
                   text API — getCharNumAtPosition on the row under the
                   pointer — which is exact and does not assume a monospace
                   font or a fixed number of bases per row.

       drawing it  there is nothing to show a caret with, so one is put into
                   the row's own <svg>, positioned with getStartPositionOfChar
                   so it sits between two bases rather than near them.

       keeping it  every redraw of the viewer throws the caret away with the
                   rest of the SVG, so it is painted again afterwards.

     A drag still selects the SeqViz way and SeqViz draws that itself; the
     bar above the sequence says what is selected either way. */
  function seqPanelHtml(p) {
    var len = p.seq.length;
    var counts = P.siteCounts(plSites);
    var shown = shownSites();
    var head = '<div class="ln-pl-panel" id="pl-seq-panel"><div class="ln-pl-panel-head"><h3>Sequence</h3>' +
      '<div class="ln-header-actions">' +
        '<input class="ln-search sm" id="pl-find" placeholder="🔍 Find bases (both strands)" value="' + esc(plOpts.find) + '">' +
        '<label class="ln-pl-check">Enzymes <select id="pl-enzymes">' +
          [['none', 'Hidden'], ['unique', 'Unique cutters'], ['two', 'Cutting once or twice'], ['all', 'All sites'], ['custom', 'Chosen by hand\u2026']]
            .map(function (o) { return '<option value="' + o[0] + '"' + (plOpts.enzymes === o[0] ? ' selected' : '') + '>' + o[1] + '</option>'; }).join('') +
        '</select></label>' +
        '<label class="ln-pl-check">Frame <select id="pl-frame">' +
          [['off', 'Off'], ['atg', 'From first ATG'], ['1', '+1'], ['2', '+2'], ['3', '+3'], ['-1', '\u22121'], ['-2', '\u22122'], ['-3', '\u22123']]
            .map(function (o) { return '<option value="' + o[0] + '"' + (plOpts.frame === o[0] ? ' selected' : '') + '>' + o[1] + '</option>'; }).join('') +
        '</select></label>' +
        '<label class="ln-pl-check" title="Show the amino acids under every CDS and gene feature">' +
          '<input type="checkbox" id="pl-cds"' + (plOpts.cds ? ' checked' : '') + '> Translate CDS</label>' +
        '<span class="pl-tool-gap"></span>' +
        '<button class="ln-add-btn ghost pl-menu-btn" onclick="plToolMenu(this,\'create\')">Create ▾</button>' +
        '<button class="ln-add-btn ghost pl-menu-btn" onclick="plToolMenu(this,\'analyze\')">Analyze ▾</button>' +
        '<button class="ln-add-btn ghost pl-menu-btn" onclick="plToolMenu(this,\'assemble\')">Assemble ▾</button>' +
      '</div></div>';
    var sum = Object.keys(counts).length;
    return head +
      plAnnOfferHtml() +
      '<div class="pl-edbar">' + editorNote(p, shown, sum) + '</div>' +
      (len
        ? '<div class="ln-pl-seqmap" id="pl-seq-map" tabindex="0" role="textbox" aria-label="Plasmid sequence"></div>' +
          '<div class="pl-ws-vgrip" role="separator" aria-orientation="horizontal" tabindex="0" aria-label="Resize the sequence" ' +
            'title="Drag, or use the up and down arrows, to make the sequence taller. Double-click to fit the window." ' +
            'onpointerdown="plVGripDown(event)" onkeydown="plVGripKey(event)" ondblclick="plSeqFit()"></div>'
        : '<div class="pl-empty-seq" id="pl-seq-empty" tabindex="0" role="textbox" aria-label="Empty sequence \u2014 type or paste here">' +
          'Type or paste a sequence here, drop a GenBank, SnapGene or FASTA file ' +
          'anywhere on this page, or use <strong>Import sequence file</strong>.</div>') +
      '</div>';
  }

  /* Which row of the drawing a base is on, and where in it.

     Every row is an <svg class="la-vz-seqblock"> holding one <text> of the
     bases on it, and the rows are in order, so the first row's length is how
     many bases a row holds. The arithmetic is checked against the sequence
     before it is used: if the bases drawn are not the ones it says should be
     there, SeqViz has changed how it lays rows out, and everything below
     gives up rather than putting an edit in the wrong place. */
  function seqRows() {
    var host = document.getElementById('pl-seq-map');
    if (!host) return null;
    var blocks = Array.prototype.slice.call(host.querySelectorAll('.la-vz-seqblock'));
    if (!blocks.length) return null;
    var first = blocks[0].querySelector('text.la-vz-seq');
    if (!first || !first.textContent.length) return null;
    return { blocks: blocks, per: first.textContent.length };
  }
  function rowStart(rows, i) { return i * rows.per; }
  function rowOf(rows, pos) {
    var i = Math.min(rows.blocks.length - 1, Math.floor(pos / rows.per));
    return i < 0 ? null : i;
  }
  // Does the row really hold the bases we think it does?
  function rowTrusted(rows, i) {
    var text = rows.blocks[i] && rows.blocks[i].querySelector('text.la-vz-seq');
    if (!text) return false;
    var want = edSeq().substr(rowStart(rows, i), text.textContent.length);
    return want === text.textContent;
  }

  /* A click, in bases. getCharNumAtPosition does the hard part: it is exact,
     and it does not care whether the font is monospace or how many bases the
     row happens to hold. */
  function seqPosFromEvent(e) {
    var rows = seqRows();
    var block = e.target.closest && e.target.closest('.la-vz-seqblock');
    if (!rows || !block) return null;
    var i = rows.blocks.indexOf(block);
    if (i < 0 || !rowTrusted(rows, i)) return null;
    var text = block.querySelector('text.la-vz-seq');
    var svg = block.ownerSVGElement || block;
    if (!svg.createSVGPoint || !text.getCharNumAtPosition) return null;
    var pt = svg.createSVGPoint();
    pt.x = e.clientX; pt.y = e.clientY;
    var local = pt.matrixTransform(text.getScreenCTM().inverse());
    var count = text.textContent.length;
    var n = -1;
    try { n = text.getCharNumAtPosition(local); } catch (err) { return null; }
    if (n >= 0) {
      // on a base: round to whichever side of it the pointer is on
      try {
        var mid = text.getStartPositionOfChar(n).x + text.getExtentOfChar(n).width / 2;
        if (local.x > mid) n += 1;
      } catch (err2) { /* keep n */ }
    } else {
      /* Not on a glyph — the row's own <svg> is what gets clicked most of the
         time, since the bases are a thin line across a tall block. Fall back
         to where the pointer is along the row rather than to its start, which
         would quietly send every such click to base 1. */
      try {
        var x0 = text.getStartPositionOfChar(0).x;
        var x1 = text.getEndPositionOfChar(count - 1).x;
        if (!(x1 > x0)) return null;
        n = Math.round(((local.x - x0) / (x1 - x0)) * count);
      } catch (err3) { return null; }
    }
    return clampPos(rowStart(rows, i) + Math.max(0, Math.min(count, n)));
  }

  /* The caret. SeqViz draws no such thing, so one is put into the row's own
     <svg>: that way it scrolls with the bases and needs no second coordinate
     system. getStartPositionOfChar puts it between two bases rather than
     roughly over one. */
  var plCaretTries = 0;
  function paintCaret() {
    var host = document.getElementById('pl-seq-map');
    if (!host) { plCaretTries = 0; return; }
    var old = host.querySelector('.pl-seqcaret');
    if (old) old.remove();
    if (plSel) { plCaretTries = 0; return; }   // a selection has its own showing
    var rows = seqRows();
    if (!rows) {
      /* SeqViz renders a frame or two after it is told to, so the rows are
         not there yet when a redraw asks for the caret back. */
      if (plCaretTries++ < 30 && typeof requestAnimationFrame === 'function') requestAnimationFrame(paintCaret);
      return;
    }
    plCaretTries = 0;
    var i = rowOf(rows, plCaret);
    if (i == null || !rowTrusted(rows, i)) return;
    var text = rows.blocks[i].querySelector('text.la-vz-seq');
    var n = plCaret - rowStart(rows, i);
    var x, y, h;
    try {
      var last = text.textContent.length - 1;
      if (n > last) { var e2 = text.getEndPositionOfChar(last); x = e2.x; }
      else x = text.getStartPositionOfChar(n).x;
      var ext = text.getExtentOfChar(Math.min(n, last));
      y = ext.y; h = ext.height;
    } catch (err) { return; }
    var NS = 'http://www.w3.org/2000/svg';
    var bar = document.createElementNS(NS, 'rect');
    bar.setAttribute('class', 'pl-seqcaret');
    bar.setAttribute('x', x - 0.5);
    bar.setAttribute('y', y);
    bar.setAttribute('width', 1.5);
    bar.setAttribute('height', h);
    rows.blocks[i].appendChild(bar);
  }
  /* Bring the caret's row into view, the way typing past the bottom of a
     text box scrolls it. */
  function scrollCaretIntoView() {
    var rows = seqRows();
    if (!rows || plSel) return;
    var i = rowOf(rows, plCaret);
    if (i == null) return;
    var scroller = document.querySelector('#pl-seq-map .la-vz-linear-scroller');
    var block = rows.blocks[i];
    if (!scroller || !block) return;
    var br = block.getBoundingClientRect(), sr = scroller.getBoundingClientRect();
    if (br.top < sr.top) scroller.scrollTop -= (sr.top - br.top) + 8;
    else if (br.bottom > sr.bottom) scroller.scrollTop += (br.bottom - sr.bottom) + 8;
  }

  function editorNote(p, shown, cutters) {
    function cell(label, value) { return '<span class="pl-st"><b>' + label + '</b>' + value + '</span>'; }
    var bases = cell('Bases', p.seq.length);
    if (plNote) return bases + '<span class="warn">' + esc(plNote) + '</span>';
    if (plSel) {
      var sub = p.seq.slice(plSel.start, plSel.end);
      return bases + cell('Start', plSel.start + 1) + cell('End', plSel.end) + cell('Length', sub.length) +
        cell('GC', P.gc(sub).toFixed(1) + '%') + cell('Tm', P.tm(sub).toFixed(1) + ' °C') +
        '<span class="pl-st-actions">' +
        '<button class="ln-icon-btn" onclick="plFeatureModal(-1)">+ Make a feature</button>' +
        '<button class="ln-icon-btn" onclick="plNewPrimerModal()">+ Make a new primer</button>' +
        '<button class="ln-icon-btn" onclick="plCopySelection()">Copy</button>' +
        '<button class="ln-icon-btn" onclick="plCopyMenu(this)">Copy as ▾</button></span>';
    }
    var enz = plOpts.enzymes === 'none' ? '' : shown.length + ' site' + (shown.length === 1 ? '' : 's') +
      ' from ' + cutters + ' enzyme' + (cutters === 1 ? '' : 's');
    var fs = frameSpec(p);
    return bases + (p.seq.length ? cell('Caret', plCaret + 1) : '') + (enz ? cell('Sites', enz) : '') +
      (fs ? cell('Frame', esc(fs.label)) : '') +
      '<span class="pl-st-hint">Type to edit · drag to select</span>';
  }

  // ---- caret, selection and typing ----
  function setCaret(pos, extend) {
    plCaret = clampPos(pos);
    if (extend) {
      var a = Math.min(plAnchor, plCaret), b = Math.max(plAnchor, plCaret);
      plSel = b > a ? { start: a, end: b } : null;
    } else { plAnchor = plCaret; plSel = null; }
    plNote = '';
    paintSelection();
    scrollCaretIntoView();
  }
  /* The bases, ribbons and enzyme marks do not change when the caret moves, so
     only the highlight layer, the caret and the line above them are redrawn.
     That keeps dragging smooth and leaves the rest of the DOM alone. */
  /* The bar above the sequence and the caret in it. The bases themselves are
     SeqViz's to draw, so nothing here touches them. */
  function paintSelection() {
    var it = rec(); if (!it) return;
    var bar = document.querySelector('.pl-edbar');
    if (!plSel) dropProgSel();
    if (bar) bar.innerHTML = editorNote(asPlasmid(it), shownSites(), Object.keys(P.siteCounts(plSites)).length);
    paintCaret();
  }
  /* A click puts the caret where it landed. A drag is SeqViz's own business —
     it reports the range when the button comes up, and draws it too — so the
     only thing done here is to notice that a drag happened and leave the
     click alone. */
  var plSeqDownAt = null;
  /* A selection made by the page rather than by dragging. SeqViz is handed
     the range so it draws it the way it draws its own; it shows that and
     nothing else until the range is taken away again, which happens as soon
     as the mouse goes down on the sequence or the selection is dropped. */
  var plProgSel = false;
  function plSelectRange(start, end) {
    start = clampPos(start); end = clampPos(end);
    if (end <= start) return;
    plSel = { start: start, end: end };
    plAnchor = start; plCaret = end; plNote = '';
    if (plSeqMap) {
      plProgSel = true;
      try { plSeqMap.setOptions({ selection: { start: start, end: end, clockwise: true } }); } catch (e) {}
    }
    paintSelection();
    schedulePrimerPaint();
  }
  function dropProgSel() {
    if (!plProgSel) return;
    plProgSel = false;
    if (plSeqMap) { try { plSeqMap.setOptions({ selection: undefined }); } catch (e) {} }
    schedulePrimerPaint();
  }
  /* What was clicked, if it was something with a range of its own: a primer
     drawn against the strand, or an annotation's ribbon. For a ribbon SeqViz
     says nothing about which feature it is, so it is the feature under the
     pointer whose name is on the ribbon, or failing a name the shortest one
     there — the one a click on a crowded stretch most likely meant. */
  function rangeAtEvent(e) {
    var t = e.target;
    if (!t || !t.closest) return null;
    var glyph = t.closest('.pl-primer-glyph');
    if (glyph) return { start: +glyph.getAttribute('data-a0'), end: +glyph.getAttribute('data-a1') };
    var ribbon = t.closest('.la-vz-annotation, .la-vz-annotation-label');
    if (!ribbon) return null;
    var pos = seqPosFromEvent(e), it = rec();
    if (pos == null || !it) return null;
    var label = ((ribbon.closest('g') || ribbon).textContent || '').trim();
    var best = null;
    asPlasmid(it).features.forEach(function (f) {
      if (f.end <= f.start || pos < f.start || pos > f.end) return;
      var named = label && (f.name === label || f.name.indexOf(label.replace(/[.…]+$/, '')) === 0);
      var size = f.end - f.start;
      if (!best || (named && !best.named) || (named === best.named && size < best.size)) {
        best = { start: f.start, end: f.end, named: !!named, size: size };
      }
    });
    return best;
  }
  function edMouseDown(e) {
    if (e.button !== undefined && e.button !== 0) return;
    plSeqDownAt = { x: e.clientX, y: e.clientY, sel: plSel, caret: plCaret };
    dropProgSel();
  }
  function edMouseUp(e) {
    var down = plSeqDownAt;
    plSeqDownAt = null;
    if (!down || !e) return;
    // Anything more than a wobble is a drag, and SeqViz has already handled it.
    if (Math.abs(e.clientX - down.x) > 3 || Math.abs(e.clientY - down.y) > 3) return;
    var hit = rangeAtEvent(e);
    var pos = hit ? null : seqPosFromEvent(e);
    if (!hit && pos == null) return;
    flushEditConfirm();
    var host = document.getElementById('pl-seq-map');
    if (host) host.focus({ preventScroll: true });
    /* Shift carries the selection on from where it was to what was clicked:
       a primer, then shift and a second primer, is everything from the first
       to the second — the amplicon. What it was is read from before the
       mouse went down, since SeqViz may have moved it since. */
    if (e.shiftKey) {
      var from = down.sel || { start: down.caret, end: down.caret };
      var to = hit || { start: pos, end: pos };
      plSelectRange(Math.min(from.start, to.start), Math.max(from.end, to.end));
      return;
    }
    if (hit) { plSelectRange(hit.start, hit.end); return; }
    plSel = null; plAnchor = pos; plCaret = pos; plNote = '';
    paintSelection();
  }

  var BASE_KEY = /^[acgtunrysmwkbdhvACGTUNRYSMWKBDHV]$/;
  function edKeyDown(e) {
    if (lnCurrentSection !== 'plasmid') return;
    var rows = seqRows();
    var len = edLen(), per = (rows && rows.per) || 60, key = e.key;
    if (e.metaKey || e.ctrlKey) {
      var k = key.toLowerCase();
      if (k === 'a') { e.preventDefault(); plAnchor = 0; plSel = len ? { start: 0, end: len } : null; plCaret = len; plNote = ''; paintSelection(); return; }
      if (k === 'c') { e.preventDefault(); plCopySelection(); return; }
      if (k === 'x') { e.preventDefault(); if (plSel) { plCopySelection(); edDeleteSelection(); } return; }
      if (k === 'z' && !e.shiftKey) { e.preventDefault(); restore(plUndo, plRedo); return; }
      if (k === 'y' || (k === 'z' && e.shiftKey)) { e.preventDefault(); restore(plRedo, plUndo); return; }
      return;                      // leave the rest to the browser (paste included)
    }
    if (key === 'ArrowLeft') { e.preventDefault(); setCaret(plCaret - 1, e.shiftKey); return; }
    if (key === 'ArrowRight') { e.preventDefault(); setCaret(plCaret + 1, e.shiftKey); return; }
    if (key === 'ArrowUp') { e.preventDefault(); setCaret(plCaret - per, e.shiftKey); return; }
    if (key === 'ArrowDown') { e.preventDefault(); setCaret(plCaret + per, e.shiftKey); return; }
    if (key === 'Home') { e.preventDefault(); setCaret(plCaret - (plCaret % per), e.shiftKey); return; }
    if (key === 'End') { e.preventDefault(); setCaret(Math.min(len, plCaret - (plCaret % per) + per), e.shiftKey); return; }
    if (key === 'PageUp') { e.preventDefault(); setCaret(plCaret - per * 10, e.shiftKey); return; }
    if (key === 'PageDown') { e.preventDefault(); setCaret(plCaret + per * 10, e.shiftKey); return; }
    if (key === 'Backspace') { e.preventDefault(); if (!edDeleteSelection() && plCaret > 0) edEdit(plCaret - 1, 1, ''); return; }
    if (key === 'Delete') { e.preventDefault(); if (!edDeleteSelection() && plCaret < len) edEdit(plCaret, 1, ''); return; }
    if (BASE_KEY.test(key)) {
      e.preventDefault();
      var at = plSel ? plSel.start : plCaret, del = plSel ? plSel.end - plSel.start : 0;
      edEdit(at, del, key.toUpperCase());
    }
  }
  function edPaste(e) {
    if (lnCurrentSection !== 'plasmid') return;
    e.preventDefault();
    var text = (e.clipboardData || window.clipboardData).getData('text') || '';
    var bases = P.clean(text);
    if (!bases) { plNote = 'Nothing in the clipboard looked like a sequence.'; renderSequenceOnly(); return; }
    var at = plSel ? plSel.start : plCaret, del = plSel ? plSel.end - plSel.start : 0;
    var bare = !((rec() && rec().features) || []).length;
    edEdit(at, del, bases);
    // A pasted sequence is the moment to look it up, not every keystroke after.
    if (bare && bases.length >= 40) { offerAnnotate(); renderSequenceOnly(); }
  }
  /* Copy the selection as bases, as transcript, or as protein — either strand.
     P.copyForm does the conversion and says what it produced; this only has to
     put it on the clipboard and say so.

     `true` is still accepted for the reverse complement, because Ctrl+C and
     the cut handler call this with no argument and an older call site passed
     a boolean. */
  function plCopySelection(kind) {
    var it = rec(); if (!it || !plSel) return;
    var menu = document.getElementById('pl-copy-menu'); if (menu) menu.remove();
    if (kind === true) kind = 'dna-rc';
    var sub = P.clean(it.seq).slice(plSel.start, plSel.end);
    var out = P.copyForm(sub, kind);
    var note = out.label + ' copied (' + out.text.length.toLocaleString() + ' ' + out.unit + ')';
    if (out.remainder) {
      note += ', ' + out.remainder + ' base' + (out.remainder === 1 ? '' : 's') + ' left over';
    }
    navigator.clipboard.writeText(out.text).then(function () {
      plNote = note + '.';
      paintSelection();
    }, function () { alert(out.text); });
  }
  function plCopyMenu(btn) {
    var old = document.getElementById('pl-copy-menu');
    if (old) { old.remove(); return; }
    var menu = document.createElement('div');
    menu.id = 'pl-copy-menu';
    menu.className = 'ln-pl-menu';
    menu.innerHTML = Object.keys(P.COPY_FORMS).map(function (k) {
      return '<button type="button" onclick="plCopySelection(\'' + k + '\')">' +
        esc(P.COPY_FORMS[k].label) + '</button>';
    }).join('');
    dropMenu(btn, menu);
  }
  /* Hang a menu under the button that opened it. It used to be left wherever
     the row put it, which for Export was the far end of the bar, over other
     buttons. The listener that closes it is taken away when the menu goes,
     however it goes, so choosing an item does not leave one behind. */
  function dropMenu(btn, menu) {
    var host = btn.parentNode;
    if (getComputedStyle(host).position === 'static') host.style.position = 'relative';
    host.appendChild(menu);
    menu.style.top = (btn.offsetTop + btn.offsetHeight) + 'px';
    // From the bar at the bottom of the workspace there is nowhere to drop to.
    var br = btn.getBoundingClientRect();
    if (br.bottom + menu.offsetHeight + 10 > window.innerHeight && br.top > menu.offsetHeight + 10) {
      menu.style.top = (btn.offsetTop - menu.offsetHeight - 10) + 'px';
    }
    var left = btn.offsetLeft + btn.offsetWidth - menu.offsetWidth;
    menu.style.left = Math.max(0, Math.min(left, host.clientWidth - menu.offsetWidth)) + 'px';
    function close(e) {
      if (e && document.body.contains(menu) && (menu.contains(e.target) || e.target === btn)) return;
      menu.remove(); document.removeEventListener('click', close);
    }
    setTimeout(function () { document.addEventListener('click', close); }, 0);
  }

  /* Redraw the sequence alone, keeping where the page was scrolled and which
     element had focus, so typing never jumps. */
  /* Rebuild the panel itself — the toolbar and the bar above the bases — and
     put the viewer back inside it. Only needed when that markup changes; an
     edit goes through refreshSeqMap instead. */
  function renderSequenceOnly() {
    var it = rec(); if (!it) return;
    var wrap = document.getElementById('pl-seq-panel');
    if (!wrap) return;
    var hadFocus = seqHasFocus();
    var find = document.getElementById('pl-find');
    var findFocus = document.activeElement === find, caretAt = find ? find.selectionStart : 0;
    var fresh = document.createElement('div');
    fresh.innerHTML = seqPanelHtml(asPlasmid(it));
    wrap.replaceWith(fresh.firstElementChild);
    mountSeqMap();
    if (hadFocus) {
      var host = document.getElementById('pl-seq-map');
      if (host) host.focus({ preventScroll: true });
    }
    if (findFocus) {
      var f2 = document.getElementById('pl-find');
      if (f2) { f2.focus(); try { f2.setSelectionRange(caretAt, caretAt); } catch (err) { } }
    }
    scrollCaretIntoView();
  }
  // ---------- annotation ----------
  /* What to look for: the built-in standard elements plus every feature the
     lab already has on its other plasmids. */
  function libraries(skipId) {
    return P.BUILTIN_FEATURES.concat(P.labLibrary(getInventory().plasmids || [], skipId));
  }
  var plProposed = null;
  /* A sequence that has just arrived with nothing marked on it.

     The point the video makes is that pasting a sequence should leave you
     looking at an annotated plasmid, not at four thousand letters. Doing it
     silently is the wrong half of that: these are guesses from a library,
     some of them wrong, and features written into somebody's record without
     being shown to them are features nobody ever checks.

     So the match runs by itself and the result is offered. One click to see
     what was found, one to dismiss it. It runs only when a sequence lands
     on a record with nothing on it yet, because that is the only moment the
     answer is both cheap and interesting. */
  var plAnnOffer = null;
  function offerAnnotate() {
    plAnnOffer = null;
    var it = rec();
    if (!it || (it.features || []).length) return;
    var p = asPlasmid(it);
    if (p.seq.length < 40) return;
    var found = P.annotate(p, libraries(it.id));
    if (found.length) plAnnOffer = { n: found.length };
  }
  function plAnnOfferDismiss() { plAnnOffer = null; renderSequenceOnly(); }
  function plAnnOfferHtml() {
    if (!plAnnOffer) return '';
    return '<div class="pl-ann-offer"><span><strong>' + plAnnOffer.n + '</strong> known element' +
      (plAnnOffer.n === 1 ? '' : 's') + ' recognised in this sequence — nothing has been added yet.</span>' +
      '<button type="button" class="ln-icon-btn" onclick="openAnnotate()">Review and add</button>' +
      '<button type="button" class="ln-icon-btn" onclick="plAnnOfferDismiss()">Not now</button></div>';
  }
  function openAnnotate() {
    var it = rec(); if (!it) return;
    var p = asPlasmid(it);
    if (!p.seq.length) { alert('Add a sequence before annotating.'); return; }
    var lib = libraries(it.id);
    plProposed = P.annotate(p, lib);
    var labCount = lib.length - P.BUILTIN_FEATURES.length;
    document.getElementById('ln-modal-content').innerHTML =
      '<button class="ln-close-btn" onclick="closeModal()">×</button><h3>Annotate features</h3>' +
      '<p class="ln-bulk-intro">Looked through ' + lib.length + ' known elements: ' + P.BUILTIN_FEATURES.length +
      ' standard ones built in (tags, primer sites, loxP, FRT, 2A peptides) and ' + labCount +
      ' taken from your other plasmids. Anything already annotated here is left out.</p>' +
      (plProposed.length
        ? '<div style="max-height:46vh;overflow:auto;"><table class="ln-table"><thead><tr><th><input type="checkbox" id="pl-ann-all" checked onchange="plAnnToggleAll(this)"></th>' +
          '<th>Name</th><th>Type</th><th>Position</th><th>Length</th><th>Strand</th><th>Found by</th></tr></thead><tbody>' +
          plProposed.map(function (f, i) {
            return '<tr><td><input type="checkbox" class="pl-ann-pick" data-i="' + i + '" checked></td>' +
              '<td><span class="pl-swatch" style="background:' + esc(f.color) + '"></span>' + esc(f.name) + '</td>' +
              '<td>' + esc(f.type) + '</td><td class="ln-nowrap">' + (f.start + 1) + '–' + f.end + '</td>' +
              '<td class="ln-nowrap">' + P.featureLen(f, p.seq.length) + ' bp</td>' +
              '<td>' + (f.strand === -1 ? '←' : '→') + '</td>' +
              '<td>' + (f.how === 'protein' ? 'protein match' : 'sequence') + '</td></tr>';
          }).join('') + '</tbody></table></div>'
        : '<div class="ln-empty" style="padding:1rem 0;">Nothing new found. Import more plasmids from GenBank or SnapGene files and their features become part of the library.</div>') +
      '<div class="ln-modal-actions"><button class="ln-modal-cancel" onclick="closeModal()">Cancel</button>' +
      (plProposed.length ? '<button class="ln-modal-save" onclick="plAddAnnotations()">Add selected</button>' : '') + '</div>';
    document.getElementById('ln-modal-bg').classList.add('open');
  }
  function plAnnToggleAll(box) {
    Array.prototype.forEach.call(document.querySelectorAll('.pl-ann-pick'), function (c) { c.checked = box.checked; });
  }
  function plAddAnnotations() {
    var it = rec(); if (!it || !plProposed) return;
    var picked = Array.prototype.filter.call(document.querySelectorAll('.pl-ann-pick'), function (c) { return c.checked; })
      .map(function (c) { return plProposed[+c.getAttribute('data-i')]; }).filter(Boolean);
    if (!picked.length) { closeModal(); return; }
    it.features = (it.features || []).concat(picked.map(function (f) {
      return { name: f.name, type: f.type, start: f.start, end: f.end, strand: f.strand, color: f.color, note: f.note || '' };
    }));
    plProposed = null;
    plAnnOffer = null;
    closeModal(); markPlDirty(); renderPlasmid();
  }

  // ---------- open reading frames ----------
  var plOrfs = null;
  function openOrfs() {
    var it = rec(); if (!it) return;
    var p = asPlasmid(it);
    if (!p.seq.length) { alert('Add a sequence first.'); return; }
    plOrfListHtml(p, 100);
  }
  function plOrfListHtml(p, minAa) {
    plOrfs = P.orfs(p.seq, p.topology, minAa);
    document.getElementById('ln-modal-content').innerHTML =
      '<button class="ln-close-btn" onclick="closeModal()">×</button><h3>Open reading frames</h3>' +
      '<p class="ln-bulk-intro">Every ATG that runs to a stop codon, on both strands. Add the ones you want as CDS features.</p>' +
      '<div class="ln-form-row" style="max-width:220px;"><label>Shortest to show (amino acids)</label>' +
      '<input type="number" id="pl-orf-min" min="10" step="10" value="' + minAa + '" onchange="plOrfRefresh()"></div>' +
      (plOrfs.length
        ? '<div style="max-height:44vh;overflow:auto;"><table class="ln-table"><thead><tr><th><input type="checkbox" checked onchange="plOrfToggleAll(this)"></th>' +
          '<th>Position</th><th>Strand</th><th>Length</th><th>Starts with</th></tr></thead><tbody>' +
          plOrfs.map(function (o, i) {
            return '<tr><td><input type="checkbox" class="pl-orf-pick" data-i="' + i + '"' + (i < 5 ? ' checked' : '') + '></td>' +
              '<td class="ln-nowrap">' + (o.start + 1) + '–' + o.end + '</td>' +
              '<td>' + (o.strand === -1 ? '← reverse' : '→ forward') + '</td>' +
              '<td class="ln-nowrap">' + o.len + ' aa</td>' +
              '<td><code>' + esc(o.aa.slice(0, 24)) + (o.aa.length > 24 ? '…' : '') + '</code></td></tr>';
          }).join('') + '</tbody></table></div>'
        : '<div class="ln-empty" style="padding:1rem 0;">No reading frame that long. Try a smaller number.</div>') +
      '<div class="ln-modal-actions"><button class="ln-modal-cancel" onclick="closeModal()">Cancel</button>' +
      (plOrfs.length ? '<button class="ln-modal-save" onclick="plAddOrfs()">Add as CDS features</button>' : '') + '</div>';
    document.getElementById('ln-modal-bg').classList.add('open');
  }
  function plOrfRefresh() {
    var it = rec(); if (!it) return;
    plOrfListHtml(asPlasmid(it), Math.max(10, +document.getElementById('pl-orf-min').value || 100));
  }
  function plOrfToggleAll(box) {
    Array.prototype.forEach.call(document.querySelectorAll('.pl-orf-pick'), function (c) { c.checked = box.checked; });
  }
  function plAddOrfs() {
    var it = rec(); if (!it || !plOrfs) return;
    var len = P.clean(it.seq).length;
    var picked = Array.prototype.filter.call(document.querySelectorAll('.pl-orf-pick'), function (c) { return c.checked; })
      .map(function (c) { return plOrfs[+c.getAttribute('data-i')]; }).filter(Boolean);
    var added = picked.map(function (o, i) {
      return P.normFeature({ name: 'ORF ' + (o.start + 1) + '–' + o.end + ' (' + o.len + ' aa)', type: 'CDS',
        start: o.start, end: o.end, strand: o.strand }, len);
    }).filter(Boolean);
    it.features = (it.features || []).concat(added);
    plOrfs = null;
    closeModal(); markPlDirty(); renderPlasmid();
  }

  // ---------- CRISPR guides and pegRNA ----------
  /* The standard SpCas9 sgRNA scaffold, shown so a guide can be ordered whole.
     Check it against your own supplier's sequence before ordering. */
  var SGRNA_SCAFFOLD = 'GTTTTAGAGCTAGAAATAGCAAGTTAAAATAAGGCTAGTCCGTTATCAACTTGAAAAAGTGGCACCGAGTCGGTGC';
  var plGuides = null, plGuideOpts = { pam: 'SpCas9 (NGG)', region: 'all' };
  /* Which guides are ticked, held by protospacer rather than by row number:
     changing the PAM or the region redraws the list from scratch, and a row
     number would then point at a different guide. */
  var plGuidePicked = [];
  function openGuides() {
    var it = rec(); if (!it) return;
    if (!P.clean(it.seq || '').length) { alert('Add a sequence first.'); return; }
    plGuidePicked = [];
    plGuideHtml();
  }
  function plGuideKey(gd) { return gd.strand + ':' + gd.start + ':' + gd.spacer; }
  function plGuidePick(key, on) {
    var at = plGuidePicked.indexOf(key);
    if (on && at < 0) plGuidePicked.push(key);
    else if (!on && at >= 0) plGuidePicked.splice(at, 1);
    plGuideHead();
  }
  function plGuideAll(on) {
    (plGuides || []).forEach(function (gd) { plGuidePick(plGuideKey(gd), on); });
    Array.prototype.forEach.call(document.querySelectorAll('.pl-guide-pick'), function (c) { c.checked = on; });
    plGuideHead();
  }
  // The header box and the button follow the ticks without redrawing the table.
  function plGuideHead() {
    var all = document.getElementById('pl-guide-all');
    var n = plGuidePicked.length, total = (plGuides || []).length;
    if (all) {
      all.checked = total > 0 && n === total;
      all.indeterminate = n > 0 && n < total;
    }
    var btn = document.getElementById('pl-guide-annotate');
    if (btn) {
      btn.disabled = !n;
      btn.textContent = n ? 'Annotate ' + n + ' selected' : 'Annotate selected';
    }
  }
  /* Put every ticked guide on the plasmid in one go. Annotating them one at a
     time was the only way before, which for a handful of guides meant
     reopening this panel for each one. */
  function plGuideAnnotatePicked() {
    var it = rec(); if (!it || !plGuidePicked.length) return;
    var len = P.clean(it.seq).length, added = [];
    (plGuides || []).forEach(function (gd) {
      if (plGuidePicked.indexOf(plGuideKey(gd)) < 0) return;
      var f = P.normFeature({ name: 'gRNA ' + gd.spacer.slice(0, 8) + '…', type: 'gRNA',
        start: gd.start, end: gd.end, strand: gd.strand,
        note: 'PAM ' + gd.pam + ', cuts at ' + (gd.cutAt + 1) }, len);
      if (f) added.push(f);
    });
    if (!added.length) return;
    it.features = (it.features || []).concat(added);
    plGuidePicked = [];
    closeModal(); markPlDirty(); renderPlasmid();
  }
  function plGuideHtml() {
    var it = rec(); if (!it) return;
    var p = asPlasmid(it);
    var region = plGuideOpts.region === 'sel' && plSel ? { start: plSel.start, end: plSel.end } : null;
    plGuides = P.findGuides(p.seq, p.topology, plGuideOpts.pam, region).slice(0, 300);
    document.getElementById('ln-modal-content').innerHTML =
      '<button class="ln-close-btn" onclick="closeModal()">×</button><h3>CRISPR guides</h3>' +
      '<div class="ln-form-grid">' +
        '<div class="ln-form-row"><label>Nuclease / PAM</label><select id="pl-pam" onchange="plGuideSet()">' +
          Object.keys(P.PAM_TYPES).map(function (k) { return '<option value="' + esc(k) + '"' + (k === plGuideOpts.pam ? ' selected' : '') + '>' + esc(k) + '</option>'; }).join('') +
        '</select></div>' +
        '<div class="ln-form-row"><label>Where to look</label><select id="pl-guide-region" onchange="plGuideSet()">' +
          '<option value="all"' + (plGuideOpts.region === 'all' ? ' selected' : '') + '>The whole plasmid</option>' +
          '<option value="sel"' + (plGuideOpts.region === 'sel' ? ' selected' : '') + '>' + (plSel ? 'The selected bases (' + (plSel.start + 1) + '–' + plSel.end + ')' : 'The selection (none yet)') + '</option>' +
        '</select></div></div>' +
      '<p class="ln-bulk-intro">Off-targets counts how often the same protospacer appears elsewhere <strong>in this plasmid</strong>. It says nothing about the genome — check that separately.</p>' +
      (plGuides.length
        ? '<div style="max-height:40vh;overflow:auto;"><table class="ln-table"><thead><tr>' +
          '<th><input type="checkbox" id="pl-guide-all" title="Select every guide listed" onchange="plGuideAll(this.checked)"></th>' +
          '<th>Protospacer</th><th>PAM</th><th>Cuts at</th><th>Strand</th><th>GC</th><th>Repeats</th><th></th></tr></thead><tbody>' +
          plGuides.map(function (gd, i) {
            return '<tr><td><input type="checkbox" class="pl-guide-pick" onchange="plGuidePick(\'' + plGuideKey(gd) + '\', this.checked)"' +
              (plGuidePicked.indexOf(plGuideKey(gd)) >= 0 ? ' checked' : '') + '></td>' +
              '<td><code>' + esc(gd.spacer) + '</code></td><td><code>' + esc(gd.pam) + '</code></td>' +
              '<td class="ln-nowrap">' + (gd.cutAt + 1) + '</td><td>' + (gd.strand === -1 ? '←' : '→') + '</td>' +
              '<td class="ln-nowrap">' + gd.gc.toFixed(0) + '%</td>' +
              '<td>' + (gd.offTargets ? '<span class="warn">' + gd.offTargets + '</span>' : '0') + '</td>' +
              '<td class="ln-nowrap"><button class="ln-icon-btn" onclick="plAnnotateGuide(' + i + ')">Annotate</button>' +
              '<button class="ln-icon-btn" onclick="plPegModal(' + i + ')">pegRNA</button></td></tr>';
          }).join('') + '</tbody></table></div>'
        : '<div class="ln-empty" style="padding:1rem 0;">No guide with that PAM here.</div>') +
      '<div class="ln-modal-actions">' +
      '<button class="ln-add-btn ghost" id="pl-guide-annotate" onclick="plGuideAnnotatePicked()" disabled>Annotate selected</button>' +
      '<button class="ln-modal-cancel" onclick="closeModal()">Close</button></div>';
    document.getElementById('ln-modal-bg').classList.add('open');
    plGuideHead();
  }
  function plGuideSet() {
    plGuideOpts.pam = document.getElementById('pl-pam').value;
    plGuideOpts.region = document.getElementById('pl-guide-region').value;
    plGuideHtml();
  }
  function plAnnotateGuide(i) {
    var it = rec(), gd = plGuides && plGuides[i];
    if (!it || !gd) return;
    var len = P.clean(it.seq).length;
    var f = P.normFeature({ name: 'gRNA ' + gd.spacer.slice(0, 8) + '…', type: 'gRNA',
      start: gd.start, end: gd.end, strand: gd.strand, note: 'PAM ' + gd.pam + ', cuts at ' + (gd.cutAt + 1) }, len);
    if (!f) return;
    it.features = (it.features || []).concat([f]);
    closeModal(); markPlDirty(); renderPlasmid();
  }
  function plPegModal(i) {
    var it = rec(), gd = plGuides && plGuides[i];
    if (!it || !gd) return;
    var at = plSel ? plSel.start : gd.cutAt;
    document.getElementById('ln-modal-content').innerHTML =
      '<button class="ln-close-btn" onclick="closeModal()">×</button><h3>Design a pegRNA</h3>' +
      '<p class="ln-bulk-intro">Prime editing with the guide <code>' + esc(gd.spacer) + '</code>, which nicks at ' + (gd.cutAt + 1) +
      '. The edit has to sit downstream of the nick on the same strand.</p>' +
      '<div class="ln-form-grid">' +
        '<div class="ln-form-row"><label>Edit starts at (base)</label><input type="number" id="peg-at" value="' + (at + 1) + '" min="1"></div>' +
        '<div class="ln-form-row"><label>Bases to remove</label><input type="number" id="peg-del" value="0" min="0"></div></div>' +
      '<div class="ln-form-row"><label>Bases to insert (leave empty for a deletion)</label><input id="peg-ins" placeholder="e.g. GGG"></div>' +
      '<div class="ln-form-grid">' +
        '<div class="ln-form-row"><label>PBS length</label><input type="number" id="peg-pbs" value="13" min="8" max="17"></div>' +
        '<div class="ln-form-row"><label>RT template length</label><input type="number" id="peg-rtt" value="13" min="8" max="30"></div></div>' +
      '<div id="peg-out"></div>' +
      '<div class="ln-modal-actions"><button class="ln-modal-cancel" onclick="openGuides()">← Back</button>' +
      '<button class="ln-modal-save" onclick="plPegRun(' + i + ')">Design</button></div>';
    document.getElementById('ln-modal-bg').classList.add('open');
  }
  function plPegRun(i) {
    var it = rec(), gd = plGuides && plGuides[i];
    if (!it || !gd) return;
    var p = asPlasmid(it);
    var peg = P.designPegRNA(p.seq, p.topology, gd, {
      at: Math.max(0, (+document.getElementById('peg-at').value || 1) - 1),
      del: Math.max(0, +document.getElementById('peg-del').value || 0),
      ins: document.getElementById('peg-ins').value
    }, { pbs: +document.getElementById('peg-pbs').value || 13, rtt: +document.getElementById('peg-rtt').value || 13 });
    var out = document.getElementById('peg-out');
    if (!peg || peg.error) { out.innerHTML = '<div class="ln-bulk-note error">' + esc((peg && peg.error) || 'Could not design a pegRNA here.') + '</div>'; return; }
    var full = peg.spacer + SGRNA_SCAFFOLD + peg.extension;
    out.innerHTML = '<div class="ln-bulk-note ok">Designed. PBS melting temperature ' + peg.pbsTm.toFixed(1) + ' °C.</div>' +
      '<table class="ln-table"><tbody>' +
      [['Spacer (protospacer)', peg.spacer], ['Scaffold (standard SpCas9)', SGRNA_SCAFFOLD],
       ['RT template', peg.rtt], ['Primer binding site', peg.pbs],
       ['3′ extension (RTT + PBS)', peg.extension], ['Whole pegRNA', full]].map(function (r) {
        return '<tr><td class="ln-nowrap">' + r[0] + '</td><td><code class="pl-seq-out">' + esc(r[1]) + '</code></td>' +
          '<td><button class="ln-icon-btn" onclick="plCopyText(this.closest(\'tr\').querySelector(\'code\').textContent)">Copy</button></td></tr>';
      }).join('') + '</tbody></table>' +
      '<div class="hint">Check the scaffold against your supplier’s before ordering.</div>' +
      '<div style="margin-top:.6rem;"><button class="ln-add-btn ghost" onclick="plAnnotatePeg(' + i + ')">Annotate this pegRNA on the plasmid</button></div>';
    plLastPeg = peg;
  }
  /* Record the designed pegRNA on the plasmid: the spacer becomes a pegRNA
     feature and the note carries the parts needed to order it. */
  var plLastPeg = null;
  function plAnnotatePeg(i) {
    var it = rec(), gd = plGuides && plGuides[i], peg = plLastPeg;
    if (!it || !gd || !peg) return;
    var len = P.clean(it.seq).length;
    var f = P.normFeature({ name: 'pegRNA ' + gd.spacer.slice(0, 8) + '…', type: 'pegRNA',
      start: gd.start, end: gd.end, strand: gd.strand,
      note: 'Nicks at ' + (peg.nick + 1) + '. PBS ' + peg.pbs + '. RTT ' + peg.rtt + '. 3′ extension ' + peg.extension }, len);
    if (!f) return;
    it.features = (it.features || []).concat([f]);
    plLastPeg = null;
    closeModal(); markPlDirty(); renderPlasmid();
  }
  function plCopyText(t) {
    navigator.clipboard.writeText(t).then(function () { }, function () { alert(t); });
  }

  // ---------- the map, cut up ----------
  /* Choosing enzymes is really a question about what ends up on which piece —
     does the insert keep its promoter, does the backbone keep its origin —
     and a count of features does not answer it. So the ring is redrawn as one
     little linear map per piece, in the order they sit on the plasmid, with
     what each one carries named underneath.

     A feature the cut ran through is marked, because "AmpR" on two different
     pieces means something very different from AmpR on one. */
  /* One chip per feature, not per interval.

     A feature can land on a piece as two separate stretches — when the piece
     runs across the origin and the feature sits over the join — and listing
     it twice reads as two copies of the gene, which is alarming and wrong.
     The parts are added up instead, and the chip says how much of the feature
     the piece actually holds. */
  function featureChips(feats) {
    if (!feats || !feats.length) return '<div class="hint">Nothing annotated on this piece.</div>';
    var order = [], by = {};
    feats.forEach(function (f) {
      var key = (f.name || 'unnamed') + '\u0000' + (f.type || '');
      if (!by[key]) { by[key] = { name: f.name || 'unnamed', type: f.type, color: f.color, bp: 0, cut: false, parts: 0 }; order.push(key); }
      by[key].bp += Math.max(0, f.end - f.start);
      by[key].parts++;
      if (/Shortened|partly inside/i.test(f.note || '')) by[key].cut = true;
    });
    return '<div class="pl-chips">' + order.map(function (key) {
      var c = by[key];
      var title = c.bp.toLocaleString() + ' bp on this piece' +
        (c.parts > 1 ? ', in ' + c.parts + ' stretches across the origin' : '') +
        (c.cut ? ' — the cut runs through it' : '');
      return '<span class="pl-chip' + (c.cut ? ' cut' : '') + '" style="background:' +
        esc(c.color || P.colorFor(c.type)) + '" title="' + esc(title) + '">' +
        esc(c.name) + (c.cut ? ' ✂' : '') + '</span>';
    }).join('') + '</div>';
  }
  function fragmentSplitHtml(p, names) {
    var picked = (names || []).filter(Boolean);
    if (!p || !P.clean(p.seq || '').length) return '';
    if (!picked.length) return '<div class="hint">Tick an enzyme to see how the map splits.</div>';
    var d = P.digest(p, picked);
    if (!d.fragments.length) {
      return '<div class="ln-bulk-note">None of the ticked enzymes cuts this sequence, so there is nothing to split.</div>';
    }
    var cutters = {};
    d.sites.forEach(function (s) { cutters[s.name] = true; });
    return '<div class="ln-form-section">' + d.fragments.length + ' piece' +
        (d.fragments.length === 1 ? '' : 's') + ' from ' + Object.keys(cutters).sort().join(' + ') + '</div>' +
      '<div class="pl-split">' + d.fragments.map(function (f, i) {
        return '<div class="pl-split-frag">' +
          '<div class="pl-split-head">' +
            '<strong>' + f.len.toLocaleString() + ' bp</strong>' +
            '<span class="pl-split-where">' + (f.start + 1) + '–' + f.end + '</span>' +
            '<span class="pl-split-ends">' + esc(P.describeEnd(f.left)) + ' → ' + esc(P.describeEnd(f.right)) + '</span>' +
          '</div>' +
          P.linearMapSvg({ name: 'piece ' + (i + 1), seq: f.seq, topology: 'linear', features: f.features },
            { width: 720 }) +
          featureChips(f.features) +
        '</div>';
      }).join('') + '</div>';
  }
  // ---------- choosing enzymes ----------
  /* What is ticked lives here rather than in the checkboxes themselves. The
     table is redrawn whenever the filter or the search changes, which would
     otherwise throw away ticks the moment somebody narrowed the list — and
     "tick all" would then mean "tick all of the ones I can see right now and
     silently drop the rest". */
  var plEnzFilter = 'cut', plEnzSearch = '', plEnzPicked = [];
  function openEnzymePanel() {
    var it = rec(); if (!it) return;
    if (!P.clean(it.seq || '').length) { alert('Add a sequence first.'); return; }
    plEnzPicked = plOpts.enzymeNames.slice();
    plEnzHtml();
    document.getElementById('ln-modal-bg').classList.add('open');
  }
  function plEnzPick(name, on) {
    var at = plEnzPicked.indexOf(name);
    if (on && at < 0) plEnzPicked.push(name);
    else if (!on && at >= 0) plEnzPicked.splice(at, 1);
    plEnzHead();
    plEnzSplit();
  }
  /* Redraw the split alone. The table is left where it is — redrawing it
     would scroll the row that was just ticked out from under the pointer. */
  function plEnzSplit() {
    var host = document.getElementById('pl-enz-split');
    var it = rec();
    if (!host || !it) return;
    host.innerHTML = fragmentSplitHtml(asPlasmid(it), plEnzPicked);
  }
  /* Tick or untick everything the filter and the search are currently
     showing. Enzymes that cut nothing cannot be marked, so they are left
     alone, and anything hidden keeps whatever it had. */
  function plEnzAll(on) {
    plEnzListed().forEach(function (e) { if (e.count) plEnzPick(e.name, on); });
    plEnzHtml();
  }
  // Keep the header box in step with the rows without redrawing the table.
  function plEnzHead() {
    var box = document.getElementById('pl-enz-all');
    if (!box) return;
    var pickable = plEnzListed().filter(function (e) { return e.count; });
    var on = pickable.filter(function (e) { return plEnzPicked.indexOf(e.name) >= 0; }).length;
    box.checked = pickable.length > 0 && on === pickable.length;
    box.indeterminate = on > 0 && on < pickable.length;
    var n = document.getElementById('pl-enz-count');
    if (n) n.textContent = plEnzPicked.length ? plEnzPicked.length + ' ticked' : 'none ticked';
  }
  // The enzymes the filter and the search currently show, which is what
  // "tick all" acts on and what the header box reports against.
  function plEnzListed() {
    var it = rec(); if (!it) return [];
    var q = plEnzSearch.trim().toLowerCase();
    return P.enzymeSummary(asPlasmid(it)).filter(function (e) {
      if (q && e.name.toLowerCase().indexOf(q) < 0 && e.site.toLowerCase().indexOf(q) < 0) return false;
      if (plEnzFilter === 'none') return e.count === 0;
      if (plEnzFilter === 'one') return e.count === 1;
      if (plEnzFilter === 'two') return e.count === 2;
      if (plEnzFilter === 'many') return e.count >= 3;
      if (plEnzFilter === 'cut') return e.count > 0;
      return true;
    });
  }
  /* ---- saved enzyme sets ----

     The enzymes a lab reasons with are a handful, not two hundred: the six
     in its multiple cloning site, the two it screens every miniprep with.
     Finding them again by scrolling and ticking, every time, on every
     plasmid, is the kind of small repeated cost that ends with everybody
     using whatever is quickest instead of whatever is right.

     A set is a name and a list of enzyme names, kept in the shared
     inventory, so it is the lab's set and not this browser's. */
  var ENZSET_CAT = 'enzymesets';
  function enzSets() {
    return ((getInventory()[ENZSET_CAT]) || []).slice().sort(function (a, b) {
      return String(a.name || '').localeCompare(String(b.name || ''), undefined, { numeric: true });
    });
  }
  function plEnzSetsHtml() {
    var sets = enzSets();
    return '<div class="pl-enz-sets">' +
      (sets.length
        ? '<select id="pl-enz-set" onchange="plEnzSetLoad(this.value)"><option value="">Saved sets…</option>' +
          sets.map(function (st) {
            return '<option value="' + esc(st.id) + '">' + esc(st.name) + ' · ' +
              (st.enzymes || []).length + '</option>';
          }).join('') + '</select>' +
          '<button type="button" class="ln-icon-btn danger" title="Delete the set chosen above" onclick="plEnzSetDelete()">✕</button>'
        : '<span class="hint">No saved sets yet.</span>') +
      '<button type="button" class="ln-icon-btn" onclick="plEnzSetSave()">★ Save what is ticked</button>' +
      '</div>';
  }
  function plEnzSetLoad(id) {
    var st = enzSets().filter(function (x) { return x.id === id; })[0];
    if (!st) return;
    // Replaces what is ticked rather than adding to it: a set is the whole
    // answer to "which enzymes", and merging two of them silently is not.
    plEnzPicked = (st.enzymes || []).slice();
    plEnzHtml();
    var sel = document.getElementById('pl-enz-set');
    if (sel) sel.value = id;
  }
  function plEnzSetSave() {
    if (!plEnzPicked.length) { alert('Tick the enzymes first, then save them as a set.'); return; }
    var name = (prompt('Call this set of ' + plEnzPicked.length + ' enzymes:', '') || '').trim();
    if (!name) return;
    var existing = enzSets().filter(function (x) {
      return String(x.name || '').toLowerCase() === name.toLowerCase();
    })[0];
    if (existing && !confirm('A set called “' + existing.name + '” already exists. Replace it?')) return;
    var me = currentUser() ? currentUser().name : 'Unknown';
    var st = { id: existing ? existing.id : uid(), name: name, enzymes: plEnzPicked.slice(),
      addedBy: existing ? existing.addedBy : me };
    DB.upsertInventory(ENZSET_CAT, st).then(function () { plEnzHtml(); },
      function (e) { alert('Could not save the set: ' + e.message); });
  }
  function plEnzSetDelete() {
    var sel = document.getElementById('pl-enz-set');
    var st = sel && enzSets().filter(function (x) { return x.id === sel.value; })[0];
    if (!st) { alert('Choose a saved set first.'); return; }
    if (!confirm('Delete the set “' + st.name + '”? The enzymes themselves are not affected.')) return;
    DB.removeInventory(ENZSET_CAT, st.id).then(function () { plEnzHtml(); },
      function (e) { alert('Could not delete the set: ' + e.message); });
  }
  function plEnzHtml() {
    var it = rec(); if (!it) return;
    var sum = P.enzymeSummary(asPlasmid(it));
    var groups = { none: 0, one: 0, two: 0, many: 0 };
    sum.forEach(function (e) {
      if (!e.count) groups.none++; else if (e.count === 1) groups.one++;
      else if (e.count === 2) groups.two++; else groups.many++;
    });
    var rows = plEnzListed();
    function tab(key, label, n) {
      return '<button type="button" class="ln-icon-btn' + (plEnzFilter === key ? ' on' : '') +
        '" onclick="plEnzSet(\'' + key + '\')">' + label + ' <span>' + n + '</span></button>';
    }
    document.getElementById('ln-modal-content').innerHTML =
      '<button class="ln-close-btn" onclick="closeModal()">×</button><h3>Restriction enzymes</h3>' +
      '<p class="ln-bulk-intro">How often each of the ' + P.ENZYMES.length + ' enzymes cuts this plasmid. ' +
      'Tick the ones you want marked in the sequence — the never-cutters are the ones to add to a cloning site.</p>' +
      '<div class="ln-enz-tabs">' + tab('cut', 'Cuts at all', groups.one + groups.two + groups.many) +
        tab('none', 'Never cuts', groups.none) + tab('one', 'Cuts once', groups.one) +
        tab('two', 'Cuts twice', groups.two) + tab('many', 'Three or more', groups.many) + tab('all', 'Every enzyme', sum.length) +
      '</div>' +
      plEnzSetsHtml() +
      '<input class="ln-search sm" id="pl-enz-search" placeholder="🔍 Enzyme or site" value="' + esc(plEnzSearch) + '" oninput="plEnzSearchSet(this.value)" style="margin:.6rem 0;width:100%;">' +
      '<div style="max-height:40vh;overflow:auto;"><table class="ln-table"><thead><tr>' +
      '<th><input type="checkbox" id="pl-enz-all" title="Tick every enzyme listed" onchange="plEnzAll(this.checked)"></th>' +
      '<th>Enzyme</th><th>Site</th><th>Cuts</th><th>Where</th><th>End</th></tr></thead><tbody>' +
      (rows.length ? rows.map(function (e) {
        return '<tr><td><input type="checkbox" class="pl-enz-pick" value="' + esc(e.name) + '"' +
            ' onchange="plEnzPick(this.value, this.checked)"' +
            (plEnzPicked.indexOf(e.name) >= 0 ? ' checked' : '') + (e.count ? '' : ' disabled') + '></td>' +
          '<td>' + esc(e.name) + '</td><td><code>' + esc(e.site) + '</code></td>' +
          '<td class="ln-nowrap">' + e.count + '</td>' +
          '<td class="ln-nowrap">' + (e.cuts.length ? esc(e.cuts.slice(0, 6).join(', ')) + (e.cuts.length > 6 ? '…' : '') : '—') + '</td>' +
          '<td>' + (e.blunt ? 'blunt' : 'sticky') + '</td></tr>';
      }).join('') : '<tr><td colspan="6" class="ln-empty">Nothing matches.</td></tr>') +
      '</tbody></table></div>' +
      '<div id="pl-enz-split" class="pl-split-wrap"></div>' +
      '<div class="ln-modal-actions"><span class="hint" id="pl-enz-count" style="margin-right:auto;"></span>' +
      '<button class="ln-modal-cancel" onclick="closeModal()">Close</button>' +
      '<button class="ln-modal-cancel" id="pl-enz-gel" onclick="plEnzOnGel()">\u25a6 See it on a gel</button>' +
      '<button class="ln-modal-save" onclick="plEnzApply()">Mark the ticked ones</button></div>';
    plEnzHead();
    plEnzSplit();
  }
  function plEnzSet(k) { plEnzFilter = k; plEnzHtml(); }
  function plEnzSearchSet(v) {
    plEnzSearch = v;
    plEnzHtml();
    var box = document.getElementById('pl-enz-search');
    if (box) { box.focus(); box.setSelectionRange(box.value.length, box.value.length); }
  }
  /* Straight from the digest to the gel, carrying the enzymes that made it.
     This is the question the fragment list raises and could not answer. */
  function plEnzOnGel() {
    if (!plEnzPicked.length) { alert('Tick the enzymes you cut with first.'); return; }
    var id = plId, picked = plEnzPicked.slice();
    closeModal();
    openGel(id, picked);
  }
  function plEnzApply() {
    // From what is ticked, not from what is on screen: a filtered-out row is
    // still ticked, and reading the DOM would quietly drop it.
    plOpts.enzymeNames = plEnzPicked.slice();
    plOpts.enzymes = plOpts.enzymeNames.length ? 'custom' : 'unique';
    closeModal(); seqMapOptions();
  }

  // ---------- restriction cloning ----------
  /* The vector is this plasmid; each insert comes from another plasmid in the
     inventory. Every piece is picked from its own digest, so the same screen
     covers a plain two-enzyme clone and a three-enzyme, three-piece assembly. */
  var clone = null;
  function openClone() {
    var it = rec(); if (!it) return;
    if (!P.clean(it.seq || '').length) { alert('Add a sequence first.'); return; }
    var others = (getInventory().plasmids || []).filter(function (x) { return x.id !== it.id && P.clean(x.seq || '').length; });
    clone = {
      picker: null,
      vec: { kind: 'this', id: it.id, tplId: it.id, fwd: '', rev: '', enz: [], pick: 0 },
      inserts: [{ kind: 'plasmid', id: others.length ? others[0].id : '', tplId: it.id,
        fwd: '', rev: '', enz: [], pick: 0, flip: false }]
    };
    plCloneHtml();
    document.getElementById('ln-modal-bg').classList.add('open');
  }
  function plasmidById(id) {
    return (getInventory().plasmids || []).filter(function (x) { return x.id === id; })[0] || null;
  }
  function slotOf(which) { return which < 0 ? clone.vec : clone.inserts[which]; }

  /* The best place a primer sits on a template, on the strand asked for.
     bindPrimers sorts by how much of the primer annealed, so the first hit on
     that strand is the one a PCR would actually use. A 5' tail that does not
     match is expected — that is where the restriction site is. */
  function bestHit(p, primerSeq, strand) {
    var seq = P.clean(primerSeq || '');
    if (seq.length < 14) return null;
    return P.bindPrimers(p, seq, { minAnneal: 14 }).filter(function (h) { return h.strand === strand; })[0] || null;
  }

  /* What a slot is actually cutting.

     Either a plasmid from the inventory, or the product of a PCR off one.
     The PCR case is the point of this: a template with no useful site can be
     amplified with primers carrying one on their 5' tails, and the product —
     linear, with the sites now at its ends — digests into a fragment with
     sticky ends like any other. P.pcrProduct already builds tail + body +
     tail and annotates both, so nothing new has to be worked out here.

     Returns either { p } ready to digest, or { error } saying what is still
     missing, in a sentence that names the thing to fix. */
  function slotMolecule(slot) {
    // 'this' is the plasmid open on the page, taken from the draft rather than
    // from the inventory: it may hold edits that have not been saved, and
    // cloning with the version on disk would quietly use the wrong sequence.
    if (slot.kind === 'this') {
      var cur = rec();
      if (!cur) return { error: 'Choose a plasmid.' };
      return { p: asPlasmid(cur), name: cur.name || 'this plasmid' };
    }
    if (slot.kind !== 'pcr') {
      var it = plasmidById(slot.id);
      if (!it) return { error: 'Choose a plasmid.' };
      return { p: asPlasmid(it), name: it.name || 'Untitled' };
    }
    // Same reason as above: amplifying the open plasmid uses what is on the
    // page, not what was last saved.
    var cur2 = rec();
    var tpl = (cur2 && slot.tplId === cur2.id) ? cur2 : plasmidById(slot.tplId);
    if (!tpl) return { error: 'Choose a template to amplify.' };
    var tp = asPlasmid(tpl), tplName = tpl.name || 'the template';
    if (!P.clean(slot.fwd).length || !P.clean(slot.rev).length) {
      return { error: 'Paste both primers, 5′ tail and all.' };
    }
    var f = bestHit(tp, slot.fwd, 1), r = bestHit(tp, slot.rev, -1);
    if (!f) return { error: 'The forward primer does not anneal to ' + tplName + ' — check its 3′ end.' };
    if (!r) return { error: 'The reverse primer does not anneal to ' + tplName + ' — check its 3′ end.' };
    var prod = P.pcrProduct(tp, f, r);
    if (prod.error) return { error: prod.error };
    return {
      p: { name: 'PCR from ' + tplName, seq: prod.seq, topology: 'linear', features: prod.features },
      name: 'PCR from ' + tplName, product: prod, fwd: f, rev: r
    };
  }
  function cutterOptions(p, chosen, i) {
    // The slot may not name a molecule yet — no template chosen, or a primer
    // that does not anneal. Nothing cuts nothing, so offer nothing.
    if (!p || !P.clean(p.seq || '').length) return '<option value="">—</option>';
    var sum = P.enzymeSummary(p).filter(function (e) { return e.count > 0; })
      .sort(function (a, b) { return a.count - b.count || a.name.localeCompare(b.name); });
    return '<option value="">—</option>' + sum.map(function (e) {
      return '<option value="' + esc(e.name) + '"' + (chosen[i] === e.name ? ' selected' : '') + '>' +
        esc(e.name) + ' (' + e.count + ' cut' + (e.count === 1 ? '' : 's') + ')</option>';
    }).join('');
  }
  /* The pieces, to choose between. Each one names what it carries rather than
     counting it: which piece has the gene on it is the entire question being
     asked here, and "2 features" does not answer it. */
  function fragChoice(frags, picked, onChange) {
    if (!frags.length) return '<div class="hint">Choose enzymes above to cut it.</div>';
    return '<div class="pl-frag-list stacked">' + frags.map(function (f, i) {
      return '<label class="pl-frag' + (picked === i ? ' on' : '') + '"><input type="radio" name="' + onChange.name + '" ' +
        (picked === i ? 'checked ' : '') + 'onchange="' + onChange.call + '(' + i + ')">' +
        '<span class="pl-frag-body">' +
          '<span class="pl-frag-line"><strong>' + f.len.toLocaleString() + ' bp</strong> ' +
          '<span>' + esc((f.left.enzyme || 'end')) + ' → ' + esc((f.right.enzyme || 'end')) + '</span></span>' +
          featureChips(f.features) +
        '</span></label>';
    }).join('') + '</div>';
  }
  function slotDigest(slot) {
    var mol = slotMolecule(slot);
    var d = mol.p ? P.digest(mol.p, slot.enz.filter(Boolean)) : { fragments: [], sites: [] };
    d.mol = mol;
    return d;
  }
  function cloneDigests() {
    return { vec: slotDigest(clone.vec), ins: clone.inserts.map(slotDigest) };
  }
  /* Every primer the lab knows: the ones saved on this plasmid, and the
     library behind the Primer Generator and the inventory. Deduplicated by
     sequence, because the same oligo filed in two places is one oligo. */
  function clonePrimerList() {
    var seen = {}, out = [];
    primerList().concat(labPrimers()).forEach(function (pr) {
      var s = P.clean(pr.seq || '');
      if (!s || seen[s]) return;
      seen[s] = true;
      out.push({ name: pr.name || 'primer', seq: s });
    });
    return out;
  }
  function templateOptions(chosen) {
    var all = (getInventory().plasmids || []).filter(function (x) { return P.clean(x.seq || '').length; });
    var cur = rec();
    if (cur && !all.some(function (x) { return x.id === cur.id; })) all = [cur].concat(all);
    if (!all.length) return '<option value="">No plasmid has a sequence yet</option>';
    return all.map(function (o) {
      return '<option value="' + esc(o.id) + '"' + (o.id === chosen ? ' selected' : '') + '>' +
        esc(o.name || 'Untitled') + '</option>';
    }).join('');
  }
  /* The source half of a slot: which molecule, and for a PCR the template and
     the two primers. `which` is -1 for the vector, or the insert's index. */
  function sourceFields(which, slot, others) {
    var kindRow = '<div class="ln-form-row"><label>Source</label><select onchange="plCloneKind(' + which + ',this.value)">' +
      (which < 0
        ? '<option value="this"' + (slot.kind === 'this' ? ' selected' : '') + '>This plasmid</option>'
        : '<option value="plasmid"' + (slot.kind === 'plasmid' ? ' selected' : '') + '>A plasmid</option>') +
      '<option value="pcr"' + (slot.kind === 'pcr' ? ' selected' : '') + '>A PCR product</option>' +
      '</select></div>';

    if (slot.kind === 'pcr') {
      var mol = slotMolecule(slot);
      return '<div class="ln-form-grid">' + kindRow +
          '<div class="ln-form-row"><label>Template</label><select onchange="plClonePcr(' + which + ',\'tplId\',this.value)">' +
            templateOptions(slot.tplId) + '</select></div>' +
        '</div>' +
        primerSlot(which, slot, 'fwd', 'Forward primer') +
        primerSlot(which, slot, 'rev', 'Reverse primer') +
        pcrSummary(mol);
    }

    var pick = which < 0 ? '' :
      '<div class="ln-form-row"><label>Plasmid</label><select onchange="plCloneSrc(' + which + ',this.value)">' +
        (others.length ? others.map(function (o) { return '<option value="' + esc(o.id) + '"' + (o.id === slot.id ? ' selected' : '') + '>' + esc(o.name || 'Untitled') + '</option>'; }).join('')
          : '<option value="">No other plasmid has a sequence yet</option>') + '</select></div>';
    return '<div class="ln-form-grid">' + kindRow + pick + '</div>';
  }
  /* ---- choosing a primer for the PCR ----

     From the library, not by retyping: the lab's primers are already on file
     with their names, and a sequence copied by hand into a cloning dialog is
     a sequence that can be copied wrong. The search also says which ones
     actually anneal to the template that is chosen, worked out with the same
     binder the plasmid page uses — so "which of our primers can I use here"
     is answered by the list rather than by trying them one at a time.

     Pasting is still possible, behind a link, because a primer designed this
     morning for this clone is not in the library yet. */
  function primerSlot(which, slot, field, label) {
    var open = clone.picker && clone.picker.which === which && clone.picker.field === field;
    var chosen = P.clean(slot[field] || '');
    var known = chosen ? primerBySeq(chosen) : null;
    var box;
    if (chosen && !open) {
      box = '<div class="pl-primer-chosen">' +
        '<div><strong>' + esc(known ? known.name : 'Pasted primer') + '</strong>' +
          '<span class="pl-primer-meta">' + chosen.length + ' nt · Tm ' + P.tm(chosen).toFixed(0) + ' °C</span></div>' +
        '<code>' + esc(chosen.length > 46 ? chosen.slice(0, 44) + '…' : chosen) + '</code>' +
        '<div class="pl-primer-acts">' +
          '<button type="button" class="ln-icon-btn" onclick="plClonePickOpen(' + which + ',\'' + field + '\')">Change</button>' +
          '<button type="button" class="ln-icon-btn" onclick="plClonePickClear(' + which + ',\'' + field + '\')">Clear</button>' +
        '</div></div>';
    } else {
      box = '<div class="pl-primer-pick">' +
        '<input class="ln-search sm" id="pl-pick-q-' + field + which + '" placeholder="🔍 Search the primer library by name or sequence"' +
          ' value="' + esc(open ? (clone.picker.q || '') : '') + '"' +
          ' onfocus="plClonePickOpen(' + which + ',\'' + field + '\',true)"' +
          ' oninput="plClonePickSearch(this.value)">' +
        '<div class="pl-primer-results" id="pl-pick-list-' + field + which + '">' +
          (open ? primerResultsHtml(which, slot, field) : '') + '</div>' +
        '<button type="button" class="ln-linkish" onclick="plClonePaste(' + which + ',\'' + field + '\')">' +
          'or paste a sequence that is not in the library yet</button>' +
      '</div>';
    }
    return '<div class="ln-form-row wide"><label>' + esc(label) + ' (5′ → 3′)</label>' + box + '</div>';
  }
  function primerBySeq(seq) {
    var s = P.clean(seq);
    return clonePrimerList().filter(function (pr) { return pr.seq === s; })[0] || null;
  }
  /* The list under the search box. Primers that anneal to the chosen template
     on the strand this slot needs come first and say where they land; the
     rest are still listed, because a primer that does not anneal is usually a
     primer for a different template rather than a mistake. */
  function primerResultsHtml(which, slot, field) {
    var q = ((clone.picker && clone.picker.q) || '').trim().toLowerCase();
    var want = field === 'fwd' ? 1 : -1;
    var tplRec = null, cur = rec();
    if (cur && slot.tplId === cur.id) tplRec = cur; else tplRec = plasmidById(slot.tplId);
    var tp = tplRec ? asPlasmid(tplRec) : null;

    var rows = clonePrimerList().filter(function (pr) {
      if (!q) return true;
      return pr.name.toLowerCase().indexOf(q) >= 0 || pr.seq.toLowerCase().indexOf(q) >= 0;
    }).map(function (pr) {
      var hit = tp ? bestHit(tp, pr.seq, want) : null;
      return { pr: pr, hit: hit };
    });
    rows.sort(function (a, b) {
      if (!!a.hit !== !!b.hit) return a.hit ? -1 : 1;
      return a.pr.name.localeCompare(b.pr.name);
    });

    if (!rows.length) {
      return '<div class="hint">' + (clonePrimerList().length
        ? 'No primer matches that.'
        : 'The primer library is empty. Primers saved on a plasmid or made with the Primer Generator appear here.') + '</div>';
    }
    var anneal = rows.filter(function (r) { return r.hit; }).length;
    return (tp ? '<div class="hint">' + anneal + ' of ' + rows.length + ' anneal' + (anneal === 1 ? 's' : '') +
        ' to ' + esc(tplRec.name || 'the template') + ' reading ' + (want === 1 ? 'forwards' : 'backwards') + '.</div>' : '') +
      rows.slice(0, 40).map(function (r) {
        var pr = r.pr, s = pr.seq;
        return '<button type="button" class="pl-primer-row' + (r.hit ? ' fits' : '') + '"' +
          ' onclick="plClonePickChoose(' + which + ',\'' + field + '\',\'' + esc(s) + '\')">' +
          '<span class="pl-primer-row-name">' + esc(pr.name) + '</span>' +
          '<code>' + esc(s.length > 36 ? s.slice(0, 34) + '…' : s) + '</code>' +
          '<span class="pl-primer-meta">' + s.length + ' nt · Tm ' + P.tm(s).toFixed(0) + ' °C' +
            (r.hit ? ' · anneals at ' + (r.hit.start + 1) + (r.hit.tail ? ', ' + r.hit.tail.length + ' nt tail' : '') : '') +
          '</span></button>';
      }).join('') +
      (rows.length > 40 ? '<div class="hint">' + (rows.length - 40) + ' more — narrow the search.</div>' : '');
  }
  function plClonePickOpen(which, field, keep) {
    if (keep && clone.picker && clone.picker.which === which && clone.picker.field === field) return;
    clone.picker = { which: which, field: field, q: '' };
    plCloneHtml();
    var box = document.getElementById('pl-pick-q-' + field + which);
    if (box) box.focus();
  }
  // Only the results redraw, so the search box keeps focus and the caret.
  function plClonePickSearch(v) {
    if (!clone.picker) return;
    clone.picker.q = v;
    var slot = slotOf(clone.picker.which);
    var list = document.getElementById('pl-pick-list-' + clone.picker.field + clone.picker.which);
    if (list) list.innerHTML = primerResultsHtml(clone.picker.which, slot, clone.picker.field);
  }
  function plClonePickChoose(which, field, seq) {
    clone.picker = null;
    plClonePcr(which, field, seq);
  }
  function plClonePickClear(which, field) {
    clone.picker = null;
    plClonePcr(which, field, '');
  }
  function plClonePaste(which, field) {
    var typed = prompt('Paste the ' + (field === 'fwd' ? 'forward' : 'reverse') +
      ' primer, 5′ → 3′, including any restriction site on its 5′ tail:', '');
    if (typed == null) return;
    var s = P.clean(typed);
    if (!s.length) return;
    clone.picker = null;
    plClonePcr(which, field, s);
  }

  /* What the PCR came out as, before anything is cut. Worth stating: if the
     product is not the length that was expected, every fragment below it is
     answering the wrong question. */
  function pcrSummary(mol) {
    if (mol.error) return '<div class="ln-bulk-note error">' + esc(mol.error) + '</div>';
    var prod = mol.product;
    return '<div class="ln-bulk-note ok"><strong>' + prod.len.toLocaleString() + ' bp</strong> product · ' +
      prod.templateLen.toLocaleString() + ' bp from the template' +
      (prod.tails ? ' plus ' + prod.tails + ' bp of primer tail' : ' and no tails') +
      (prod.wraps ? ' · runs across the origin' : '') +
      ' · anneals at ' + mol.fwd.tm.toFixed(0) + ' and ' + mol.rev.tm.toFixed(0) + ' °C</div>';
  }
  function plCloneHtml() {
    var it = rec(); if (!it) return;
    var others = (getInventory().plasmids || []).filter(function (x) { return x.id !== it.id && P.clean(x.seq || '').length; });
    var d = cloneDigests();
    var vecName = d.vec.mol.name || esc(it.name || 'this plasmid');
    var html = '<button class="ln-close-btn" onclick="closeModal()">×</button><h3>Restriction cloning</h3>' +
      '<p class="ln-bulk-intro">Cut the vector and the inserts, pick the piece to keep from each, and join them. ' +
      'Either side can be a plasmid or a PCR product — amplifying with primers that carry a restriction site on ' +
      'their 5′ tail is how a fragment gets an end its template never had. Every join is checked, so an end that ' +
      'cannot ligate is caught before you order anything.</p>' +
      '<div class="pl-clone-box"><div class="ln-form-section">Vector — ' + esc(vecName) + '</div>' +
      sourceFields(-1, clone.vec, others) +
      '<div class="ln-form-grid">' +
        '<div class="ln-form-row"><label>First enzyme</label><select onchange="plCloneEnz(-1,0,this.value)">' + cutterOptions(d.vec.mol.p, clone.vec.enz, 0) + '</select></div>' +
        '<div class="ln-form-row"><label>Second enzyme (optional)</label><select onchange="plCloneEnz(-1,1,this.value)">' + cutterOptions(d.vec.mol.p, clone.vec.enz, 1) + '</select></div>' +
      '</div>' + fragChoice(d.vec.fragments, clone.vec.pick, { name: 'vecfrag', call: 'plCloneVecPick' }) + '</div>';

    clone.inserts.forEach(function (slot, n) {
      var mol = d.ins[n].mol;
      html += '<div class="pl-clone-box"><div class="ln-form-section">Insert ' + (n + 1) +
        (mol.name ? ' — ' + esc(mol.name) : '') +
        (clone.inserts.length > 1 ? ' <button class="ln-icon-btn danger" onclick="plCloneDropInsert(' + n + ')">✕</button>' : '') + '</div>' +
        sourceFields(n, slot, others) +
        '<div class="ln-form-grid">' +
          '<div class="ln-form-row"><label>Orientation</label><select onchange="plCloneFlip(' + n + ',this.value)">' +
            '<option value="0"' + (slot.flip ? '' : ' selected') + '>As it is</option>' +
            '<option value="1"' + (slot.flip ? ' selected' : '') + '>Turned round</option></select></div>' +
        '</div><div class="ln-form-grid">' +
          '<div class="ln-form-row"><label>First enzyme</label><select onchange="plCloneEnz(' + n + ',0,this.value)">' + cutterOptions(mol.p, slot.enz, 0) + '</select></div>' +
          '<div class="ln-form-row"><label>Second enzyme</label><select onchange="plCloneEnz(' + n + ',1,this.value)">' + cutterOptions(mol.p, slot.enz, 1) + '</select></div>' +
        '</div>' + fragChoice(d.ins[n].fragments, slot.pick, { name: 'insfrag' + n, call: 'plCloneInsPick.bind(null,' + n + ')' }) + '</div>';
    });
    if (clone.inserts.length < 2) html += '<button class="ln-add-btn ghost" onclick="plCloneAddInsert()">+ Add a second insert (three-piece assembly)</button>';
    html += '<div id="pl-clone-out"></div>' +
      '<div class="ln-modal-actions"><button class="ln-modal-cancel" onclick="closeModal()">Cancel</button>' +
      '<button class="ln-modal-save" onclick="plCloneRun()">Check the join</button></div>';
    document.getElementById('ln-modal-content').innerHTML = html;
    plCloneCheck(true);
  }
  function plCloneKind(which, kind) {
    var slot = slotOf(which);
    slot.kind = kind;
    clone.picker = null;
    // The enzymes that cut a plasmid rarely cut its PCR product the same
    // number of times, and a stale choice would silently pick a different
    // fragment, so both go back to unset.
    slot.enz = []; slot.pick = 0;
    if (which >= 0) slot.touched = true;
    plCloneHtml();
  }
  function plClonePcr(which, field, value) {
    var slot = slotOf(which);
    slot[field] = field === 'tplId' ? value : P.clean(value);
    slot.pick = 0;
    plCloneHtml();
  }
  function plCloneEnz(which, slot, val) {
    var target = slotOf(which).enz;
    target[slot] = val;
    if (which < 0) clone.vec.pick = 0;
    else { clone.inserts[which].pick = 0; clone.inserts[which].touched = true; }
    // An insert is cut with the vector's enzymes until someone says otherwise,
    // which is what a plain two-enzyme clone needs.
    if (which < 0) clone.inserts.forEach(function (ins) {
      if (!ins.touched) { ins.enz = clone.vec.enz.slice(); ins.pick = 0; }
    });
    plCloneHtml();
  }
  function plCloneSrc(n, id) { clone.inserts[n].id = id; clone.inserts[n].pick = 0; plCloneHtml(); }
  function plCloneFlip(n, v) { clone.inserts[n].flip = v === '1'; plCloneCheck(); }
  function plCloneVecPick(i) { clone.vec.pick = i; plCloneCheck(); }
  function plCloneInsPick(n, i) { clone.inserts[n].pick = i; plCloneCheck(); }
  function plCloneAddInsert() {
    var others = (getInventory().plasmids || []).filter(function (x) { return x.id !== rec().id; });
    clone.inserts.push({ kind: 'plasmid', id: others.length ? others[0].id : '',
      tplId: rec().id, fwd: '', rev: '', enz: [], pick: 0, flip: false });
    plCloneHtml();
  }
  function plCloneDropInsert(n) { clone.inserts.splice(n, 1); plCloneHtml(); }

  function cloneParts() {
    var d = cloneDigests();
    var parts = [], names = [];
    var v = d.vec.fragments[clone.vec.pick];
    if (!v) return null;
    parts.push({ frag: v, flip: false }); names.push(d.vec.mol.name || 'vector');
    for (var i = 0; i < clone.inserts.length; i++) {
      var f = d.ins[i].fragments[clone.inserts[i].pick];
      if (!f) return null;
      parts.push({ frag: f, flip: clone.inserts[i].flip });
      names.push(d.ins[i].mol.name || ('insert ' + (i + 1)));
    }
    return { parts: parts, names: names };
  }
  function plCloneCheck(quiet) {
    var out = document.getElementById('pl-clone-out');
    if (!out) return;
    var made = cloneParts();
    if (!made) { out.innerHTML = quiet ? '' : '<div class="ln-bulk-note">Choose a piece from each digest.</div>'; return; }
    var res = P.ligate(made.parts, true);
    if (!res.ok) { out.innerHTML = '<div class="ln-bulk-note error">' + esc(res.error) + '</div>'; return; }
    clone.result = res;
    out.innerHTML = '<div class="ln-bulk-note ok"><strong>' + res.seq.length.toLocaleString() + ' bp</strong> circular · ' +
      res.features.length + ' feature' + (res.features.length === 1 ? '' : 's') + ' carried over · joins: ' +
      res.junctions.map(function (j) { return esc(P.describeEnd(j.left)); }).join(', ') + '</div>' +
      '<div class="ln-form-row"><label>Name for the new plasmid</label><input id="pl-clone-name" value="' +
      esc((rec().name || 'construct') + ' + ' + made.names.slice(1).join(' + ')) + '"></div>' +
      '<button class="ln-modal-save" onclick="plCloneCreate()">Create the plasmid</button>';
  }
  function plCloneRun() { plCloneCheck(); }
  function plCloneCreate() {
    var res = clone && clone.result;
    if (!res || !res.ok) return;
    var name = g('pl-clone-name') || 'New construct';
    var me = currentUser() ? currentUser().name : 'Unknown';
    var made = cloneParts();
    var ids = [clone.vec.id || plId].concat(clone.inserts.map(function (x) { return x.id || ''; }));
    /* Every enzyme that made an end, read off the pieces themselves. The
       junction list holds only the joins between consecutive pieces, so on
       a circular ligation the join that closes the circle is not in it —
       taking the enzymes from there recorded a two-enzyme clone as a
       one-enzyme one, which is exactly the detail somebody comes back to
       this panel for. */
    var enzymes = {};
    (res.pieces || []).forEach(function (f) {
      if (f.left && f.left.enzyme) enzymes[f.left.enzyme] = true;
      if (f.right && f.right.enzyme) enzymes[f.right.enzyme] = true;
    });
    var item = { id: uid(), name: name, seq: res.seq, topology: 'circular', len: res.seq.length,
      features: res.features.map(function (f) { return P.normFeature(f, res.seq.length); }).filter(Boolean),
      owner: me, addedBy: me,
      history: historyRecord('Restriction cloning', Object.keys(enzymes).sort().join(' + '),
        historyPieces((res.pieces || []).map(function (f) { return f.seq; }), (made && made.names) || [], ids)),
      notes: 'Built by restriction cloning in the Lab Notebook on ' + new Date().toISOString().slice(0, 10) + '.' };
    DB.upsertInventory('plasmids', item).then(function () {
      clone = null;
      closeModal();
      renderInventory('plasmids');
      openPlasmid(item.id);
    }, function (e) { alert('Could not create the plasmid: ' + e.message); });
  }

  /* ---------- how a construct was made ----------

     A plasmid that came out of the cloning tools knows what it was built
     from, and that knowledge is worth more than the sentence in the notes
     field it used to leave behind. Six months later the question is never
     "was this a Gibson" — it is "which of the two pTEST backbones is this
     actually on, and where does the insert start".

     So the pieces are recorded with their spans and the id of the record
     each came from: enough to colour the map by origin, and enough to walk
     back to the parent even after somebody has renamed it. The parent is
     not frozen into a copy, because a copy would go stale; the name is
     kept alongside the id only so a deleted parent can still be named. */
  var HISTORY_COLORS = ['#cfe3ff', '#d6f0dd', '#ffe6c7', '#eadcff', '#ffd9e0', '#d3f3f0'];
  function historyPieces(seqs, names, ids) {
    var at = 0;
    return seqs.map(function (seq, i) {
      var piece = { name: names[i] || ('piece ' + (i + 1)), start: at, end: at + seq.length,
        sourceId: ids[i] || '', sourceName: names[i] || '' };
      at += seq.length;
      return piece;
    });
  }
  function historyRecord(method, detail, pieces) {
    return { method: method, detail: detail || '', pieces: pieces || [],
      on: new Date().toISOString().slice(0, 10),
      by: currentUser() ? currentUser().name : 'Unknown' };
  }
  // The pieces as map annotations, for the "where did this come from" view.
  function historyAnnotations(it) {
    var h = it && it.history;
    if (!h || !h.pieces || !h.pieces.length) return [];
    return h.pieces.map(function (pc, i) {
      return { name: pc.name, type: 'source', start: pc.start, end: pc.end, strand: 0,
        color: HISTORY_COLORS[i % HISTORY_COLORS.length],
        note: 'From ' + (pc.sourceName || 'an earlier record') };
    });
  }
  function historyHtml(it) {
    var h = it && it.history;
    if (!h) return '';
    var live = getInventory().plasmids || [];
    return '<div class="ln-pl-panel" id="pl-history"><div class="ln-pl-panel-head">' +
      '<h3>How it was made</h3><div class="ln-header-actions">' +
        '<label class="ln-pl-check" title="Shade the map by which piece each stretch came from">' +
          '<input type="checkbox" id="pl-history-colour"' + (plOpts.history ? ' checked' : '') +
          ' onchange="plHistoryColour(this.checked)"> Colour by origin</label></div></div>' +
      '<p class="ln-bulk-intro">' + esc(h.method) + (h.detail ? ' · ' + esc(h.detail) : '') +
        ' · ' + esc(h.by) + ' on ' + esc(h.on) + '</p>' +
      (h.pieces.length ? '<div style="overflow-x:auto;"><table class="ln-table"><thead><tr>' +
        '<th></th><th>Piece</th><th>Came from</th><th class="ln-nowrap">Here</th><th class="ln-nowrap">Length</th>' +
        '</tr></thead><tbody>' + h.pieces.map(function (pc, i) {
          var src = pc.sourceId && live.filter(function (x) { return x.id === pc.sourceId; })[0];
          var from = src
            ? '<a href="#plasmid/' + esc(src.id) + '" class="ln-box-link" onclick="openPlasmid(\'' + esc(src.id) + '\');return false;">' + esc(src.name || 'Untitled') + '</a>'
            : '<span class="hint">' + esc(pc.sourceName || 'not recorded') +
              (pc.sourceId ? ' — no longer in the notebook' : '') + '</span>';
          return '<tr><td><span class="pl-swatch" style="background:' +
            esc(HISTORY_COLORS[i % HISTORY_COLORS.length]) + '"></span></td>' +
            '<td>' + esc(pc.name) + '</td><td>' + from + '</td>' +
            '<td class="ln-nowrap">' + (pc.start + 1) + '–' + pc.end + '</td>' +
            '<td class="ln-nowrap">' + (pc.end - pc.start).toLocaleString() + ' bp</td></tr>';
        }).join('') + '</tbody></table></div>' : '') + '</div>';
  }
  function plHistoryColour(on) {
    plOpts.history = !!on;
    var it = rec(); if (!it) return;
    var p = asPlasmid(it);
    refreshMap(p);
    refreshSeqMap();
  }

  // ---------- primers ----------
  /* Primers live on the plasmid as { name, seq }. Where each one sits is
     worked out from the sequence every time, so editing the plasmid keeps
     them honest rather than leaving a stale position behind. */
  function primerList() { var it = rec(); return (it && it.primers) || []; }
  function primerBindings(p) {
    return primerList().map(function (pr) {
      var hits = P.bindPrimers(p, pr.seq, { minAnneal: PRIMER_MIN_3PRIME });
      hits.forEach(function (h) { h.name = pr.name; });
      return { primer: pr, hits: hits };
    });
  }
  // The annealed stretch, with the bases that disagree with the template marked.
  function annealHtml(h) {
    var off = h.tail.length, miss = {};
    (h.mmIndex || []).forEach(function (i) { miss[i - off] = true; });
    return h.anneal.split('').map(function (c, i) {
      return miss[i] ? '<span class="pcr-tailtext pcr-mm" title="Does not match the template">' + esc(c) + '</span>' : esc(c);
    }).join('');
  }
  function matchWords(h) {
    var mm = (h.mmIndex || []).length, bits = [];
    if (h.tail) bits.push(h.tail.length + ' nt tail');
    if (mm) bits.push(mm + ' mismatch' + (mm === 1 ? '' : 'es'));
    return bits.join(', ') || 'full match';
  }
  function primersHtml(p) {
    var binds = primerBindings(p), stock = primerStock();
    var rows = binds.map(function (b, i) {
      var h = b.hits[0];
      /* Other places it would prime. Eight bases is enough to attach, but
         eight bases turn up by chance all over a plasmid, so a second site
         is only worth a warning when it holds about as well as the first. */
      var others = h ? b.hits.filter(function (x) { return x !== h && x.anneal.length >= Math.min(14, h.anneal.length); }).length : 0;
      var where = !h ? '<span class="warn">does not bind</span>'
        : (h.start + 1) + '–' + h.end + ' ' + (h.strand === -1 ? '←' : '→') +
          (others ? ' <span class="warn">(+' + others + ' more)</span>' : '');
      var waiting = pendingWord(stock[P.clean(b.primer.seq)]);
      return '<tr><td><input type="checkbox" class="pl-pr-pick" value="' + i + '"' + (plPrSel[i] ? ' checked' : '') +
          ' onchange="plPrPick(' + i + ', this.checked)" aria-label="Choose ' + esc(b.primer.name) + '"></td>' +
        '<td>' + esc(b.primer.name) +
          (waiting ? ' <span class="pl-pr-waiting" title="The lab’s primer list has this one as ' + esc(waiting) +
            ', so it cannot be used at the bench yet">' + esc(waiting) + '</span>' : '') + '</td>' +
        '<td><code>' + (h && h.tail ? '<span class="pcr-tailtext">' + esc(h.tail) + '</span>' : '') +
          (h ? annealHtml(h) : esc(b.primer.seq)) + '</code></td>' +
        '<td class="ln-nowrap">' + b.primer.seq.length + ' nt</td>' +
        '<td class="ln-nowrap">' + (h ? h.tm.toFixed(1) + ' °C' : '—') + '</td>' +
        '<td class="ln-nowrap">' + where + '</td>' +
        '<td class="ln-nowrap">' + (h ? matchWords(h) : '—') + '</td>' +
        '<td class="ln-row-actions">' + annotateButton(b, i) +
        '<button class="ln-icon-btn danger" onclick="plDeletePrimer(' + i + ')">✕</button></td></tr>';
    }).join('');
    return '<div class="ln-pl-panel" id="pl-primers"><div class="ln-pl-panel-head"><h3>Primers <span>' + binds.length + '</span></h3>' +
      '<div class="ln-header-actions">' +
        '<button class="ln-add-btn ghost" onclick="openPcr()">⟶ Expected PCR</button>' +
        '<button class="ln-add-btn ghost" onclick="openGibson()">Gibson assembly</button>' +
        '<button class="ln-add-btn ghost" title="Assemble with a Type IIS enzyme" onclick="openGoldenGate()">Golden Gate</button>' +
        '<button class="ln-add-btn ghost" onclick="openPrimerModal()">+ Attach primers</button></div></div>' +
      (binds.length ? '<div class="pl-pr-bulk"><span id="pl-pr-count">Tick primers to act on several at once.</span>' +
          '<button class="ln-icon-btn primary" id="pl-pr-annotate" onclick="plPrAnnotateChosen()">Annotate chosen</button>' +
          '<button class="ln-icon-btn danger" id="pl-pr-detach" onclick="plPrDetachChosen()">Detach chosen</button></div>' : '') +
      (binds.length ? '<div style="overflow-x:auto;"><table class="ln-table"><thead><tr>' +
        '<th><input type="checkbox" id="pl-pr-all" title="Choose every primer" onchange="plPrAll(this.checked)"' +
          (binds.length && binds.every(function (b, i) { return plPrSel[i]; }) ? ' checked' : '') + '></th><th>Name</th><th>Sequence (tail and mismatches pale)</th><th>Length</th><th>Tm</th><th>Binds</th><th>5′ end</th><th class="ln-row-actions">Actions</th></tr></thead><tbody>' + rows + '</tbody></table></div>'
        : '<div class="ln-empty" style="padding:1rem 0;">No primers attached. Attach a pair and the expected PCR can be drawn.</div>') + '</div>';
  }
  /* Several at once. Annotating used to be one press per primer, so putting
     twenty primers on a map was twenty presses, each of which redrew the
     page. The ticks are by position in the attached list and are dropped
     whenever that list changes. */
  var plPrSel = {};
  function plPrChosen() {
    return Object.keys(plPrSel).filter(function (k) { return plPrSel[k]; }).map(Number);
  }
  function plPrHead() {
    var n = plPrChosen().length, boxes = document.querySelectorAll('.pl-pr-pick');
    var all = document.getElementById('pl-pr-all');
    if (all) { all.checked = boxes.length > 0 && n >= boxes.length; all.indeterminate = n > 0 && n < boxes.length; }
    var count = document.getElementById('pl-pr-count');
    if (count) count.textContent = n ? n + ' chosen' : 'Tick primers to act on several at once.';
  }
  function plPrPick(i, on) { plPrSel[i] = !!on; plPrHead(); }
  function plPrAll(on) {
    Array.prototype.forEach.call(document.querySelectorAll('.pl-pr-pick'), function (c) { c.checked = on; plPrSel[+c.value] = !!on; });
    plPrHead();
  }
  function plPrAnnotateChosen() {
    var it = rec(); if (!it) return;
    var chosen = plPrChosen();
    if (!chosen.length) { alert('Tick the primers to annotate first, or the box at the top of the column for all of them.'); return; }
    var binds = primerBindings(asPlasmid(it)), done = 0, unbound = 0;
    chosen.forEach(function (i) {
      var b = binds[i];
      if (!b || !b.hits.length) { unbound++; return; }
      if (annotatePrimer(it, b)) done++;
    });
    plPrSel = {};
    if (done) markPlDirty();
    renderPlasmid();
    var already = chosen.length - done - unbound;
    plNote = done + ' primer' + (done === 1 ? '' : 's') + ' annotated' +
      (already ? ', ' + already + ' already on the map' : '') +
      (unbound ? ', ' + unbound + ' left out because ' + (unbound === 1 ? 'it does' : 'they do') + ' not bind' : '') + '.';
    paintSelection();
  }
  function plPrDetachChosen() {
    var it = rec(); if (!it) return;
    var chosen = plPrChosen();
    if (!chosen.length) { alert('Tick the primers to detach first.'); return; }
    if (!confirm('Detach ' + chosen.length + ' primer' + (chosen.length === 1 ? '' : 's') + ' from this record? Their annotations on the map stay.')) return;
    var drop = {};
    chosen.forEach(function (i) { drop[i] = true; });
    it.primers = (it.primers || []).filter(function (x, n) { return !drop[n]; });
    plPrSel = {};
    markPlDirty(); renderPlasmid();
  }

  /* A primer is annotated once. The button used to add another identical
     feature every time it was pressed, so the map and the feature table
     filled up with copies of one primer. Now it says the primer is on the
     map, and where copies were already made it offers to take them away. */
  function primerFeature(b, len) {
    var h = b.hits[0];
    if (!h) return null;
    return P.normFeature({ name: b.primer.name, type: 'primer_bind', start: h.start, end: h.end, strand: h.strand,
      note: (h.tail ? h.tail.length + ' base 5′ tail not annealed: ' + h.tail : 'Full match') +
        ((h.mmIndex || []).length ? '; ' + h.mmIndex.length + ' mismatch' + (h.mmIndex.length === 1 ? '' : 'es') + ' with the template' : '') }, len);
  }
  // Which of the record's features are this primer, where it binds.
  /* The same name, strand and 3' end. Not the same 5' end: an annotation
     made before mismatches were bridged stops at the mismatch, and it is
     still this primer — it must not be annotated a second time beside it. */
  function primerAnnotations(it, f) {
    var len = P.clean(it.seq || '').length, out = [];
    (it.features || []).forEach(function (raw, n) {
      var x = P.normFeature(raw, len);
      if (x && x.type === 'primer_bind' && x.name === f.name && x.strand === f.strand &&
        (f.strand === -1 ? x.start === f.start : x.end === f.end)) out.push(n);
    });
    return out;
  }
  function annotateButton(b, i) {
    var it = rec(), f = it && primerFeature(b, P.clean(it.seq || '').length);
    if (!f) return '';
    var n = primerAnnotations(it, f).length;
    if (!n) return '<button class="ln-icon-btn" onclick="plAnnotatePrimer(' + i + ')">Annotate</button>';
    if (n === 1) return '<span class="pl-annotated" title="This primer is already on the map and in the feature list">Annotated ✓</span>';
    return '<button class="ln-icon-btn" title="This primer was annotated ' + n + ' times. Keep one." onclick="plAnnotatePrimer(' + i + ')">Remove ' +
      (n - 1) + ' duplicate' + (n === 2 ? '' : 's') + '</button>';
  }

  /* ---- the primers the lab has written down ----
     js/primer-store.js keeps them, in the shared inventory, so this is the
     same list everybody else sees. A gRNA record is one pair, so it arrives
     here as the two primers you would actually order.

     Anything in the inventory that did not come from the primer generator —
     primers entered through the table before it existed — is listed too. */
  function labPrimers() {
    var out = window.PrimerStore ? window.PrimerStore.flat().map(function (x) {
      return { name: x.name, seq: P.clean(x.seq), kind: x.kind, note: x.note, where: x.where };
    }) : [];
    (getInventory().primers || []).forEach(function (r) {
      if (!r || !r.sequence || r.kind) return;        // the generator's own rows arrive above
      out.push({ name: r.name || 'primer', seq: P.clean(r.sequence),
        kind: 'inventory', note: r.application || '', where: r.storage || '' });
    });
    return out.filter(function (x) { return x.seq.length; });
  }
  /* Whether a primer would actually prime on this plasmid.

     bindPrimers grows the annealed stretch from the 3' end until the template
     stops agreeing, which is the end that has to match: a 5' tail hanging
     free is normal and is what adds a site or an overlap, but a primer whose
     3' end does not sit on the template will not extend. Eight bases at the
     3' end is the floor the lab works to: a primer that mostly hangs free —
     a long tail carrying a site or an overlap — still attaches and can still
     be annotated. Anything shorter is listed, so you can see it is there,
     but cannot be ticked.

     Worked out once per primer when the dialog opens, not on every keystroke
     in the search box. */
  var PRIMER_MIN_3PRIME = 8;
  var plPrimerBinds = {};
  function plPrimerBind(seq) {
    if (plPrimerBinds[seq]) return plPrimerBinds[seq];
    var it = rec();
    var hits = it ? P.bindPrimers(asPlasmid(it), seq, { minAnneal: PRIMER_MIN_3PRIME }) : [];
    var best = hits[0] || null;
    return (plPrimerBinds[seq] = {
      ok: !!best && best.anneal.length >= PRIMER_MIN_3PRIME,
      anneal: best ? best.anneal.length : 0,
      start: best ? best.start : 0, end: best ? best.end : 0,
      strand: best ? best.strand : 1, tail: best ? best.tail.length : 0,
      tm: best ? best.tm : 0
    });
  }
  var plPrimerHits = [], plPrimerPicked = [];
  function plPrimerEligible() {
    return plPrimerHits.filter(function (x) { return plPrimerBind(x.seq).ok; });
  }
  function plPrimerPick(seq, on) {
    var at = plPrimerPicked.indexOf(seq);
    if (on && at < 0) plPrimerPicked.push(seq);
    else if (!on && at >= 0) plPrimerPicked.splice(at, 1);
    plPrimerHead();
  }
  function plPrimerAll(on) {
    plPrimerEligible().forEach(function (x) { plPrimerPick(x.seq, on); });
    Array.prototype.forEach.call(document.querySelectorAll('.pl-pm-pick'), function (c) {
      if (!c.disabled) c.checked = on;
    });
    plPrimerHead();
  }
  function plPrimerHead() {
    var all = document.getElementById('pm-all');
    var usable = plPrimerEligible().length;
    var n = plPrimerPicked.length;
    if (all) {
      all.checked = usable > 0 && n >= usable;
      all.indeterminate = n > 0 && n < usable;
      all.disabled = !usable;
    }
    var btn = document.getElementById('pm-attach');
    if (btn) btn.textContent = n ? 'Attach ' + n + ' chosen primer' + (n === 1 ? '' : 's') : 'Attach';
  }
  function plPrimerRows(q) {
    var all = labPrimers();
    q = (q || '').trim().toLowerCase();
    plPrimerHits = !q ? all : all.filter(function (x) {
      return (x.name + ' ' + x.seq + ' ' + x.note + ' ' + x.kind).toLowerCase().indexOf(q) >= 0;
    });
    if (!all.length) {
      return '<div class="ln-empty" style="padding:.8rem 0;">No primers recorded yet. Add them on the Primers page, ' +
        'or type one in above.</div>';
    }
    if (!plPrimerHits.length) return '<div class="ln-empty" style="padding:.8rem 0;">Nothing matches “' + esc(q) + '”.</div>';
    return '<div style="max-height:32vh;overflow:auto;"><table class="ln-table"><thead><tr>' +
      '<th><input type="checkbox" id="pm-all" title="Select every primer that binds" onchange="plPrimerAll(this.checked)"></th>' +
      '<th>Primer</th><th>Sequence</th><th>Binds here</th><th>Kept in</th><th></th></tr></thead><tbody>' +
      plPrimerHits.slice(0, 200).map(function (x, i) {
        var b = plPrimerBind(x.seq);
        var where = b.ok
          ? '<span class="pl-pm-ok">' + b.anneal + ' bp 3′ match</span> · ' + (b.start + 1) + '–' + b.end + ' ' +
            (b.strand === -1 ? '←' : '→') + (b.tail ? ' · ' + b.tail + ' nt tail' : '')
          : '<span class="pl-pm-no">' + (b.anneal ? 'only ' + b.anneal + ' bp' : 'no') + ' 3′ match</span>';
        return '<tr class="' + (b.ok ? '' : 'pl-pm-dim') + '">' +
          '<td><input type="checkbox" class="pl-pm-pick"' +
            ' onchange="plPrimerPick(this.value, this.checked)" value="' + esc(x.seq) + '"' +
            (plPrimerPicked.indexOf(x.seq) >= 0 ? ' checked' : '') +
            (b.ok ? '' : ' disabled title="Needs at least ' + PRIMER_MIN_3PRIME + ' bases matching at the 3′ end"') + '></td>' +
          '<td><strong>' + esc(x.name) + '</strong>' +
          '<span class="pl-primer-kind">' + esc(x.kind) + '</span>' +
          (x.note ? '<div class="hint">' + esc(x.note) + '</div>' : '') + '</td>' +
          '<td><code>' + esc(x.seq.length > 32 ? x.seq.slice(0, 32) + '…' : x.seq) + '</code>' +
          '<div class="hint">' + x.seq.length + ' nt' + (x.seq.length >= 14 ? ' · ' + P.tm(x.seq).toFixed(1) + ' °C' : '') + '</div></td>' +
          '<td class="ln-nowrap">' + where + '</td>' +
          '<td class="ln-nowrap hint">' + esc(x.where) + '</td>' +
          '<td class="ln-nowrap">' + (b.ok ? '<button class="ln-icon-btn" onclick="plPrimerUse(' + i + ')">Use</button>' : '') + '</td></tr>';
      }).join('') +
      '</tbody></table></div>' +
      (plPrimerHits.length > 200 ? '<div class="hint">Showing the first 200 of ' + plPrimerHits.length + '.</div>' : '');
  }
  function openPrimerModal() {
    plPrimerBinds = {}; plPrimerPicked = [];     // this plasmid, this time round
    document.getElementById('ln-modal-content').innerHTML =
      '<button class="ln-close-btn" onclick="closeModal()">×</button><h3>Attach primers</h3>' +
      '<div class="ln-form-row"><label>Name</label><input id="pm-name" placeholder="e.g. HK022_attB_F"></div>' +
      '<div class="ln-form-row"><label>Sequence (5′→3′)</label><input id="pm-seq" placeholder="ATGC…">' +
      '<div class="hint">Bases that do not match the template at the 5′ end are kept as a tail, which is normal for adding a site or an overlap.</div></div>' +
      '<div class="ln-form-row"><label>Or search the lab’s primers</label>' +
      '<input class="ln-search sm" id="pm-search" placeholder="🔍 Name, sequence or description" oninput="plPrimerSearch(this.value)" autocomplete="off">' +
      '<div class="hint">Ordinary primers and gRNA cloning pairs, from the Primers page — the lab\u2019s shared list, so whatever anyone has recorded is here.</div></div>' +
      '<div id="pm-results">' + plPrimerRows('') + '</div>' +
      '<div class="hint">A primer can be ticked once at least ' + PRIMER_MIN_3PRIME +
      ' of its bases match the template at its 3′ end — the rest of it can hang free as a tail. The others are shown, greyed, because a primer that does not ' +
      'prime here may still be the one you were looking for.</div>' +
      '<label class="ln-pl-check pl-pm-annotate"><input type="checkbox" id="pm-annotate" checked> ' +
      'Also annotate them on the map, so they are drawn on the sequence straight away</label>' +
      '<div class="ln-modal-actions"><button class="ln-modal-cancel" onclick="closeModal()">Cancel</button>' +
      '<button class="ln-modal-save" id="pm-attach" onclick="plAddPrimer()">Attach</button></div>';
    document.getElementById('ln-modal-bg').classList.add('open');
    plPrimerHead();
  }
  /* Only the result list is redrawn, so the search box keeps its focus and
     its caret while someone is still typing into it. */
  function plPrimerSearch(v) {
    var out = document.getElementById('pm-results');
    if (out) out.innerHTML = plPrimerRows(v);
    plPrimerHead();
  }
  function plPrimerUse(i) {
    var pick = plPrimerHits[+i];
    if (!pick) return;
    document.getElementById('pm-name').value = pick.name || '';
    document.getElementById('pm-seq').value = pick.seq;
  }
  /* Whatever is ticked, or the one typed in by hand if nothing is. */
  function plAddPrimer() {
    var it = rec(); if (!it) return;
    var have = {};
    (it.primers || []).forEach(function (x) { have[P.clean(x.seq)] = true; });
    var box = document.getElementById('pm-annotate'), alsoAnnotate = !box || box.checked;
    // Put the ones just attached on the map as well, in the same step.
    function annotateNew(seqs) {
      if (!alsoAnnotate) return;
      var fresh = {};
      seqs.forEach(function (q) { fresh[q] = true; });
      primerBindings(asPlasmid(it)).forEach(function (b) {
        if (fresh[P.clean(b.primer.seq)] && b.hits.length) annotatePrimer(it, b);
      });
    }
    plPrSel = {};

    if (plPrimerPicked.length) {
      var bySeq = {};
      labPrimers().forEach(function (x) { bySeq[x.seq] = x; });
      var add = [], already = 0;
      plPrimerPicked.forEach(function (sq) {
        var clean = P.clean(sq);
        if (have[clean]) { already++; return; }
        have[clean] = true;
        add.push({ name: (bySeq[sq] && bySeq[sq].name) || 'primer', seq: clean });
      });
      if (!add.length) { alert('Already attached to this plasmid.'); return; }
      it.primers = (it.primers || []).concat(add);
      annotateNew(add.map(function (x) { return x.seq; }));
      plPrimerPicked = [];
      closeModal(); markPlDirty(); renderPlasmid();
      if (already) plNote = already + ' were already attached.';
      return;
    }

    var seq = P.clean(g('pm-seq'));
    if (seq.length < 10) { alert('That is too short to be a primer.'); return; }
    if (have[seq]) { alert('That primer is already attached to this plasmid.'); return; }
    it.primers = (it.primers || []).concat([{ name: g('pm-name') || 'primer ' + ((it.primers || []).length + 1), seq: seq }]);
    annotateNew([seq]);
    closeModal(); markPlDirty(); renderPlasmid();
  }
  function plDeletePrimer(i) {
    var it = rec(); if (!it) return;
    it.primers = (it.primers || []).filter(function (x, n) { return n !== i; });
    plPrSel = {};
    markPlDirty(); renderPlasmid();
  }
  function plAnnotatePrimer(i) {
    var it = rec(); if (!it) return;
    var p = asPlasmid(it), b = primerBindings(p)[i];
    if (!b || !b.hits.length) return;
    if (annotatePrimer(it, b)) { markPlDirty(); renderPlasmid(); }
  }
  // Puts the primer on the map if it is not there, and leaves exactly one.
  function annotatePrimer(it, b) {
    var len = P.clean(it.seq || '').length;
    var f = primerFeature(b, len);
    if (!f) return false;
    var have = primerAnnotations(it, f);
    if (!have.length) { it.features = (it.features || []).concat([f]); return true; }
    var changed = false;
    // The one that is kept is brought up to date with where the primer lies now.
    var old = P.normFeature(it.features[have[0]], len);
    if (!old || old.start !== f.start || old.end !== f.end || (old.note || '') !== (f.note || '')) {
      it.features[have[0]] = Object.assign({}, it.features[have[0]], { start: f.start, end: f.end, note: f.note });
      changed = true;
    }
    if (have.length > 1) {
      var extra = {};
      have.slice(1).forEach(function (n) { extra[n] = true; });
      it.features = it.features.filter(function (x, n) { return !extra[n]; });
      changed = true;
    }
    return changed;
  }

  /* ---- a new primer, from the bases that are selected ----

     The selection is the primer: as it reads for a forward one, its reverse
     complement for a reverse one. It is written into the lab's primer list —
     the same list the Primers page shows, with the next PR number — and
     attached to this record, so it is on the Primers page and here at once.

     The list is shared and is written straight away; the attachment is part
     of this page and waits for Save like every other edit to it. */
  var plNewPrimer = null;
  /* The sites people actually add to a primer, with the four spare bases in
     front that most of these enzymes need in order to cut that close to the
     end of a fragment — a site flush with the 5′ end is a site that does
     not get cut, and it is the classic way a cloning primer fails. */
  var TAIL_CLAMP = 'AAAA';
  var TAIL_SITES = [
    { name: 'EcoRI', site: 'GAATTC' }, { name: 'BamHI', site: 'GGATCC' },
    { name: 'HindIII', site: 'AAGCTT' }, { name: 'XhoI', site: 'CTCGAG' },
    { name: 'SalI', site: 'GTCGAC' }, { name: 'XbaI', site: 'TCTAGA' },
    { name: 'SpeI', site: 'ACTAGT' }, { name: 'NheI', site: 'GCTAGC' },
    { name: 'NdeI', site: 'CATATG' }, { name: 'NotI', site: 'GCGGCCGC' },
    { name: 'KpnI', site: 'GGTACC' }, { name: 'SacI', site: 'GAGCTC' }
  ];
  function plNewPrimerSite(site) {
    var box = document.getElementById('np-tail');
    if (!box || !site) return;
    box.value = TAIL_CLAMP + site;
    document.getElementById('np-site').selectedIndex = 0;
    plNewPrimerStats();
  }
  // The annealing part and the tail, as the primer would be ordered.
  function plNewPrimerParts() {
    var tail = P.clean(g('np-tail') || ''), anneal = P.clean(g('np-seq') || '');
    return { tail: tail, anneal: anneal, full: tail + anneal };
  }
  function plNewPrimerModal() {
    var it = rec(); if (!it) return;
    if (!plSel) { alert('Drag across the bases the primer should anneal to, then choose this again.'); return; }
    if (!window.PrimerStore || !window.PrimerStore.addRegular) { alert('The lab’s primer list is not available on this page.'); return; }
    var sub = P.clean(it.seq).slice(plSel.start, plSel.end);
    if (sub.length < 10) { alert('Select at least 10 bases to make a primer from — ' + sub.length + ' selected.'); return; }
    if (sub.length > 150) { alert('That selection is ' + sub.length.toLocaleString() + ' bases, which is too long to order as a primer. Select just the stretch it should anneal to.'); return; }
    plNewPrimer = { fwd: sub, rev: P.revcomp(sub), from: plSel.start + 1, to: plSel.end };
    function opts(list, chosen) {
      return list.map(function (v) { return '<option' + (v === chosen ? ' selected' : '') + '>' + esc(v) + '</option>'; }).join('');
    }
    document.getElementById('ln-modal-content').innerHTML =
      '<button class="ln-close-btn" onclick="closeModal()">×</button><h3>Make a new primer</h3>' +
      '<p class="ln-bulk-intro">From bases ' + plNewPrimer.from + '–' + plNewPrimer.to + '. It is added to the lab’s primer list, ' +
      'where the Primers page shows it, and attached to this sequence.</p>' +
      '<div class="ln-form-grid">' +
        '<div class="ln-form-row"><label>Orientation</label><select id="np-dir" onchange="plNewPrimerFlip()">' +
          '<option value="Frw">Forward — reads as selected</option><option value="Rev">Reverse — reverse complement</option></select></div>' +
        '<div class="ln-form-row"><label>Description</label><input id="np-desc" placeholder="e.g. ATP7B exon 8" oninput="plNewPrimerStats()"></div></div>' +
      '<div class="ln-form-row"><label>Anneals to the template (5′→3′)</label><input id="np-seq" value="' + esc(plNewPrimer.fwd) + '" oninput="plNewPrimerStats()" spellcheck="false" style="font-family:ui-monospace,Menlo,monospace;"></div>' +
      /* The 5′ tail: a restriction site for cloning, a Kozak, an overhang.
         It hangs free in the first round and is in every copy after, which
         is why its bases are kept apart from the annealing ones — the two
         have different melting temperatures and only one of them decides
         the annealing step. */
      '<div class="ln-form-grid">' +
        '<div class="ln-form-row"><label>5′ extension (optional)</label>' +
          '<input id="np-tail" placeholder="e.g. a restriction site" oninput="plNewPrimerStats()" spellcheck="false" style="font-family:ui-monospace,Menlo,monospace;"></div>' +
        '<div class="ln-form-row"><label>Add a site</label><select id="np-site" onchange="plNewPrimerSite(this.value)">' +
          '<option value="">Choose an enzyme…</option>' +
          TAIL_SITES.map(function (e) {
            return '<option value="' + esc(e.site) + '">' + esc(e.name) + ' · ' + esc(e.site) + '</option>';
          }).join('') + '</select></div></div>' +
      '<div class="ln-form-row"><label>The primer as ordered</label>' +
        '<div class="np-full" id="np-full"></div><div class="hint" id="np-stats"></div></div>' +
      '<div class="ln-form-grid">' +
        '<div class="ln-form-row"><label>Vendor</label><input id="np-vendor" value="IDT"></div>' +
        '<div class="ln-form-row"><label>Status</label><select id="np-status">' + opts(['Designed', 'Ordered', 'Received'], 'Designed') + '</select></div></div>' +
      '<div class="ln-form-grid">' +
        '<div class="ln-form-row"><label>Freezer</label><input id="np-freezer" value="AE_Freezer 1 (-20C)"></div>' +
        '<div class="ln-form-grid"><div class="ln-form-row"><label>Shelf</label><input id="np-shelf" value="A"></div>' +
          '<div class="ln-form-row"><label>Box</label><input id="np-box" value="1"></div></div></div>' +
      '<label class="ln-pl-check" style="display:block;margin:.2rem 0 .6rem;"><input type="checkbox" id="np-annotate" checked> Annotate it on this sequence</label>' +
      '<div class="ln-modal-actions"><button class="ln-modal-cancel" onclick="closeModal()">Cancel</button>' +
      '<button class="ln-modal-save" id="np-save" onclick="plSaveNewPrimer()">Add primer</button></div>';
    document.getElementById('ln-modal-bg').classList.add('open');
    plNewPrimerStats();
    document.getElementById('np-desc').focus();
  }
  function plNewPrimerFlip() {
    if (!plNewPrimer) return;
    document.getElementById('np-seq').value = g('np-dir') === 'Rev' ? plNewPrimer.rev : plNewPrimer.fwd;
    plNewPrimerStats();
  }
  function plNewPrimerStats() {
    var out = document.getElementById('np-stats'); if (!out) return;
    var parts = plNewPrimerParts();
    var full = document.getElementById('np-full');
    if (full) {
      // The tail is shown pale, the way it is everywhere else on this page.
      full.innerHTML = (parts.tail ? '<span class="pcr-tailtext">' + esc(parts.tail) + '</span>' : '') +
        esc(parts.anneal) || '<span class="hint">nothing yet</span>';
    }
    var bits = [parts.full.length + ' nt'];
    if (parts.tail) bits.push(parts.tail.length + ' nt tail + ' + parts.anneal.length + ' nt annealing');
    if (parts.full.length) bits.push('GC ' + P.gc(parts.full).toFixed(0) + '%');
    /* The annealing temperature is the one that sets the PCR, and for a
       primer with a tail it is not the melting temperature of the whole
       thing — quoting one number here is how a tailed primer ends up run
       at the wrong temperature for its first two cycles. */
    if (parts.anneal.length >= 14) {
      bits.push('Tm ' + P.tm(parts.anneal).toFixed(1) + ' °C' + (parts.tail ? ' annealing' : ''));
    }
    if (parts.tail && parts.full.length >= 14) bits.push(P.tm(parts.full).toFixed(1) + ' °C whole');
    out.textContent = bits.join(' · ') +
      ' · next PR number' + (g('np-desc') ? ', as PR…_' + g('np-desc').slice(0, 20) : '');
  }
  function plSaveNewPrimer() {
    var it = rec(); if (!it) return;
    var parts = plNewPrimerParts(), seq = parts.full, desc = g('np-desc');
    if (parts.anneal.length < 10) { alert('The annealing part is too short to be a primer.'); return; }
    if (seq.length > 150) { alert('That is ' + seq.length + ' bases with the extension, which is too long to order.'); return; }
    if (!desc) { alert('Give the primer a description — it becomes part of its name.'); document.getElementById('np-desc').focus(); return; }
    var annotate = document.getElementById('np-annotate').checked;
    var btn = document.getElementById('np-save');
    btn.disabled = true; btn.textContent = 'Adding…';
    window.PrimerStore.addRegular({ sequence: seq, description: desc, orientation: g('np-dir'),
      vendor: g('np-vendor'), status: g('np-status'), freezer: g('np-freezer'), shelf: g('np-shelf'), box: g('np-box')
    }).then(function (made) {
      var attached = (it.primers || []).some(function (x) { return P.clean(x.seq) === seq; });
      if (!attached) it.primers = (it.primers || []).concat([{ name: made.name, seq: seq }]);
      var onMap = false;
      if (annotate) {
        var b = primerBindings(asPlasmid(it)).filter(function (x) { return P.clean(x.primer.seq) === seq; })[0];
        if (b && b.hits.length) { annotatePrimer(it, b); onMap = true; }
      }
      plNewPrimer = null;
      closeModal(); markPlDirty();
      plNote = made.name + ' is in the lab’s primer list and attached here' +
        (annotate && !onMap ? ', but does not bind this sequence so it was not annotated' : '') + '. Save to keep it on this page.';
      renderPlasmid();
      refreshPrimerApp();
    }, function (e) {
      btn.disabled = false; btn.textContent = 'Add primer';
      alert('Could not add the primer: ' + ((e && e.message) || e));
    });
  }
  /* The Primers page is the generator in a frame, and it reads the list once,
     when it loads. One that is already open would not show the new primer —
     and, holding a list without it, would take it for a deletion the next
     time it saved. So it is loaded again. */
  function refreshPrimerApp() {
    var frame = document.getElementById('ln-primer-app');
    if (!frame || !frame.getAttribute('src')) return;      // never opened: it will read the list fresh
    try { frame.contentWindow.location.reload(); }
    catch (e) { frame.setAttribute('src', frame.getAttribute('data-src')); }
  }

  // ---------- the expected PCR ----------
  function openPcr() {
    var it = rec(); if (!it) return;
    var p = asPlasmid(it), binds = primerBindings(p);
    var fwd = binds.filter(function (b) { return b.hits.some(function (h) { return h.strand === 1; }); });
    var rev = binds.filter(function (b) { return b.hits.some(function (h) { return h.strand === -1; }); });
    if (!fwd.length || !rev.length) { alert('Attach at least one primer that reads forwards and one that reads backwards.'); return; }
    function opts(list, strand) {
      return list.map(function (b) {
        var i = binds.indexOf(b);
        return '<option value="' + i + '">' + esc(b.primer.name) + ' · ' +
          (b.hits.filter(function (h) { return h.strand === strand; })[0].start + 1) + '</option>';
      }).join('');
    }
    document.getElementById('ln-modal-content').innerHTML =
      '<button class="ln-close-btn" onclick="closeModal()">×</button><h3>Expected PCR</h3>' +
      '<div class="ln-form-grid">' +
        '<div class="ln-form-row"><label>Forward primer</label><select id="pcr-f" onchange="plPcrDraw()">' + opts(fwd, 1) + '</select></div>' +
        '<div class="ln-form-row"><label>Reverse primer</label><select id="pcr-r" onchange="plPcrDraw()">' + opts(rev, -1) + '</select></div>' +
      '</div><div id="pcr-out"></div>' +
      '<div class="ln-modal-actions"><button class="ln-modal-cancel" onclick="closeModal()">Close</button></div>';
    document.getElementById('ln-modal-bg').classList.add('open');
    plPcrDraw();
  }
  function plPcrDraw() {
    var it = rec(); if (!it) return;
    var p = asPlasmid(it), binds = primerBindings(p);
    var fb = binds[+document.getElementById('pcr-f').value], rb = binds[+document.getElementById('pcr-r').value];
    var f = fb && fb.hits.filter(function (h) { return h.strand === 1; })[0];
    var r = rb && rb.hits.filter(function (h) { return h.strand === -1; })[0];
    var out = document.getElementById('pcr-out');
    if (!f || !r) { out.innerHTML = '<div class="ln-bulk-note error">Those two primers do not face each other.</div>'; return; }
    var prod = P.pcrProduct(p, f, r);
    if (prod.error) { out.innerHTML = '<div class="ln-bulk-note error">' + esc(prod.error) + '</div>'; return; }
    window.__pcrSeq = prod.seq;
    out.innerHTML = '<div class="pl-pcr-wrap">' + P.pcrMapSvg(p, f, r, { width: 880 }) + '</div>' +
      '<div class="ln-bulk-note ok"><strong>' + prod.len.toLocaleString() + ' bp</strong> · ' +
      prod.templateLen.toLocaleString() + ' bp from the plasmid' + (prod.tails ? ' plus ' + prod.tails + ' bp of primer tail' : '') +
      (prod.wraps ? ' · runs across the origin' : '') + ' · ' +
      'anneals at ' + f.tm.toFixed(0) + ' and ' + r.tm.toFixed(0) + ' °C</div>' +
      '<button class="ln-icon-btn" onclick="plCopyText(window.__pcrSeq)">Copy the product sequence</button>';
  }

  /* ---------- Gibson ----------

     The screen asks the same three questions SnapGene's does, in the same
     order: which pieces, how each one is made, and how long the homology
     should be. Everything else follows from the answers.

     The part that matters for a vector is "how it is made". A vector cut
     with two enzymes is not amplified at all, so it carries no primers and
     both of its ends are picked up by the insert's tails — which is the
     whole reason you can cut one tube of vector and reuse it all month. A
     vector opened by PCR can be opened anywhere, the origin included: from
     4,100 to 300 is a perfectly ordinary backbone and the screen says so
     rather than quietly starting at base 1. */
  var gib = null;
  function openGibson() {
    var it = rec(); if (!it) return;
    if (!P.clean(it.seq || '').length) { alert('Add a sequence first.'); return; }
    var others = (getInventory().plasmids || []).filter(function (x) { return x.id !== it.id && P.clean(x.seq || '').length; });
    gib = { mode: 'length', overlap: 25, overlapTm: 48, tm: 60, ratio: 2, vectorPmol: 0.05,
      pieces: [gibSlot(it.id), gibSlot(others.length ? others[0].id : '')] };
    plGibsonHtml();
    document.getElementById('ln-modal-bg').classList.add('open');
  }
  function gibSlot(id) {
    return { id: id, method: 'pcr', from: '', to: '', enz: [], pick: 0, restoreL: false, restoreR: false };
  }
  function gibSources() {
    var it = rec();
    return [it].concat((getInventory().plasmids || []).filter(function (x) { return x.id !== it.id && P.clean(x.seq || '').length; }));
  }
  function gibSource(pc) {
    var all = gibSources();
    return all.filter(function (x) { return x.id === pc.id; })[0] || null;
  }
  // Each slot turned into a piece, or the reason it could not be.
  function gibBuild() {
    return gib.pieces.map(function (pc, i) {
      var src = gibSource(pc);
      if (!src) return { ok: false, error: 'Choose a plasmid for ' + (i ? 'insert ' + i : 'the vector') + '.' };
      var p = asPlasmid(src);
      var r = P.gibsonPiece(p, { method: pc.method, from: pc.from, to: pc.to,
        enzymes: pc.enz.filter(Boolean), fragment: pc.pick,
        restoreLeft: pc.restoreL, restoreRight: pc.restoreR });
      if (r.ok) { r.piece.srcName = src.name || 'Untitled'; r.piece.plasmid = p; }
      return r;
    });
  }
  function gibOpts() {
    return { overlapMode: gib.mode, overlap: gib.overlap, overlapTm: gib.overlapTm,
      annealTm: gib.tm, ratio: gib.ratio, vectorPmol: gib.vectorPmol };
  }

  function plGibsonHtml() {
    var all = gibSources();
    var built = gibBuild();
    var html = '<button class="ln-close-btn" onclick="closeModal()">×</button><h3>Gibson assembly</h3>' +
      '<p class="ln-bulk-intro">The pieces are joined in the order below and close into a circle. Say how each one ' +
      'is made and the primers follow: a piece amplified by PCR carries the homology on its tails, a piece cut out ' +
      'with enzymes carries nothing and has its ends picked up by the pieces either side. Fifteen to thirty bases ' +
      'of overlap is the usual range, and it has to anneal at the 50 °C the reaction runs at.</p>' +
      '<div class="ln-form-grid">' +
        '<div class="ln-form-row"><label>Overlap</label><select onchange="plGibsonMode(this.value)">' +
          '<option value="length"' + (gib.mode === 'length' ? ' selected' : '') + '>A fixed length</option>' +
          '<option value="tm"' + (gib.mode === 'tm' ? ' selected' : '') + '>As long as its Tm needs</option>' +
        '</select></div>' +
        (gib.mode === 'tm'
          ? '<div class="ln-form-row"><label>Overlap Tm to reach (°C)</label><input type="number" id="gib-otm" min="40" max="70" value="' + gib.overlapTm + '" onchange="plGibsonSet()"></div>'
          : '<div class="ln-form-row"><label>Overlap (bases)</label><input type="number" id="gib-ovl" min="15" max="60" value="' + gib.overlap + '" onchange="plGibsonSet()"></div>') +
        '<div class="ln-form-row"><label>Primer annealing Tm (°C)</label><input type="number" id="gib-tm" min="50" max="72" value="' + gib.tm + '" onchange="plGibsonSet()"></div>' +
      '</div>';

    gib.pieces.forEach(function (pc, n) {
      var src = gibSource(pc), p = src ? asPlasmid(src) : null;
      var r = built[n];
      html += '<div class="pl-clone-box"><div class="ln-form-section">' + (n ? 'Insert ' + n : 'Vector') +
        (gib.pieces.length > 2 ? ' <button class="ln-icon-btn danger" onclick="plGibsonDrop(' + n + ')">✕</button>' : '') + '</div>' +
        '<div class="ln-form-grid">' +
          '<div class="ln-form-row"><label>From</label><select onchange="plGibsonSrc(' + n + ',this.value)">' +
            all.map(function (o) { return '<option value="' + esc(o.id) + '"' + (o.id === pc.id ? ' selected' : '') + '>' + esc(o.name || 'Untitled') + '</option>'; }).join('') +
          '</select></div>' +
          '<div class="ln-form-row"><label>How this piece is made</label><select onchange="plGibsonMethod(' + n + ',this.value)">' +
            '<option value="pcr"' + (pc.method === 'pcr' ? ' selected' : '') + '>Amplified by PCR</option>' +
            '<option value="digest"' + (pc.method === 'digest' ? ' selected' : '') + '>Cut out with enzymes</option>' +
            (p && p.topology === 'linear' ? '<option value="asis"' + (pc.method === 'asis' ? ' selected' : '') + '>Used as it comes (gBlock)</option>' : '') +
          '</select></div>' +
        '</div>';

      if (pc.method === 'pcr' && p) {
        var len = p.seq.length;
        html += '<div class="ln-form-grid">' +
          '<div class="ln-form-row"><label>First base</label><input type="number" min="1" max="' + len + '" placeholder="1" value="' + esc(pc.from) + '" onchange="plGibsonRange(' + n + ',0,this.value)"></div>' +
          '<div class="ln-form-row"><label>Last base</label><input type="number" min="1" max="' + len + '" placeholder="' + len + '" value="' + esc(pc.to) + '" onchange="plGibsonRange(' + n + ',1,this.value)"></div>' +
          '</div>';
        if (p.topology === 'circular') {
          html += '<div class="hint">' + len.toLocaleString() + ' bp, circular. Leave both empty for the whole plasmid. ' +
            'A last base lower than the first runs past the origin, which is how you take a whole backbone opened ' +
            'somewhere other than base 1 — ' +
            '<button class="ln-icon-btn" onclick="plGibsonWhole(' + n + ')">open the whole plasmid at the first base</button>.</div>';
        }
      } else if (pc.method === 'digest' && p) {
        var d = P.gibsonCut(p, pc.enz.filter(Boolean));
        html += '<div class="ln-form-grid">' +
          '<div class="ln-form-row"><label>First enzyme</label><select onchange="plGibsonEnz(' + n + ',0,this.value)">' + cutterOptions(p, pc.enz, 0) + '</select></div>' +
          '<div class="ln-form-row"><label>Second enzyme (optional)</label><select onchange="plGibsonEnz(' + n + ',1,this.value)">' + cutterOptions(p, pc.enz, 1) + '</select></div>' +
          '</div>';
        if (d.fragments.length === 1 && d.fragments[0].linearised) {
          html += '<div class="hint">One cut: the plasmid comes out as a single ' +
            d.fragments[0].len.toLocaleString() + ' bp linear molecule, ' +
            esc(P.describeEnd(d.fragments[0].left)) + ' at both ends.</div>';
          gib.pieces[n].pick = 0;
        } else {
          html += fragChoice(d.fragments, pc.pick, { name: 'gibfrag' + n, call: 'plGibsonPick.bind(null,' + n + ')' });
        }
        var f = d.fragments[pc.pick];
        if (f && (f.leftHalf || f.rightHalf)) {
          html += '<div class="ln-form-grid">' +
            (f.leftHalf ? '<label class="pl-check"><input type="checkbox"' + (pc.restoreL ? ' checked' : '') +
              ' onchange="plGibsonRestore(' + n + ',0,this.checked)"> Put the ' + esc(f.left.enzyme) +
              ' site back at the start (adds ' + esc(f.leftHalf.beforeCut) + ')</label>' : '') +
            (f.rightHalf ? '<label class="pl-check"><input type="checkbox"' + (pc.restoreR ? ' checked' : '') +
              ' onchange="plGibsonRestore(' + n + ',1,this.checked)"> Put the ' + esc(f.right.enzyme) +
              ' site back at the end (adds ' + esc(f.rightHalf.afterCut) + ')</label>' : '') +
            '</div>';
        }
      }

      if (r && r.ok) {
        var pce = r.piece;
        html += '<div class="hint">' + pce.seq.length.toLocaleString() + ' bp' +
          (pce.method === 'pcr' ? ' · bases ' + pce.from.toLocaleString() + '–' + pce.to.toLocaleString() +
            (pce.wraps ? ' <strong>past the origin</strong>' : '') + ' · two primers'
           : pce.method === 'digest' ? ' · ' + esc(P.describeEnd(pce.left)) + ' → ' + esc(P.describeEnd(pce.right)) + ' · no primers'
           : ' · used as it comes') + '</div>' + featureChips(pce.features);
      } else if (r) {
        html += '<div class="ln-bulk-note error">' + esc(r.error) + '</div>';
      }
      html += '</div>';
    });

    if (gib.pieces.length < 8) html += '<button class="ln-add-btn ghost" onclick="plGibsonAdd()">+ Add an insert (up to seven)</button>';
    html += '<div id="gib-out"></div>' +
      '<div class="ln-modal-actions"><button class="ln-modal-cancel" onclick="closeModal()">Cancel</button>' +
      '<button class="ln-modal-save" onclick="plGibsonRun()">Design the primers</button></div>';
    document.getElementById('ln-modal-content').innerHTML = html;
  }

  function plGibsonSet() {
    var v = function (id, fallback) { var el = document.getElementById(id); return el ? (+el.value || fallback) : fallback; };
    gib.overlap = v('gib-ovl', gib.overlap);
    gib.overlapTm = v('gib-otm', gib.overlapTm);
    gib.tm = v('gib-tm', gib.tm);
    gib.ratio = v('gib-ratio', gib.ratio);
    gib.vectorPmol = v('gib-pmol', gib.vectorPmol);
  }
  function plGibsonMode(m) { plGibsonSet(); gib.mode = m === 'tm' ? 'tm' : 'length'; plGibsonHtml(); }
  function plGibsonSrc(n, id) {
    // Enzymes that cut one plasmid rarely cut the next one the same way, so
    // the digest starts again rather than silently picking another fragment.
    gib.pieces[n] = gibSlot(id);
    plGibsonHtml();
  }
  function plGibsonMethod(n, m) {
    var pc = gib.pieces[n];
    pc.method = m; pc.pick = 0; pc.restoreL = false; pc.restoreR = false;
    plGibsonHtml();
  }
  function plGibsonRange(n, which, v) { gib.pieces[n][which ? 'to' : 'from'] = v; plGibsonHtml(); }
  function plGibsonWhole(n) {
    var pc = gib.pieces[n], src = gibSource(pc);
    if (!src) return;
    var len = P.clean(src.seq || '').length;
    var a = parseInt(pc.from, 10);
    if (!(a >= 1 && a <= len)) a = 1;
    pc.from = String(a);
    pc.to = String(a === 1 ? len : a - 1);     // all the way round and back
    plGibsonHtml();
  }
  function plGibsonEnz(n, slot, val) {
    var pc = gib.pieces[n];
    pc.enz[slot] = val;
    pc.restoreL = false; pc.restoreR = false;
    /* Start on the biggest piece. Cutting a vector out of its polylinker
       leaves the backbone and a few dozen bases of MCS, and nobody has ever
       wanted the MCS — offering it first only invites a design built on the
       wrong fragment. */
    pc.pick = 0;
    var src = gibSource(pc);
    if (src) {
      var d = P.gibsonCut(asPlasmid(src), pc.enz.filter(Boolean));
      d.fragments.forEach(function (f, i) { if (f.len > d.fragments[pc.pick].len) pc.pick = i; });
    }
    plGibsonHtml();
  }
  function plGibsonPick(n, i) { gib.pieces[n].pick = i; plGibsonHtml(); }
  function plGibsonRestore(n, which, on) { gib.pieces[n][which ? 'restoreR' : 'restoreL'] = !!on; plGibsonHtml(); }
  function plGibsonAdd() {
    var all = gibSources();
    gib.pieces.push(gibSlot(all.length > 1 ? all[1].id : all[0].id));
    plGibsonHtml();
  }
  function plGibsonDrop(n) { gib.pieces.splice(n, 1); plGibsonHtml(); }

  function plGibsonRun() {
    plGibsonSet();
    var out = document.getElementById('gib-out');
    var built = gibBuild();
    var bad = built.filter(function (r) { return !r.ok; })[0];
    if (bad) { out.innerHTML = '<div class="ln-bulk-note error">' + esc(bad.error) + '</div>'; return; }
    var pieces = built.map(function (r) { return r.piece; });
    var res = P.designGibson(pieces, gibOpts());
    if (res.error) { out.innerHTML = '<div class="ln-bulk-note error">' + esc(res.error) + '</div>'; return; }
    gib.result = res;
    gib.built = pieces;

    var lens = res.junctions.map(function (j) { return j.len; });
    var spread = Math.min.apply(null, lens) === Math.max.apply(null, lens)
      ? lens[0] + ' bases' : Math.min.apply(null, lens) + '–' + Math.max.apply(null, lens) + ' bases';
    var html = '<div class="ln-bulk-note ok"><strong>' + res.product.seq.length.toLocaleString() + ' bp</strong> circular · ' +
      res.pieces + ' pieces · ' + res.junctions.length + ' joins of ' + spread + ' · ' +
      res.primers.length + ' primer' + (res.primers.length === 1 ? '' : 's') + ' to order · ' +
      res.product.features.length + ' feature' + (res.product.features.length === 1 ? '' : 's') + ' carried over</div>';

    /* Which primer carries each overlap goes under the join rather than in a
       column of its own: it is a sentence, not a value, and five columns of
       sequence do not fit a dialog. */
    html += '<div class="ln-form-section">The joins</div>' +
      '<div style="max-height:26vh;overflow:auto;"><table class="ln-table"><thead><tr><th>Join</th><th>Shared sequence</th><th>Length</th><th>Tm</th></tr></thead><tbody>' +
      res.junctions.map(function (j) {
        var carrier = res.parts[j.carrier.piece];
        return '<tr><td>' + esc(j.from) + ' → ' + esc(j.to) +
            '<div class="hint">on the ' + esc(carrier ? carrier.name : '') + ' ' + j.carrier.dir + ' primer' +
            (j.restore ? ', with the ' + esc(j.restoredBy) + ' site put back' : '') + '</div></td>' +
          '<td><code class="pl-seq-out">' + esc(j.seq) +
            (j.restore ? '<span class="pcr-tailtext">' + esc(j.restore) + '</span>' : '') + '</code></td>' +
          '<td class="ln-nowrap">' + j.len + ' nt</td>' +
          '<td class="ln-nowrap">' + j.tm.toFixed(1) + ' °C</td></tr>';
      }).join('') + '</tbody></table></div>';

    html += '<div class="ln-form-section">The primers to order</div>' +
      '<div style="max-height:30vh;overflow:auto;"><table class="ln-table"><thead><tr><th>Primer</th><th>Sequence (tail pale)</th><th>Length</th><th>Anneal Tm</th><th></th></tr></thead><tbody>' +
      res.primers.map(function (pr) {
        return '<tr><td class="ln-nowrap">' + esc(pr.name) + '</td>' +
          '<td><code class="pl-seq-out">' + (pr.tail ? '<span class="pcr-tailtext">' + esc(pr.tail) + '</span>' : '') + esc(pr.anneal) + '</code></td>' +
          '<td class="ln-nowrap">' + pr.seq.length + ' nt</td>' +
          '<td class="ln-nowrap">' + pr.tmAnneal.toFixed(1) + ' °C</td>' +
          '<td><button class="ln-icon-btn" onclick="plCopyText(\'' + pr.seq + '\')">Copy</button></td></tr>';
      }).join('') + '</tbody></table></div>';
    if (!res.primers.length) html += '<div class="hint">Nothing to order: every piece is cut out rather than amplified.</div>';

    html += gibAmountsHtml(res);

    if (res.warnings.length) {
      html += '<div class="ln-bulk-note error"><strong>Worth a second look</strong><ul>' +
        res.warnings.map(function (w) { return '<li>' + esc(w) + '</li>'; }).join('') + '</ul></div>';
    }
    if (res.bench && res.bench.length) {
      html += '<div class="ln-bulk-note"><strong>At the bench</strong><ul>' +
        res.bench.map(function (w) { return '<li>' + esc(w) + '</li>'; }).join('') + '</ul></div>';
    }

    html += '<div class="ln-form-row" style="margin-top:.6rem;"><label>Name for the assembled plasmid</label>' +
      '<input id="gib-name" value="' + esc(pieces.map(function (f) { return f.srcName || f.name; }).join(' + ')) + '"></div>' +
      '<button class="ln-modal-save" onclick="plGibsonCreate()">Create the plasmid</button>' +
      '<button class="ln-icon-btn" onclick="plCopyText(window.__gibAll)">Copy every primer</button>';
    out.innerHTML = html;
    window.__gibAll = res.primers.map(function (pr) { return pr.name + '\t' + pr.seq; }).join('\n');
  }

  /* How much of each piece goes in the tube. Gibson is set up in pmol, not
     in ng: the vector low, the inserts in excess, and 0.03–0.2 pmol of DNA
     in all. The ng column is only there because that is what the Nanodrop
     reads. */
  function gibAmountsHtml(res) {
    var a = res.amounts;
    return '<div class="ln-form-section">Setting up the reaction</div>' +
      '<div class="ln-form-grid">' +
        '<div class="ln-form-row"><label>Insert : vector</label><input type="number" id="gib-ratio" min="1" max="10" step="0.5" value="' + a.ratio + '" onchange="plGibsonAmountsAgain()"></div>' +
        '<div class="ln-form-row"><label>Vector (pmol)</label><input type="number" id="gib-pmol" min="0.01" max="0.5" step="0.01" value="' + a.vectorPmol + '" onchange="plGibsonAmountsAgain()"></div>' +
      '</div>' +
      '<table class="ln-table"><thead><tr><th>Piece</th><th>Length</th><th>pmol</th><th>ng</th></tr></thead><tbody>' +
      a.rows.map(function (r) {
        return '<tr><td>' + esc(r.name) + ' <span class="hint">' + r.role + '</span></td>' +
          '<td class="ln-nowrap">' + r.bp.toLocaleString() + ' bp</td>' +
          '<td class="ln-nowrap">' + r.pmol.toFixed(3) + '</td>' +
          '<td class="ln-nowrap">' + r.ng.toFixed(1) + ' ng</td></tr>';
      }).join('') + '</tbody></table>' +
      '<div class="hint">' + a.totalPmol.toFixed(2) + ' pmol of DNA in all, in ' + a.volume +
      ' µL with the master mix, ' + a.minutes + ' minutes at 50 °C.</div>';
  }
  function plGibsonAmountsAgain() {
    plGibsonSet();
    if (gib.result) plGibsonRun();
  }

  function plGibsonCreate() {
    var res = gib && gib.result;
    if (!res) return;
    var me = currentUser() ? currentUser().name : 'Unknown';
    var seq = res.product.seq;
    var pieces = gib.built || [];
    var how = pieces.map(function (f) {
      return (f.srcName || f.name) + ' ' + (f.method === 'digest' ? 'cut with ' + (f.enzymes || []).join(' + ')
        : f.method === 'asis' ? 'as it comes' : 'amplified ' + f.from + '–' + f.to + (f.wraps ? ' past the origin' : ''));
    }).join('; ');
    var item = { id: uid(), name: g('gib-name') || 'Gibson product', seq: seq, topology: 'circular', len: seq.length,
      features: res.product.features.map(function (f) { return P.normFeature(f, seq.length); }).filter(Boolean),
      owner: me, addedBy: me,
      primers: res.primers.map(function (pr) { return { name: pr.name, seq: pr.seq }; }),
      history: historyRecord('Gibson assembly', res.overlap + ' base overlaps',
        historyPieces(pieces.map(function (f) { return f.seq; }),
          pieces.map(function (f) { return f.name; }),
          gib.pieces.map(function (pc) { return pc.id; }))),
      notes: 'Designed as a Gibson assembly of ' + res.pieces + ' pieces in the Lab Notebook on ' +
        new Date().toISOString().slice(0, 10) + '. ' + how + '. Overlaps ' +
        (res.overlapMode === 'tm' ? 'set by melting temperature' : 'set to ' + res.overlap + ' bases') + '.' };
    DB.upsertInventory('plasmids', item).then(function () {
      gib = null; closeModal(); renderInventory('plasmids'); openPlasmid(item.id);
    }, function (e) { alert('Could not create the plasmid: ' + e.message); });
  }

  /* ---------- Golden Gate ----------

     Unlike the restriction cloning screen, the order is not chosen here:
     one Type IIS enzyme cuts everything, and the overhangs decide what
     joins what. So the screen asks for the pieces and the enzyme, and then
     reports the order it worked out — or which part of the design makes
     that order impossible. */
  var gg = null;
  function openGoldenGate() {
    var it = rec(); if (!it) return;
    if (!P.clean(it.seq || '').length) { alert('Add a sequence first.'); return; }
    var others = (getInventory().plasmids || []).filter(function (x) { return x.id !== it.id && P.clean(x.seq || '').length; });
    gg = { enzyme: 'BsaI', parts: [
      { id: it.id, pick: 0 },
      { id: others.length ? others[0].id : '', pick: 0 }
    ] };
    document.getElementById('ln-modal-content').className = 'ln-modal gel';
    plGoldenHtml();
    document.getElementById('ln-modal-bg').classList.add('open');
  }
  function ggSources() {
    var it = rec();
    return [it].concat((getInventory().plasmids || []).filter(function (x) {
      return x.id !== it.id && P.clean(x.seq || '').length;
    }));
  }
  // Each part digested with the chosen enzyme, and the pieces it could give.
  function ggDigest(part) {
    var src = ggSources().filter(function (x) { return x.id === part.id; })[0];
    if (!src) return null;
    var p = asPlasmid(src);
    var d = P.digest(p, [gg.enzyme]);
    return { src: src, p: p, fragments: d.fragments, sites: d.sites };
  }
  /* Only pieces with an overhang at both ends can take part, so those are
     what the menu offers — a backbone with one cut end and one plain end
     cannot be in a Golden Gate and listing it only invites the question. */
  function ggUsable(d) {
    return (d ? d.fragments : []).map(function (f, i) { return { f: f, i: i }; })
      .filter(function (x) { return x.f.left.ohang && x.f.right.ohang; });
  }
  function plGoldenHtml() {
    var all = ggSources();
    var chosen = [], problems = [];
    var rows = gg.parts.map(function (part, n) {
      var d = ggDigest(part);
      var usable = ggUsable(d);
      if (d && !usable.length) {
        problems.push('“' + (d.src.name || 'Untitled') + '” has no piece with a ' + esc(gg.enzyme) +
          ' overhang at both ends — ' + (d.sites.length ? 'it is cut ' + d.sites.length + ' time' +
          (d.sites.length === 1 ? '' : 's') + ', but not in a way that releases a piece' : 'it is not cut at all') + '.');
      }
      var at = usable.filter(function (x) { return x.i === part.pick; })[0] || usable[0];
      if (at) chosen.push({ name: (d.src.name || 'Untitled'), frag: at.f, id: d.src.id });
      return '<div class="pl-gg-part">' +
        '<div class="ln-form-row"><label>' + (n === 0 ? 'Vector' : 'Part ' + n) + '</label>' +
          '<select onchange="plGoldenSet(' + n + ',\'id\',this.value)">' +
            all.map(function (x) {
              return '<option value="' + esc(x.id) + '"' + (x.id === part.id ? ' selected' : '') + '>' +
                esc(x.name || 'Untitled') + '</option>';
            }).join('') + '</select></div>' +
        '<div class="ln-form-row"><label>Piece</label>' +
          (usable.length
            ? '<select onchange="plGoldenSet(' + n + ',\'pick\',this.value)">' +
              usable.map(function (x) {
                return '<option value="' + x.i + '"' + (at && x.i === at.i ? ' selected' : '') + '>' +
                  x.f.len.toLocaleString() + ' bp · ' + esc(x.f.left.ohang) + '…' + esc(x.f.right.ohang) + '</option>';
              }).join('') + '</select>'
            : '<span class="hint">nothing usable</span>') + '</div>' +
        (gg.parts.length > 2 ? '<button type="button" class="ln-icon-btn danger" onclick="plGoldenDrop(' + n + ')">✕</button>' : '') +
        '</div>';
    }).join('');

    var res = chosen.length >= 2 ? P.goldenGate(chosen, gg.enzyme) : null;
    document.getElementById('ln-modal-content').innerHTML =
      '<button class="ln-close-btn" onclick="closeModal()">×</button><h3>Golden Gate assembly</h3>' +
      '<p class="ln-bulk-intro">One Type IIS enzyme cuts every piece, and the four-base overhangs decide what joins ' +
      'what — so the order is worked out here rather than chosen. Each piece is the stretch between two of the ' +
      'enzyme’s sites.</p>' +
      '<div class="ln-form-row"><label>Enzyme</label><select onchange="plGoldenSet(-1,\'enzyme\',this.value)">' +
        P.TYPE_IIS.map(function (n) {
          var e = P.ENZYMES.filter(function (x) { return x.n === n; })[0];
          return '<option value="' + esc(n) + '"' + (n === gg.enzyme ? ' selected' : '') + '>' + esc(n) +
            ' · ' + esc(e ? e.s : '') + '</option>';
        }).join('') + '</select></div>' +
      '<div class="pl-gg-parts">' + rows + '</div>' +
      '<button type="button" class="ln-icon-btn" onclick="plGoldenAdd()">+ Add a part</button>' +
      (problems.length ? '<div class="ln-bulk-note error">' + problems.join('<br>') + '</div>' : '') +
      (res ? plGoldenResult(res) : '') +
      '<div class="ln-modal-actions"><button class="ln-modal-cancel" onclick="closeModal()">Close</button>' +
        (res && res.ok ? '<button class="ln-modal-save" onclick="plGoldenCreate()">Create the plasmid</button>' : '') +
      '</div>';
    gg.result = res && res.ok ? res : null;
  }
  function plGoldenResult(res) {
    if (!res.ok) return '<div class="ln-bulk-note error">' + esc(res.error) + '</div>';
    var total = res.product.seq.length;
    return '<div class="ln-bulk-note ok"><strong>' + total.toLocaleString() + ' bp</strong> circular · ' +
        res.order.length + ' pieces · ' + res.product.features.length + ' feature' +
        (res.product.features.length === 1 ? '' : 's') + ' carried over</div>' +
      (res.warnings.length ? '<div class="ln-bulk-note error">' + res.warnings.map(esc).join('<br>') + '</div>' : '') +
      '<div style="overflow-x:auto;"><table class="ln-table"><thead><tr><th>Order</th><th>Piece</th>' +
        '<th class="ln-nowrap">Starts</th><th class="ln-nowrap">Ends</th><th class="ln-nowrap">Length</th>' +
        '</tr></thead><tbody>' + res.order.map(function (o, i) {
          return '<tr><td class="ln-nowrap">' + (i + 1) + '</td><td>' + esc(o.name) + '</td>' +
            '<td class="ln-nowrap"><code>' + esc(o.left) + '</code></td>' +
            '<td class="ln-nowrap"><code>' + esc(o.right) + '</code></td>' +
            '<td class="ln-nowrap">' + o.len.toLocaleString() + ' bp</td></tr>';
        }).join('') + '</tbody></table></div>' +
      '<div class="ln-form-row"><label>Name for the new plasmid</label><input id="gg-name" value="' +
        esc(res.order.map(function (o) { return o.name; }).join(' + ').slice(0, 80)) + '"></div>';
  }
  function plGoldenSet(n, field, value) {
    if (n < 0) { gg[field] = value; gg.parts.forEach(function (p) { p.pick = 0; }); }
    else {
      var part = gg.parts[n]; if (!part) return;
      part[field] = field === 'pick' ? parseInt(value, 10) : value;
      if (field === 'id') part.pick = 0;
    }
    plGoldenHtml();
  }
  function plGoldenAdd() {
    var all = ggSources();
    gg.parts.push({ id: all.length > 1 ? all[1].id : all[0].id, pick: 0 });
    plGoldenHtml();
  }
  function plGoldenDrop(n) { gg.parts.splice(n, 1); plGoldenHtml(); }
  function plGoldenCreate() {
    var res = gg && gg.result;
    if (!res || !res.ok) return;
    var me = currentUser() ? currentUser().name : 'Unknown';
    var seq = res.product.seq;
    var item = { id: uid(), name: g('gg-name') || 'Golden Gate product', seq: seq,
      topology: 'circular', len: seq.length, kind: 'plasmid',
      features: res.product.features.map(function (f) { return P.normFeature(f, seq.length); }).filter(Boolean),
      owner: me, addedBy: me,
      history: historyRecord('Golden Gate', res.enzyme, res.order.map(function (o) {
        return { name: o.name, start: o.start, end: o.end, sourceId: o.id || '', sourceName: o.name };
      })),
      notes: 'Assembled with ' + res.enzyme + ' in the Lab Notebook on ' + new Date().toISOString().slice(0, 10) + '.' };
    DB.upsertInventory('plasmids', item).then(function () {
      gg = null; closeModal(); renderInventory('plasmids'); openPlasmid(item.id);
    }, function (e) { alert('Could not create the plasmid: ' + e.message); });
  }

  /* ---------- checking the sequencing ----------

     The last step: the reads came back, does the construct say what it was
     designed to say. Reads are not stored on the record — they are evidence
     about one preparation on one day, and the place for that is the
     experiment entry, not a field on the plasmid that nobody updates when
     the next miniprep is sequenced. What this does is answer the question
     while you have the file open. */
  var seqCheck = null;
  function openSeqCheck() {
    var it = rec(); if (!it) return;
    if (!P.clean(it.seq || '').length) { alert('There is no sequence here to check the reads against.'); return; }
    seqCheck = { reads: [], results: null, note: '' };
    plSeqCheckHtml();
    document.getElementById('ln-modal-content').className = 'ln-modal gel';
    document.getElementById('ln-modal-bg').classList.add('open');
  }
  function plSeqCheckHtml() {
    var it = rec(); if (!it) return;
    var res = seqCheck.results;
    document.getElementById('ln-modal-content').innerHTML =
      '<button class="ln-close-btn" onclick="closeModal()">×</button><h3>Check the sequencing</h3>' +
      '<p class="ln-bulk-intro">Paste the reads, or choose the files your sequencing service sent. Each one is ' +
      'placed on <strong>' + esc(it.name || 'this record') + '</strong>, on whichever strand fits, and anything that ' +
      'disagrees is listed with its position. Plain sequence or FASTA — a trace file (.ab1) is not read here, ' +
      'so export the sequence from it first.</p>' +
      '<div class="ln-form-row"><label>Reads</label>' +
        '<textarea id="sc-text" rows="5" spellcheck="false" placeholder="Paste a sequence, or several in FASTA:&#10;>GFP_F&#10;ACGT…" ' +
        'style="font-family:ui-monospace,Menlo,monospace;font-size:12.5px;"></textarea></div>' +
      '<div class="ln-form-row"><input type="file" id="sc-files" multiple accept=".fa,.fasta,.seq,.txt,.fas" onchange="plSeqCheckFiles(this)">' +
        '<div class="hint">The file name becomes the read name, which is usually the primer.</div></div>' +
      (seqCheck.note ? '<div class="ln-bulk-note">' + esc(seqCheck.note) + '</div>' : '') +
      '<div class="ln-modal-actions" style="margin-bottom:.6rem;">' +
        '<button class="ln-modal-cancel" onclick="closeModal()">Close</button>' +
        '<button class="ln-modal-save" onclick="plSeqCheckRun()">Align the reads</button></div>' +
      (res ? plSeqCheckResults(it, res) : '');
  }
  async function plSeqCheckFiles(input) {
    var files = Array.prototype.slice.call(input.files || []);
    if (!files.length) return;
    var added = 0;
    for (var i = 0; i < files.length; i++) {
      var text = await files[i].text();
      var reads = P.parseReads(text);
      reads.forEach(function (r, n) {
        // A one-read file is named after the file; a FASTA keeps its own names.
        seqCheck.reads.push({ name: reads.length === 1 ? files[i].name.replace(/\.[^.]+$/, '') : r.name, seq: r.seq });
        added++;
      });
    }
    seqCheck.note = added ? added + ' read' + (added === 1 ? '' : 's') + ' read from ' +
      files.length + ' file' + (files.length === 1 ? '' : 's') + '. Press "Align the reads".'
      : 'Nothing in those files looked like a sequence.';
    plSeqCheckHtml();
  }
  function plSeqCheckRun() {
    var it = rec(); if (!it) return;
    var typed = P.parseReads(document.getElementById('sc-text').value || '');
    var all = seqCheck.reads.concat(typed);
    if (!all.length) { alert('Paste a read, or choose a file.'); return; }
    var p = asPlasmid(it);
    seqCheck.results = all.map(function (r) {
      var out = P.alignRead(p, r.seq, {});
      out.name = r.name || 'read';
      out.readLength = P.clean(r.seq).length;
      return out;
    });
    seqCheck.note = '';
    plSeqCheckHtml();
  }
  function plSeqCheckResults(it, res) {
    var ok = res.filter(function (r) { return r.ok; });
    var bad = res.filter(function (r) { return !r.ok; });
    var p = asPlasmid(it);
    var diffs = ok.reduce(function (n, r) { return n + r.differences.length; }, 0);
    /* The headline is the thing somebody is actually asking, said plainly.
       A clean result still says what it did not cover, because "no
       differences" over half the plasmid is not the same answer as "no
       differences" over all of it. */
    var covered = coveredBases(ok, P.clean(it.seq).length);
    var pct = (covered / P.clean(it.seq).length) * 100;
    var head = !ok.length ? '<div class="ln-bulk-note error">None of those reads could be placed on this record.</div>'
      : '<div class="ln-bulk-note ' + (diffs ? 'error' : 'ok') + '">' +
        (diffs ? '<strong>' + diffs + ' difference' + (diffs === 1 ? '' : 's') + '</strong> from the expected sequence'
               : '<strong>No differences</strong> where the reads cover it') +
        ' · ' + ok.length + ' read' + (ok.length === 1 ? '' : 's') + ' placed · ' +
        pct.toFixed(0) + '% of the ' + P.clean(it.seq).length.toLocaleString() + ' bases covered' +
        (pct < 99.5 ? ' — the rest is unchecked' : '') + '</div>';

    return head +
      '<div class="pl-cov-wrap">' + P.alignmentSvg(p, ok, { width: 860 }) + '</div>' +
      (ok.length ? '<div style="overflow-x:auto;"><table class="ln-table"><thead><tr><th>Read</th><th>Strand</th>' +
        '<th class="ln-nowrap">Covers</th><th class="ln-nowrap">Identity</th><th class="ln-nowrap">Trimmed</th>' +
        '<th>Differences</th></tr></thead><tbody>' +
        ok.map(function (r) {
          return '<tr><td>' + esc(r.name) + '</td>' +
            '<td class="ln-nowrap">' + (r.strand === -1 ? '← reverse' : '→ forward') + '</td>' +
            '<td class="ln-nowrap">' + (r.start + 1) + '–' + r.end + (r.wraps ? ' <em>(crosses origin)</em>' : '') + '</td>' +
            '<td class="ln-nowrap">' + (r.identity * 100).toFixed(1) + '%</td>' +
            '<td class="ln-nowrap hint">' + (r.trimmedStart + r.trimmedEnd) + ' nt</td>' +
            '<td>' + (r.differences.length
              ? r.differences.slice(0, 12).map(function (d) {
                  return '<span class="pl-diff ' + esc(d.kind) + '">' + esc(P.diffText(d)) + '</span>';
                }).join(' ') + (r.differences.length > 12 ? ' <span class="hint">and ' + (r.differences.length - 12) + ' more</span>' : '')
              : '<span class="pl-cov-clean">clean</span>') + '</td></tr>';
        }).join('') + '</tbody></table></div>' : '') +
      (bad.length ? '<div class="ln-bulk-note">' + bad.map(function (r) {
        return esc(r.name || 'A read') + ' — ' + esc(r.reason);
      }).join('<br>') + '</div>' : '') +
      '<div class="hint">Ends are trimmed where the read stops agreeing, which is a weaker rule than the quality ' +
      'scores in a trace file — a difference in the first or last few bases of a read is worth looking at in the ' +
      'trace before believing it.</div>';
  }
  /* How much of the record the reads actually sit on, counted once per base
     so two reads over the same stretch do not add up to twice the plasmid. */
  function coveredBases(results, len) {
    if (!len) return 0;
    var seen = new Uint8Array(len);
    results.forEach(function (r) {
      var spans = r.wraps ? [[r.start, len], [0, r.end]] : [[r.start, r.end]];
      spans.forEach(function (sp) {
        for (var i = Math.max(0, sp[0]); i < Math.min(len, sp[1]); i++) seen[i] = 1;
      });
    });
    var n = 0;
    for (var k = 0; k < len; k++) if (seen[k]) n++;
    return n;
  }

  /* ---------- the agarose gel ----------

     A gel is the one tool here that is about several records at once: you
     run the clone beside its parent and beside a ladder, and the question
     is whether the pattern matches. So it opens from the list pages rather
     than from inside one record, and every lane picks its own record.

     The lanes are a plan, not a result. Nothing is saved: the point is to
     decide which digest to set up, and a plan worth keeping is written into
     the experiment entry where the real photograph will go beside it. */
  var gel = null;
  function gelRecords() {
    return (getInventory().plasmids || []).filter(function (x) { return P.clean(x.seq || '').length; });
  }
  function gelRecord(id) {
    return gelRecords().filter(function (x) { return x.id === id; })[0] || null;
  }
  /* Opened from a list page with nothing in hand, or from inside a record
     that has just been cut — in which case that record and the enzymes that
     cut it are already in the first lane. Having to leave the digest, find
     the record again in a menu and tick the same two enzymes a second time
     is the kind of errand that stops a gel being looked at. */
  function openGel(prefillId, enzymes) {
    var all = gelRecords();
    if (!all.length) {
      alert('Nothing has a sequence yet. Add or import one and it can be run on a gel.');
      return;
    }
    var want = prefillId ? gelRecord(prefillId) : null;
    if (prefillId && !want) {
      alert('This record has no sequence yet, so there is nothing to run on a gel.');
      return;
    }
    var first = want || all[0];
    gel = { percent: 1, ladder: '1 kb',
      lanes: [{ id: first.id, enzymes: (enzymes || []).filter(Boolean).slice() }] };
    // Several lanes side by side need more room than a form does; closeModal
    // puts the box back to its usual width afterwards.
    document.getElementById('ln-modal-content').className = 'ln-modal gel';
    plGelHtml();
    document.getElementById('ln-modal-bg').classList.add('open');
  }
  /* From the record's own toolbar. Enzymes chosen by hand come with it;
     the menu's own settings do not, because "all sites" is twenty enzymes
     and a lane cut with twenty enzymes is not a gel anybody ran. */
  function plGelFromHere() {
    var it = rec(); if (!it) return;
    if (!P.clean(it.seq || '').length) { alert('Add a sequence before running this on a gel.'); return; }
    openGel(plId, plOpts.enzymes === 'custom' ? plOpts.enzymeNames : []);
  }
  // Every lane as P.gelLane wants it, the ladder first where there is one.
  function gelLaneSpecs() {
    var out = [];
    if (gel.ladder) out.push(P.gelLane({ ladder: gel.ladder }, { percent: gel.percent }));
    gel.lanes.forEach(function (ln) {
      var src = gelRecord(ln.id);
      if (!src) return;
      var p = asPlasmid(src);
      out.push(P.gelLane({ name: src.name || 'Untitled', seq: p.seq, topology: p.topology,
        features: p.features, enzymes: ln.enzymes }, { percent: gel.percent }));
    });
    return out;
  }
  /* The records to choose from, grouped the way the sidebar groups them, so
     a cDNA is found under cDNAs rather than in one long list of everything. */
  function gelRecordOptions(chosen) {
    var all = gelRecords(), groups = {};
    all.forEach(function (x) {
      var tab = cloningTab(kindOf(x));
      (groups[tab] = groups[tab] || []).push(x);
    });
    return CLONING_TABS.filter(function (t) { return groups[t]; }).map(function (tab) {
      return '<optgroup label="' + esc(INV_LABELS[tab].many) + '">' +
        groups[tab].map(function (x) {
          return '<option value="' + esc(x.id) + '"' + (x.id === chosen ? ' selected' : '') + '>' +
            esc(x.name || 'Untitled') + ' · ' + P.clean(x.seq || '').length.toLocaleString() + ' bp</option>';
        }).join('') + '</optgroup>';
    }).join('');
  }
  /* The enzymes offered for a lane are the ones that actually cut it, fewest
     cuts first — a diagnostic digest wants the enzyme that gives two clean
     bands, and hunting for it down an alphabetical list of two hundred is
     how people give up and use the one they always use. */
  function gelEnzymeOptions(lane) {
    var src = gelRecord(lane.id);
    if (!src) return '';
    var sum = P.enzymeSummary(asPlasmid(src), P.ENZYMES).filter(function (e) {
      return e.count > 0 && lane.enzymes.indexOf(e.name) < 0;
    }).sort(function (a, b) { return a.count - b.count || a.name.localeCompare(b.name); });
    return sum.map(function (e) {
      return '<option value="' + esc(e.name) + '">' + esc(e.name) + ' · ' + e.count +
        ' cut' + (e.count === 1 ? '' : 's') + '</option>';
    }).join('');
  }
  function plGelHtml() {
    var lanes = gelLaneSpecs();
    var svg = P.gelSvg(lanes, { run: 340 });
    window.__gelSvg = svg;
    var samples = lanes.filter(function (l) { return l.kind === 'sample'; });
    document.getElementById('ln-modal-content').innerHTML =
      '<button class="ln-close-btn" onclick="closeModal()">×</button><h3>Agarose gel</h3>' +
      '<p class="ln-bulk-intro">What the digest would look like before you set it up. Bands are drawn by mass, ' +
      'so a small fragment is faint because on the real gel it is faint; two fragments too close to separate ' +
      'are drawn as the one band you would actually see.</p>' +
      '<div class="ln-form-grid">' +
        '<div class="ln-form-row"><label>Agarose</label><select onchange="plGelOpt(\'percent\', this.value)">' +
          P.GEL_RANGES.map(function (g) {
            return '<option value="' + g.pct + '"' + (g.pct === gel.percent ? ' selected' : '') + '>' +
              g.pct.toFixed(1) + '% · resolves ' + P.gelBpLabel(g.lo) + '–' + P.gelBpLabel(g.hi) + '</option>';
          }).join('') + '</select></div>' +
        '<div class="ln-form-row"><label>Ladder</label><select onchange="plGelOpt(\'ladder\', this.value)">' +
          P.LADDERS.map(function (l) {
            return '<option value="' + esc(l.name) + '"' + (l.name === gel.ladder ? ' selected' : '') + '>' + esc(l.name) + '</option>';
          }).join('') + '<option value="">No ladder</option></select></div>' +
      '</div>' +
      '<div class="pl-gel-lanes">' + gel.lanes.map(function (ln, i) {
        return '<div class="pl-gel-lane">' +
          '<select class="pl-gel-rec" onchange="plGelSet(' + i + ',\'id\',this.value)">' + gelRecordOptions(ln.id) + '</select>' +
          '<div class="pl-gel-picks">' +
            ln.enzymes.map(function (n) {
              return '<button type="button" class="pl-gel-chip" title="Take ' + esc(n) + ' out of this lane" ' +
                'onclick="plGelDropEnzyme(' + i + ',\'' + esc(n) + '\')">' + esc(n) + ' ×</button>';
            }).join('') +
            '<select class="pl-gel-add" onchange="plGelAddEnzyme(' + i + ',this.value)">' +
              '<option value="">' + (ln.enzymes.length ? '+ another enzyme' : '+ enzyme (uncut)') + '</option>' +
              gelEnzymeOptions(ln) + '</select>' +
          '</div>' +
          (gel.lanes.length > 1 ? '<button type="button" class="ln-icon-btn danger" title="Remove this lane" onclick="plGelDropLane(' + i + ')">✕</button>' : '') +
        '</div>';
      }).join('') + '</div>' +
      '<button type="button" class="ln-icon-btn" onclick="plGelAddLane()">+ Add lane</button>' +
      /* A record with no sequence cannot be cut, so it is not in the menu —
         said out loud, because hunting for a plasmid that is in the
         inventory and not in this list is otherwise a puzzle with no clue. */
      (function () {
        var n = ((getInventory().plasmids || []).length) - gelRecords().length;
        return n > 0 ? '<div class="hint">' + n + ' record' + (n === 1 ? ' is' : 's are') +
          ' not listed above, because ' + (n === 1 ? 'it has' : 'they have') +
          ' no sequence yet — paste or import one and it can be cut.</div>' : '';
      }()) +
      '<div class="pl-gel-wrap">' + svg + '</div>' +
      /* Numbered to match the picture, so "lane 3" means the same thing in
         the drawing, in this table and at the bench. */
      (samples.length ? '<div style="overflow-x:auto;"><table class="ln-table"><thead><tr><th>Lane</th><th>Record</th><th>Digest</th>' +
        '<th class="ln-nowrap">Pieces</th><th>Sizes (bp)</th></tr></thead><tbody>' +
        lanes.map(function (l, i) {
          if (l.kind !== 'sample') return '';
          return '<tr><td class="ln-nowrap">' + (i + 1) + '</td><td>' + esc(l.name) + '</td><td>' + esc(l.note || '—') + '</td>' +
            '<td class="ln-nowrap">' + (l.uncut ? '—' : l.lengths.length) + '</td>' +
            '<td>' + l.lengths.map(function (n) { return n.toLocaleString(); }).join(', ') + '</td></tr>';
        }).join('') + '</tbody></table></div>' : '') +
      '<div class="ln-modal-actions">' +
        '<button class="ln-modal-cancel" style="margin-right:auto;" onclick="plGelDownload()">↓ Download the gel (SVG)</button>' +
        '<button class="ln-modal-cancel" onclick="closeModal()">Close</button></div>';
  }
  function plGelOpt(field, value) {
    gel[field] = field === 'percent' ? parseFloat(value) : value;
    plGelHtml();
  }
  function plGelSet(i, field, value) {
    var lane = gel.lanes[i]; if (!lane) return;
    lane[field] = value;
    // The enzymes belonged to the record that has just been swapped out; an
    // enzyme that cut the old one may not cut this one at all.
    if (field === 'id') lane.enzymes = [];
    plGelHtml();
  }
  function plGelAddEnzyme(i, name) {
    var lane = gel.lanes[i];
    if (!lane || !name || lane.enzymes.indexOf(name) >= 0) { plGelHtml(); return; }
    lane.enzymes.push(name);
    plGelHtml();
  }
  function plGelDropEnzyme(i, name) {
    var lane = gel.lanes[i]; if (!lane) return;
    lane.enzymes = lane.enzymes.filter(function (n) { return n !== name; });
    plGelHtml();
  }
  function plGelAddLane() {
    var last = gel.lanes[gel.lanes.length - 1];
    // The same record again, undigested: the next lane is nearly always the
    // same plasmid with another enzyme, or its uncut control.
    gel.lanes.push({ id: last ? last.id : (gelRecords()[0] || {}).id, enzymes: [] });
    plGelHtml();
  }
  function plGelDropLane(i) {
    gel.lanes.splice(i, 1);
    if (!gel.lanes.length) gel.lanes.push({ id: (gelRecords()[0] || {}).id, enzymes: [] });
    plGelHtml();
  }
  function plGelDownload() {
    download('agarose-gel-' + new Date().toISOString().slice(0, 10) + '.svg',
      window.__gelSvg || '', 'image/svg+xml');
  }

  // ---------- saving ----------
  /* Empty number box: whatever was there before, so a value this form could
     not show as a number is not quietly wiped by opening the page. */
  function concFromForm(was) {
    var el = document.getElementById('pl-conc');
    if (!el) return was || '';
    var n = String(el.value || '').trim();
    if (!n) return el.dataset.raw || '';
    return window.formatConc ? window.formatConc(n, g('pl-conc-unit')) : n + ' ' + g('pl-conc-unit');
  }
  function savePlasmid() {
    var it = rec(); if (!it) return;
    if (!stored()) { alert('This plasmid is no longer in the inventory, so it cannot be saved.'); return; }
    var name = g('pl-name');
    if (!name) { alert('Please give the plasmid a name.'); document.getElementById('pl-name').focus(); return; }
    var btn = document.getElementById('ln-pl-save'), st = document.getElementById('ln-pl-status');
    btn.disabled = true; btn.textContent = 'Saving…';
    /* Only fields the form actually drew. The identity block differs by kind,
       so reading a missing input would write an empty string over a value
       this page never showed — a gene's page would silently clear the
       resistance of a record that used to be a plasmid. */
    function kept(id, was) {
      var el = document.getElementById(id);
      return el ? el.value : (was || '');
    }
    var item = Object.assign({}, it, {
      name: name, backbone: kept('pl-backbone', it.backbone), insert: kept('pl-insert', it.insert),
      resistance: kept('pl-resistance', it.resistance),
      species: kept('pl-species', it.species), accession: kept('pl-accession', it.accession),
      locus: kept('pl-locus', it.locus), source: kept('pl-source', it.source),
      topology: g('pl-topology') === 'linear' ? 'linear' : 'circular',
      conc: concFromForm(it.conc), kit: g('pl-kit'), stock: g('pl-stock'), owner: getSelectOrManual('pl-owner'),
      freezer: g('pl-freezer'), box: g('pl-box'), position: g('pl-position'), location: g('pl-location'),
      mapLink: g('pl-mapLink'), notes: g('pl-notes'),
      seq: P.clean(it.seq || ''), features: it.features || [], primers: it.primers || [], len: P.clean(it.seq || '').length
    });
    DB.upsertInventory('plasmids', item).then(function () {
      plDraft = JSON.parse(JSON.stringify(item));
      plDirty = false;
      st.textContent = 'Saved ✓ ' + new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      st.className = 'ln-entry-status saved';
      btn.disabled = false; btn.textContent = 'Save';
      renderInventory(cloningTab(item.kind));
      if (window.LabTabs) LabTabs.refresh();   // drop the dot, pick up a rename
    }, function (e) {
      st.textContent = 'Not saved'; st.className = 'ln-entry-status dirty';
      btn.disabled = false; btn.textContent = 'Save';
      alert('Could not save the plasmid: ' + e.message);
    });
  }

  // ---------- importing ----------
  /* Reading the file and handing it to the parser is js/plasmid-import.js's
     job: it decides from the extension whether to read text or bytes, and it
     rejects with a reason rather than handing back a half-parsed result. The
     one thing kept here is the retry for a SnapGene file that arrived without
     its .dna extension, which happens often enough to be worth a second
     read. */
  async function parseOne(file) {
    var Imp = window.PlasmidImport;
    try {
      return await Imp.readFile(file);
    } catch (err) {
      if (!Imp.isTextFormat(file.name)) throw err;
      try {
        return await Imp.readFile(new File([file], file.name + '.dna', { type: file.type }));
      } catch (ignored) {
        throw err;                   // the first complaint is the useful one
      }
    }
  }
  /* One file onto the plasmid already open. Kept apart from the file picker
     so the same path can be driven with a File from anywhere. */
  async function importFileIntoThis(file) {
    var it = rec(); if (!it || !file) return;
    var res;
    try { res = await parseOne(file); } catch (e) { alert(e.message); return; }
    if (P.clean(it.seq || '').length &&
      !confirm('Replace the sequence and features of this plasmid with ' + file.name + ' (' + res.plasmid.seq.length + ' bp, ' + res.plasmid.features.length + ' features)?')) return;
    it.seq = res.plasmid.seq;
    it.features = res.plasmid.features;
    it.topology = res.plasmid.topology;
    if (!it.name || /^untitled/i.test(it.name)) it.name = res.plasmid.name;
    plCaret = 0; plSel = null; plUndo = []; plRedo = [];
    recomputeSites();
    // A FASTA or a raw sequence arrives with nothing marked on it.
    offerAnnotate();
    markPlDirty(); renderPlasmid();
  }
  function plImportIntoThis() {
    var input = document.createElement('input');
    input.type = 'file';
    input.accept = '.gb,.gbk,.genbank,.ape,.dna,.fa,.fasta,.fna,.fsa,.seq,.txt';
    input.onchange = function () { importFileIntoThis(input.files && input.files[0]); };
    input.click();
  }

  /* ---- dropping a sequence file onto the page ----
     The same import as the button, with the file coming off a drag. A file
     arrives from a mail client or a vendor's download as often as from a file
     dialog, and dragging it onto the plasmid is the shorter way round.

     The listeners go on the section, which notebook.html owns and which
     outlives any render, rather than on the body renderPlasmid rewrites —
     and once, because wire() runs again on every render.

     Only a drag carrying files counts. Dragging selected bases out of the
     sequence editor is a text drag, and treating that as an import would be
     a confusing way to lose a plasmid. */
  var plDropDepth = 0;
  function dragHasFiles(e) {
    var types = e.dataTransfer && e.dataTransfer.types;
    return !!types && Array.prototype.indexOf.call(types, 'Files') >= 0;
  }
  function wirePlasmidDrop() {
    var sect = document.getElementById('ln-plasmid');
    if (!sect || sect.getAttribute('data-drop-wired')) return;
    sect.setAttribute('data-drop-wired', '1');

    function stop() { plDropDepth = 0; sect.classList.remove('ln-pl-dropping'); }

    // dragenter and dragleave both fire again for every child the pointer
    // crosses, so the highlight follows a depth count, not the last event.
    sect.addEventListener('dragenter', function (e) {
      if (!dragHasFiles(e) || !rec()) return;
      e.preventDefault();
      if (++plDropDepth === 1) sect.classList.add('ln-pl-dropping');
    });
    sect.addEventListener('dragover', function (e) {
      if (!dragHasFiles(e) || !rec()) return;
      e.preventDefault();                  // without this the drop never arrives
      e.dataTransfer.dropEffect = 'copy';
    });
    sect.addEventListener('dragleave', function (e) {
      if (!dragHasFiles(e)) return;
      if (--plDropDepth <= 0) stop();
    });
    sect.addEventListener('drop', function (e) {
      if (!dragHasFiles(e) || !rec()) return;
      e.preventDefault();                  // or the browser opens the file itself
      stop();
      var files = e.dataTransfer.files;
      if (!files || !files.length) return;
      if (files.length > 1) {
        alert('Drop one file to give this plasmid its sequence. To add several plasmids at once, use “Import sequences” on the Plasmids page.');
        return;
      }
      importFileIntoThis(files[0]);        // which asks before replacing a sequence
    });
  }

  /* Several sequence files at once, each becoming its own plasmid. */
  function openPlasmidImport() {
    plImport = null;
    document.getElementById('ln-modal-content').innerHTML =
      '<button class="ln-close-btn" onclick="closeModal()">×</button><h3>Import plasmid sequences</h3>' +
      '<p class="ln-bulk-intro">Choose one or more sequence files. Each becomes a plasmid, keeping the annotations the file already carries.</p>' +
      '<div class="ln-bulk-step"><span class="ln-bulk-num">1</span><div><strong>Choose the files</strong>' +
        '<div class="hint">GenBank (.gb, .gbk), SnapGene (.dna), FASTA (.fa, .fasta) or a plain sequence (.txt, .seq).</div>' +
        '<input type="file" id="pl-import-files" multiple accept=".gb,.gbk,.genbank,.ape,.dna,.fa,.fasta,.fna,.fsa,.seq,.txt" onchange="plPreviewImport(this)"></div></div>' +
      '<div id="pl-import-preview"></div>' +
      '<div class="ln-modal-actions"><button class="ln-modal-cancel" onclick="closeModal()">Cancel</button>' +
      '<button class="ln-modal-save" id="pl-import-save" disabled onclick="plRunImport()">Add plasmids</button></div>';
    document.getElementById('ln-modal-bg').classList.add('open');
  }
  async function plPreviewImport(input) {
    var out = document.getElementById('pl-import-preview'), btn = document.getElementById('pl-import-save');
    plImport = null; btn.disabled = true;
    var files = Array.prototype.slice.call(input.files || []);
    if (!files.length) { out.innerHTML = ''; return; }
    out.innerHTML = '<div class="ln-bulk-note">Reading ' + files.length + ' file' + (files.length === 1 ? '' : 's') + '…</div>';
    var ok = [], bad = [];
    for (var i = 0; i < files.length; i++) {
      try {
        ok.push({ file: files[i], res: await parseOne(files[i]) });
      } catch (e) { bad.push(files[i].name + ' — ' + e.message); }
    }
    plImport = ok;
    out.innerHTML = (ok.length ? '<div style="overflow-x:auto;"><table class="ln-table"><thead><tr><th>File</th><th>Name</th><th>Format</th><th>Length</th><th>Features</th></tr></thead><tbody>' +
      ok.map(function (o) {
        return '<tr><td>' + esc(o.file.name) + '</td><td>' + esc(o.res.plasmid.name) + '</td><td>' + esc(o.res.format) + '</td>' +
          '<td class="ln-nowrap">' + o.res.plasmid.seq.length.toLocaleString() + ' bp ' + (o.res.plasmid.topology === 'circular' ? '○' : '—') + '</td>' +
          '<td>' + o.res.plasmid.features.length + '</td></tr>';
      }).join('') + '</tbody></table></div>' : '') +
      (bad.length ? '<div class="ln-bulk-note error">Could not read: ' + esc(bad.join('; ')) + '</div>' : '');
    if (ok.length) { btn.disabled = false; btn.textContent = 'Add ' + ok.length + ' plasmid' + (ok.length === 1 ? '' : 's'); }
  }
  async function plRunImport() {
    if (!plImport || !plImport.length) return;
    var btn = document.getElementById('pl-import-save'), out = document.getElementById('pl-import-preview');
    btn.disabled = true; btn.textContent = 'Adding…';
    var me = currentUser() ? currentUser().name : 'Unknown', added = 0, failed = null;
    // Filed under the page the import was started from: a file brought in on
    // the DNA Blocks page is a DNA block, not a plasmid nobody can find there.
    var kind = (CLONING_TABS.indexOf(currentInvTab) >= 0 && INV_KIND[currentInvTab]) || 'plasmid';
    for (var i = 0; i < plImport.length; i++) {
      var pl = plImport[i].res.plasmid;
      try {
        await DB.upsertInventory('plasmids', { id: uid(), name: pl.name, seq: pl.seq, topology: pl.topology, kind: kind,
          features: pl.features, len: pl.seq.length, insert: pl.definition || '', owner: me, addedBy: me });
        added++;
      } catch (e) { failed = e.message; break; }
    }
    plImport = null;
    renderInventory(cloningTab(kind));
    out.innerHTML = (added ? '<div class="ln-bulk-note ok">Added ' + added + ' plasmid' + (added === 1 ? '' : 's') + '.</div>' : '') +
      (failed ? '<div class="ln-bulk-note error">Stopped: ' + esc(failed) + '</div>' : '');
    btn.textContent = 'Done'; btn.disabled = false; btn.onclick = closeModal;
    document.getElementById('pl-import-files').value = '';
  }

  // ---------- exporting ----------
  // Through js/save-file.js, which also copes with a window that may not download.
  function download(filename, text, type) {
    return window.LabSave.save(filename, (type === 'text/csv' ? '\ufeff' : '') + text, (type || 'text/plain') + ';charset=utf-8');
  }
  function safeName(s) { return String(s || 'plasmid').replace(/[^a-z0-9._-]+/gi, '-').replace(/^-|-$/g, '') || 'plasmid'; }
  function plExportMenu(btn) {
    var old = document.getElementById('pl-export-menu');
    if (old) { old.remove(); return; }
    var menu = document.createElement('div');
    menu.id = 'pl-export-menu';
    menu.className = 'ln-pl-menu';
    menu.innerHTML = [['gb', 'GenBank (.gb)'], ['fa', 'FASTA (.fa)'], ['csv', 'Features (.csv)']]
      .map(function (o) { return '<button type="button" onclick="plExport(\'' + o[0] + '\')">' + o[1] + '</button>'; }).join('');
    dropMenu(btn, menu);
  }
  function plExport(kind) {
    var it = rec(); if (!it) return;
    var menu = document.getElementById('pl-export-menu'); if (menu) menu.remove();
    var p = asPlasmid(it), base = safeName(it.name);
    if (!p.seq.length && kind !== 'csv') { alert('This plasmid has no sequence yet.'); return; }
    if (kind === 'gb') download(base + '.gb', P.toGenBank(p));
    else if (kind === 'fa') download(base + '.fa', P.toFasta(p));
    else download(base + '-features.csv', P.featuresCsv(p), 'text/csv');
  }
  /* The whole plasmid list as CSV, including the sequence, so it can be kept
     outside the notebook or loaded into another tool. */
  function exportPlasmidsCSV() {
    var items = getInventory().plasmids || [];
    if (!items.length) { alert('There are no plasmids to export yet.'); return; }
    var cols = [['Name', 'name'], ['Backbone', 'backbone'], ['Insert', 'insert'], ['Resistance', 'resistance'],
      ['Length (bp)', null], ['Topology', 'topology'], ['Concentration', 'conc'], ['Extraction kit', 'kit'],
      ['Source glycerol stock', 'stock'], ['Owner', 'owner'], ['Freezer', 'freezer'], ['Box', 'box'],
      ['Position', 'position'], ['Other location', 'location'], ['Map link', 'mapLink'], ['Notes', 'notes'],
      ['Features', null], ['Sequence', 'seq']];
    var rows = [cols.map(function (c) { return c[0]; })].concat(items.map(function (it) {
      return cols.map(function (c) {
        if (c[0] === 'Length (bp)') return P.clean(it.seq || '').length || '';
        if (c[0] === 'Features') return (it.features || []).map(function (f) { return f.name; }).join('; ');
        return it[c[1]] == null ? '' : it[c[1]];
      });
    }));
    download('elias-lab-plasmids-' + new Date().toISOString().slice(0, 10) + '.csv',
      rows.map(function (r) { return r.map(P.csvCell).join(','); }).join('\r\n'), 'text/csv');
  }

  // ---------- events ----------
  /* The handlers sit on the page container, so they survive the sequence being
     redrawn; the editor's own keyboard and clipboard handlers sit on the
     document and only act while a plasmid is open. */
  function wire() {
    var box = document.getElementById('ln-plasmid-body');
    box.addEventListener('input', function (e) {
      if (e.target.id === 'pl-find') { plOpts.find = e.target.value; seqMapOptions(); return; }
      if (e.target.closest('.ln-pl-meta')) markPlDirty();
    });
    box.addEventListener('change', function (e) {
      if (e.target.id === 'pl-enzymes') {
        plOpts.enzymes = e.target.value;
        if (e.target.value === 'custom') { openEnzymePanel(); return; }
        seqMapOptions(); return;
      }
      if (e.target.id === 'pl-frame') { plOpts.frame = e.target.value; seqMapOptions(); return; }
      if (e.target.id === 'pl-cds') { plOpts.cds = e.target.checked; seqMapOptions(); return; }
      if (e.target.closest('.ln-pl-meta')) markPlDirty();
    });
    box.addEventListener('mousedown', function (e) { if (e.target.closest('#pl-seq-map')) edMouseDown(e); });
    box.addEventListener('mouseup', function (e) { if (e.target.closest('#pl-seq-map')) edMouseUp(e); });
    wirePlasmidDrop();
  }
  /* The sequence view is a div SeqViz fills, so "is it focused" means the
     focus is somewhere inside it — its own event router takes focus when you
     click the bases. */
  /* Either box: the viewer once there are bases, and the empty box before
     there are any. The empty one used to say "type or paste a sequence
     here" while being unable to receive either — it was not focusable, so
     the keyboard and paste handlers, which both ask whether the sequence
     has focus, never heard anything. A new record could only be filled from
     a file, which is not what the box said. */
  function seqHasFocus() {
    var host = document.getElementById('pl-seq-map') || document.getElementById('pl-seq-empty');
    return !!host && (document.activeElement === host || host.contains(document.activeElement));
  }
  document.addEventListener('keydown', function (e) {
    if (lnCurrentSection !== 'plasmid' || !seqHasFocus()) return;
    edKeyDown(e);
  });
  document.addEventListener('paste', function (e) {
    if (lnCurrentSection !== 'plasmid' || !seqHasFocus()) return;
    edPaste(e);
  });

  // ---------- opening a plasmid from the inventory list ----------
  /* `kind` says which of the three Molecular Cloning pages the record belongs
     to; the page it is created from decides, and a cDNA or a gene is linear
     by default because that is what you are handed. All three open the same
     sequence page: the tools do not care which it is. */
  function newPlasmid(kind) {
    var me = currentUser() ? currentUser().name : 'Unknown';
    kind = kind || 'plasmid';
    var item = { id: uid(), name: '', seq: '', kind: kind,
      topology: kind === 'plasmid' ? 'circular' : 'linear',
      features: [], owner: me, addedBy: me };
    DB.upsertInventory('plasmids', item).then(function () {
      renderInventory(cloningTab(kind));
      openPlasmid(item.id);
      setTimeout(function () { var n = document.getElementById('pl-name'); if (n) n.focus(); }, 80);
    }, function (e) { alert('Could not create the plasmid: ' + e.message); });
  }

  /* A copy of a record, to work on without touching the original: the
     sequence, the features, the attached primers and what is written about
     it all come across. Where the tube sits does not — the copy is a new
     record, not a second tube in the same square, and a box map that drew
     two in one position would be reporting a clash that is not there. */
  function copyName(name, taken) {
    var base = (String(name || '').trim() || 'Untitled') + ' copy';
    var out = base, n = 2;
    while (taken[out.toLowerCase()]) out = base + ' ' + (n++);
    return out;
  }
  function copyPlasmid(id) {
    var all = getInventory().plasmids || [];
    var src = all.filter(function (x) { return x.id === id; })[0];
    if (!src) return;
    var taken = {};
    all.forEach(function (x) { taken[String(x.name || '').trim().toLowerCase()] = true; });
    var me = currentUser() ? currentUser().name : 'Unknown';
    var item = JSON.parse(JSON.stringify(src));
    item.id = uid();
    item.name = copyName(src.name, taken);
    item.addedBy = me;
    item.box = ''; item.position = '';
    DB.upsertInventory('plasmids', item).then(function () {
      renderInventory(cloningTab(item.kind));
      openPlasmid(item.id);
    }, function (e) { alert('Could not make the copy: ' + e.message); });
  }

  // From the page itself. The copy is of what is saved, so say so first.
  function plCopyThis() {
    if (plDirty && !confirm('This page has unsaved changes. The copy is made from the last saved version — carry on?')) return;
    copyPlasmid(plId);
  }

  // Leaving the tab, and Ctrl/Cmd+S, behave as they do for an experiment entry.
  window.addEventListener('beforeunload', function (e) {
    if (lnCurrentSection === 'plasmid' && plDirty) { e.preventDefault(); e.returnValue = ''; }
  });
  document.addEventListener('keydown', function (e) {
    if (lnCurrentSection === 'plasmid' && (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') { e.preventDefault(); savePlasmid(); }
  });

  window.openAnnotate = openAnnotate;
  window.plAnnToggleAll = plAnnToggleAll;
  window.plAnnOfferDismiss = plAnnOfferDismiss;
  window.plAddAnnotations = plAddAnnotations;
  window.openOrfs = openOrfs;
  window.plOrfRefresh = plOrfRefresh;
  window.plOrfToggleAll = plOrfToggleAll;
  window.plAddOrfs = plAddOrfs;
  window.openGuides = openGuides;
  window.plGuideSet = plGuideSet;
  window.plAnnotateGuide = plAnnotateGuide;
  window.plGuidePick = plGuidePick;
  window.plGuideAll = plGuideAll;
  window.plGuideAnnotatePicked = plGuideAnnotatePicked;
  window.plPegModal = plPegModal;
  window.plPegRun = plPegRun;
  window.plAnnotatePeg = plAnnotatePeg;
  window.plCopyText = plCopyText;
  window.openEnzymePanel = openEnzymePanel;
  window.plEnzSet = plEnzSet;
  window.plEnzSearchSet = plEnzSearchSet;
  window.plEnzApply = plEnzApply;
  window.plEnzOnGel = plEnzOnGel;
  window.plGelFromHere = plGelFromHere;
  window.plEnzSetLoad = plEnzSetLoad;
  window.plEnzSetSave = plEnzSetSave;
  window.plEnzSetDelete = plEnzSetDelete;
  window.plEnzPick = plEnzPick;
  window.plEnzAll = plEnzAll;
  window.openClone = openClone;
  window.plCloneEnz = plCloneEnz;
  window.plCloneKind = plCloneKind;
  window.plClonePcr = plClonePcr;
  window.plClonePickOpen = plClonePickOpen;
  window.plClonePickSearch = plClonePickSearch;
  window.plClonePickChoose = plClonePickChoose;
  window.plClonePickClear = plClonePickClear;
  window.plClonePaste = plClonePaste;
  window.plCloneSrc = plCloneSrc;
  window.plCloneFlip = plCloneFlip;
  window.plCloneVecPick = plCloneVecPick;
  window.plCloneInsPick = plCloneInsPick;
  window.plCloneAddInsert = plCloneAddInsert;
  window.plCloneDropInsert = plCloneDropInsert;
  window.plCloneRun = plCloneRun;
  window.plCloneCreate = plCloneCreate;
  window.openPrimerModal = openPrimerModal;
  window.plPrimerSearch = plPrimerSearch;
  window.plPrimerPick = plPrimerPick;
  window.plPrimerAll = plPrimerAll;
  window.plPrimerUse = plPrimerUse;
  window.plAddPrimer = plAddPrimer;
  window.plDeletePrimer = plDeletePrimer;
  window.plAnnotatePrimer = plAnnotatePrimer;
  window.plNewPrimerModal = plNewPrimerModal;
  window.plNewPrimerFlip = plNewPrimerFlip;
  window.plNewPrimerStats = plNewPrimerStats;
  window.plNewPrimerSite = plNewPrimerSite;
  window.plSaveNewPrimer = plSaveNewPrimer;
  window.openPcr = openPcr;
  window.plPcrDraw = plPcrDraw;
  window.openGibson = openGibson;
  window.openGel = openGel;
  window.openSeqCheck = openSeqCheck;
  window.openGoldenGate = openGoldenGate;
  window.plGoldenSet = plGoldenSet;
  window.plGoldenAdd = plGoldenAdd;
  window.plGoldenDrop = plGoldenDrop;
  window.plGoldenCreate = plGoldenCreate;
  window.plSeqCheckRun = plSeqCheckRun;
  window.plSeqCheckFiles = plSeqCheckFiles;
  window.plGelOpt = plGelOpt;
  window.plGelSet = plGelSet;
  window.plGelAddEnzyme = plGelAddEnzyme;
  window.plGelDropEnzyme = plGelDropEnzyme;
  window.plGelAddLane = plGelAddLane;
  window.plGelDropLane = plGelDropLane;
  window.plGelDownload = plGelDownload;
  window.plGibsonSet = plGibsonSet;
  window.plGibsonMode = plGibsonMode;
  window.plGibsonSrc = plGibsonSrc;
  window.plGibsonMethod = plGibsonMethod;
  window.plGibsonRange = plGibsonRange;
  window.plGibsonWhole = plGibsonWhole;
  window.plGibsonEnz = plGibsonEnz;
  window.plGibsonPick = plGibsonPick;
  window.plGibsonRestore = plGibsonRestore;
  window.plGibsonAdd = plGibsonAdd;
  window.plGibsonDrop = plGibsonDrop;
  window.plGibsonRun = plGibsonRun;
  window.plGibsonAmountsAgain = plGibsonAmountsAgain;
  window.plGibsonCreate = plGibsonCreate;
  window.plHistoryColour = plHistoryColour;
  window.openPlasmid = openPlasmid;
  window.routePlasmid = routePlasmid;
  window.renderPlasmid = renderPlasmid;
  window.leavePlasmidOk = leavePlasmidOk;
  window.savePlasmid = savePlasmid;
  window.newPlasmid = newPlasmid;
  window.copyPlasmid = copyPlasmid;
  window.plCopyThis = plCopyThis;
  window.plFeatureModal = plFeatureModal;
  window.plTypeColor = plTypeColor;
  window.plSaveFeature = plSaveFeature;
  window.plDeleteFeature = plDeleteFeature;
  window.plImportIntoThis = plImportIntoThis;
  window.openPlasmidImport = openPlasmidImport;
  window.plPreviewImport = plPreviewImport;
  window.plRunImport = plRunImport;
  window.plExportMenu = plExportMenu;
  window.plSidePick = plSidePick;
  window.plGripDown = plGripDown;
  window.plGripKey = plGripKey;
  window.plVGripDown = plVGripDown;
  window.plVGripKey = plVGripKey;
  window.plSeqFit = plSeqFit;
  window.plFitShell = fitShell;
  window.plViewPick = plViewPick;
  window.plPrPick = plPrPick;
  window.plPrAll = plPrAll;
  window.plPrAnnotateChosen = plPrAnnotateChosen;
  window.plPrDetachChosen = plPrDetachChosen;
  window.plToolMenu = plToolMenu;
  window.plExport = plExport;
  window.exportPlasmidsCSV = exportPlasmidsCSV;
  window.plCopySelection = plCopySelection;
  window.plCopyMenu = plCopyMenu;
  window.plEditApprove = plEditApprove;
  window.plEditCancel = plEditCancel;
  window.plFeatureFixMode = plFeatureFixMode;
  window.plFeatureFixApply = plFeatureFixApply;
})();
