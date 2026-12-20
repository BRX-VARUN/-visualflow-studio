/* test-diagnostics.js — run with: node test-diagnostics.js
   ---------------------------------------------------------------------------
   PHASE 3 Part 5. One rule, tested from both sides: every parser reports what it
   could not do, at one of four levels, and nothing important is passed over in
   silence.

   Silence is the failure this file is built to catch, so most cases are shaped
   the same way: hand the analyser a file it demonstrably cannot fully read, then
   assert a diagnostic exists, at the right level, naming the right file and line.
   A green tick with no entry means the tool decided not to mention a limitation,
   which is the bug — the reader would attribute it to their own project.
   ========================================================================= */

var assert = require('assert'), fs = require('fs'),
    path = require('path'), vm = require('vm');

var g = { window: {}, console: console, TextDecoder: TextDecoder };
g.window.window = g.window;
['core.js', 'project.js', 'srcparse.js', 'analyze.js', 'dfd.js', 'schema.js',
 'detect.js']
  .forEach(function (f) {
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'js', f), 'utf8'), g,
                       { filename: f });
  });
var FF = g.window.FF;

var enc = new TextEncoder();
function build(files, name) {
  var p = FF.buildProject(name || 'demo', Object.keys(files).map(function (k) {
    return { path: k, bytes: enc.encode(files[k]) };
  }));
  p.analysis = FF.analyzeProject(p);
  return p;
}

/* Everything below asks one of these three questions of a diagnostic list. */
function at(d, code) {
  for (var i = 0; i < d.length; i++) if (d[i].code === code) return d[i];
  return null;
}
function all(d, code) {
  return d.filter(function (x) { return x.code === code; });
}
function msgs(d) { return d.map(function (x) { return x.level + ' ' + x.msg; }).join('\n  '); }

var groups = 0;
function group() { groups++; }

/* ---------------------------------------------------------------- 1. shape */
/* Four levels and no others, every entry carrying the fields the panel reads.
   A fifth level, or a missing `msg`, renders as a blank row rather than an
   error — which is how a diagnostic gets lost without anyone noticing. */
var LEVELS = { ERROR: 0, UNSUPPORTED: 1, WARNING: 2, INFO: 3 };

var BIG = build({
  'schema.sql': 'CREATE TABLE client (id SERIAL PRIMARY KEY, email TEXT UNIQUE);\n' +
                'CREATE TABLE "order" (id SERIAL PRIMARY KEY,\n' +
                '  client_id INTEGER NOT NULL REFERENCES client(id));\n',
  'src/app.py': 'import django\nprint(1)\n',
  'src/thing.rb': 'def go\n  puts 1\nend\n',
  'node_modules/dep/index.js': 'module.exports = 1;\n',
  '.git/config': '[core]\n'
});
var D = FF.diagnose(BIG);
assert.ok(D.length, 'a real project produces diagnostics');
D.forEach(function (x, i) {
  assert.ok(LEVELS[x.level] !== undefined,
            'entry ' + i + ' has an unknown level ' + x.level);
  assert.strictEqual(typeof x.code, 'string', 'entry ' + i + ' has no code');
  assert.ok(x.code, 'entry ' + i + ' has an empty code');
  assert.ok(x.msg && typeof x.msg === 'string', 'entry ' + i + ' has no message');
  assert.ok(/[.!]$/.test(x.msg) || />/.test(x.msg),
            'entry ' + i + ' is not a sentence: ' + x.msg);
  assert.strictEqual(typeof x.path, 'string', 'entry ' + i + ' has no path field');
  assert.strictEqual(typeof x.line, 'number', 'entry ' + i + ' has no line field');
});

/* Worst first. A reader who stops after two lines must have read the two that
   matter, so the order is part of the contract, not a rendering detail. */
for (var i = 1; i < D.length; i++) {
  assert.ok(LEVELS[D[i - 1].level] <= LEVELS[D[i].level],
            'diagnostics are out of order at ' + i + ':\n  ' + msgs(D));
}

/* Memoised on the project, so the panel and the canvas cannot disagree. */
assert.strictEqual(FF.diagnose(BIG), D, 'diagnose memoises on the project');
group();

/* --------------------------------------------------- 2. INFO: what it found */
/* Part 5's own example: "Detected PostgreSQL DDL." Asserted as the whole
   message and not a substring — this one is a claim about the project, and a
   claim that grows a hedge has changed meaning. */
var PG = build({
  'db/schema.sql': 'CREATE TABLE t (id SERIAL PRIMARY KEY, body JSONB);\n'
});
var dPG = FF.diagnose(PG);
assert.ok(all(dPG, 'detect').some(function (x) { return x.msg === 'Detected PostgreSQL DDL.'; }),
          'PostgreSQL DDL is announced verbatim, got:\n  ' + msgs(dPG));
