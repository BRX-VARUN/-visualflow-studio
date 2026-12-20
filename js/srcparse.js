/* ==========================================================================
   srcparse.js — real source code -> VisualFlow Studio IR
   --------------------------------------------------------------------------
   Not a compiler. A control-flow extractor: it finds the branches, loops and
   jumps and throws away the rest, which is exactly what a flowchart shows.

   Three stages, so adding a language means adding a table entry, not a parser:

     1. strip()   blank out comments and string bodies, keeping offsets, so a
                  `}` inside "a}b" or /a}b/ can't be mistaken for a block close.
     2. build*()  turn the file into a tree of {text, line, body}. Python nests
                  by indent, Ruby by `end`, everything else by braces.
     3. toIR()    map each header to an FF node, recursing into bodies.

   Because stage 3 emits ordinary FF nodes, an imported function lands in the
   same IR the three tabs already share — so it is immediately editable.
   ========================================================================== */

(function (FF) {
  'use strict';

  var MAX_NODES = 600;   // a 3000-line function is a wall, not a diagram

  /* Ruby's `/…/x` may span lines, unlike every other regex literal here.
     Bounded, so an unterminated slash still turns out to be division after a
     few lines rather than blanking the rest of the file. */
  var MAX_RE_LINES = 40;

  /* ---------- language traits ------------------------------------------ */

  /* Ruby writes a regex three ways, and two of them used to be read as
     something else: `%r{…}` as modulo, and a `/…/x` spanning lines as division.
     `pct` and `reMulti` turn those on for Ruby alone — a `%` in every other
     language here really is modulo. `kw` extends the positions where a value
     may start with the language's own words, so `when %r{…}` is a literal; it is
     per-language because a JavaScript variable may be named `when`, and
     `when / 2` there is a division. */
  var RUBY_KW = ['when', 'unless', 'until', 'elsif', 'then', 'and', 'or', 'not',
                 'if', 'while', 'puts', 'match', 'split', 'gsub', 'sub', 'scan',
                 'grep'];

  var TRAITS = {
    python:     { fam: 'indent', line: ['#'],       triple: true },
    ruby:       { fam: 'endkw',  line: ['#'], re: true, reMulti: true,
                  pct: true, kw: RUBY_KW },
    javascript: { fam: 'brace',  line: ['//'], block: 1, tick: true, re: true },
    typescript: { fam: 'brace',  line: ['//'], block: 1, tick: true, re: true },
    java:       { fam: 'brace',  line: ['//'], block: 1 },
    csharp:     { fam: 'brace',  line: ['//'], block: 1 },
    c:          { fam: 'brace',  line: ['//'], block: 1 },
    cpp:        { fam: 'brace',  line: ['//'], block: 1 },
    dart:       { fam: 'brace',  line: ['//'], block: 1 },
    go:         { fam: 'brace',  line: ['//'], block: 1, tick: true },
    rust:       { fam: 'brace',  line: ['//'], block: 1 },
    swift:      { fam: 'brace',  line: ['//'], block: 1 },
    kotlin:     { fam: 'brace',  line: ['//'], block: 1 },
    php:        { fam: 'brace',  line: ['//', '#'], block: 1 }
  };

  FF.srcTraits = function (lang) { return TRAITS[lang] || null; };

  /* ---------- 1. blank comments and strings ---------------------------- */
  /* Returns two strings the same length as the input:
       code — comments AND string / regex bodies blanked  (structure decisions)
       bare — comments blanked, strings intact            (node labels)
     Same length means an offset found in one indexes the others. */
  function strip(text, tr) {
    var n = text.length;
    var code = new Array(n), bare = new Array(n);
    var i = 0;

    function blank(from, to, keepInBare) {
      for (var k = from; k < to && k < n; k++) {
        var c = text.charAt(k);
        var keep = c === '\n';
        code[k] = keep ? c : ' ';
        bare[k] = (keep || keepInBare) ? c : ' ';
      }
    }
    function copy(k) { code[k] = bare[k] = text.charAt(k); }

    /* A `/` opens a regex literal only where a value may start; after a value it
       is division. That needs the previous significant character — and `code`
       already has comments and string bodies blanked, so reading it backwards
       skips them for free. */
    var VALUE_BEFORE = '(,=:[!&|?{};>~';
    var KW_BEFORE = ['return', 'typeof', 'case', 'in', 'of', 'new', 'delete',
                     'void', 'instanceof', 'do', 'else', 'yield', 'await', 'throw'];
    /* The four percent-literal delimiters that nest; any other punctuation just
       repeats to close. */
    var PAIR = { '{': '}', '[': ']', '(': ')', '<': '>' };
    function reStart(at) {
      var k = at - 1;
      while (k >= 0 && /\s/.test(code[k])) k--;
      if (k < 0) return true;                        // first token in the file
      if (VALUE_BEFORE.indexOf(code[k]) >= 0) return true;
      if (!/\w/.test(code[k])) return false;         // an operand: division
      var end = k + 1;
      while (k >= 0 && /\w/.test(code[k])) k--;
      var word = code.slice(k + 1, end).join('');
      return KW_BEFORE.indexOf(word) >= 0 ||
             !!(tr.kw && tr.kw.indexOf(word) >= 0);
    }

    while (i < n) {
      var rest2 = text.substr(i, 2), rest3 = text.substr(i, 3);

      // line comment
      var hit = null;
      for (var L = 0; L < tr.line.length; L++) {
        var tok = tr.line[L];
        if (text.substr(i, tok.length) === tok) { hit = tok; break; }
      }
      if (hit) {
        var eol = text.indexOf('\n', i);
        if (eol < 0) eol = n;
        blank(i, eol); i = eol; continue;
      }

      // block comment
      if (tr.block && rest2 === '/*') {
        var end = text.indexOf('*/', i + 2);
        end = end < 0 ? n : end + 2;
        blank(i, end); i = end; continue;
      }

      // python triple-quoted string / docstring
      if (tr.triple && (rest3 === '"""' || rest3 === "'''")) {
        var close = text.indexOf(rest3, i + 3);
        close = close < 0 ? n : close + 3;
        blank(i, close); i = close; continue;
      }

      // ordinary string
      var q = text.charAt(i);
      if (q === '"' || q === "'" || (tr.tick && q === '`')) {
        var j = i + 1;
        while (j < n) {
          var c = text.charAt(j);
          if (c === '\\') { j += 2; continue; }
          if (c === q) { j++; break; }
          // A single-quoted string never spans lines in these languages, so an
          // unterminated one is a stray apostrophe — stop at the newline
          // instead of blanking the rest of the file.
          if (c === '\n' && q !== '`') break;
          j++;
        }
        code[i] = ' '; bare[i] = q;
        blank(i + 1, j - 1 < i + 1 ? i + 1 : j, true);
        // Re-place the terminating quote so `bare` stays syntactically whole.
        if (j - 1 > i && text.charAt(j - 1) === q) { code[j - 1] = ' '; bare[j - 1] = q; }
        i = j; continue;
      }

      /* regex literal — it can hold braces, quotes and semicolons that are not
         structure. Without this a quote inside one (`/['"]/`) opens a phantom
         string that swallows the rest of the line, statement terminator and
         all, and every function below it vanishes from the tree. */
      if (tr.re && q === '/' && reStart(i)) {
        var r = i + 1, cls = false, shut = false, nl = 0;
        while (r < n) {
          var rc = text.charAt(r);
          if (rc === '\\') { if (text.charAt(r + 1) === '\n') break; r += 2; continue; }
          /* One line only, except where the language allows more and the count
             is still under the bound. */
          if (rc === '\n' && (!tr.reMulti || ++nl > MAX_RE_LINES)) break;
          if (rc === '[') cls = true;         // `/[/]/` — a slash in a class
          else if (rc === ']') cls = false;   //   does not close the literal
          else if (rc === '/' && !cls) { shut = true; break; }
          r++;
        }
        /* Commit only if it closed. An unterminated one was division after all,
           and leaving it alone is the existing behaviour. */
        if (shut) {
          copy(i); blank(i + 1, r, true); copy(r);
          i = r + 1; continue;
        }
      }

      /* Ruby percent literal — `%r{…}`, and `%w[…]` / `%q(…)` while we are here,
         since they carry the same hazard: a quote or a `#` inside one is neither
         a string nor a comment, and blanking the rest of the line on it loses
         every `end` below. Only where a value may start, which is the one thing
         that tells `%` apart from modulo, and only with one of Ruby's literal
         letters after it: the letterless `%(…)` form is rare, while `"%d" % (n)`
         is not, and after a blanked string the `%` of a format looks exactly
         like the start of a value. Delimiters pair and nest (`%r{a{b}c}`) or,
         for any other punctuation, repeat (`%r!a!`). */
      if (tr.pct && q === '%' && /[qQwWiIrsx]/.test(text.charAt(i + 1)) &&
          reStart(i)) {
        var open = text.charAt(i + 2), close2 = PAIR[open], p, depth, done, pn;
        if (open && !/[\s\w\\=)\]}>]/.test(open)) {
          p = i + 3; depth = 1; done = false; pn = 0;
          while (p < n) {
            var pc = text.charAt(p);
            if (pc === '\\') { p += 2; continue; }
            if (pc === '\n' && ++pn > MAX_RE_LINES) break;   // as bounded as `/…/`
            if (close2 && pc === open) depth++;
            else if (pc === (close2 || open) && !--depth) { done = true; break; }
            p++;
          }
          /* Same rule as the regex above: only if it closed. Blanked whole,
             delimiters included, so no stray `}` is left in `code`. */
          if (done) { blank(i, p + 1, true); i = p + 1; continue; }
        }
      }

      copy(i); i++;
    }
    return { code: code.join(''), bare: bare.join('') };
  }

  FF._strip = strip;   /* exported for the self-test */

  /* ---------- 2. source -> tree of {text, line, body} ------------------- */
  /* body === null marks a leaf. Anything with a body is a header of some kind
     — which one is stage 3's problem, not stage 2's. */

  function lineTable(code) {
    var at = [0];
    for (var i = 0; i < code.length; i++) if (code.charAt(i) === '\n') at.push(i + 1);
    return at;
  }
  function lineAt(at, off) {
    var lo = 0, hi = at.length - 1;
    while (lo < hi) { var mid = (lo + hi + 1) >> 1; if (at[mid] <= off) lo = mid; else hi = mid - 1; }
    return lo + 1;
  }

  /* Braces: C, C++, C#, Java, JS/TS, Go, Rust, Swift, Kotlin, Dart, PHP.
     Scanning characters rather than lines is what makes `} else {`,
     `if (a) { b(); }` and `for (i = 0; i < n; i++)` all fall out for free —
     the semicolons inside the for-header are at paren depth 1, so they don't
     split a statement. */
  var CASE_LABEL = /^(?:case\s+\S[\s\S]*|default)$/;

  /* Go, Swift, Kotlin, Rust and JS all end statements at a newline. Rather than
     a per-language switch, split on newline everywhere and suppress it when the
     line is obviously unfinished — which is also what saves C and Java from a
     genuinely missing semicolon. */
  var CONT_END  = /(?:[,+\-*/%&|^!~=<>?:([.]|&&|\|\||=>|->|::)$/;
  var CONT_NEXT = /^(?:[.?:)\]}[,+*\/&|=]|&&|\|\||=>|->|::|(?:else|catch|finally|while|until|rescue|ensure|and|or|in|is|as)\b)/;
  var CTRL_HEAD = /^(?:if|else|for|foreach|while|until|do|switch|match|case|when|try|catch|finally|guard|unless|repeat|loop)\b/i;

  /* Which headers can carry `;`-separated clauses without parentheses. Go is the
     reason: `for i := 0; i < 10; i++ {` and `if err := f(); err != nil {`. The rest
     — `else`, `do`, `try`, `catch` — never do, so a `;` after one of those is a
     statement end like any other. */
  var CLAUSE_KW = /^(?:\}\s*)?(?:else\s+if|elif|elsif|elseif|if|unless|while|until|for|foreach|switch|match|when|guard)\b/i;

  /* Is this buffer a header still waiting for its clauses? A C-family header wears
     its condition in parentheses directly after the keyword, so once those close the
     header is finished and a following `;` really does end a statement — that is how
     `do { … } while (c);` stops, and how `if (c) return;` stops. Go's clauses have no
     parentheses to close, so paren depth cannot tell them apart and this can. */
  function headOpen(t) {
    var m = CLAUSE_KW.exec(t);
    if (!m) return false;
    var rest = t.slice(m[0].length), open = rest.indexOf('(');
    if (open < 0 || rest.slice(0, open).trim()) return true;   /* no paren clause */
    return matchParen(rest, open) < 0;                         /* still unclosed */
  }

  /* The next two non-blank characters after `from`. Comments are already spaces
     by this point, so this skips them for free. */
  function peek(code, from) {
    for (var i = from; i < code.length; i++) {
      if (code.charAt(i).trim()) return code.substr(i, 2);
    }
    return '';
  }

  /* A `{` inside parentheses is usually a callback, and a one-line callback
     reads better as a single step than as a nested diagram. A *long* one is a
     different animal: the IIFE wrapper `(function (FF) { … })(window.FF)` holds
     an entire file, and every named function in it would otherwise be invisible.
     So: open a real block when the header looks like a function and the braces
     span more than a couple of lines. */
  var FN_BRACE = /(?:\bfunction\b[^;{]*|=>\s*|\bfunc\b[^;{]*|\bfn\b[^;{]*)$/;

  function bigBrace(code, at) {
    var d = 0, nl = 0;
    for (var i = at; i < code.length; i++) {
      var c = code.charAt(i);
      if (c === '{') d++;
      else if (c === '}') { if (--d === 0) return false; }
      else if (c === '\n' && ++nl > 2) return true;
    }
    return true;   // unbalanced — better a block than swallowing the rest of the file
  }

  function buildBrace(code, bare) {    var at = lineTable(code);
    var root = { body: [], pd: 0 }, stack = [root];
    var start = -1, depth = 0;

    function text(a, b) { return bare.slice(a, b).replace(/\s+/g, ' ').trim(); }
    function flush(b) {
      if (start < 0) return;
      var t = text(start, b);
      if (t) stack[stack.length - 1].body.push({ text: t, line: lineAt(at, start), body: null });
      start = -1;
    }

    for (var i = 0; i < code.length; i++) {
      var ch = code.charAt(i);
      if (ch === '\n') {
        // A control header is never ended by a newline: its body may be the
        // brace-less statement on the following line, and desugar() needs the
        // two joined to spot that.
        if (start >= 0 && depth === 0) {
          var buf = text(start, i);
          if (buf && !CONT_END.test(buf) && !CTRL_HEAD.test(buf) &&
              !CONT_NEXT.test(peek(code, i))) flush(i);
        }
        continue;
      }
      if (start < 0 && ch.trim()) start = i;
      if (ch === '(' || ch === '[') depth++;
      else if (ch === ')' || ch === ']') { if (depth > 0) depth--; }
      else if (ch === '{') {
        var head = text(start < 0 ? i : start, i);
        if (depth === 0 || (FN_BRACE.test(head) && bigBrace(code, i))) {
          var it = { text: head, line: lineAt(at, start < 0 ? i : start), body: [], pd: depth };
          stack[stack.length - 1].body.push(it);
          stack.push(it);
          // Inside the block the parentheses that got us here are irrelevant:
          // reset so `;` and `case:` split normally, and restore on the way out.
          depth = 0;
          start = -1;
        }
      } else if (ch === '}') {
        if (depth === 0) {
          flush(i);
          if (stack.length > 1) depth = stack.pop().pd;
        }
      } else if (depth === 0) {
        /* `;` ends a statement — except part-way through a control header, where it
           is a clause separator instead. Go writes those clauses without
           parentheses, so paren depth cannot protect them; headOpen() can. Once a
           header's parentheses have closed the `;` is a terminator again, which is
           what stops `do { … } while (c);` from swallowing the rest of the function
           into the loop. */
        if (ch === ';') { if (!headOpen(text(start < 0 ? i : start, i))) flush(i); }
        // `case 1:` is a label, not a statement, and C-family switches put the
        // arm's statements after it as siblings. Splitting here is what lets
        // stage 3 group them. Restricted to case/default so a ternary's `:`,
        // a goto label and C++'s `::` are all left alone.
        else if (ch === ':' && start >= 0 && CASE_LABEL.test(text(start, i))) flush(i);
      }
    }
    flush(code.length);
    return root.body;
  }

  /* Indent: Python. A header is any line ending in `:`; its body is every
     following line indented further. Lines are joined while an open bracket
     is unbalanced, which covers Python's implicit continuations. */
  function logical(code, bare, tr) {
    var cl = code.split('\n'), bl = bare.split('\n');
    var out = [], i = 0;
    while (i < cl.length) {
      var raw = cl[i];
      if (!raw.trim()) { i++; continue; }
      var indent = 0;
      for (var k = 0; k < raw.length; k++) {
        var c = raw.charAt(k);
        if (c === ' ') indent++;
        else if (c === '\t') indent += 4;
        else break;
      }
      var cAcc = raw, bAcc = bl[i], first = i, depth = brackets(raw);
      while ((depth > 0 || /\\$/.test(cAcc.replace(/\s+$/, ''))) && i + 1 < cl.length) {
        i++;
        cAcc = cAcc.replace(/\\\s*$/, '') + ' ' + cl[i];
        bAcc = bAcc.replace(/\\\s*$/, '') + ' ' + bl[i];
        depth = brackets(cAcc);
      }
      out.push({ indent: indent, code: cAcc.trim(), text: bAcc.replace(/\s+/g, ' ').trim(), line: first + 1 });
      i++;
    }
    void tr;
    return out;
  }
  function brackets(s) {
    var d = 0;
    for (var i = 0; i < s.length; i++) {
      var c = s.charAt(i);
      if (c === '(' || c === '[' || c === '{') d++;
      else if (c === ')' || c === ']' || c === '}') d--;
    }
    return d;
  }

  function buildIndent(lines) {
    var pos = 0;
    function block(minIndent) {
      var out = [];
      while (pos < lines.length && lines[pos].indent >= minIndent) {
        var ln = lines[pos++];
        var opens = /:\s*$/.test(ln.code);
        var it = { text: ln.text.replace(/:\s*$/, ''), line: ln.line, body: null };
        if (opens) {
          // Body is every following line indented further. A header with none
          // (`if x:` then a dedent, or `pass` folded away) gets an empty block
          // rather than a null one, so stage 3 still sees a branch.
          it.body = (pos < lines.length && lines[pos].indent > ln.indent)
                  ? block(lines[pos].indent) : [];
        }
        out.push(it);
      }
      return out;
    }
    return block(0);
  }

  /* `end` keywords: Ruby. Same shape as the indent builder, but the closer is
     a token rather than a dedent, and `else`/`elsif`/`when`/`rescue` are peers
     inside the block they belong to — stage 3 re-attaches them. */
  var RB_OPEN  = /^(if|unless|while|until|for|def|class|module|begin|case|loop)\b/;
  var RB_PEER  = /^(else|elsif|when|rescue|ensure)\b/;
  var RB_DO    = /\bdo(\s*\|[^|]*\|)?\s*$/;
  var RB_GUARD = /\b(if|unless|while|until)\b.+/;

  function buildEnd(lines) {
    var pos = 0;
    function block() {
      var out = [];
      while (pos < lines.length) {
        var ln = lines[pos];
        if (/^end\b/.test(ln.code)) { pos++; return out; }
        if (RB_PEER.test(ln.code)) return out;
        pos++;
        var opens = (RB_OPEN.test(ln.code) && !isGuard(ln.code)) || RB_DO.test(ln.code);
        var it = { text: ln.text, line: ln.line, body: null };
        if (opens) {
          it.body = block();
          // else/elsif/when/rescue are siblings of the header they belong to.
          // Each peer's own block() swallows the final `end`, so there is no
          // separate closer to consume here.
          while (pos < lines.length && RB_PEER.test(lines[pos].code)) {
            var p = lines[pos++];
            var pi = { text: p.text, line: p.line, body: block() };
            out.push(it); it = pi;
          }
        }
        out.push(it);
      }
      return out;
    }
    return block();
  }
  /* `do_thing if ready` is a modifier, not a block opener. */
  function isGuard(code) {
    return !/^(if|unless|while|until)\b/.test(code) && RB_GUARD.test(code);
  }

  function buildTree(text, tr) {
    var s = strip(text, tr);
    if (tr.fam === 'brace') return buildBrace(s.code, s.bare);
    var lines = logical(s.code, s.bare, tr);
    return tr.fam === 'endkw' ? buildEnd(lines) : buildIndent(lines);
  }

  FF._buildTree = buildTree;   /* exported for the self-test */

  /* ---------- 3. tree -> FF IR ----------------------------------------- */

  var MAX_LABEL = 96;   // a collapsed 400-char chained call is not a label

  function clean(s) {
    s = String(s == null ? '' : s).replace(/\s+/g, ' ')
         .replace(/^[{\s]+|[;{\s]+$/g, '').trim();
    if (s.length > MAX_LABEL) s = s.slice(0, MAX_LABEL - 1).replace(/\s+\S*$/, '') + '…';
    return s;
  }

  var KW = {
    elseif: /^(?:\}\s*)?(?:else\s+if|elif|elsif|elseif)\b/i,
    els:    /^(?:\}\s*)?else\b/i,
    iff:    /^(?:if|unless)\b/i,
    whil:   /^(?:while|until)\b/i,
    fr:     /^(?:for|foreach|for_each)\b/i,
    doo:    /^(?:do|repeat)\s*$/i,
    lp:     /^loop\b/i,
    sw:     /^(?:switch|match)\b/i,
    cse:    /^(?:case|when)\b/i,
    dflt:   /^(?:default|otherwise|else)\s*$/i,
    tr:     /^(?:try|begin)\s*$/i,
    ctch:   /^(?:\}\s*)?(?:catch|except|rescue)\b/i,
    fin:    /^(?:\}\s*)?(?:finally|ensure)\b/i,
    cls:    /^(?:@?[\w.]+\s+)*(?:class|struct|interface|enum|module|namespace|impl|trait|extension|protocol|object)\b/i,
    wth:    /^(?:with|using|synchronized|lock|unsafe|defer)\b/i,
    noise:  /^(?:import|from\s+\S+\s+import|package|using|#include|#import|#pragma|#define|require|require_once|include_once|export\s+(?:default\s+)?\{|@\w+|use\s+\w|extern\b)/i
  };

  /* A brace-family block whose header is an unfinished expression is a literal
     (object, array, initialiser list, or a callback's `=>` body) — not control
     flow. Rendering its members as statements would be nonsense. */
  function isData(head) {
    return head === '' || /(?:[=,:([+\-*/?&|]|=>|return|\bnew\b)\s*$/.test(head) ||
           !!splitAssign(head);   // `x := Foo{…}` / `var o = {…}`: a literal
  }

  var FUNC = {
    py:  /^(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(/,
    js:  /^(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)?\s*\(/,
    jsv: /^(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s*)?(?:function\b|\(|[A-Za-z_$][\w$]*\s*=>)/,
    /* `FF.node = function (…)` and `Foo.prototype.bar = (x) => …`. The dotted
       path is kept whole: `FF.node` says more on a start box than `node`. */
    jsp: /^([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+)\s*=\s*(?:async\s*)?(?:function\b|\([^)]*\)\s*=>|[A-Za-z_$][\w$]*\s*=>)/,
    go:  /^func\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)\s*[(<]/,
    rs:  /^(?:pub(?:\([^)]*\))?\s+)?(?:async\s+|const\s+|unsafe\s+|extern\s+"[^"]*"\s+)*fn\s+([A-Za-z_]\w*)/,
    kt:  /^(?:[\w@]+\s+)*fun\s+(?:<[^>]*>\s*)?(?:[\w.<>]+\.)?([A-Za-z_]\w*)\s*\(/,
    sw:  /^(?:[\w@]+\s+)*func\s+([A-Za-z_]\w*)\s*[(<]/,
    php: /^(?:[\w]+\s+)*function\s*&?\s*([A-Za-z_]\w*)\s*\(/,
    rb:  /^def\s+(?:self\.)?([A-Za-z_]\w*[?!=]?)/,
    /* Java / C# / C / C++ / Dart: `[modifiers] [type] name(params)`. The
       keyword blocklist is what stops `if (x)` and `while (y)` matching. */
    ctype: /^(?:[A-Za-z_~][\w:<>,\[\]*&\s.?]*?\s+[*&]*\s*)?([A-Za-z_~]\w*)\s*\(([^;]*)\)\s*(?:const\s*|noexcept\s*|override\s*|final\s*|async\s*|=>\s*\S.*|:\s*[\w:,()\s]+|throws\s+[\w.,\s]+)*$/
  };

  var NOT_FUNC = /^(?:if|else|for|foreach|while|until|do|switch|match|case|when|catch|except|rescue|finally|ensure|return|throw|raise|new|delete|sizeof|typeof|await|yield|assert|print|println|printf|puts|echo|with|using|lock|synchronized|try|in|is|as|and|or|not|defer|go|spawn|typedef|struct|class|enum|union|namespace|template|operator)\b/i;

  /* name of the function this header declares, or '' if it declares none */
  function funcName(head, lang) {
    var t = head.replace(/^@\w+(?:\([^)]*\))?\s*/, '').trim();   // decorators
    var order = lang === 'python' ? ['py']
              : lang === 'ruby' ? ['rb']
              : lang === 'go' ? ['go']
              : lang === 'rust' ? ['rs']
              : lang === 'kotlin' ? ['kt']
              : lang === 'swift' ? ['sw']
              : lang === 'php' ? ['php', 'ctype']
              : (lang === 'javascript' || lang === 'typescript') ? ['js', 'jsv', 'jsp', 'ctype']
              : ['ctype'];
    for (var i = 0; i < order.length; i++) {
      var m = FUNC[order[i]].exec(t);
      if (!m) continue;
      if (order[i] === 'ctype' && (NOT_FUNC.test(t) || !/\(/.test(t))) continue;
      return m[1] || '(anonymous)';
    }
    return '';
  }

  /* ---------- leaf statements ------------------------------------------ */

  /* Each entry pulls out the *payload* rather than keeping the call, because an
     FF output node renders as `Output <text>` — so `print("hi")` should leave
     behind `"hi"`, not `print("hi")`. */
  var OUT = [
    /^(?:System\.(?:out|err)\.print(?:ln|f)?)\s*\(([\s\S]*)\)$/,
    /^console\.(?:log|info|warn|error|debug|trace)\s*\(([\s\S]*)\)$/,
    /^(?:fmt|log)\.(?:Print|Println|Printf|Fprintln|Fatal|Fatalf)\s*\(([\s\S]*)\)$/,
    /^(?:println!|print!|eprintln!|eprint!|write!|writeln!)\s*\(([\s\S]*)\)$/,
    /^(?:print|println|printf|puts|echo|debugPrint|NSLog|print_r|var_dump|display)\s*\(([\s\S]*)\)$/,
    /^Log\.[a-z]+\s*\(([\s\S]*)\)$/,
    /^(?:document\.write|alert|window\.alert)\s*\(([\s\S]*)\)$/,
    /^(?:sys\.)?stdout\.write\s*\(([\s\S]*)\)$/,
    /^(?:std::)?cout\s*<<\s*([\s\S]+)$/,
    /^(?:print|puts|echo|say)\s+(?![=<>!+\-*/%.[\]])([\s\S]+)$/
  ];

  var IN_CALL = /\b(?:input|raw_input|prompt|readline|readLine|read_line|readLineSync|gets|getline|fgets|scanf|nextInt|nextLine|nextDouble|nextBoolean|nextFloat|readInt|readLine)\s*\(|\bstdin\b|\bScanner\s*\(/;
  var CIN     = /^(?:std::)?cin\s*>>\s*([\s\S]+)$/;
  var SCANF   = /^(?:f?scanf|sscanf)\s*\(\s*(?:[^,]*,)?\s*([\s\S]*)\)$/;

  var RET   = /^return\b\s*([\s\S]*)$/i;
  var THROW = /^(?:throw|raise|panic!?)\b\s*([\s\S]*)$/i;
  var BRK   = /^(?:break|last)\b/i;
  var CONT  = /^(?:continue|next)\s*;?$/i;
  var SKIP  = /^(?:pass|;|\{|\}|else|end|:|return\s*;)?$/i;
  var CALL  = /^(?:await\s+|new\s+|go\s+|yield\s+)?[A-Za-z_$][\w$]*(?:\s*(?:\.|->|::)\s*[A-Za-z_$][\w$]*)*\s*(?:<[^<>()]*>)?\s*\([\s\S]*\)\s*;?$/;
  var ASSIGN = /(^|[^=!<>+\-*/%&|^~:])=(?!=|>)|(?:\+|-|\*|\/|%|\||&|\^|<<|>>|\*\*|\?\?|:)=/;

  /* Strip a wrapping `cout << … << endl` / `print(…, end='')` tail so the label
     reads as the thing being shown, not the mechanism showing it. */
  function outPayload(s) {
    s = s.replace(/\s*<<\s*(?:std::)?endl\s*;?$/, '')
         .replace(/\s*<<\s*['"]\\n['"]\s*$/, '')
         .replace(/\s*,\s*(?:end|sep|file|flush)\s*=\s*[^,]*$/, '')
         .replace(/\s*<<\s*/g, ', ');
    return clean(s) || '""';
  }
  /* `cin >> a >> b` and `scanf("%d %d", &a, &b)` both read a list of names. */
  function inNames(s) {
    return clean(s.replace(/\s*>>\s*/g, ', ').replace(/&/g, '')) || 'value';
  }

  /* `int sum = 0` and `List<String> rows = new …` are assignments wearing a
     type. The type is noise on a diagram — and worse, it turns the input label
     `Scanner sc` into two words when only `sc` is the variable. */
  var DECL = /^(?:var|let|const|final|static|mut|dynamic|val|my|our|public|private|protected|readonly)\s+/i;
  var NAME_ASSIGN = /^[*&\s]*[A-Za-z_$][\w$]*\s*(?:\[[^\]]*\]\s*)?(?:[-+*/%|&^]?=|:=)(?!=)/;

  /* How many characters of leading type to drop, or 0 for "there isn't one".
     Two things make this more than a regex. A generic argument list contains
     spaces — `Map<String, Integer> m = …` — so stopping at the first space
     leaves half a type on the label. And `arr[j], arr[j + 1] = arr[j + 1],
     arr[j]` is a Python tuple assignment whose first target looks exactly like
     a type; eating it would make the diagram claim the code writes to one
     variable when it writes to two. So a comma or bracket outside `<…>` means
     "not a type" rather than "keep going". */
  function typeLen(t) {
    if (!/^[A-Za-z_]/.test(t)) return 0;
    var d = 0, i = 0;
    for (; i < t.length; i++) {
      var c = t.charAt(i);
      if (c === '<') d++;
      else if (c === '>') { if (!d) return 0; d--; }
      else if (c === ',' || c === '[' || c === ']') { if (!d) return 0; }
      else if (c === ' ' || c === '\t') { if (!d) break; }
      else if (!/[\w:?*&.$]/.test(c)) return 0;
    }
    var ws = /^[ \t]+/.exec(t.slice(i));
    if (!ws) return 0;
    return NAME_ASSIGN.test(t.slice(i)) ? i + ws[0].length : 0;
  }

  function dropType(t) {
    var prev, n;
    do {
      prev = t;
      t = t.replace(DECL, '');
      n = typeLen(t);
      if (n) t = t.slice(n);
    } while (t !== prev);
    return t;
  }

  var SRC_DB_RE = /\b(?:cursor\.execute|pool\.query|db\.query|SELECT\s+[\s\S]{1,80}\bFROM\b|INSERT\s+INTO\b|UPDATE\s+\w+\s+SET\b|DELETE\s+FROM\b)\b/i;

  function leaf(text, lang) {
    var t = clean(text);
    if (!t || SKIP.test(t)) return null;
    if (KW.noise.test(t)) return null;
    if (/^(?:public|private|protected|internal|static|final|abstract|override|virtual|inline|const|readonly)$/i.test(t)) return null;

    var m;
    if ((m = RET.exec(t)))   return FF.node('return', clean(m[1]));
    if ((m = THROW.exec(t))) return FF.node('return', 'Throw ' + (clean(m[1]) || 'error'));
    if (BRK.test(t))         return FF.node('break', '');
    if (CONT.test(t))        return FF.node('continue', '');

    for (var i = 0; i < OUT.length; i++) {
      if ((m = OUT[i].exec(t))) return FF.node('output', outPayload(m[1]));
    }
    if ((m = CIN.exec(t)))   return FF.node('input', inNames(m[1]));
    if ((m = SCANF.exec(t))) return FF.node('input', inNames(m[1]));

    // `n = int(input("n? "))` is an input step whose label is the variable it
    // fills — much more readable on a diagram than the whole expression.
    var bare = dropType(t);
    var eq = splitAssign(bare);
    if (eq && IN_CALL.test(eq.rhs)) return FF.node('input', clean(eq.lhs));
    if (!eq && IN_CALL.test(t))     return FF.node('input', clean(t));

    // Go's `:=` is a declaration operator, but on a diagram it is just "set".
    if (eq) {
      var assignText = clean(bare.replace(/\s*:=\s*/, ' = '));
      return FF.node('process', assignText, SRC_DB_RE.test(t) ? 'database' : 'process');
    }
    if (CALL.test(t)) return FF.node('call', clean(t.replace(/;$/, '')), 'subroutine');
    void lang;
    return FF.node('process', t, SRC_DB_RE.test(t) ? 'database' : 'process');
  }

  /* Left-hand side of a real assignment, or null. Skips `==`, `<=`, `=>`. */
  function splitAssign(t) {
    if (!ASSIGN.test(t)) return null;
    var depth = 0;
    for (var i = 0; i < t.length; i++) {
      var c = t.charAt(i);
      if (c === '(' || c === '[' || c === '{') depth++;
      else if (c === ')' || c === ']' || c === '}') depth--;
      else if (c === '=' && depth === 0) {
        var prev = t.charAt(i - 1), next = t.charAt(i + 1);
        if (next === '=' || next === '>' || prev === '=' || prev === '!' ||
            prev === '<' || prev === '>') continue;
        return { lhs: t.slice(0, i).replace(/[+\-*/%|&^:]$/, ''), rhs: t.slice(i + 1) };
      }
    }
    return null;
  }

  /* ---------- brace-less and one-line bodies ---------------------------- */
  /* `if (x) return;` and `if x: return` carry their whole body on the header
     line. Rewriting them into a real {header, body} pair here means toIR only
     ever has to deal with one shape. */

  function matchParen(s, from) {
    var d = 0;
    for (var i = from; i < s.length; i++) {
      var c = s.charAt(i);
      if (c === '(') d++;
      else if (c === ')') { d--; if (!d) return i; }
    }
    return -1;
  }

  var INLINE_KW = /^(?:else\s+if|elif|elsif|elseif|if|unless|while|until|for|foreach|do|else)\b/i;

  function splitInline(t) {
    if (!INLINE_KW.test(t)) return null;
    var kw = INLINE_KW.exec(t)[0];
    var rest = t.slice(kw.length);
    if (/^(?:do|else)$/i.test(kw)) {
      var tail0 = rest.trim();
      return tail0 ? { head: kw, tail: tail0 } : null;
    }
    var open = rest.indexOf('(');
    if (open >= 0 && !rest.slice(0, open).trim()) {
      var close = matchParen(rest, open);
      if (close < 0) return null;
      /* Whatever punctuation the language puts between the condition and the body:
         `;` in C, `:` when a Python author parenthesises the condition anyway
         (`if (v == 0): break`), `then` in Lua and Pascal. Leaving the `:` on the
         front of the tail turned a one-line `break` into an unrecognised step. */
      var tail = rest.slice(close + 1).trim()
                     .replace(/^[;:]+/, '').replace(/^(?:then|do)\b/i, '').trim();
      if (!tail || tail.charAt(0) === '{') return null;
      return { head: kw + ' ' + rest.slice(open, close + 1), tail: tail };
    }
    // Python / Ruby one-liner: `if x: return 1`
    var m = /^\s+([^:]+):\s*(\S[\s\S]*)$/.exec(rest);
    return m ? { head: kw + ' ' + m[1].trim(), tail: m[2].trim() } : null;
  }

  function desugar(items) {
    var out = [];
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      if (it.body) { out.push({ text: it.text, line: it.line, body: desugar(it.body) }); continue; }
      var s = splitInline(it.text);
      if (s) out.push({ text: s.head, line: it.line,
                        body: desugar([{ text: s.tail, line: it.line, body: null }]) });
      else out.push(it);
    }
    return out;
  }

  /* ---------- conditions and loop headers ------------------------------- */

  function cond(t, negateWords) {
    var kw = /^(?:\}\s*)?(?:else\s+if|elif|elsif|elseif|if|unless|while|until|switch|match|case|when|for|foreach|catch|except|rescue|with|using)\b/i.exec(t);
    var neg = kw && /^(?:\}\s*)?(?:unless|until)\b/i.test(kw[0]) && negateWords !== false;
    var s = kw ? t.slice(kw[0].length) : t;
    s = s.replace(/\s*\{\s*$/, '').replace(/\s*:\s*$/, '')
         .replace(/\s+(?:then|do)\s*$/i, '').trim();
    while (/^\(([\s\S]*)\)$/.test(s) && matchParen(s, 0) === s.length - 1) {
      s = s.slice(1, -1).trim();
    }
    /* Go's `if v, ok := m[k]; ok {` runs an init clause before the test. The
       test is the last of exactly two clauses — three would be a C-style `for`,
       whose clauses forText reads instead. The init is a step the diagram
       doesn't show, the same compromise the `for` header already makes. */
    var parts = splitTop(s, ';');
    if (parts && parts.length === 2) s = parts[1].trim();
    s = clean(s);
    if (neg && s) s = 'not (' + s + ')';
    return s;
  }

  var FOR_C = /^\s*(?:[\w:<>*&\[\]]+\s+)*?([A-Za-z_$][\w$]*)\s*:?=\s*([^;]+?)\s*;\s*\1\s*(<=|<|>=|>)\s*([^;]+?)\s*;\s*(?:\1\s*\+\+|\+\+\s*\1|\1\s*\+=\s*([^;)]+?)|\1\s*--|--\s*\1|\1\s*-=\s*([^;)]+?))\s*$/;
  /* The loop variable is a *list* — Python's `for i, v in enumerate(xs)` binds
     two names — and the optional type prefix is lazy so the list gets first
     refusal: greedy, the prefix swallows `i,` and the label then claims the
     loop binds only `v`. */
  var NAMES = '[A-Za-z_$][\\w$]*(?:\\s*,\\s*[A-Za-z_$][\\w$]*)*';
  var FOR_IN = new RegExp('^\\s*(?:final\\s+|const\\s+|var\\s+|let\\s+|mut\\s+|auto\\s*&{0,2}\\s*|' +
                          '[\\w:<>,\\[\\]*&]+\\s+)??(' + NAMES + ')\\s+(?:in|of)\\s+([\\s\\S]+?)\\s*$', 'i');
  var FOR_COLON = /^\s*(?:const\s+|auto\s*&{0,2}\s*|[\w:<>,\[\]*&]+\s*&?\s+)([A-Za-z_$][\w$]*)\s*:\s*([\s\S]+?)\s*$/;
  var PY_RANGE = /^([A-Za-z_]\w*)\s+in\s+range\s*\(([\s\S]*)\)$/;
  var GO_RANGE = /^\s*([\w$,\s]+?)\s*:?=\s*range\s+([\s\S]+?)\s*$/;

  /* Split at the top level, on `,` unless told otherwise. A character-class
     split would stop at the first `)` and turn `range(len(a) - 1)` into the
     unbalanced label `for x in range(len(a) - 1`. String bodies are already
     blanked by strip(), so bracket depth is the whole story. Returns null when
     the brackets don't balance or a part comes out empty, so callers can fall
     back rather than emit nonsense. */
  function splitTop(s, sep) {
    sep = sep || ',';
    var out = [], d = 0, start = 0;
    for (var i = 0; i < s.length; i++) {
      var c = s.charAt(i);
      if (c === '(' || c === '[' || c === '{') d++;
      else if (c === ')' || c === ']' || c === '}') { if (--d < 0) return null; }
      else if (c === sep && d === 0) { out.push(s.slice(start, i)); start = i + 1; }
    }
    if (d !== 0) return null;
    out.push(s.slice(start));
    return out.every(function (p) { return p.trim(); }) ? out : null;
  }

  /* `n - 1` where n is a literal is worth folding; anything else stays symbolic
     so the label still matches what the source actually says. */
  function minusOne(v, down) {
    v = v.trim();
    var d = down ? 1 : -1;
    if (/^-?\d+$/.test(v)) return String(Number(v) + d);

    /* `range(0, n - i - 1)` would otherwise read `to n - i - 1 - 1`. When the
       expression already ends in a constant, fold into it: same bound, one
       fewer thing for the reader to do in their head. */
    var m = /^([\s\S]*\S)\s*([+-])\s*(\d+)$/.exec(v);
    if (m) {
      var k = (m[2] === '-' ? -Number(m[3]) : Number(m[3])) + d;
      if (k === 0) return m[1];
      return m[1] + (k < 0 ? ' - ' : ' + ') + Math.abs(k);
    }
    return v + (down ? ' + 1' : ' - 1');
  }

  function forText(raw) {
    var s = raw.replace(/^(?:for|foreach|for_each)\b/i, '').replace(/\s*\{\s*$/, '')
               .replace(/\s*:\s*$/, '').replace(/\s+do\s*$/i, '').trim();
    if (/^\(?\s*;;\s*\)?$/.test(s) || !s) return { text: 'true', forever: true };

    /* `for (x of xs)` arrives wrapped. Unwrap it once, here — an optional
       trailing `)` in each pattern below is worse than none, because in
       `for x in sorted(items)` it eats the call's own paren and the label comes
       out as `x in sorted(items`. */
    if (s.charAt(0) === '(' && matchParen(s, 0) === s.length - 1) s = s.slice(1, -1).trim();

    var g = GO_RANGE.exec(s);
    if (g) return { text: clean(g[1]) + ' in ' + clean(g[2]) };

    var m = PY_RANGE.exec(s);
    var rg = m && splitTop(m[2]);
    if (rg && rg.length <= 3) {
      var a  = rg.length === 1 ? '0' : rg[0];
      var b  = rg.length === 1 ? rg[0] : rg[1];
      var st = rg[2];
      var down = st !== undefined && /^-/.test(st.trim());
      var txt = m[1] + ' = ' + clean(a) + (down ? ' down to ' : ' to ') + minusOne(b, down);
      if (st !== undefined && !/^-?1$/.test(st.trim())) {
        txt += ' step ' + clean(st.replace(/^-/, ''));
      }
      return { text: txt };
    }

    m = FOR_C.exec(s);
    if (m) {
      var down2 = m[3] === '>' || m[3] === '>=';
      var excl = m[3] === '<' || m[3] === '>';
      var end = excl ? minusOne(m[4], down2) : clean(m[4]);
      var step = m[5] || m[6];
      var out = m[1] + ' = ' + clean(m[2]) + (down2 ? ' down to ' : ' to ') + end;
      if (step && !/^1$/.test(step.trim())) out += ' step ' + clean(step);
      return { text: out };
    }

    m = FOR_IN.exec(s) || FOR_COLON.exec(s);
    if (m) return { text: m[1] + ' in ' + clean(m[2]) };

    return { text: clean(s) || 'item in collection' };
  }

  /* ---------- switch / case arms ---------------------------------------- */
  /* Two shapes reach here. C-family: `switch` owns the arms and each `case X`
     label is followed by its statements as siblings. Ruby/Python: `when`/`case`
     labels own their bodies. Both collapse to the same group list. */

  /* Python's `case "b" | "c":` and Ruby's `when 1, 2` are one arm with several
     labels, which is the same thing C spells with fallthrough. */
  function caseLabels(t) {
    var s = t.replace(/^(?:case|when)\b\s*/i, '').replace(/\s*:\s*$/, '')
             .replace(/\s*(?:=>|then)\s*$/i, '');
    return s.split(/\s*\|\s*|\s*,\s*/).map(clean).filter(Boolean);
  }

  function caseGroups(items) {
    var groups = [], pre = [], cur = null, def = null;
    items.forEach(function (it) {
      var bare = it.text.replace(/\s*:\s*$/, '');
      var isDef = KW.dflt.test(bare) || /^(?:case|when)\s+_$/i.test(bare);
      var isCase = !isDef && KW.cse.test(bare);
      if (isDef) { def = { body: it.body ? it.body.slice() : [] }; cur = def; return; }
      if (isCase) {
        cur = { labels: caseLabels(bare), body: it.body ? it.body.slice() : [] };
        groups.push(cur);
        return;
      }
      if (cur) cur.body.push(it); else pre.push(it);
    });
    // `case 1: case 2: doX();` — an empty arm falls through to the next one.
    for (var i = groups.length - 2; i >= 0; i--) {
      if (!groups[i].body.length) {
        groups[i + 1].labels = groups[i].labels.concat(groups[i + 1].labels);
        groups.splice(i, 1);
      }
    }
    return { pre: pre, groups: groups, def: def };
  }

  /* ---------- the mapper ------------------------------------------------ */

  function stamp(n, it, ctx) { n.srcLine = it.line; ctx.n++; return n; }
  function push(out, arr) { for (var k = 0; k < arr.length; k++) out.push(arr[k]); }

  var RB_ITER = /\.(?:each|each_with_index|each_with_object|each_char|each_line|each_pair|map|collect|select|filter|reject|detect|find_all|flat_map|sort_by|group_by)\s*(?:\([^)]*\))?\s*$/;

  function rubyBlock(t) {
    var m = /\bdo\s*\|\s*([^|]*?)\s*\|\s*$/.exec(t);
    var recv = t.replace(/\s*\bdo\b[\s\S]*$/, '').replace(RB_ITER, '');
    return (m ? clean(m[1]) : 'item') + ' in ' + (clean(recv) || 'collection');
  }

  function toIR(items, ctx) {
    var out = [];
    for (var i = 0; i < items.length; i++) {
      if (ctx.n >= MAX_NODES) {
        ctx.cut = true;
        out.push(FF.node('comment', 'truncated — over ' + MAX_NODES + ' statements'));
        break;
      }
      var it = items[i], t = it.text, n;

      if (!it.body) {
        n = leaf(t, ctx.lang);
        if (n) out.push(stamp(n, it, ctx));
        continue;
      }

      var fname = funcName(t, ctx.lang);
      if (fname) { out.push(stamp(FF.node('comment', 'defines ' + fname + '()'), it, ctx)); continue; }
      // A module wrapper or an inline callback big enough to have been opened as
      // a block. Naming it a step would be a lie — nothing "does" it here.
      if (FN_BRACE.test(t)) { push(out, toIR(it.body, ctx)); continue; }
      if (KW.cls.test(t)) { out.push(stamp(FF.node('comment', clean(t)), it, ctx)); continue; }
      if (KW.doo.test(t) || KW.lp.test(t)) { i = doLoop(items, i, out, ctx); continue; }

      // `items.each do |it|` is Ruby's for-each. It has to be recognised before
      // isData(), whose "unfinished expression" test sees the trailing `|`.
      if (ctx.lang === 'ruby' && RB_DO.test(t)) {
        n = stamp(FF.node('for', rubyBlock(t)), it, ctx);
        n.body = toIR(it.body, ctx);
        out.push(n); continue;
      }
      if (KW.iff.test(t))  { i = ifChain(items, i, out, ctx); continue; }
      // Ruby spells `switch` as `case`; C spells a switch *label* the same way.
      if (KW.sw.test(t) || (ctx.lang === 'ruby' && /^case\b\s*\S/i.test(t))) {
        i = switchChain(items, i, out, ctx); continue;
      }
      if (KW.tr.test(t))   { i = tryChain(items, i, out, ctx); continue; }
      if (KW.whil.test(t)) {
        n = stamp(FF.node('while', cond(t) || 'true'), it, ctx);
        n.body = toIR(it.body, ctx);
        out.push(n); continue;
      }
      if (KW.fr.test(t)) {
        var f = forText(t);
        n = stamp(f.forever ? FF.node('while', 'true') : FF.node('for', f.text), it, ctx);
        n.body = toIR(it.body, ctx);
        out.push(n); continue;
      }

      // Every control keyword has had its turn, so a `{` block still here is a
      // data literal: an object, an array of structs, an initialiser list. It
      // has to come last — `if it.nil?` ends in `?` and `for i := range xs`
      // contains `:=`, and isData() would claim both.
      if (isData(t)) { out.push(stamp(FF.node('process', clean(dropType(t)) + ' {…}'), it, ctx)); continue; }

      // A header nobody claimed. `with`, `synchronized`, a labelled block, an
      // orphaned `else` whose owner was filtered out: keep it as a step (unless
      // it is pure syntax) and splice the body in after it, which is what runs.
      if (!KW.els.test(t) && !KW.elseif.test(t) && !KW.ctch.test(t) &&
          !KW.fin.test(t) && !KW.cse.test(t) && !KW.dflt.test(t)) {
        out.push(stamp(FF.node('process', clean(t)), it, ctx));
      }
      push(out, toIR(it.body, ctx));
    }
    return out;
  }

  /* Each of these returns the index of the last sibling it consumed, so the
     caller's loop resumes after the whole chain rather than re-visiting an
     `else` that has already been folded into its `if`. */

  function ifChain(items, i, out, ctx) {
    var n = stamp(FF.node('if', cond(items[i].text)), items[i], ctx);
    n.then = toIR(items[i].body || [], ctx);
    var cur = n, j = i + 1;
    while (j < items.length && items[j].body) {
      var t = items[j].text;
      if (KW.elseif.test(t)) {
        var nx = stamp(FF.node('if', cond(t)), items[j], ctx);
        nx.then = toIR(items[j].body, ctx);
        cur['else'] = [nx]; cur = nx; j++;
      } else if (KW.els.test(t)) {
        cur['else'] = toIR(items[j].body, ctx); j++; break;
      } else break;
    }
    out.push(n);
    return j - 1;
  }

  function switchChain(items, i, out, ctx) {
    var it = items[i], subj = cond(it.text) || 'value';
    var arms = (it.body || []).slice(), j = i;
    // Ruby lays `case` / `when` / `else` / `end` out as siblings, so if the
    // header owns nothing, the arms are the statements that follow it.
    if (!arms.length) {
      while (j + 1 < items.length &&
             (KW.cse.test(items[j + 1].text) || KW.dflt.test(items[j + 1].text))) {
        arms.push(items[++j]);
      }
    }

    var g = caseGroups(arms);
    push(out, toIR(g.pre, ctx));
    if (!g.groups.length) {
      if (g.def) push(out, toIR(g.def.body, ctx));
      return j;
    }

    var head = null, cur = null;
    g.groups.forEach(function (grp) {
      var test = grp.labels.map(function (L) {
        return /\.\./.test(L) ? subj + ' in ' + L : subj + ' == ' + L;
      }).join(' or ');
      var n = stamp(FF.node('if', clean(test)), it, ctx);
      n.then = armBody(grp.body, ctx);
      if (cur) cur['else'] = [n]; else head = n;
      cur = n;
    });
    // `default:` is the tail of the chain wherever it was written in the source.
    if (g.def) {
      var d = armBody(g.def.body, ctx, true);
      if (d.length) cur['else'] = d;
    }
    out.push(head);
    return j;
  }

  /* A `break` at the end of a switch arm leaves the switch, not the loop the
     switch sits in. Once the arm is an if-branch it leaves by falling out of
     the branch, so keeping the break would claim an exit that isn't there.

     An ordinary arm that empties out still needs a placeholder, or the branch
     would read as if it did something invisible. A `default: break;` genuinely
     does nothing, so it drops out and the chain simply has no else. */
  function armBody(items, ctx, isDefault) {
    var body = toIR(items, ctx);
    while (body.length && body[body.length - 1].type === 'break') body.pop();
    if (!body.length && items.length && !isDefault) body.push(FF.node('comment', 'no action'));
    return body;
  }

  function doLoop(items, i, out, ctx) {
    var n = stamp(FF.node('dowhile', 'true'), items[i], ctx);
    n.body = toIR(items[i].body || [], ctx);
    var j = i, nxt = items[i + 1];
    if (nxt && !nxt.body && /^(?:\}\s*)?(?:while|until)\b/i.test(nxt.text)) {
      n.text = cond(nxt.text, false) || 'true';
      n.until = /^(?:\}\s*)?until\b/i.test(nxt.text);
      j = i + 1;
    }
    out.push(n);
    return j;
  }

  /* A try/catch is not a decision — nothing in the source says when the jump
     happens. Marking the boundaries as comments and running the handlers in
     sequence is honest; inventing a diamond would not be. */
  function tryChain(items, i, out, ctx) {
    var j = i;
    out.push(stamp(FF.node('comment', 'try'), items[i], ctx));
    push(out, toIR(items[i].body || [], ctx));
    while (j + 1 < items.length && items[j + 1].body &&
           (KW.ctch.test(items[j + 1].text) || KW.fin.test(items[j + 1].text))) {
      var h = items[++j];
      out.push(stamp(FF.node('comment', clean(h.text.replace(/^\}\s*/, ''))), h, ctx));
      push(out, toIR(h.body, ctx));
    }
    return j;
  }

  /* ---------- public: find the functions, then build one on demand ------- */

  var CLS_NAME = /\b(?:class|struct|interface|enum|module|namespace|impl|trait|extension|protocol|object)\s+([\w$.]+)/i;

  function collect(items, path, out, lang) {
    items.forEach(function (it) {
      if (!it.body) return;
      var fn = funcName(it.text, lang);
      if (fn) {
        out.push({
          name: fn,
          owner: path.join('.'),
          label: (path.length ? path.join('.') + '.' : '') + fn + '(' + args(it.text, lang) + ')',
          line: it.line,
          header: clean(it.text),
          item: it
        });
        collect(it.body, path.concat(fn), out, lang);
        return;
      }
      var m = CLS_NAME.exec(it.text);
      collect(it.body, m ? path.concat(m[1]) : path, out, lang);
    });
  }

  function args(head, lang) {
    var open = head.indexOf('(');
    if (open < 0) return '';
    var close = matchParen(head, open);
    if (close < 0) return '';
    // Types are noise on a flowchart's start box; the names are what matter.
    // Which end of the parameter holds the name depends on the language:
    // `x: int` and Go's `x []int` put it first, `int x` puts it last.
    var first = lang === 'go';
    var raw = head.slice(open + 1, close).replace(/<[^<>]*>/g, '').trim();
    if (!raw) return '';
    var names = raw.split(',').map(function (p) {
      var s = p.trim().replace(/=[\s\S]*$/, '').replace(/^[*&.]+/, '');
      var colon = s.indexOf(':');
      if (colon > 0) s = s.slice(0, colon);        // x: int  /  label name: T
      var ids = s.match(/[A-Za-z_$][\w$]*/g);
      if (!ids || !ids.length) return '';
      return (first && colon < 0) ? ids[0] : ids[ids.length - 1];
    }).filter(Boolean).join(', ');
    return clean(names);
  }

  /* text -> {functions: [...], top: [items]} for a FLOWABLE language, else null.
     Cheap: no IR is built until sourceToIR asks for one. */
  FF.parseSource = function (text, lang) {
    var tr = TRAITS[lang];
    if (!tr) return null;
    var tree;
    try { tree = desugar(buildTree(text, tr)); }
    catch (e) { return { functions: [], top: [], error: String(e && e.message || e) }; }
    var funcs = [];
    collect(tree, [], funcs, lang);
    // Whatever is left at file level: a script's main body, or a module's
    // side-effecting setup. Worth a diagram of its own.
    var top = tree.filter(function (it) {
      return !(it.body && (funcName(it.text, lang) || CLS_NAME.test(it.text)));
    });
    return { functions: funcs, top: top, lang: lang };
  };

  /* One entry from parseSource (or {top: items}) -> a full FF program. */
  FF.sourceToIR = function (entry, lang, title) {
    var ctx = { n: 0, cut: false, lang: lang };
    var items = entry.item ? (entry.item.body || []) : (entry.top || entry.items || []);
    var body = toIR(items, ctx);
    // normalize adds the terminators (and skips a trailing End after a Return);
    // patchBlocks fills the empty `if (x) {}` bodies real code is full of, which
    // the text grammar has no way to express.
    var prog = FF.normalize([FF.node('start', title || entry.label || entry.name || 'Start')]
                              .concat(body));
    FF.patchBlocks(prog);
    return { program: prog, truncated: ctx.cut, statements: ctx.n };
  };

  /* Convenience for the explorer: text -> a program for one named function. */
  FF.sourceProgram = function (text, lang, which) {
    var p = FF.parseSource(text, lang);
    if (!p) return null;
    if (which == null) {
      return p.functions.length ? FF.sourceToIR(p.functions[0], lang)
                                : FF.sourceToIR({ top: p.top }, lang, 'File body');
    }
    var e = typeof which === 'number' ? p.functions[which]
          : p.functions.filter(function (f) { return f.name === which; })[0];
    return e ? FF.sourceToIR(e, lang) : null;
  };

  /* ---------- Application-Level Flowchart Generator ---------------------- */

  FF.buildApplicationFlowchart = function (proj, projModel) {
    if (!proj) return null;
    projModel = projModel || proj.projectModel || (FF.buildProjectModel ? FF.buildProjectModel(proj) : null);

    var entryPoints = projModel && projModel.entryPoints ? projModel.entryPoints : (FF.detectEntryPoints ? FF.detectEntryPoints(proj) : []);
    var topEp = entryPoints.length ? entryPoints[0] : null;

    var startText = 'Start: ' + (topEp ? (topEp.description || topEp.path) : (proj.name + ' Entry'));
    var startNode = FF.node('start', startText, 'terminator');
    if (topEp) {
      startNode.evidence = topEp.evidence || {
        filePath: topEp.path,
        line: topEp.line || 1,
        codeSnippet: topEp.snippet || '',
        reason: topEp.description,
        rule: topEp.type,
        confidence: topEp.confidence,
        isInferred: false
      };
    }

    var nodes = [startNode];

    // 1. Config / Environment Init
    var configNode = FF.node('process', 'Initialize Config & Runtime Environment', 'process');
    var cfgFile = proj.byPath && (proj.byPath['package.json'] || proj.byPath['.env'] || proj.byPath['requirements.txt'] || proj.byPath['Cargo.toml'] || proj.byPath['pom.xml']);
    if (cfgFile) {
      configNode.evidence = {
        filePath: cfgFile.path,
        line: 1,
        codeSnippet: cfgFile.text ? cfgFile.text.slice(0, 120) : cfgFile.path,
        reason: 'Project manifest and configuration declaration',
        rule: 'environment-init',
        confidence: 'HIGH',
        isInferred: false
      };
    }
    nodes.push(configNode);

    // 2. Database connection if applicable
    var hasDb = projModel && projModel.entities && projModel.entities.length > 0;
    var dbName = (projModel && projModel.stack && projModel.stack.databases && projModel.stack.databases[0])
      ? projModel.stack.databases[0].name
      : (hasDb ? 'Database' : '');

    if (hasDb || dbName) {
      var dbConnect = FF.node('process', 'Connect to ' + (dbName || 'Database'), 'database');
      var firstEntity = projModel.entities && projModel.entities[0];
      if (firstEntity) {
        dbConnect.evidence = firstEntity.evidenceRef || {
          filePath: firstEntity.file,
          line: firstEntity.line,
          codeSnippet: firstEntity.name,
          reason: 'Database schema declaration `' + firstEntity.name + '`',
          rule: 'database-connect',
          confidence: 'HIGH',
          isInferred: false
        };
      }
      nodes.push(dbConnect);

      var dbCheck = FF.node('if', 'Database Connected?', 'decision');
      var dbOk = FF.node('process', 'Sync Models & Prepare Connection Pool', 'process');
      var dbFailOut = FF.node('output', 'Log Database Connection Error', 'data');
      var dbFailTerm = FF.node('end', 'Exit (Connection Failure)', 'terminator');
      dbCheck.then = [dbOk];
      dbCheck.else = [dbFailOut, dbFailTerm];
      nodes.push(dbCheck);
    }

    // 3. Module & Route Handlers
    var modules = projModel && projModel.processes && projModel.processes.length ? projModel.processes : [];
    if (modules.length) {
      var modNames = modules.slice(0, 3).map(function (m) { return m.label.replace(/\/$/, ''); }).join(', ');
      var routeNode = FF.node('call', 'Mount Modules & Handlers (' + modNames + ')', 'subroutine');
      if (modules[0] && modules[0].files && modules[0].files.length) {
        routeNode.evidence = {
          filePath: modules[0].files[0],
          line: 1,
          codeSnippet: modules[0].files[0],
          reason: 'Registered system module `' + modules[0].label + '`',
          rule: 'module-registration',
          confidence: 'HIGH',
          isInferred: false
        };
      }
      nodes.push(routeNode);
    }

    // 4. Request / Event listener
    var isServer = topEp && (topEp.type === 'server_listen' || topEp.type === 'wsgi');
    var ioNode = FF.node('input', isServer ? 'Receive Client HTTP Request' : 'Wait for Input / CLI Arguments', 'data');
    if (topEp) {
      ioNode.evidence = topEp.evidence;
    }
    nodes.push(ioNode);

    // 5. Validation Decision
    var validCheck = FF.node('if', 'Request / Input Valid?', 'decision');
    var procText = 'Process Business Logic';
    if (hasDb && projModel.entities.length) {
      procText += ' & Query ' + projModel.entities.slice(0, 2).map(function (e) { return e.name; }).join(', ');
    }
    var procNode = FF.node('process', procText, 'process');
    var errNode = FF.node('output', isServer ? 'Return 400 Bad Request' : 'Display Usage Error', 'data');
    validCheck.then = [procNode];
    validCheck.else = [errNode];
    nodes.push(validCheck);

    // 6. Response & Termination
    var respNode = FF.node('output', isServer ? 'Send HTTP Response (200 OK)' : 'Output Execution Results', 'data');
    nodes.push(respNode);

    var endNode = FF.node('end', 'End: Application Ready / Completed', 'terminator');
    nodes.push(endNode);

    var prog = FF.normalize(nodes);
    FF.patchBlocks(prog);

    return {
      program: prog,
      entryPoint: topEp,
      statements: prog.length,
      isApplicationFlow: true
    };
  };

})(window.FF);

