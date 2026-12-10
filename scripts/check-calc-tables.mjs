/* The calculation tables: the title a page gives one, the recipes' own
   amounts, and the programme printed beside them.

   Run:  node scripts/check-calc-tables.mjs

   The Phusion numbers here are read off the maker's user guide (Thermo
   Scientific Phusion Hot Start II High-Fidelity DNA Polymerase, Pub. no.
   MAN0012401 Rev. C.00, Tables 1 and 2). If the page ever disagrees with
   them, it is the page that is wrong. */
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';

const src = fs.readFileSync(new URL('../js/notebook.js', import.meta.url), 'utf8');
const css = fs.readFileSync(new URL('../css/notebook.css', import.meta.url), 'utf8');

let passed = 0;
function check(name, fn) {
  try { fn(); passed++; console.log('  ok    ' + name); }
  catch (e) { console.log('  FAIL  ' + name + '\n        ' + e.message); process.exitCode = 1; }
}

/* The calculation block runs on its own: from the formats down to the
   snapshot, with the page's helpers stubbed. */
const from = src.indexOf('var CALC_FORMATS = {');
const to = src.indexOf('// Picker: choose a recipe');
assert.ok(from > 0 && to > from, 'the calculation section moved — this check needs its bounds');
const ctx = {
  console, window: {}, document: { getElementById: () => null },
  esc: (v) => String(v == null ? '' : v).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])),
  getInventory: () => ({ calctables: [] }),
  markEntryDirty: () => {},
  confirm: () => false,
  DB: { isAdmin: () => false }
};
vm.createContext(ctx);
vm.runInContext(src.slice(from, to), ctx);
const { CALC_TEMPLATES, CALC_ORDER, calcNew, calcLoad, calcTpl, calcTplFromRow, calcCycHtml, calcCompute, calcSummaryHtml } = ctx;

