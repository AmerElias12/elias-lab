/* Checks Gibson assembly design.
 *
 *     node scripts/check-gibson.mjs
 *
 * The two things that fail silently here are the two the bench cares about:
 * where a piece really starts and ends, and which primer carries the
 * homology. A vector opened by PCR somewhere other than base 1, a vector
 * opened by a double digest, and a product that runs past the origin all
 * have to come back as the sequence you would actually get in the tube — so
 * the assertions rebuild the expected product base by base and compare.
 *
 * The test plasmids are built from filler with no recognition sites in it,
 * so every cut position is known exactly.
 */
import assert from 'assert/strict';
import path from 'path';
import { fileURLToPath } from 'url';
import { createRequire } from 'module';

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const P = require(path.join(here, '..', 'js', 'plasmid.js'));

let pass = 0;
const check = (what, fn) => {
  try { fn(); } catch (err) {
    console.log(`  FAIL  ${what}\n          ${err.message}`);
    process.exitCode = 1;
    return;
  }
  pass++;
  console.log(`  ok    ${what}`);
};

/* Filler of A, C and T only. No G means no GAATTC and no AAGCTT, and no
   GGATCC either, so the only sites in a test plasmid are the ones written
   into it on purpose. */
function filler(n, seed) {
  let s = '', x = seed;
  for (let i = 0; i < n; i++) { x = (x * 1103515245 + 12345) & 0x7fffffff; s += 'ACT'[(x >> 16) % 3]; }
  return s;
}
const rc = (s) => P.revcomp(s);

const F1 = filler(300, 7), F2 = filler(120, 11), F3 = filler(500, 23);
// A vector with one EcoRI site and one HindIII site, 932 bp.
const VEC_SEQ = F1 + 'GAATTC' + F2 + 'AAGCTT' + F3;
const vector = { name: 'pVEC', seq: VEC_SEQ, topology: 'circular', features: [
  { name: 'AmpR', type: 'CDS', start: 600, end: 900, strand: 1 }
] };
// An insert plasmid: the gene sits well away from base 1.
const GENE = filler(450, 97);
const INS_SEQ = filler(200, 41) + GENE + filler(180, 53);
const insert = { name: 'pGENE', seq: INS_SEQ, topology: 'circular', features: [] };

const mk = (p, spec) => { const r = P.gibsonPiece(p, spec); assert.ok(r.ok, r.error); return r.piece; };

// ---------- a piece cut out by PCR, anywhere on the circle ----------

check('PCR piece taken from the middle of a plasmid', () => {
  const pc = mk(insert, { method: 'pcr', from: 201, to: 650 });
  assert.equal(pc.seq, GENE);
  assert.equal(pc.seq.length, 450);
  assert.equal(pc.primers, true);
  assert.equal(pc.wraps, undefined === pc.wraps ? pc.wraps : false);
});

check('PCR piece that runs past the origin', () => {
  // The whole vector, opened at the HindIII site rather than at base 1.
  const open = F1.length + 6 + F2.length + 1;          // the HindIII top-strand cut, 0-based
  const pc = mk(vector, { method: 'pcr', from: open + 1, to: open });
  assert.equal(pc.wraps, true);
  assert.equal(pc.seq.length, VEC_SEQ.length);
  assert.equal(pc.seq, VEC_SEQ.slice(open) + VEC_SEQ.slice(0, open));
  assert.ok(pc.seq.startsWith('AGCTT'), 'should start just after the HindIII cut');
});

check('a backwards range on a linear piece is refused', () => {
  const lin = { name: 'gBlock', seq: GENE, topology: 'linear', features: [] };
  const r = P.gibsonPiece(lin, { method: 'pcr', from: 400, to: 100 });
  assert.equal(r.ok, false);
  assert.match(r.error, /linear/);
});

// ---------- a vector opened with enzymes ----------

