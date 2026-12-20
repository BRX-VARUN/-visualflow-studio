/* test-srcparse.js — run with: node test-srcparse.js
   The check behind strip()'s regex-literal handling. A quote inside a regex
   (`/['"]/`) used to open a phantom string that ate the rest of the line,
   statement terminator and all, so every function below it vanished from the
   tree. Division must stay division. */

var assert = require('assert'), fs = require('fs'),
    path = require('path'), vm = require('vm');

var g = { window: {}, console: console, TextDecoder: TextDecoder };
g.window.window = g.window;
['core.js', 'project.js', 'srcparse.js'].forEach(function (f) {
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'js', f), 'utf8'), g,
                     { filename: f });
});
var FF = g.window.FF;

function code(src, lang) {
  return FF._strip(src, FF.srcTraits(lang || 'javascript')).code;
}
function names(src, lang) {
  /* joined, not the array: it is built inside the vm context, so its prototype
     is not this realm's Array and deepStrictEqual refuses it. */
  return FF.parseSource(src, lang || 'javascript').functions
           .map(function (f) { return f.name; }).join(',');
}

/* 1. a quote inside a regex hides nothing */
var QUOTED = [
  'function clean(s) {',
  '  var bad = /[\'"]/;',
  '  if (bad.test(s)) {',
  '    return "";',
  '  }',
  '  return s;',
  '}',
  'function shout(s) {',
  '  return clean(s) + "!";',
  '}',
  ''
].join('\n');
assert.strictEqual(names(QUOTED), 'clean,shout', 'both functions visible');
assert.strictEqual(code(QUOTED).split('\n')[1], '  var bad = /    /;',
                   'regex body blanked, terminator kept');

/* 2. division is not a regex */
var DIV = 'function mid(lo, hi, w) {\n' +
          '  var m = (lo + hi) / 2, half = w / 2;\n' +
          '  return m / half;\n}\n';
assert.strictEqual(code(DIV), DIV, 'division blanks nothing');

/* 3. the precursors that actually appear in code: `=>`, `(`, ruby's `=~` */
var ARROW = 'const has = s => /[\'"]/.test(s);\nfunction after(x) {\n  return x;\n}\n';
assert.ok(names(ARROW).indexOf('after') >= 0, 'arrow-function regex hides nothing');

var CLS = 'function p(s) {\n  return s.replace(/[/"]/g, "-");\n}\n' +
          'function q(s) {\n  return p(s);\n}\n';
assert.strictEqual(names(CLS), 'p,q', 'a slash inside a class does not close it');

var RUBY = ['def clean(s)', '  return "" if s =~ /[\'"]/', '  s', 'end',
            'def shout(s)', '  clean(s) + "!"', 'end', ''].join('\n');
assert.strictEqual(names(RUBY, 'ruby'), 'clean,shout', 'ruby literal too');

/* 4. an unterminated slash was division after all — leave the line alone */
assert.strictEqual(code('var bad = /oops\n'), 'var bad = /oops\n',
                   'no closing slash on the line, so nothing is blanked');

/* 5. ruby writes a regex two more ways. `%r{…}` used to be read as modulo, so
      the `'` inside opened a phantom string and the `#` a phantom comment. */
var sp = function (k) { return new Array(k + 1).join(' '); };

var PCT = 'v = %r{[\'"]#}\nend\n';
assert.strictEqual(code(PCT, 'ruby').split('\n')[0], 'v = ' + sp(9),
                   'percent literal blanked whole, delimiters included');

var NEST = 'v = %r{a{b}c}\nend\n';
assert.strictEqual(code(NEST, 'ruby').split('\n')[0], 'v = ' + sp(9),
                   'the delimiters nest — the first `}` does not close it');

var PCT_RB = ['def clean(s)', '  return "" if s =~ %r{[\'"]#}', '  s', 'end',
              'def shout(s)', '  clean(s) + "!"', 'end', ''].join('\n');
assert.strictEqual(names(PCT_RB, 'ruby'), 'clean,shout', 'and ruby still parses');

/* modulo is not a literal, and neither is the format operator — after the
   string is blanked its `%` sits exactly where a value may start. */
assert.strictEqual(code('v = a % r\n', 'ruby'), 'v = a % r\n', 'modulo untouched');
assert.ok(code('puts "%d" % [n]\n', 'ruby').indexOf('% [n]') >= 0,
          '`"%d" % [n]` is a format, not a literal');
assert.strictEqual(code('v = %r{a}\n'), 'v = %r{a}\n',
                   'javascript has no percent literals');

/* 6. a ruby `/…/x` may span lines, so an `end` inside one is not an `end`. */
var RE_ML = ['def clean(s)', '  hit = s =~ /', '    \\A', '    end', '    \\z',
             '  /x', '  hit', 'end', 'def shout(s)', '  clean(s)', 'end',
             ''].join('\n');
assert.ok(!/\S/.test(code(RE_ML, 'ruby').split('\n')[3]),
          'the `end` inside a multi-line literal is blanked');
assert.strictEqual(names(RE_ML, 'ruby'), 'clean,shout', 'both functions visible');
assert.ok(/\S/.test(code(RE_ML, 'javascript').split('\n')[3]),
          'javascript literals still stop at the newline');

/* …and the look-ahead is bounded, so a far-off slash is still division. */
var FAR = 'v = /oops\n' + new Array(45).join('x = 1\n') + 'w = 2 / 3\n';
assert.ok(code(FAR, 'ruby').indexOf('x = 1') >= 0,
          'a closing slash 44 lines away was division after all');

/* 7. the app's own source: every named function must be reachable, and the
      three views must stay the same length or offsets stop lining up. */
var NAMED = /^\s*(?:function\s+(\w+)\s*\(|var\s+(\w+)\s*=\s*function\s*\()/;
var files = 0;
fs.readdirSync(path.join(__dirname, 'js')).forEach(function (f) {
  if (!/\.js$/.test(f)) return;
  files++;
  var text = fs.readFileSync(path.join(__dirname, 'js', f), 'utf8');
  var st = FF._strip(text, FF.srcTraits('javascript'));
  assert.strictEqual(st.code.length, text.length, 'js/' + f + ': code length');
  assert.strictEqual(st.bare.length, text.length, 'js/' + f + ': bare length');
  var got = names(text).split(',');
  text.split('\n').forEach(function (L) {
    var m = NAMED.exec(L);
    if (m) assert.ok(got.indexOf(m[1] || m[2]) >= 0,
                     'js/' + f + ': ' + (m[1] || m[2]) + '() invisible to the parser');
  });
});

console.log('ok — 6 fixtures + ' + files + ' app files');