// ── a title of the page's own ──
check('a new table starts with an empty title', () => {
  assert.equal(calcNew('taq').title, '');
});
check('the title survives a save and a reload, and a long one is cut', () => {
  const st = calcNew('taq');
  st.title = 'Colony PCR, clones 1–8';
  assert.equal(calcLoad(JSON.stringify(st)).title, 'Colony PCR, clones 1–8');
  st.title = 'x'.repeat(400);
  assert.equal(calcLoad(JSON.stringify(st)).title.length, 120);
});
check('a state written before titles existed still loads', () => {
  const st = calcNew('taq');
  delete st.title;
  assert.equal(calcLoad(JSON.stringify(st)).title, '');
});
check('the title is an input in the head, not the recipe name', () => {
  const head = src.slice(src.indexOf("'<div class=\"ln-calc-head\">"), src.indexOf("'<div class=\"ln-calc-ctrls\">"));
  assert.match(head, /class="ln-calc-title" data-k="title"/);
  assert.match(src, /if \(key === 'title'\) \{ st\.title = String\(el\.value\)\.slice\(0, 120\); markEntryDirty\(\); return; \}/);
  assert.match(css, /input\.ln-calc-title\{/);
});

// ── Phusion Hot Start II, from the user guide ──
check('Phusion is in the picker', () => {
  assert.ok(CALC_ORDER.indexOf('phusion') >= 0, 'phusion is missing from CALC_ORDER');
  assert.ok(CALC_TEMPLATES.phusion, 'the phusion recipe is missing');
});
check('the Phusion reaction is the manual’s 50 µL one', () => {
  const tpl = CALC_TEMPLATES.phusion;
  assert.equal(tpl.kind, 'mix');
  assert.equal(tpl.volume, 50);
  const by = {};
  tpl.comps.forEach((c) => { by[c.name] = c; });
  assert.equal(by['5X Phusion HF Buffer'].per, 10);
  assert.equal(by['5X Phusion HF Buffer'].final, '1X');
  assert.equal(by['dNTPs'].per, 1);
  assert.equal(by['dNTPs'].final, '200 µM each');
  assert.equal(by['Forward primer'].per, 2.5);      // 0.5 µM out of a 10 µM stock
  assert.equal(by['Reverse primer'].final, '0.5 µM');
  assert.equal(by['DMSO (GC-rich amplicons only)'].per, 1.5);   // 3%
  assert.equal(by['Phusion Hot Start II DNA Polymerase'].per, 0.5);  // 1 U of a 2 U/µL stock
  assert.equal(by['Phusion Hot Start II DNA Polymerase'].final, '0.02 U/µL');
  assert.ok(by['Nuclease-free water'].fill, 'water should fill the reaction up');
});
check('the water row fills what the manual leaves for it', () => {
  const st = calcNew('phusion');
  const k = calcCompute(st);
  // 50 − (10 + 1 + 2.5 + 2.5 + 1.5 + 0.5 buffer…enzyme) − 1 µL template
  assert.equal(k.water, 50 - 18 - 1);
});
check('the Phusion cycling table is the manual’s Table 2', () => {
  const c = CALC_TEMPLATES.phusion.cycling;
  assert.match(c.source, /MAN0012401/);
  assert.ok(!c.unverified, 'this one is from the maker’s own PDF');
  // The recipes live in a vm realm, so the lists come back with its Array.
  const rows = Array.from(c.rows, (r) => [r.step, r.temp, r.time, r.cycles || ''].join(' | '));
  assert.deepEqual(rows, [
    'Initial denaturation | 98 °C | 30 s (up to 3 min) | 1',
    'Denaturation | 98 °C | 5–10 s | 25–35',
    'Annealing | see the Tm calculator | 10–30 s | ',
    'Extension | 72 °C | 15–30 s/kb | ',
    'Final extension | 72 °C | 5–10 min | 1',
    'Hold | 4 °C | — | '
  ]);
  assert.match(c.note, /15 s\/kb for plasmid/);
  assert.match(c.note, /2-step protocol/);
});

// ── every recipe says what it is run on ──
check('every recipe in the picker carries a programme', () => {
  CALC_ORDER.forEach((t) => {
    const c = CALC_TEMPLATES[t].cycling;
    assert.ok(c, t + ' has no cycling block');
    assert.ok(c.rows || c.text || c.missing, t + '’s programme is empty');
    assert.ok(c.source, t + '’s programme does not say where it comes from');
  });
});
check('the ones with no maker’s specification on file admit it', () => {
  const flagged = Array.from(CALC_ORDER).filter((t) => CALC_TEMPLATES[t].cycling.unverified || CALC_TEMPLATES[t].cycling.missing);
  assert.deepEqual(flagged, ['qpcr', 'lonza4d']);
});

// ── the ATZ Labs mixes, off their inserts ──
check('Hy-Tiger is the XTaq mix the lab actually has, with its own cycling', () => {
  const tpl = CALC_TEMPLATES.hytiger;
  assert.match(tpl.source, /#EZ-2031/);
  assert.match(tpl.cycling.source, /EZ-2031/);
  const rows = Array.from(tpl.cycling.rows, (r) => [r.step, r.temp, r.time, r.cycles || ''].join(' | '));
  assert.deepEqual(rows, [
    'Initial denaturation | 95 °C | 3 min | 1',
    'Denaturation | 95 °C | 30 s | 25–35',
    'Annealing | 55–68 °C | 30 s | ',
    'Extension | 72 °C | 2–5 min | ',
    'Final extension | 72 °C | 10 min | 1',
    'Hold | 4 °C | — | '
  ]);
});
check('Hy-Long Taq is in the picker, with the enhancer the kit ships', () => {
  assert.ok(CALC_ORDER.indexOf('hytaq') >= 0, 'hytaq is missing from CALC_ORDER');
  const tpl = CALC_TEMPLATES.hytaq;
  assert.match(tpl.source, /#EZ-2061/);
  assert.equal(tpl.volume, 50);
  const by = {};
  tpl.comps.forEach((c) => { by[c.name] = c; });
  assert.equal(by['Hy-Long Taq Mix (×2)'].per, 25);            // half the reaction, as a 2× mix
  assert.equal(by['PCR Enhancer (optimise, 4–16 µL)'].per, 4);
  assert.equal(by['Template DNA'].final, '10 pg–1 µg');
  const rows = Array.from(tpl.cycling.rows, (r) => [r.temp, r.time].join(' '));
  assert.deepEqual(rows, ['94 °C 3 min', '94 °C 30 s', '55–68 °C 30 s', '72 °C 1–10 min', '72 °C 10 min', '4 °C —']);
});
check('KAPA now follows the data sheet, not a recollection of it', () => {
  const tpl = CALC_TEMPLATES.kapa;
  assert.match(tpl.cycling.source, /v14\.22/);
  const rows = Array.from(tpl.cycling.rows, (r) => [r.step, r.temp, r.time, r.cycles || ''].join(' | '));
  assert.deepEqual(rows, [
    'Initial denaturation | 95 °C | 3 min (5 min above 70% GC) | 1',
    'Denaturation | 98 °C | 20 s | 15–35',
    'Annealing | 60–75 °C | 15 s | ',
    'Extension | 72 °C | 15–60 s/kb | ',
    'Final extension | 72 °C | 1 min/kb | 1'
  ]);
  // 0.3 µM of each primer out of a 10 µM stock, in 25 µL
  const by = {};
  tpl.comps.forEach((c) => { by[c.name] = c; });
  assert.equal(by['Forward primer'].per, 0.75);
  assert.equal(by['KAPA HiFi HotStart ReadyMix (2X)'].per, 12.5);
  assert.match(tpl.note, /on ice/);
});
check('the cycled steps are bracketed once, not counted per row', () => {
  const html = calcCycHtml(CALC_TEMPLATES.taq);
  assert.match(html, /rowspan="3"[^>]*>30</);
  assert.equal((html.match(/class="rep"/g) || []).length, 3);
  assert.equal((html.match(/<th>/g) || []).length, 4);   // step, temperature, time, cycles
});
check('a programme with no cycles drops the cycles column', () => {
  const html = calcCycHtml(CALC_TEMPLATES.ecoli);
  assert.doesNotMatch(html, /<th>Cycles<\/th>/);
  assert.match(html, /<th>Voltage<\/th>/);
  assert.match(html, /200 Ω, 25 µF/);
});
check('a recipe whose programme is cell-specific prints the reason, not a table', () => {
  const html = calcCycHtml(CALC_TEMPLATES.lonza4d);
  assert.doesNotMatch(html, /<table/);
  assert.match(html, /no specification on file/);
  assert.match(html, /Primary Cell database/);
});
check('the snapshot keeps the title and the programme', () => {
  const plain = calcCycHtml(CALC_TEMPLATES.phusion, true);
  assert.doesNotMatch(plain, /class="rep"/);
  assert.match(plain, /<table class="ln-calc-cyctbl">/);
  const snap = src.slice(src.indexOf('function calcSnapshot'), src.indexOf('// Picker: choose a recipe'));
  assert.match(snap, /esc\(st\.title \|\| tpl\.name\)/);
  assert.match(snap, /calcCycHtml\(tpl, true\)/);
});

// ── a table of the lab's own ──
check('a lab table can carry its own programme', () => {
  const tpl = calcTplFromRow({ id: 'x1', name: 'Ligation', kind: 'mix', volume: 20, comps: [{ name: 'T4 ligase', per: 1 }], cycling: '16 °C overnight' });
  assert.equal(tpl.cycling.text, '16 °C overnight');
  assert.match(calcCycHtml(tpl), /16 °C overnight/);
  const bare = calcTplFromRow({ id: 'x2', name: 'Ligation', comps: [] });
  assert.equal(bare.cycling, null);
  assert.equal(calcCycHtml(bare), '');
  assert.match(src, /id="cb-cyc"/);
  assert.match(src, /d\.cycling = g\('cb-cyc'\)/);
  assert.match(src, /cycling: String\(d\.cycling \|\| ''\)\.trim\(\)/);
});

// ── a new notebook starts on the day it was established ──
check('a new entry opens with today as its first day', () => {
  const render = src.slice(src.indexOf('function renderEntry'), src.indexOf('async function hydrateEntryFiles'));
  assert.match(render, /if \(!entryId && !startBody\.trim\(\)\) startBody = dayMarkHtml\(today\) \+ '<p><br><\/p>';/);
  assert.match(render, /today = new Date\(\)\.toISOString\(\)\.split\('T'\)\[0\]/);
  // and the date field moves that one day with it, while nothing is saved yet
  assert.match(render, /if \(!entryId && dateEl\) dateEl\.addEventListener\('change'/);
  assert.match(render, /if \(marks\.length !== 1 \|\| !\/\^\\d\{4\}-\\d\{2\}-\\d\{2\}\$\/\.test\(iso\)\) return;/);
});
check('an entry that was already written keeps its page', () => {
  const render = src.slice(src.indexOf('function renderEntry'), src.indexOf('async function hydrateEntryFiles'));
  assert.match(render, /var startBody = safeHtml\(n\.body \|\| ''\);/);
});

console.log('\n  ' + passed + ' checks passed');
