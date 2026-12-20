/* test-security.js — run with: node test-security.js
   ---------------------------------------------------------------------------
   PHASE 3 Part 13/15. Nothing this application reads was written here. A project
   is uploaded, so every entry name, every byte and every identifier inside it is
   hostile input until it has been through the functions that make it safe — and
   there are only three ways that goes wrong: a path that escapes the project
   folder, a snippet that turns into markup when it is shown, and source text
   that gets executed instead of read.

   Part 13's list is the specification: never eval source code, never execute
   uploaded scripts, never dynamically import uploaded code, sanitize rendered
   source snippets, sanitize SVG text, prevent ZIP path traversal, ignore
   executable files during static analysis, avoid DOM injection from source
   contents. Add tests for malicious filenames and HTML/SVG injection.

   What Node can prove, it proves here: the path filter, the ZIP reader, the two
   escapers and the highlighter are pure string code with no document in them.
   What genuinely needs a document is NOT faked with a shim — a sanitiser that
   passes against a pretend DOM has proved nothing about a real one — so those
   cases are printed by name at the end of the run and belong to the browser
   pass, rather than being quietly counted as covered.
   ========================================================================= */

var assert = require('assert'), fs = require('fs'),
    path = require('path'), vm = require('vm');

var g = { window: {}, console: console, TextDecoder: TextDecoder };
g.window.window = g.window;
var LOAD = ['core.js', 'zip.js', 'project.js', 'srcparse.js', 'analyze.js',
            'dfd.js', 'schema.js', 'detect.js', 'highlight.js'];
LOAD.forEach(function (f) {
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'js', f), 'utf8'), g,
                     { filename: f });
});
var FF = g.window.FF;

var enc = new TextEncoder();
function bytes(v) { return typeof v === 'string' ? enc.encode(v) : new Uint8Array(v); }

/* Spelled out rather than written as an escape: this one ends up inside a ZIP
   entry name, and a raw control character in a source file is invisible in every
   editor that would ever be used to read this test. */
var NUL = String.fromCharCode(0);

var groups = 0, later = [];
function group() { groups++; }

/* ------------------------------------------- 1. names that are not names */
/* A `..` is refused outright rather than resolved, because a caller that
   resolves has to be right every time and a caller that refuses has to be right
   once. A leading `/` or a drive letter is the other case: a real name wearing a
   root, so it is reshaped instead. The difference is asserted in both
   directions — a change that turned either one into the other would be a
   regression, in opposite ways. */
[['../../.ssh/authorized_keys', 'the classic'],
 ['a/../../b',                  'a `..` below the first segment'],
 ['..',                         'nothing but a `..`'],
 ['x/..',                       'a `..` that happens to land inside'],
 ['..\\..\\Windows\\win.ini',   'backslashes first'],
 ['C:/../../x',                 'a drive letter in front of it'],
 ['src/\u0000evil.js',          'a NUL'],
 ['a\u001fb.js',                'a control character'],
 ['del\u007f.js',               'a DEL'],
 ['',                           'nothing at all'],
 [null,                         'null'],
 [undefined,                    'undefined']
].forEach(function (c) {
  assert.strictEqual(FF.safePath(c[0]), '',
                     'should be refused — ' + c[1] + ': ' + JSON.stringify(c[0]));
});

[['/etc/passwd',           'etc/passwd'],
 ['C:\\Windows\\x.js',     'Windows/x.js'],
 ['./a/./b.js',            'a/b.js'],
 ['a//b.js',               'a/b.js'],
 ['\\\\server\\share\\f.js', 'server/share/f.js'],
 /* Never URL-decoded, at any point: decoding here is precisely what would
    re-open the traversal the list above closes, so the encoded form has to stay
    an ordinary — and entirely harmless — file name. */
 ['%2e%2e/%2e%2e/x.js',    '%2e%2e/%2e%2e/x.js']
].forEach(function (c) {
  assert.strictEqual(FF.safePath(c[0]), c[1], 'reshaped: ' + c[0]);
});
group();