assert.strictEqual(at(dPG, 'detect').level, 'INFO', 'a detection is INFO');
assert.ok(at(dPG, 'detect').path, 'a detection cites the file it was seen in');

/* The other half of INFO: evidence that exists but is weak is reported as weak,
   rather than promoted to a claim or dropped for being untidy. An Express-shaped
   route with no manifest and no import is exactly that — idiomatic, and nothing
   more than idiomatic. */
var WEAK = build({
  'app.js': 'app.get("/users", (req, res) => res.json([]));\n'
});
var dWEAK = FF.diagnose(WEAK);
var weak = at(dWEAK, 'detect-weak');
assert.ok(weak, 'weak evidence is reported, got:\n  ' + msgs(dWEAK));
assert.strictEqual(weak.level, 'INFO', 'weak evidence is INFO');
assert.ok(/not claimed|low confidence/.test(weak.msg),
          'and says so in the message: ' + weak.msg);

/* A filename that suggests a framework the manifest refutes: the refutation is
   reported too, because "no Django here" is a finding about a file that is
   literally called manage.py. */
var REF = build({
  'requirements.txt': 'flask==3.0.0\n',
  'manage.py': '# a name, nothing more\nprint(1)\n'
});
assert.ok(at(FF.diagnose(REF), 'refuted'),
          'a refuted filename hit is reported, got:\n  ' + msgs(FF.diagnose(REF)));
group();

/* ------------------------------------------- 3. INFO: what it chose not to read */
var SKIP = build({
  'src/main.js': 'const a = 1;\n',
  'node_modules/x/index.js': 'module.exports = 1;\n',
  'dist/bundle.js': 'var a=1;\n',
  '.git/HEAD': 'ref: refs/heads/main\n'
});
var dSKIP = FF.diagnose(SKIP);
var sd = at(dSKIP, 'skipped-dir');
assert.ok(sd, 'skipped directories are reported, got:\n  ' + msgs(dSKIP));
assert.strictEqual(sd.level, 'INFO', 'a deliberate skip is INFO, not a warning');
assert.ok(/node_modules|dist|\.git/.test(sd.msg),
          'and names the folders: ' + sd.msg);
group();

/* -------------------------------------- 4. UNSUPPORTED: a limit of this tool */
/* Part 5's example, verbatim in substance: a computed name inside
   batch_alter_table cannot be resolved without running the migration, and Part
   13 forbids running it. So it is refused and named. */
var BATCH = build({
  'app/models.py':
    'from django.db import models\n' +
    'class Client(models.Model):\n' +
    '    email = models.CharField(max_length=200, unique=True)\n',
  'migrations/0002_x.py':
    'def upgrade():\n' +
    '    name = "client_" + suffix\n' +
    '    with op.batch_alter_table(name) as batch_op:\n' +
    '        batch_op.add_column(sa.Column("note", sa.String()))\n'
});
var dB = FF.diagnose(BATCH);
var bu = at(dB, 'migration-computed');
assert.ok(bu, 'a computed batch_alter_table name is reported, got:\n  ' + msgs(dB));
assert.strictEqual(bu.level, 'UNSUPPORTED', 'an unresolvable operation is UNSUPPORTED');
assert.ok(/batch_alter_table/.test(bu.msg) && /computed table name/.test(bu.msg),
          'in Part 5’s words: ' + bu.msg);
assert.ok(bu.path && bu.line > 0, 'and points at the line: ' + bu.path + ':' + bu.line);

/* A language the control-flow reader does not parse is a gap in the tool, and
   the count is reported rather than the files quietly producing no flowchart.
   Perl and Lua are code by any measure and are not among the languages the
   reader handles — which is the honest thing to say out loud. */
var RB = build({
  'run.pl': 'print 1;\n',
  'cfg.lua': 'print(1)\n'
});
var lu = at(FF.diagnose(RB), 'lang-unsupported');
assert.ok(lu, 'an unparsed language is reported, got:\n  ' + msgs(FF.diagnose(RB)));
assert.strictEqual(lu.level, 'UNSUPPORTED', 'an unparsed language is UNSUPPORTED');
assert.ok(/no flowchart/.test(lu.msg), 'and says what is lost: ' + lu.msg);
assert.ok(/Perl/.test(lu.msg) && /Lua/.test(lu.msg),
          'and names the languages: ' + lu.msg);
group();

/* ------------------------------------- 5. WARNING: resolved, but not fully */
/* Part 5's example: "Migration renameColumn() could not be statically resolved."
   A rename needs the prior state of a table the migration does not restate. */
