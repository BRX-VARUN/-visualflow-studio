/* ==========================================================================
   highlight.js — one scanner, three languages, two consumers
   --------------------------------------------------------------------------
   The Code tab is a plain <textarea> with a <pre> mirror behind it. That is
   the whole editor. The textarea keeps native undo, IME, selection and
   accessibility; the mirror behind it paints the colour. For that to work the
   mirror must agree with the textarea character for character, so nothing here
   reflows, trims or inserts: the concatenation of every token equals the input.

   ONE scanner walks the text once and reports tokens to a sink. Two sinks:

     FF.highlight.html(text, mode, marks)  the coloured mirror
     FF.highlight.mask(text, mode)         the same text with strings and
                                           comments blanked out

   Sharing the scanner is the point. The mask is what the bracket matcher and
   Ctrl+/ search, so a bracket inside a string can never light up and a `#`
   inside a string can never be mistaken for a comment — and it cannot drift
   away from what you see, because it is the same walk.
   ========================================================================== */

(function (FF) {
  'use strict';

  var H = {};
  FF.highlight = H;

  function set(words) {
    var m = {}, a = words.split(' '), i;
    for (i = 0; i < a.length; i++) if (a[i]) m[a[i]] = true;
    return m;
  }

  /* ---------- per-mode rules -------------------------------------------- */
  /* bol: comments only count at the START of a line. Pseudocode needs that —
     `#`, `//` and `--` open a comment there and nowhere else, exactly as
     parse.js reads them, so `total - -1` stays arithmetic. */
  var CFG = {
    pseudocode: {
      ci: true, bol: true, at: true, line: ['#', '//', '--'],
      kw: set('start begin end stop halt terminate if then else elif elsif elseif ' +
              'otherwise while do repeat until for each in to downto down step loop ' +
              'foreach break continue next return call invoke perform execute set let ' +
              'assign compute input read get accept prompt output print write puts echo ' +
              'display show and or not mod div true false null nil'),
      bi: set('length size count abs floor ceil round sqrt min max sum random upper ' +
              'lower trim append push pop swap')
    },
    javascript: {
      line: ['//'], block: true, tick: true, re: true,
      kw: set('var let const function return if else for while do break continue switch ' +
              'case default new delete typeof instanceof in of this class extends super ' +
              'try catch finally throw void yield async await static null undefined true ' +
              'false NaN Infinity'),
      bi: set('console Math JSON Object Array String Number Boolean Date RegExp Map Set ' +
              'Promise Symbol parseInt parseFloat isNaN isFinite print input prompt alert')
    },
    python: {
      line: ['#'], triple: true, prefix: true, at: true,
      kw: set('def class lambda return yield if elif else for while break continue pass ' +
              'import from as with global nonlocal del assert raise try except finally ' +
              'in is not and or None True False async await'),
      bi: set('print input len range int float str bool list dict set tuple abs min max ' +
              'sum sorted reversed enumerate zip round type isinstance map filter any ' +
              'all chr ord pow divmod repr abs')
    }
  };

  H.MODES = ['pseudocode', 'javascript', 'python'];
  H.cfg = function (mode) { return CFG[mode] || CFG.pseudocode; };

  /* ---------- the scanner ----------------------------------------------- */

  var WS   = /[ \t\r\n]/;
  var ID0  = /[A-Za-z_$]/;
  var IDN  = /[\w$]/;
  var DIG  = /[0-9]/;
  var NUMC = /[0-9a-fA-FxXoObB._]/;
  var OPC  = '+-*/%=<>!&|^~?:.,;()[]{}≠≤≥×÷←';

  function at(s, i, tok) { return s.substr(i, tok.length) === tok; }

  /* Length of the string literal starting at `p`, quotes included. An
     unterminated one stops at the newline (`'''` and backticks may cross it),
     so a half-typed line colours the rest of the file correctly. */
  function strLen(s, p, cfg) {
    var q = s.charAt(p), n = s.length;
    var tri = !!cfg.triple && s.substr(p, 3) === q + q + q;
    var multi = tri || q === '`';
    var i = p + (tri ? 3 : 1), c;
    while (i < n) {
      c = s.charAt(i);
      if (c === '\\') { i += 2; continue; }
      if (c === '\n' && !multi) return i - p;
      if (tri) {
        if (s.substr(i, 3) === q + q + q) return i + 3 - p;
        i++; continue;
      }
      if (c === q) return i + 1 - p;
      i++;
    }
    return n - p;
  }

  /* A `/` is a regex only where a value cannot already be sitting to the left.
     After a name, a number, a `)` or a `]` it is division. */
  function reOk(prev) {
    if (!prev) return true;
    if (prev.cls === 'k') return prev.text !== 'this';
    if (prev.cls === 'o') return !/[)\]]$/.test(prev.text) &&
                                 prev.text !== '++' && prev.text !== '--';
    return false;
  }

  /* Length of the regex literal at `p`, flags included, or 0 if it does not
     close on this line — in which case it was a division after all. */
  function reLen(s, p) {
    var n = s.length, i = p + 1, c, inClass = false;
    if (i >= n || s.charAt(i) === '/' || s.charAt(i) === '*') return 0;
    while (i < n) {
      c = s.charAt(i);
      if (c === '\\') { i += 2; continue; }
      if (c === '\n') return 0;
      if (inClass) { if (c === ']') inClass = false; i++; continue; }
      if (c === '[') { inClass = true; i++; continue; }
      if (c === '/') {
        i++;
        while (i < n && /[a-z]/i.test(s.charAt(i))) i++;
        return i - p;
      }
      i++;
    }
    return 0;
  }

  /* Walk the text once. sink(cls, str, index) is called for every token in
     order; cls is '' for plain code or one of:
       c comment   s string   n number   k keyword
       b builtin   f call     o operator  a @symbol / decorator             */
  function scan(text, cfg, sink) {
    var s = String(text == null ? '' : text), n = s.length, i = 0;
    var bol = true, prev = null, was, j, k, c, w, cls, m, len;

    function out(len, cls, quiet) {
      var str = s.substr(i, len);
      sink(cls, str, i);
      if (!quiet) prev = { cls: cls, text: str };
      bol = false;
      i += len;
    }
    function eol() { var p = s.indexOf('\n', i); return p < 0 ? n : p; }

    while (i < n) {
      c = s.charAt(i);

      /* whitespace — a newline re-arms the start-of-line rules */
      if (WS.test(c)) {
        j = i;
        while (j < n && WS.test(s.charAt(j))) j++;
        was = bol || s.slice(i, j).indexOf('\n') >= 0;
        out(j - i, '', true);
        bol = was;
        continue;
      }

      /* comments */
      if (!cfg.bol || bol) {
        for (k = 0; k < cfg.line.length; k++) {
          if (at(s, i, cfg.line[k])) { out(eol() - i, 'c', true); break; }
        }
        if (k < cfg.line.length) continue;
      }
      if (cfg.block && c === '/' && s.charAt(i + 1) === '*') {
        j = s.indexOf('*/', i + 2);
        out((j < 0 ? n : j + 2) - i, 'c', true);
        continue;
      }

      /* strings, with Python's f/r/b/u prefixes kept inside the token */
      m = cfg.prefix ? /^[rRbBuUfF]{1,2}(?=['"])/.exec(s.substr(i, 3)) : null;
      k = m ? m[0].length : 0;
      w = s.charAt(i + k);
      if (w === '"' || w === "'" || (cfg.tick && w === '`')) {
        out(k + strLen(s, i + k, cfg), 's');
        continue;
      }

      /* numbers */
      if (DIG.test(c) || (c === '.' && DIG.test(s.charAt(i + 1)))) {
        j = i;
        while (j < n && NUMC.test(s.charAt(j))) j++;
        if (/[eE]$/.test(s.slice(i, j)) && /[+-]/.test(s.charAt(j))) {
          j++;
          while (j < n && DIG.test(s.charAt(j))) j++;
        }
        out(j - i, 'n');
        continue;
      }

      /* @shape in pseudocode, @decorator in Python — both line-openers only */
      if (cfg.at && bol && c === '@' && ID0.test(s.charAt(i + 1))) {
        j = i + 1;
        while (j < n && IDN.test(s.charAt(j))) j++;
        out(j - i, 'a');
        continue;
      }

      /* words */
      if (ID0.test(c)) {
        j = i;
        while (j < n && IDN.test(s.charAt(j))) j++;
        w = s.slice(i, j);
        if (cfg.ci) w = w.toLowerCase();
        cls = '';
        if (cfg.kw[w]) cls = 'k';
        else if (cfg.bi[w]) cls = 'b';
        else {
          k = j;
          while (k < n && WS.test(s.charAt(k))) k++;
          if (s.charAt(k) === '(') cls = 'f';
        }
        out(j - i, cls);
        continue;
      }

      /* regex before division */
      if (cfg.re && c === '/' && reOk(prev)) {
        len = reLen(s, i);
        if (len) { out(len, 's'); continue; }
      }

      if (OPC.indexOf(c) >= 0) {
        j = i;
        while (j < n && OPC.indexOf(s.charAt(j)) >= 0) j++;
        out(j - i, 'o');
        continue;
      }

      out(1, '');
    }
  }
  H.scan = scan;

  /* ---------- sink 1: the coloured mirror -------------------------------- */

  function esc(s) {
    return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  /* Every line becomes its own block, so a full-width row background (the
     current step, the failing line) has something to paint on. Blocks mean the
     newlines themselves are NOT emitted; an empty line gets a single space so
     it still occupies a row. `marks` are character offsets to light up — the
     bracket matcher passes the two brackets it paired. */
  H.html = function (text, mode, marks) {
    var lines = [], cur = [];
    var ms = (marks || []).filter(function (x) { return x >= 0; })
                          .sort(function (a, b) { return a - b; });

    function tag(cls, str) {
      if (!str) return;
      cur.push(cls ? '<span class="t-' + cls + '">' + esc(str) + '</span>' : esc(str));
    }
    function endLine() {
      lines.push('<span class="ln">' + (cur.length ? cur.join('') : ' ') + '</span>');
      cur = [];
    }
    /* one line's worth of one token, split again at any marked character */
    function seg(cls, str, from) {
      if (!str) return;
      var i = 0, p, k;
      for (k = 0; k < ms.length; k++) {
        p = ms[k] - from;
        if (p < i || p >= str.length) continue;
        tag(cls, str.slice(i, p));
        cur.push('<span class="t-m' + (cls ? ' t-' + cls : '') + '">' +
                 esc(str.charAt(p)) + '</span>');
        i = p + 1;
      }
      tag(cls, str.slice(i));
    }

    scan(text, H.cfg(mode), function (cls, str, from) {
      var i = 0, j;
      for (;;) {
        j = str.indexOf('\n', i);
        if (j < 0) { seg(cls, str.slice(i), from + i); return; }
        seg(cls, str.slice(i, j), from + i);
        endLine();
        i = j + 1;
      }
    });
    endLine();
    return lines.join('');
  };

  /* ---------- sink 2: the mask ------------------------------------------ */

  H.mask = function (text, mode) {
    var out = [];
    scan(text, H.cfg(mode), function (cls, str) {
      out.push(cls === 'c' || cls === 's' ? str.replace(/[^\n]/g, ' ') : str);
    });
    return out.join('');
  };

})(window.FF = window.FF || {});