/* ------------------------------ 2. and the model never sees the refused ones */
var HOSTILE = FF.buildProject('hostile', [
  { path: 'app/main.py', bytes: bytes('print(1)\n') },
  { path: 'README.md',   bytes: bytes('# hi\n') },
  { path: '../../.ssh/authorized_keys', bytes: bytes('ssh-rsa AAAA\n') },
  { path: '/etc/shadow', bytes: bytes('root:x\n') },
  { path: 'C:\\Windows\\System32\\drivers\\etc\\hosts', bytes: bytes('127.0.0.1 x\n') },
  { path: 'src/\u0000hidden.js', bytes: bytes('var a = 1;\n') }
]);

/* The invariant rather than the count: whatever arrives, nothing that comes out
   can climb, be absolute, name a drive or carry a control character. `tree` and
   `byPath` are both built from `files`, so checking `files` covers all three. */
HOSTILE.files.forEach(function (f) {
  assert.ok(!/(^|\/)\.\.(\/|$)/.test(f.path) && !/^\//.test(f.path) &&
            !/\\/.test(f.path) && !/^[A-Za-z]:/.test(f.path) &&
            !/[\u0000-\u001f\u007f]/.test(f.path),
            'a hostile path survived ingestion: ' + JSON.stringify(f.path));
});
assert.ok(!HOSTILE.byPath['../../.ssh/authorized_keys'], 'and is not keyed either');
assert.ok(!HOSTILE.files.some(function (f) { return f.name === 'authorized_keys'; }),
          'the escaping entry is gone, not merely renamed into the project');
assert.ok(!HOSTILE.files.some(function (f) { return f.name === 'hidden.js'; }),
          'and neither is the NUL-bearing one');

/* Refused is not the same as forgotten. Part 5 reports these as ERROR
   (test-diagnostics group 6), which it can only do because they are still here:
   a defence that drops the evidence leaves the reader with a shorter file list
   and no idea why. */
assert.strictEqual(HOSTILE.unsafe.length, 2,
                   'both refusals are reported: ' + HOSTILE.unsafe.join(', '));
assert.ok(HOSTILE.unsafe.join('|').indexOf('authorized_keys') >= 0, 'by name');

/* The two that were reshaped rather than refused are ordinary files now. */
assert.ok(HOSTILE.byPath['etc/shadow'], 'a rooted name became a relative one');
assert.ok(HOSTILE.byPath['Windows/System32/drivers/etc/hosts'],
          'and so did a drive-lettered one');
group();

/* --------------------------------- 3. a snippet is text, and stays text */
/* The source peek in explorer.js is the one place uploaded bytes become HTML: it
   sets innerHTML from FF.highlight.html(...). So the guarantee has to come from
   the highlighter, and it is a strong one — the only angle brackets in its output
   are the ones it wrote itself. Strip its own spans and nothing bracket-shaped
   may remain, which is also why `onerror=…` surviving as visible text is not a
   finding: with no `<` anywhere near it, it can never become an attribute. */
var PAYLOADS = [
  '<script>alert(1)</script>',
  '"><img src=x onerror=alert(1)>',
  '</span></span><svg onload=alert(1)>',
  '<iframe src="javascript:alert(1)"></iframe>',
  '&lt;script&gt;alert(1)&lt;/script&gt;',      /* pre-escaped: must not be undone */
  '<!--<script>--><script>alert(1)</script>',
  'CREATE TABLE "</code><b>x</b>" (id INT);',
  '</text><script>alert(1)</script><text>'     /* the SVG shape of the same idea */
];
var OWN = /<span class="(?:ln|t-m|t-m t-\w+|t-\w+)">|<\/span>/g;
var MARK = { python: '#', javascript: '//', pseudocode: '#' };

FF.highlight.MODES.forEach(function (mode) {
  PAYLOADS.forEach(function (p) {
    [p, 'x = "' + p + '"', 'x = ' + p, MARK[mode] + ' ' + p,
     'a = 1\n' + MARK[mode] + ' ' + p + '\nb = 2'
    ].forEach(function (src) {
      var html = FF.highlight.html(src, mode);
      assert.ok(!/[<>]/.test(html.replace(OWN, '')),
                'markup survived highlighting in ' + mode + ': ' +
                JSON.stringify(src) + '\n  -> ' + html);
      /* And nothing was dropped on the way there. The highlighter's own
         invariant is that its tokens concatenate back to the input, which is
         what stops a payload from being *hidden* rather than escaped — a
         difference that matters, because hidden text is still in the DOM. */
      var back = '';
      FF.highlight.scan(src, FF.highlight.cfg(mode), function (c, s) { back += s; });
      assert.strictEqual(back, src, 'the scan lost text in ' + mode);
    });
  });
});
group();

