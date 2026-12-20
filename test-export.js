/* test-export.js — run with: node test-export.js
   ---------------------------------------------------------------------------
   PHASE 3 Part 11/15. The code exporters are the part of this application whose
   output is judged by a compiler rather than by a reader, and the bug they keep
   producing is the same one in five languages: a variable that is assigned but
   never declared. Java and C++ refuse to compile it, Dart refuses at analysis,
   and Python and JavaScript accept it silently and then throw at the first read.

   So the check is mechanical and applies to every example in every language:
   every name the generated file assigns to must also be declared in it, before
   or at the line that assigns. Where a real toolchain exists on this machine the
   generated file is additionally handed to it — Python's own compiler always,
   javac when it is installed. What is not installed is reported as skipped, by
   name: a test that quietly does nothing is worse than one that fails.
   ========================================================================= */

var assert = require('assert'), fs = require('fs'), path = require('path'),
    vm = require('vm'), os = require('os'),
    cp = require('child_process');

var g = { window: {}, console: console, TextDecoder: TextDecoder };
g.window.window = g.window;
['core.js', 'parse.js', 'generate.js', 'examples.js', 'project.js', 'srcparse.js'].forEach(function (f) {
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'js', f), 'utf8'), g,
                     { filename: f });
});
var FF = g.window.FF;

var LANGS = FF.EXPORT_LANGS.map(function (l) { return l.id; });
var EXT = { python: 'py', javascript: 'js', java: 'java', dart: 'dart', cpp: 'cpp' };
var fails = [], skips = [];

function programOf(ex) {
  var p = FF.parseCode(ex.code, 'pseudocode');
  assert.ok(p && p.length, ex.id + ': parsed to nothing');
  return p;
}

/* ---- 1. every assigned name is declared ---------------------------------
   Deliberately syntactic: this reads the generated text, not the IR, because
   the IR is the thing that was right and the text is the thing that was wrong.
   Declarations are matched per language; anything that is not a plain
   `name = ...` assignment (a member write, `==`, `+=` on a declared name) is
   not the failure mode being hunted here and is left alone. */