var REN = build({
  'models/index.js':
    'module.exports = (sequelize, DataTypes) => {\n' +
    '  const Client = sequelize.define("Client", {\n' +
    '    email: { type: DataTypes.STRING, unique: true }\n' +
    '  });\n' +
    '  return Client;\n' +
    '};\n',
  'migrations/20240102-rename.js':
    'module.exports = {\n' +
    '  up: async (queryInterface) => {\n' +
    '    await queryInterface.renameColumn("Clients", "email", "mail");\n' +
    '  }\n' +
    '};\n'
});
var dR = FF.diagnose(REN);
var ru = at(dR, 'migration-unresolved');
assert.ok(ru, 'an unresolved rename is reported, got:\n  ' + msgs(dR));
assert.strictEqual(ru.level, 'WARNING', 'a partly-read migration is a WARNING');
assert.ok(/renameColumn\(\) could not be statically resolved/.test(ru.msg),
          'in Part 5’s words: ' + ru.msg);
assert.ok(ru.path && ru.line > 0, 'and points at the line: ' + ru.path + ':' + ru.line);
group();

/* ----------------------------------------- 6. ERROR: it should have worked */
/* Part 5's example: "Could not parse schema.sql line 42." A file read as SQL
   DDL, containing CREATE TABLE, that yielded no table is a defect in the reader
   — not a quiet zero. The line is the CREATE TABLE the reader walked past. */
var BAD = { 'schema.sql': '' };
for (var k = 1; k <= 41; k++) BAD['schema.sql'] += '-- filler line ' + k + '\n';
BAD['schema.sql'] += 'CREATE TABLE ${prefix}_client (\n  id SERIAL PRIMARY KEY\n);\n';
var dBAD = FF.diagnose(build(BAD));
var sp = at(dBAD, 'schema-parse');
assert.ok(sp, 'an unreadable declaration is reported, got:\n  ' + msgs(dBAD));
assert.strictEqual(sp.level, 'ERROR', 'a reader that failed its own job is an ERROR');
assert.ok(/^Could not parse schema\.sql line 42\b/.test(sp.msg),
          'in Part 5’s words, with the line: ' + sp.msg);
assert.strictEqual(sp.line, 42, 'and the line is machine-readable too, got ' + sp.line);

/* An archive entry that escapes the project folder never reaches the model, and
   the refusal is an ERROR rather than a silent drop. */
var TRAV = FF.buildProject('z', [
  { path: 'app/main.py', bytes: enc.encode('print(1)\n') },
  { path: '../../.ssh/authorized_keys', bytes: enc.encode('ssh-rsa AAAA\n') }
]);
TRAV.analysis = FF.analyzeProject(TRAV);
var up = at(FF.diagnose(TRAV), 'unsafe-path');
assert.ok(up, 'a refused entry is reported');
assert.strictEqual(up.level, 'ERROR', 'a refused entry is an ERROR');
assert.ok(/escapes the project folder/.test(up.msg), 'and says why: ' + up.msg);
group();

/* ----------------------------------- 7. an empty answer is still an answer */
/* Part 10's empty state has to be backed by a diagnostic: "there is no schema"
   is a finding, and a reader who sees an empty ER diagram deserves the reason
   in the same list as everything else. */
var TS = build({
  'src/types.ts': 'export interface ButtonProps { label: string; onClick(): void }\n',
  'src/Button.tsx': 'export const Button = (p: ButtonProps) => <button/>;\n'
});
var ns = at(FF.diagnose(TS), 'no-schema');
assert.ok(ns, 'an empty schema is reported, got:\n  ' + msgs(FF.diagnose(TS)));
assert.strictEqual(ns.level, 'INFO', 'no schema is INFO — an absence, not a fault');
assert.ok(/No database schema detected/.test(ns.msg), 'in Part 10’s words: ' + ns.msg);
group();

/* ------------------------------- 8. the overview counts the same list */
/* The panel's warning count is read off this list rather than recomputed, so the
   two cannot drift. Checked because they were two code paths once. */
var ov = FF.projectOverview(BATCH);
assert.ok(ov, 'the overview builds');
var counted = ov.counts.ERROR + ov.counts.UNSUPPORTED + ov.counts.WARNING + ov.counts.INFO;
assert.strictEqual(counted, dB.length,
                   'the overview counts every diagnostic, ' + counted + ' vs ' + dB.length);
assert.strictEqual(ov.counts.UNSUPPORTED, all(dB, 'migration-computed').length +
                   all(dB, 'lang-unsupported').length,
                   'and puts them at the right level');
group();

/* ------------------------------- 9. no project, no crash */
assert.strictEqual(FF.diagnose(null).length, 0, 'no project is an empty list, not a throw');
assert.strictEqual(FF.projectOverview(null), null, 'and no overview');
/* A project with no files still has one thing to say, and says it: an empty
   canvas with no explanation is the thing Part 10 forbids. */
var NONE = FF.diagnose(build({}));
assert.strictEqual(NONE.length, 1, 'an empty project reports exactly one finding: ' + msgs(NONE));
assert.strictEqual(NONE[0].code, 'no-schema', 'and it is the absent schema');
group();

console.log('ok — ' + groups + ' diagnostics groups, four levels checked');