/* ------------------------------- 4. and a name is inert in an attribute too */
assert.strictEqual(FF.escapeHtml('<a href="x" onclick=\'y\'>&</a>'),
                   '&lt;a href=&quot;x&quot; onclick=&#39;y&#39;&gt;&amp;&lt;/a&gt;',
                   'all five characters, both quotes included');
PAYLOADS.forEach(function (p) {
  assert.ok(!/[<>"']/.test(FF.escapeHtml(p)), 'escapeHtml left something live: ' + p);
});

/* A file name is attacker-controlled and is written into element text and into a
   `title="…"`, which is what escaping the quotes is for. It is kept verbatim as
   data — refusing it would lose a real file — and made safe at the sink. */
var NASTY = '<img src=x onerror=alert(1)>.py';
var CT = FF.buildProject('ct', [
  { path: 'app/main.py',   bytes: bytes('print(1)\n') },
  { path: 'lib/' + NASTY,  bytes: bytes('print(2)\n') }
]);
var nf = CT.byPath['lib/' + NASTY];
assert.ok(nf, 'a bracket-bearing file name is kept, not refused');
assert.strictEqual(nf.name, NASTY, 'verbatim, because that is the file that exists');
assert.ok(!/[<>"']/.test(FF.escapeHtml(nf.path)), 'and escapes inert');
group();

/* ------------------------------- 5. an executable is counted, never read */
/* Deliberately not under `bin/`: that folder is skipped as a folder, which is a
   different rule with its own diagnostic. What is under test here is the file
   itself being refused on its own merits, wherever it happens to sit. */
var EXE = FF.buildProject('bins', [
  { path: 'app/main.py',     bytes: bytes('print(1)\n') },
  { path: 'tools/tool.exe',  bytes: bytes([0x4d, 0x5a, 0x90, 0, 0, 0, 0, 0]) },
  { path: 'tools/lib.dll',   bytes: bytes([0x4d, 0x5a, 0, 0]) },
  { path: 'tools/lib.so',    bytes: bytes([0x7f, 0x45, 0x4c, 0x46]) },
  { path: 'app/mod.pyc',     bytes: bytes([0x0d, 0x0d, 0x0a, 0]) },
  { path: 'classes/M.class', bytes: bytes([0xca, 0xfe, 0xba, 0xbe]) },
  /* A payload dressed as text: the extension says .txt and the bytes disagree,
     which is the case looksBinary() exists for. */
  { path: 'notes.txt',       bytes: bytes([104, 105, 0, 104, 105]) }
]);
EXE.analysis = FF.analyzeProject(EXE);
['tools/tool.exe', 'tools/lib.dll', 'tools/lib.so', 'app/mod.pyc',
 'classes/M.class', 'notes.txt'].forEach(function (p) {
  var f = EXE.byPath[p];
  assert.ok(f, p + ' is still listed — a skipped file is disclosed, not hidden');
  assert.strictEqual(f.skip, 'binary', p + ' should be skipped as binary');
  assert.strictEqual(f.text, null, p + ' was decoded anyway');
  assert.strictEqual(f.lines, 0, p + ' was counted in the line total anyway');
  var a = EXE.analysis.files[p];
  assert.strictEqual(a.error, 'binary', p + ' was analysed anyway');
  assert.strictEqual(a.functions.length, 0, p + ' contributed a function');
  assert.strictEqual(a.flowable, false, p + ' would be offered a flowchart');
});

/* extractSchema filters on `!f.skip && f.text` before it reads a byte, so a
   binary cannot reach it at all — asserted through the front door rather than by
   reading the filter. */
var scx = FF.extractSchema(EXE);
assert.strictEqual(scx.entities.length, 0, 'a binary produced a table');
Object.keys(scx.read).forEach(function (p) {
  assert.ok(!/\.(exe|dll|so|pyc|class)$/.test(p), 'the schema reader opened ' + p);
});
assert.ok(EXE.byPath['app/main.py'].text, 'and the one real file was still read');
group();

/* ---------------------- 6. nothing in the reading path can run code */
/* Part 13's first three lines are structural, so they are checked structurally,
   over every file in js/ rather than over a list that could quietly stop covering
   a new one. Comments, strings and regex literals are blanked first — using the
   app's own tokenizer, the only thing here that already knows the difference
   between `new Function(` and a regex looking for one. mask() preserves offsets,
   so the line numbers below are the real ones.

   This is also the SVG guarantee. er.js, dfd.js, render.js and shapes.js are in
   the scanned-and-clean set, so every glyph they draw is a text node written with
   textContent, and the serialiser escapes it: a `</text><script>` in a table name
   cannot become an element. What a browser does with the exported file when it
   re-opens it is the browser's own business, and is checked there. */
var DYN  = /(?:^|[^.\w$])(?:eval|Function)\s*\(|\bimport\s*\(/;
var SINK = /\.(?:inner|outer)HTML\s*\+?=[^=]|insertAdjacentHTML\s*\(|document\.write\s*\(/;

/* The exceptions, each with the reason it is one. Every one of these runs or
   renders what the user typed into the editor — never a byte of an uploaded
   project — and that is the whole distinction Part 13 draws. */
var ALLOW = {
  'app.js':      'pre-compiles the editor’s own text to locate its syntax error',
  'run.js':      'runs the editor’s own text; disclosed in README §7',
  'lang.js':     'the same, plus the probes asking what this engine supports',
  'editor.js':   'innerHTML, from FF.highlight.html, which escapes',
  'explorer.js': 'innerHTML, from FF.highlight.html and FF.escapeHtml'
};
var used = {};
fs.readdirSync(path.join(__dirname, 'js')).forEach(function (f) {
  if (!/\.js$/.test(f)) return;
  var live = FF.highlight.mask(
    fs.readFileSync(path.join(__dirname, 'js', f), 'utf8'), 'javascript');
  var d = DYN.exec(live), s = SINK.exec(live);
  if (ALLOW[f]) { used[f] = !!(d || s); return; }
  function where(m) { return f + ':' + live.slice(0, m.index).split('\n').length; }
  assert.ok(!d, 'dynamic code in a file that reads uploaded projects — ' +
                (d && where(d)) + ': ' + (d && d[0].trim()));
  assert.ok(!s, 'an HTML sink in a file that reads uploaded projects — ' +
                (s && where(s)) + ': ' + (s && s[0].trim()));
});

/* An exception list is a liability once it stops matching the code, so it is
   checked in both directions: a name on it that no longer exists, and a name on
   it that no longer needs to be. */
Object.keys(ALLOW).forEach(function (f) {
  assert.ok(f in used, 'the exception list names js/' + f + ', which is gone — ' +
                       're-check whether its reason (' + ALLOW[f] + ') still applies');
  assert.ok(used[f], 'js/' + f + ' is excepted but has nothing to except any more; ' +
                     'drop it from the list');
});
group();

/* ------------------- 7. an archive built to break out of the folder */
/* Stored entries only: deflate needs DecompressionStream, which is a browser API,
   and compression is not what is under test. CRCs are left at zero because the
   reader does not check them — if it ever starts, this is where to say so. */
function zipOf(entries) {
  var out = [], cd = [];
  function u16(a, v) { a.push(v & 255, (v >> 8) & 255); }
  function u32(a, v) { a.push(v & 255, (v >> 8) & 255, (v >> 16) & 255, (v >>> 24) & 255); }
  function put(a, src) { for (var i = 0; i < src.length; i++) a.push(src[i]); }

  entries.forEach(function (e) {
    var at = out.length, data = bytes(e.data), nm = [], i;
    for (i = 0; i < e.name.length; i++) nm.push(e.name.charCodeAt(i) & 255);

    u32(out, 0x04034b50); u16(out, 20); u16(out, 0); u16(out, 0);
    u16(out, 0); u16(out, 0); u32(out, 0);
    u32(out, data.length); u32(out, data.length);
    u16(out, nm.length); u16(out, 0);
    put(out, nm); put(out, data);

    u32(cd, 0x02014b50); u16(cd, 20); u16(cd, 20); u16(cd, 0); u16(cd, 0);
    u16(cd, 0); u16(cd, 0); u32(cd, 0);
    u32(cd, data.length); u32(cd, data.length);
    u16(cd, nm.length); u16(cd, 0); u16(cd, 0);
    u16(cd, 0); u16(cd, 0); u32(cd, 0); u32(cd, at);
    put(cd, nm);
  });

  var eocd = [];
  u32(eocd, 0x06054b50); u16(eocd, 0); u16(eocd, 0);
  u16(eocd, entries.length); u16(eocd, entries.length);
  u32(eocd, cd.length); u32(eocd, out.length); u16(eocd, 0);
  put(out, cd); put(out, eocd);
  return new Uint8Array(out).buffer;
}

/* A buffer that is not an archive is refused as one, synchronously, with the
   `.zip` flag the upload path reads to tell "this isn't a zip" from "this zip
   broke". A flag, not a message match, because the message is prose. */
var refused = false;
try { FF.readZip(new Uint8Array(64).buffer); }
catch (e) { refused = !!e.zip; }
assert.ok(refused, '64 zero bytes were accepted as an archive');

/* A valid index pointing at a wrecked local header: refused when the entry is
   reached, which is the asynchronous half of the same defence. */
var WRECK = zipOf([{ name: 'a.py', data: 'print(1)\n' }]);
new Uint8Array(WRECK)[0] = 0;

var ZIP = zipOf([
  { name: 'proj/app.py',              data: 'print(1)\n' },
  { name: '../../../etc/passwd',      data: 'root:x:0:0\n' },
  { name: '..\\..\\Windows\\win.ini', data: '[boot]\n' },
  { name: 'proj/' + NUL + '.js',   data: 'var a = 1;\n' },
  { name: 'proj/sub/',                data: '' }
]);

/* What this file cannot honestly claim, printed on every run rather than left for
   a reader to notice it was missing. */
later.push('an exported SVG re-opened in a browser — needs a real serialiser (Part 16)');
later.push('the explorer panel’s rendered DOM — needs a real document (Part 16)');
later.push('deflate-compressed archives — DecompressionStream supported in Node 24+ and modern browsers; older browsers fall back to folder upload');

FF.readZip(ZIP).then(function (raw) {
  /* readZip normalises separators and drops directory entries; it does not judge
     names, deliberately — buildProject is the single place that does, so folder
     uploads and drops are covered by the same rule as archives. */
  assert.strictEqual(raw.length, 4, 'the directory entry carries no data and is dropped');
  assert.ok(!raw.some(function (r) { return /\\/.test(r.path); }),
            'separators are normalised on the way out of the archive');

  var PZ = FF.buildProject('zip', raw);
  assert.strictEqual(PZ.files.length, 1,
                     'only the legitimate entry survives, got: ' +
                     PZ.files.map(function (f) { return f.path; }).join(', '));
  /* The wrapper folder is stripped as it is for any archive, so the survivor is
     addressed without it. */
  assert.strictEqual(PZ.files[0].path, 'app.py', 'and keeps its own name');
  assert.strictEqual(PZ.unsafe.length, 3,
                     'all three refusals are reported: ' + PZ.unsafe.join(', '));
  assert.ok(PZ.unsafe.join('|').indexOf('passwd') >= 0, 'including the traversal');
  group();

  return FF.readZip(WRECK).then(function () {
    assert.fail('an archive whose local header is wrecked was read anyway');
  }, function (e) {
    assert.ok(/damaged/.test(e.message), 'and says what is wrong: ' + e.message);
    group();
  });
}).then(function () {
  later.forEach(function (n) { console.log('not checked here: ' + n); });
  console.log('ok — ' + groups + ' security groups, ' + LOAD.length + ' modules, ' +
              PAYLOADS.length + ' payloads × ' + FF.highlight.MODES.length + ' modes');
}, function (e) {
  console.error(e && e.stack || e);
  process.exit(1);
});