var DECL = {
  python:     null,                                    /* assignment declares */
  javascript: /(?:^|[^\w.$])(?:var|let|const)\s+([A-Za-z_$][\w$]*)/g,
  java:       /(?:^|[^\w.$])(?:int|long|double|float|boolean|char|String|var|Object)(?:\s*\[\s*\])?\s+([A-Za-z_$][\w$]*)\s*(?:=|;)/g,
  dart:       /(?:^|[^\w.$])(?:var|final|const|int|double|num|bool|String|dynamic|List<[^>]*>|Map<[^>]*>)\s+([A-Za-z_$][\w$]*)\s*(?:=|;)/g,
  cpp:        /(?:^|[^\w.$:])(?:int|long|double|float|bool|char|auto|std::string|string|std::vector<[^>]*>|vector<[^>]*>)\s+([A-Za-z_$][\w$]*)\s*(?:=|;|\[)/g
};

/* A name on the left of a single `=`. Skips `==`, `<=`, `+=`, member writes and
   anything inside a string or a comment — the generated files are the only input
   and none of them puts an assignment inside a literal. */
var ASSIGN = /^\s*([A-Za-z_$][\w$]*)\s*=(?!=)/;

function declaredNames(text, lang) {
  var re = DECL[lang], out = {}, m;
  if (!re) return null;
  re.lastIndex = 0;
  while ((m = re.exec(text))) out[m[1]] = true;
  /* Parameters and loop headers declare too. `for (int i = 0; …)` is already
     caught by DECL; a function signature is not. */
  var sig = /\(([^)]*)\)\s*(?:\{|=>|:)/g;
  while ((m = sig.exec(text))) {
    m[1].split(',').forEach(function (p) {
      var last = p.trim().split(/[\s*&]+/).pop();
      if (/^[A-Za-z_$][\w$]*$/.test(last)) out[last] = true;
    });
  }
  return out;
}

function stripComments(text, lang) {
  if (lang === 'python') return text.replace(/(^|\s)#.*$/gm, '$1');
  return text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
}

FF.EXAMPLES.forEach(function (ex) {
  var program = programOf(ex);
  LANGS.forEach(function (lang) {
    var text;
    try {
      text = FF.genExport(program, lang);
    } catch (e) {
      fails.push(ex.id + ' × ' + lang + ': threw ' + e.message);
      return;
    }
    assert.ok(text && text.length, ex.id + ' × ' + lang + ': empty export');

    var decl = declaredNames(text, lang);
    if (!decl) return;                       /* python: assignment declares */
    stripComments(text, lang).split('\n').forEach(function (line, i) {
      var m = ASSIGN.exec(line);
      if (!m || decl[m[1]]) return;
      fails.push(ex.id + ' × ' + lang + ' line ' + (i + 1) + ': `' + m[1] +
                 '` is assigned but never declared');
    });
  });
});

/* ---- 2. the editor can read back what the exporter wrote ---------------- */
/* Picking an example while the editor is in Python or JavaScript mode loads
   genExport's output straight into the editor, which parses it (app.js: the
   `setMode(want, true)` after `FF.genExport`). So for those two the generated
   file is not only compiler input, it is parser input, and a shape the exporter
   can write but the parser cannot read breaks loading an example. */
['python', 'javascript'].forEach(function (lang) {
  FF.EXAMPLES.forEach(function (ex) {
    var src = FF.genExport(programOf(ex), lang), back;
    try { back = FF.sourceProgram(src, lang); }
    catch (e) {
      fails.push(ex.id + ' × ' + lang + ': the editor cannot read it back — ' +
                 e.message + ' (line ' + e.line + ')');
      return;
    }
    if (!back || !back.program || !back.program.length) {
      fails.push(ex.id + ' × ' + lang + ': read back as nothing');
    }
  });
});

/* ---- 3. filenames and extensions ---------------------------------------- */
/* Part 11 wants the right extension on every export. The mapping the UI uses is
   EXT above; FF.download derives the MIME from that extension, so a wrong ext is
   a file the browser opens as a web page. */
LANGS.forEach(function (l) {
  assert.ok(EXT[l], 'no extension mapped for ' + l);
});
assert.strictEqual(Object.keys(EXT).length, LANGS.length,
                   'the extension table and EXPORT_LANGS disagree');

/* ---- 4. hand it to a real compiler where there is one ------------------- */

var tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ffexp-'));
function have(cmd, args) {
  try {
    var r = cp.spawnSync(cmd, args || ['--version'], { encoding: 'utf8', timeout: 3000 });
    return !r.error && (r.status === 0 || r.status === 1 || r.status === 2);
  } catch (e) { return false; }
}

/* Python: compile only. Running it would execute generated code that expects
   stdin, and Part 13 is explicit that nothing gets executed to be analysed. */
if (have('python', ['-V'])) {
  FF.EXAMPLES.forEach(function (ex) {
    var f = path.join(tmp, 'x_' + ex.id.replace(/\W/g, '_') + '.py');
    fs.writeFileSync(f, FF.genExport(programOf(ex), 'python'));
    var r = cp.spawnSync('python', ['-m', 'py_compile', f], { encoding: 'utf8' });
    if (r.status !== 0) {
      fails.push(ex.id + ' × python: py_compile said ' +
                 String(r.stderr || '').trim().split('\n').pop());
    }
  });
} else {
  skips.push('python not on PATH — Python exports were not compiled');
}

/* Java: javac in a scratch directory. The generated class name has to match the
   file name or javac rejects it for a reason that has nothing to do with us, so
   the name is read out of the text. */
if (have('javac', ['-version'])) {
  FF.EXAMPLES.forEach(function (ex) {
    var text = FF.genExport(programOf(ex), 'java');
    var m = /(?:public\s+)?class\s+([A-Za-z_$][\w$]*)/.exec(text);
    if (!m) { fails.push(ex.id + ' × java: no class declaration found'); return; }
    var dir = fs.mkdtempSync(path.join(tmp, 'j-'));
    var f = path.join(dir, m[1] + '.java');
    fs.writeFileSync(f, text);
    var r = cp.spawnSync('javac', ['-nowarn', '-d', dir, f], { encoding: 'utf8' });
    if (r.status !== 0) {
      fails.push(ex.id + ' × java: javac said ' +
                 String(r.stderr || '').trim().split('\n').slice(0, 2).join(' / '));
    }
  });
} else {
  skips.push('javac not on PATH — Java exports were not compiled');
}

/* JavaScript: the engine that is already running this file can parse it without
   running it. `new vm.Script` throws on a syntax error and executes nothing. */
FF.EXAMPLES.forEach(function (ex) {
  var text = FF.genExport(programOf(ex), 'javascript');
  try { new vm.Script(text, { filename: ex.id + '.js' }); }
  catch (e) { fails.push(ex.id + ' × javascript: ' + e.message); }
});

/* C++ and Dart: no compiler on this machine, so the syntactic check above is all
   the assurance there is. Said out loud rather than left as a green tick. */
if (!have('g++', ['--version'])) skips.push('g++ not installed — C++ exports were never compiled');
if (!have('dart', ['--version'])) skips.push('dart not installed — Dart exports were never compiled');

try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* scratch */ }

skips.forEach(function (s) { console.log('skipped: ' + s); });
if (fails.length) {
  fails.forEach(function (f) { console.error('FAIL ' + f); });
  assert.fail(fails.length + ' export problem(s)');
}
console.log('ok — ' + FF.EXAMPLES.length + ' examples × ' + LANGS.length +
            ' languages, declarations checked' +
            (skips.length ? ', ' + skips.length + ' toolchain(s) unavailable' : ''));