check('single digest linearises the vector and keeps every base', () => {
  const pc = mk(vector, { method: 'digest', enzymes: ['EcoRI'], fragment: 0 });
  assert.equal(pc.seq.length, VEC_SEQ.length);
  assert.equal(pc.primers, false);
  assert.equal(pc.left.enzyme, 'EcoRI');
  assert.equal(pc.right.enzyme, 'EcoRI');
  assert.equal(pc.left.type, "5'");
  assert.equal(pc.left.ohang, 'AATT');
  assert.ok(pc.seq.startsWith('AATTC'), 'the top strand starts at the top-strand cut');
});

check('double digest gives the backbone and the small piece, ends named', () => {
  const d = P.gibsonCut(vector, ['EcoRI', 'HindIII']);
  assert.equal(d.fragments.length, 2);
  const small = d.fragments[0], back = d.fragments[1];
  assert.equal(small.seq, 'AATTC' + F2 + 'A');
  assert.equal(back.seq, 'AGCTT' + F3 + F1 + 'G');
  assert.equal(small.len + back.len, VEC_SEQ.length);
  // The halves of each site that the cut took away, for putting back later.
  assert.equal(back.leftHalf.beforeCut, 'A');          // HindIII A^AGCTT
  assert.equal(back.rightHalf.afterCut, 'AATTC');      // EcoRI  G^AATTC
});

// ---------- the assembly itself ----------

const BACKBONE = 'AGCTT' + F3 + F1 + 'G';

function design(extra = {}, restore = {}) {
  const v = mk(vector, { method: 'digest', enzymes: ['EcoRI', 'HindIII'], fragment: 1, ...restore });
  const g = mk(insert, { method: 'pcr', from: 201, to: 650 });
  return P.designGibson([v, g], { overlap: 25, annealTm: 60, ...extra });
}

check('a digested vector gets no primers and the insert carries both overlaps', () => {
  const res = design();
  assert.ok(!res.error, res.error);
  assert.equal(res.primers.length, 2, 'only the insert is amplified');
  const [f, r] = res.primers;
  assert.equal(f.dir, 'forward');
  assert.equal(r.dir, 'reverse');
  // The forward tail is the end of the cut vector; the reverse tail is its start.
  assert.equal(f.tail, BACKBONE.slice(-25));
  assert.equal(r.tail, rc(BACKBONE.slice(0, 25)));
  assert.ok(f.seq.endsWith(f.anneal) && GENE.startsWith(f.anneal));
  assert.ok(GENE.endsWith(rc(r.anneal)));
});

check('the product is the cut vector plus the insert, nothing doubled', () => {
  const res = design();
  assert.equal(res.product.seq, BACKBONE + GENE);
  assert.equal(res.product.seq.length, BACKBONE.length + GENE.length);
  assert.equal(res.product.topology, 'circular');
  assert.equal(res.junctions.length, 2);
  // AmpR came across from the vector and still reads the same.
  const amp = res.product.features.filter((x) => x.name === 'AmpR')[0];
  assert.ok(amp, 'AmpR should be carried over');
  assert.equal(res.product.seq.slice(amp.start, amp.end), VEC_SEQ.slice(600, 900));
});

check('putting the half-sites back rebuilds both enzyme sites', () => {
  const res = design({}, { restoreLeft: true, restoreRight: true });
  const seq = res.product.seq;
  assert.equal(seq, 'A' + BACKBONE + 'AATTC' + GENE);
  // Read round the circle: the junctions carry whole sites again.
  const round = seq + seq.slice(0, 20);
  assert.ok(round.indexOf('GAATTC') >= 0, 'EcoRI site restored');
  assert.ok(round.indexOf('AAGCTT') >= 0, 'HindIII site restored');
  // And the primers are what makes that happen.
  const f = res.primers.filter((p) => p.dir === 'forward')[0];
  const r = res.primers.filter((p) => p.dir === 'reverse')[0];
  assert.ok(f.tail.endsWith('AATTC'));
  assert.ok(r.tail.startsWith(rc('A' + BACKBONE.slice(0, 25)).slice(0, 5)));
  assert.equal(r.tail, rc('A' + BACKBONE.slice(0, 25)));
});

check('a vector opened by PCR past the origin assembles the same way', () => {
  const open = F1.length + 6 + F2.length + 1;
  const v = mk(vector, { method: 'pcr', from: open + 1, to: open });
  const g = mk(insert, { method: 'pcr', from: 201, to: 650 });
  const res = P.designGibson([v, g], { overlap: 25 });
  assert.ok(!res.error, res.error);
  assert.equal(res.primers.length, 4, 'both pieces are amplified');
  assert.equal(res.product.seq, (VEC_SEQ.slice(open) + VEC_SEQ.slice(0, open)) + GENE);
  // With both sides amplified the homology rides on the forward primers.
  const vF = res.primers.filter((p) => p.piece === 0 && p.dir === 'forward')[0];
  assert.equal(vF.tail, GENE.slice(-25), "the vector's forward tail is the end of the insert");
  const gF = res.primers.filter((p) => p.piece === 1 && p.dir === 'forward')[0];
  assert.equal(gF.tail, (VEC_SEQ.slice(open) + VEC_SEQ.slice(0, open)).slice(-25));
});

check('two digested pieces with nothing to carry the overlap is an error', () => {
  const a = mk(vector, { method: 'digest', enzymes: ['EcoRI', 'HindIII'], fragment: 1 });
  const b = mk(vector, { method: 'digest', enzymes: ['EcoRI', 'HindIII'], fragment: 0 });
  const res = P.designGibson([a, b], {});
  assert.ok(res.error, 'should refuse');
  assert.match(res.error, /neither piece is made by PCR/);
});

// ---------- the numbers on the screen ----------

check('overlap by length and overlap by Tm both behave', () => {
  const byLen = design({ overlapMode: 'length', overlap: 32 });
  byLen.junctions.forEach((j) => assert.equal(j.len, 32));
  const byTm = design({ overlapMode: 'tm', overlapTm: 48, minOverlap: 15, maxOverlap: 40 });
  byTm.junctions.forEach((j) => {
    assert.ok(j.len >= 15 && j.len <= 40, `overlap ${j.len} out of range`);
    // Either it reached the target, or it ran out of room at the cap.
    assert.ok(j.tm >= 48 || j.len === 40, `overlap melts at ${j.tm}`);
  });
});

check('an overlap that appears twice is called out', () => {
  // A vector with the same 30 bases at both ends of the insertion point.
  const rep = filler(30, 3);
  const seq = rep + filler(400, 5) + rep + filler(100, 9);
  const p = { name: 'pREPEAT', seq, topology: 'circular', features: [] };
  // The backbone ends with the same 30 bases it starts with, so the overlap
  // at that junction has two places to anneal.
  const v = mk(p, { method: 'pcr', from: 1, to: 460 });
  const g = mk(insert, { method: 'pcr', from: 201, to: 650 });
  const res = P.designGibson([v, g], { overlap: 25 });
  assert.ok(!res.error, res.error);
  assert.ok(res.warnings.some((w) => /more than once/.test(w)), res.warnings.join(' | '));
});

check('amounts come out in pmol and ng at the ratio asked for', () => {
  const res = design({ vectorPmol: 0.05, ratio: 2 });
  const a = res.amounts;
  assert.equal(a.rows.length, 2);
  assert.equal(a.rows[0].role, 'vector');
  assert.equal(a.rows[1].pmol, 0.1);
  // 0.65 ng per pmol per base pair.
  assert.ok(Math.abs(a.rows[0].ng - 0.05 * 0.65 * a.rows[0].bp) < 1e-9);
  assert.equal(a.minutes, 15);
  assert.equal(P.gibsonAmounts(new Array(4).fill({ name: 'x', seq: GENE }), {}).minutes, 60);
});

check('the old two-argument call still works', () => {
  const res = P.designGibson([{ name: 'a', seq: GENE }, { name: 'b', seq: F3 }], { overlap: 20 });
  assert.ok(!res.error, res.error);
  assert.equal(res.product.seq, GENE + F3);
  assert.equal(res.primers.length, 4);
});

console.log(`\n${pass} checks passed.`);
