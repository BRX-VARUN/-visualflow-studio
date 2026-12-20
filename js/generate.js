/* ==========================================================================
   generate.js — IR -> text views
   --------------------------------------------------------------------------
   FF.genCode(ir)       canonical language, round-trips through FF.parseCode
   FF.genAlgorithm(ir)  numbered steps, round-trips through FF.parseAlgorithm
   FF.genExport(ir,lang) real source (Python/JS/Java/Dart/C++) — ONE WAY ONLY

   The first two are exact inverses of the parsers: generate -> parse -> generate
   is a fixed point. The exporters are deliberately not, which is why they live
   behind a separate "Export" action instead of being an editable tab.
   ========================================================================== */

(function (FF) {
  'use strict';

  var PAD = '    ';
  function ind(n) { return new Array(n + 1).join(PAD); }

  /* Push a whole rendered body one level in, leaving blank lines blank so no
     trailing whitespace is introduced. Every language's wrap needs this. */
  function reindent(body, pad) {
    return body.split('\n').map(function (l) { return l ? pad + l : l; }).join('\n');
  }

  /* A node needs an explicit @symbol prefix when its shape has been changed
     away from the default for its type. That's how appearance survives the
     round-trip through plain text. */
  function symbolPrefix(node) {
    var def = FF.DEFAULT_SYMBOL[node.type] || 'process';
    if (!node.symbol || node.symbol === def) return '';
    if (FRIENDLY[node.type + '|' + node.symbol]) return '';  // has a keyword form
    return '@' + node.symbol + ' ';
  }

  /* A handful of (type, symbol) pairs read better as keywords than as escapes,
     so `Display x` survives the round-trip instead of degrading to
     `@display Output x`. */
  var FRIENDLY = {
    'output|display':     'Display',
    'input|manual_input': 'Manual input'
  };

  function looksLikeAssignment(text) {
    return /[^=!<>]=[^=]/.test(text);
  }

  /* The other thing a process box holds. "retries = 3" is a statement; "Sign the
     form" is a note about the world, and as a bare line it is a syntax error in
     every language exported below. Two or more words, no operator or bracket
     anywhere, and a capital at the front: a sentence starts that way and a
     keyword statement (`import os`, `del x`) never does. */
  function looksLikeProse(text) {
    var t = String(text).replace(/^\s+|\s+$/g, '');
    return /^[A-Z]/.test(t) && /\s/.test(t) && !/[=()[\]{}.+\-*/%<>!&|,:;"']/.test(t);
  }

  /* Symbols that carry no text (`@or`, `@merge`, a junction) would otherwise
     emit "@or " and fail to match the text they were generated from. */
  function rtrim(s) { return s.replace(/[ \t]+$/, ''); }

  /* The body of a leaf statement, minus indentation. */
  function leafText(n) {
    var fr = FRIENDLY[n.type + '|' + n.symbol];
    if (fr) return fr + (n.text ? ' ' + n.text : '');
    switch (n.type) {
      case 'input':  return 'Input '  + n.text;
      case 'output': return 'Output ' + n.text;
      case 'call':   return 'Call '   + n.text;
      default:       return looksLikeAssignment(n.text) ? 'Set ' + n.text : n.text;
    }
  }

  /* ---------- canonical code ------------------------------------------- */

  function codeLines(block, depth, out) {
    for (var i = 0; i < block.length; i++) {
      var n = block[i], pre = ind(depth), sym = symbolPrefix(n);

      /* Every branch below pushes this node's own header line first, so the
         line it will occupy is known right here. The run panel needs it: a
         program built by dragging shapes has no source of its own, and without
         this stamp stepping could highlight a node but not a line. */
      n.srcLine = out.length + 1;

      switch (n.type) {
        case 'start':
          out.push(pre + sym + (n.text && n.text !== 'Start' ? 'Start ' + n.text : 'Start'));
          break;
        case 'end':
          out.push(pre + sym + (n.text && n.text !== 'End' ? 'End ' + n.text : 'End'));
          break;

        case 'if':
          out.push(pre + sym + 'If ' + n.text + ':');
          codeLines(n.then || [], depth + 1, out);
          emitElse(n, depth, out);
          break;

        case 'while':
          out.push(pre + sym + 'While ' + n.text + ':');
          codeLines(n.body || [], depth + 1, out);
          break;

        case 'for':
          out.push(pre + sym + 'For ' + n.text + ':');
          codeLines(n.body || [], depth + 1, out);
          break;

        case 'dowhile':
          out.push(pre + sym + 'Do:');
          codeLines(n.body || [], depth + 1, out);
          out.push(pre + (n.until ? 'Until ' : 'While ') + n.text);
          break;

        case 'return':  out.push(pre + sym + 'Return' + (n.text ? ' ' + n.text : '')); break;
        case 'break':   out.push(pre + sym + 'break'); break;
        case 'continue':out.push(pre + sym + 'continue'); break;
        case 'comment': out.push(rtrim(pre + sym + '# ' + n.text)); break;

        default: /* process, input, output, call */
          out.push(rtrim(pre + sym + leafText(n)));
      }
    }
    return out;
  }

  /* Collapse `else: [single if]` back into `Else if ...:` so round-tripping an
     elif chain doesn't grow a staircase of indentation. */
  function emitElse(n, depth, out) {
    var els = n['else'] || [];
    if (!els.length) return;
    var pre = ind(depth);
    if (els.length === 1 && els[0].type === 'if') {
      var e = els[0];
      e.srcLine = out.length + 1;
      out.push(pre + symbolPrefix(e) + 'Else if ' + e.text + ':');
      codeLines(e.then || [], depth + 1, out);
      emitElse(e, depth, out);
    } else {
      out.push(pre + 'Else:');
      codeLines(els, depth + 1, out);
    }
  }

  FF.genCode = function (program) {
    return codeLines(program || [], 0, []).join('\n') + '\n';
  };

  /* ---------- numbered algorithm --------------------------------------- */

  function phrase(n) {
    var sym = symbolPrefix(n);
    switch (n.type) {
      case 'start':   return sym + (n.text && n.text !== 'Start' ? 'Start ' + n.text : 'Start');
      case 'end':     return sym + (n.text && n.text !== 'End' ? 'End ' + n.text : 'End');
      case 'return':  return sym + 'Return' + (n.text ? ' ' + n.text : '');
      case 'break':   return sym + 'break';
      case 'continue':return sym + 'continue';
      case 'comment': return rtrim(sym + '# ' + n.text);
      case 'if':      return sym + 'If ' + n.text + ':';
      case 'while':   return sym + 'While ' + n.text + ':';
      case 'for':     return sym + 'For ' + n.text + ':';
      case 'dowhile': return sym + 'Do:';
      default:        return rtrim(sym + leafText(n));
    }
  }

  /* Numbering is hierarchical (4, 4.1, 4.1.2). `startAt` lets an else-branch
     continue its sibling's numbering instead of restarting at 1. Returns the
     next free counter. */
  function algoBlock(block, prefix, depth, startAt, out) {
    var c = startAt;
    for (var i = 0; i < block.length; i++) {
      var n = block[i];
      var num = prefix ? prefix + '.' + c : String(c);
      var pre = ind(depth);
      out.push(pre + num + '. ' + phrase(n));

      if (n.type === 'if') {
        var next = algoBlock(n.then || [], num, depth + 1, 1, out);
        var els = n['else'] || [];
        if (els.length) {
          // NOTE: "Else:" sits at the SAME indent as its "If" — that alignment
          // is what lets the parser bind it to the right conditional.
          out.push(pre + 'Else:');
          algoBlock(els, num, depth + 1, next, out);
        }
      } else if (n.type === 'dowhile') {
        algoBlock(n.body || [], num, depth + 1, 1, out);
        out.push(pre + (n.until ? 'Until ' : 'While ') + n.text);
      } else if (FF.BLOCK_KEYS[n.type]) {
        algoBlock(n.body || [], num, depth + 1, 1, out);
      }
      c++;
    }
    return c;
  }

  FF.genAlgorithm = function (program) {
    var out = [];
    algoBlock(program || [], '', 0, 1, out);
    return out.join('\n') + '\n';
  };

  /* ---------- real-language export (one way) --------------------------- */

  /* Dialect. A pseudocode expression is a JavaScript expression — run.js
     compiles conditions with `new Function`, so `true`, `&&` and `!x` are what
     the user writes and what the IR carries. Python spells all three
     differently, and a file that opens `while true:` is Python-shaped rather
     than Python: it is a NameError the moment it meets a real interpreter. The
     fault mirrors, too, because srcparse reads Python as well — a program typed
     in the Python editor reaches the IR carrying `True` and `and`, which is not
     JavaScript either.

     So expressions are translated on the way out, in whichever direction the
     target needs. This is token-level and not a parser: it steps over string
     literals so a printed "true" is left alone, and it is idempotent, so text
     that is already in the target dialect passes straight through. */

  var IDENT   = /^[A-Za-z_$][\w$]*/;
  var PY_WORD = { 'true': 'True', 'false': 'False', 'null': 'None', 'undefined': 'None' };
  var C_WORD  = { 'True': 'true', 'False': 'false', 'None': 'null' };
  var C_OP    = { 'and': '&&', 'or': '||' };

  // Index just past the string literal opening at i; an unterminated one ends
  // at the end of the text rather than throwing.
  function litEnd(s, i) {
    var q = s.charAt(i), n = s.length;
    for (i++; i < n; i++) {
      if (s.charAt(i) === '\\') { i++; continue; }
      if (s.charAt(i) === q) return i + 1;
    }
    return n;
  }

  // Index just past the (…) or […] opening at i.
  function groupEnd(s, i) {
    var n = s.length, d = 0, c;
    for (; i < n; i++) {
      c = s.charAt(i);
      if (c === '"' || c === "'") { i = litEnd(s, i) - 1; continue; }
      if (c === '(' || c === '[') d++;
      else if (c === ')' || c === ']') { if (--d === 0) return i + 1; }
    }
    return n;
  }

  function trim(s) { return s.replace(/^\s+|\s+$/g, ''); }

  /* How far the operand of a unary `!` reaches: any stacked prefixes, then one
     name / number / literal / bracketed group, then whatever .member, (call) or
     [index] hangs off it. `!` binds tighter than a comparison where Python's
     `not` binds looser, so `!a == b` has to come out as `(not a) == b` — which
     means knowing exactly where `a` ends. */
  function primEnd(s, i) {
    var n = s.length, m, c;
    while (i < n && /[\s!~]/.test(s.charAt(i))) i++;
    c = s.charAt(i);
    if (c === '"' || c === "'") i = litEnd(s, i);
    else if (c === '(' || c === '[') i = groupEnd(s, i);
    else if ((m = /^(?:[A-Za-z_$][\w$]*|\.?\d[\w.]*)/.exec(s.slice(i)))) i += m[0].length;
    else return i;
    while (i < n) {
      c = s.charAt(i);
      if (c === '(' || c === '[') { i = groupEnd(s, i); continue; }
      if (c === '.' && (m = /^\.[A-Za-z_$][\w$]*/.exec(s.slice(i)))) { i += m[0].length; continue; }
      break;
    }
    return i;
  }

  /* And the mirror: Python's `not` is looser than a comparison but tighter than
     and/or, so its operand runs to the next and/or at this nesting level, or to
     the end of the group it sits in. */
  function notEnd(s, i) {
    var n = s.length, d = 0, c;
    while (i < n) {
      c = s.charAt(i);
      if (c === '"' || c === "'") { i = litEnd(s, i); continue; }
      if (c === '(' || c === '[') { d++; i++; continue; }
      if (c === ')' || c === ']') { if (!d) return i; d--; i++; continue; }
      if (!d && c === ',') return i;
      if (!d && !/[\w$.]/.test(s.charAt(i - 1)) && /^(?:and|or|if|else)\b/.test(s.slice(i))) return i;
      i++;
    }
    return n;
  }

  function toPy(text) {
    var s = String(text == null ? '' : text), out = '', i = 0, n = s.length, c, j, m;

    /* A word standing in for a symbol needs the spaces the symbol did not:
       without this `a&&b` becomes `aandb`. */
    function word(w, len) {
      out += (out && !/\s$/.test(out) ? ' ' : '') + w;
      i += len;
      if (i < n && !/\s/.test(s.charAt(i))) out += ' ';
    }

    while (i < n) {
      c = s.charAt(i);
      if (c === '"' || c === "'") { j = litEnd(s, i); out += s.slice(i, j); i = j; continue; }
      if (s.substr(i, 3) === '===' || s.substr(i, 3) === '!==') {
        out += (c === '=' ? '==' : '!='); i += 3; continue;
      }
      if (s.substr(i, 2) === '&&') { word('and', 2); continue; }
      if (s.substr(i, 2) === '||') { word('or', 2); continue; }
      if (c === '!' && s.charAt(i + 1) !== '=') {
        j = primEnd(s, i + 1);
        if (j > i + 1) { out += '(not ' + trim(toPy(s.slice(i + 1, j))) + ')'; i = j; continue; }
      }
      m = IDENT.exec(s.slice(i));
      if (m) {
        // `.true` is a property name, not the literal.
        out += (out.slice(-1) === '.' ? m[0] : (PY_WORD[m[0]] || m[0]));
        i += m[0].length;
        continue;
      }
      out += c; i++;
    }
    return out;
  }

  function toC(text) {
    var s = String(text == null ? '' : text), out = '', i = 0, n = s.length, c, j, m, w, o;

    /* Mirror of the above: the spaces a word had are not the spaces a symbol
       needs, and one side of it may already have been eaten by a `not`. */
    function op(sym, len) {
      out += (out && !/\s$/.test(out) ? ' ' : '') + sym;
      i += len;
      if (i < n && !/\s/.test(s.charAt(i))) out += ' ';
    }

    while (i < n) {
      c = s.charAt(i);
      if (c === '"' || c === "'") { j = litEnd(s, i); out += s.slice(i, j); i = j; continue; }
      m = IDENT.exec(s.slice(i));
      if (m) {
        w = m[0];
        if (out.slice(-1) !== '.') {
          if (w === 'not') {
            j = notEnd(s, i + 3);
            if (j > i + 3) {
              o = trim(toC(s.slice(i + 3, j)));
              /* One bracketed group already: `!((a && b))` says the same thing
                 as `!(a && b)` and reads worse. */
              out += (o.charAt(0) === '(' && groupEnd(o, 0) === o.length) ? '!' + o : '!(' + o + ')';
              i = j;
              continue;
            }
          }
          if (C_OP[w]) { op(C_OP[w], w.length); continue; }
          w = C_WORD[w] || w;
        }
        out += w; i += m[0].length;
        continue;
      }
      out += c; i++;
    }
    return out;
  }

  /* Turn a loop header like "i = 1 to n" / "each x in xs" / "i in xs" into
     target-language syntax. */
  /* `down to` and `downto` count backwards. Reading them as part of the start
     expression is what used to produce `for (let i = 10 down; i <= 1; i++)`,
     so the keyword is matched here exactly as run.js's forSpec matches it. */
  function forHeader(text, lang, g) {
    var m = text.match(/^(\w+)\s*=\s*(.+?)\s+(down\s*to|downto|to)\s+(.+?)(?:\s+step\s+(.+))?$/i);
    if (m) {
      var v = m[1], a = g.expr(m[2]), b = g.expr(m[4]), st = m[5] && g.expr(m[5]);
      var down = /down/i.test(m[3]);
      switch (lang) {
        case 'python':
          /* range() stops one short, so counting down needs its own end and a
             negative step. `(b) - 1` is only parenthesised when b is an
             expression; wrapping a bare name or number leaks parentheses that
             come back on the next re-read. */
          var edge = /^[\w.]+$/.test(b) ? b : '(' + b + ')';
          return 'for ' + v + ' in range(' + a + ', ' + edge + (down ? ' - 1' : ' + 1') +
                 (st ? ', ' + (down ? '-' + st : st) : (down ? ', -1' : '')) + '):';
        case 'javascript':
        case 'java':
        case 'dart':
        case 'cpp':
          var t = lang === 'javascript' ? 'let ' : (lang === 'dart' ? 'var ' : 'int ');
          return 'for (' + t + v + ' = ' + a + '; ' + v + (down ? ' >= ' : ' <= ') + b + '; ' +
                 (st ? v + (down ? ' -= ' : ' += ') + st : v + (down ? '--' : '++')) + ') {';
      }
    }
    m = text.match(/^(?:each\s+)?(\w+)\s+(?:in|of|from)\s+(.+)$/i);
    if (m) {
      var it = g.expr(m[2]);
      switch (lang) {
        case 'python':     return 'for ' + m[1] + ' in ' + it + ':';
        case 'javascript': return 'for (const ' + m[1] + ' of ' + it + ') {';
        case 'dart':       return 'for (var ' + m[1] + ' in ' + it + ') {';
        case 'java':       return 'for (var ' + m[1] + ' : ' + it + ') {';
        case 'cpp':        return 'for (auto ' + m[1] + ' : ' + it + ') {';
      }
    }
    // Unrecognised header — emit it as a comment-annotated loop.
    switch (lang) {
      case 'python': return 'for ' + text + ':';
      default:       return 'for (' + text + ') {';
    }
  }

  /* Does the whole text read as somewhere a value can be *put*: a name, then
     any run of `[…]` subscripts and `.member` steps hanging off it. Written as
     a scan rather than one regular expression because `a[b[i]]` nests. */
  function lvalue(t) {
    var m = IDENT.exec(t), i;
    if (!m) return false;
    i = m[0].length;
    while (i < t.length) {
      if (t.charAt(i) === '[') { i = groupEnd(t, i); continue; }
      if (t.charAt(i) === '.') {
        m = IDENT.exec(t.slice(i + 1));
        if (!m) return false;
        i += 1 + m[0].length;
        continue;
      }
      return false;
    }
    return true;
  }

  /* Root of an lvalue: the container `a[i]` and `a[i][j]` put their value in. */
  function lvalueRoot(t) {
    var m = IDENT.exec(trim(t));
    return m ? m[0] : '';
  }

  /* The left of the first single `=`. `x += 1` and `a == b` are not it. */
  function lhsOf(text) {
    var m = /^\s*([^=!<>]+?)\s*=(?!=)/.exec(String(text));
    return m ? trim(m[1]) : '';
  }

  /* Top-level commas: `Input a, b` is two reads, but the comma inside
     `a[f(i, 1)]` belongs to the subscript. */
  function commaParts(text) {
    var s = String(text), out = [], at = 0, i = 0, c;
    while (i < s.length) {
      c = s.charAt(i);
      if (c === '"' || c === "'") { i = litEnd(s, i); continue; }
      if (c === '(' || c === '[') { i = groupEnd(s, i); continue; }
      if (c === ',') { out.push(s.slice(at, i)); at = i + 1; }
      i++;
    }
    out.push(s.slice(at));
    return out.filter(function (p) { return trim(p) !== ''; });
  }

  function ioName(text) {
    var t = trim(String(text));
    /* Where the value lands. `a[i]` is a slot in a container, not a name of its
       own, and the runner assigns to exactly that — so the export has to as
       well, or the file reads a whole array into one scalar. */
    if (lvalue(t)) return t;
    /* A phrase — `order quantity` — is not a name, so the runner makes one out
       of it and says so. Underscored the same way here: taking the first word
       instead would read `order id` and `order quantity` into one variable. */
    if (/^[A-Za-z_$][\w$]*(?:\s+[\w$]+)*$/.test(t)) return t.replace(/\s+/g, '_');
    var m = t.match(/^([A-Za-z_]\w*)/);
    return m ? m[1] : 'value';
  }

  // Only a bare name can carry a declarator: `const a[i] = …` is not a thing.
  function declarable(name) { return /^[A-Za-z_$][\w$]*$/.test(name); }

  /* ---------- what a flowchart says about a name's type ------------------ */

  /* A flowchart declares nothing, so a type here is always evidence: the
     literals a name is assigned, the operators it appears under, whether it
     indexes a container, and — failing all of those — whether it was read from
     input, which the runner holds as the raw line it was handed.

     Token-level and not a parser, in the same spirit as toPy/toC above. Java
     with the wrong type fails to compile exactly as loudly as Java with no
     declaration at all, so a name whose evidence conflicts or runs out is
     reported unknown and the exporter says so in the file rather than guessing.

     Keys are names; a container's element type is keyed `name[]`. */

  var RESERVED = { 'true': 1, 'false': 1, 'null': 1, 'undefined': 1,
                   'True': 1, 'False': 1, 'None': 1, 'nil': 1,
                   and: 1, or: 1, not: 1, mod: 1, to: 1, downto: 1, down: 1,
                   step: 1, 'in': 1, of: 1, each: 1, from: 1 };

  var NAME   = '[A-Za-z_$][\\w$]*(?:\\s*\\[[^\\][]*\\])?';
  var NUMLIT = '-?\\d[\\d.]*';
  var STRLIT = '"[^"]*"|\'[^\']*\'';
  var RE_ARITH_L = new RegExp('(' + NAME + ')\\s*(?:\\*\\*|[-*/%])', 'g');
  var RE_ARITH_R = new RegExp('(?:\\*\\*|[-*/%])\\s*(' + NAME + ')', 'g');
  var RE_CMP = new RegExp('(' + NAME + '|' + NUMLIT + '|' + STRLIT + ')\\s*' +
                          '(<=|>=|===|!==|==|!=|<|>)\\s*' +
                          '(' + NAME + '|' + NUMLIT + '|' + STRLIT + ')', 'g');
  var RE_SUB   = /\[([^\][]*)\]/g;
  var RE_IDENT = /[A-Za-z_$][\w$]*/g;
  var RE_ONLY_NUM  = new RegExp('^' + NUMLIT + '$');
  var RE_ONLY_STR  = new RegExp('^(?:' + STRLIT + ')$');
  var RE_ONLY_BOOL = /^(?:true|false|True|False)$/;
  var RE_FOR_TO = /^(\w+)\s*=\s*(.+?)\s+(?:down\s*to|downto|to)\s+(.+?)(?:\s+step\s+(.+))?$/i;

  /* String bodies blanked, same length in, same length out — a printed
     "total - spent" is prose, not arithmetic about `total`. */
  function blankLits(s) {
    return String(s).replace(/"[^"]*"|'[^']*'/g, function (m) {
      return new Array(m.length + 1).join(' ');
    });
  }

  /* `a` for a bare name, `a[]` for the element of a container, '' for anything
     that is not somewhere a value lives. */
  function typeKey(operand) {
    var t = trim(String(operand || '')), m = /^([A-Za-z_$][\w$]*)\s*\[/.exec(t);
    if (m) return m[1] + '[]';
    return /^[A-Za-z_$][\w$]*$/.test(t) && !RESERVED[t] ? t : '';
  }

  function litTag(t) {
    t = trim(String(t || ''));
    if (RE_ONLY_BOOL.test(t)) return 'bool';
    if (RE_ONLY_STR.test(t)) return 'str';
    if (RE_ONLY_NUM.test(t)) return /\./.test(t) ? 'dec' : 'int';
    return '';
  }

  /* One tag out of everything collected about a name. A subscript is an integer
     whatever else it does; a name with both numeric and string evidence is
     genuinely ambiguous and says so; and a name with nothing but a read behind
     it is the line the runner handed it, which is a string. */
  function tagOf(r) {
    if (!r) return '';
    if (r.sub) return 'int';
    var num = r.dec || r.int;
    if (num && r.str) return '';
    if (num) return r.dec ? 'dec' : 'int';
    if (r.str) return 'str';
    if (r.bool) return 'bool';
    if (r.read) return 'str';
    return '';
  }

  /* Evidence for the run in progress. Module-level for the same reason `seen`
     is: exportBlock recurses, and genExport is never reentrant. */
  var TYPES = {};
  function tyOf(name) { return tagOf(TYPES[typeKey(name) || name]); }

  function classify(program) {
    var T = {};
    function mark(k, tag) { if (k && tag) (T[k] || (T[k] = {}))[tag] = true; }

    /* Every identifier in a fragment, as one tag. Loop bounds and subscripts
       are the two places a flowchart states a whole expression is numeric. */
    function markIdents(frag, tag) {
      var m;
      RE_IDENT.lastIndex = 0;
      while ((m = RE_IDENT.exec(blankLits(frag)))) if (!RESERVED[m[0]]) mark(m[0], tag);
    }

    function scanText(text) {
      var s = String(text || ''), bare = blankLits(s), m;
      RE_ARITH_L.lastIndex = 0;
      while ((m = RE_ARITH_L.exec(bare))) mark(typeKey(m[1]), 'int');
      RE_ARITH_R.lastIndex = 0;
      while ((m = RE_ARITH_R.exec(bare))) mark(typeKey(m[1]), 'int');
      RE_SUB.lastIndex = 0;
      while ((m = RE_SUB.exec(bare))) markIdents(m[1], 'sub');
      /* Comparisons are read off the original text, because the literal on one
         side is the whole point: `x == "yes"` says `x` holds words. */
      RE_CMP.lastIndex = 0;
      while ((m = RE_CMP.exec(s))) {
        var lk = typeKey(m[1]), rk = typeKey(m[3]);
        var lt = lk ? '' : litTag(m[1]), rt = rk ? '' : litTag(m[3]);
        mark(lk, rt);
        mark(rk, lt);
        /* Ordering says both sides are numbers unless a string literal says
           otherwise — `a[j] > a[j + 1]` is the only type evidence a sort has. */
        if (/^[<>]/.test(m[2]) && lt !== 'str' && rt !== 'str') {
          mark(lk, 'int'); mark(rk, 'int');
        }
        /* …and equality carries across whatever the other side turned out to be. */
        if (lk && rk) {
          var a = tagOf(T[lk]), b = tagOf(T[rk]);
          if (a && !b) mark(rk, a); else if (b && !a) mark(lk, b);
        }
      }
    }

    /* The type an assignment's right-hand side yields, as far as its literals
       and operators say. `x = y` is worth a pass of its own, below. */
    function rhsTag(rhs) {
      var t = trim(String(rhs || '')), lit = litTag(t), k, bare;
      if (lit) return lit;
      k = typeKey(t);
      if (k) return tagOf(T[k]);                       /* `x = y`, or `x = a[i]` */
      bare = blankLits(t);
      if (/(?:<=|>=|===|!==|==|!=|<|>|&&|\|\|)/.test(bare) ||
          /\b(?:and|or|not)\b/.test(bare)) return 'bool';
      if (/\//.test(bare) || /\d\.\d/.test(bare)) return 'dec';
      if (/[-*%]/.test(bare)) return 'int';
      if (/["']/.test(t)) return 'str';                    /* `"a " + b` joins text */
      if (/\+/.test(bare) && /(?:^|[^\w.$])\d/.test(bare)) return 'int';
      return '';
    }

    var NOT_A_WRITE = { start: 1, end: 1, comment: 1, output: 1, call: 1,
                        'return': 1, 'if': 1, 'while': 1, dowhile: 1,
                        'break': 1, 'continue': 1 };

    function scanNode(n) {
      var t = String(n.text || ''), m;
      if (n.type === 'input') {
        /* The runner hands a read the raw line. Nothing else may be assumed
           about it — the rest of the program has to say so. */
        commaParts(t).forEach(function (p) { mark(typeKey(ioName(p)), 'read'); });
        return;
      }
      scanText(t);
      if (n.type === 'for') {
        m = RE_FOR_TO.exec(trim(t));
        if (m) {
          mark(m[1], 'int');
          markIdents(m[2], 'int');
          markIdents(m[3], 'int');
          if (m[4]) markIdents(m[4], 'int');
        }
        return;
      }
      if (NOT_A_WRITE[n.type]) return;
      if (looksLikeAssignment(t)) {
        mark(typeKey(lhsOf(t)), rhsTag(t.slice(t.indexOf('=') + 1)));
      }
    }

    /* Twice: `Set b = a` before `Input a` is the same claim about `b` either
       way round, and one pass only ever sees it in one order. */
    walkAll(program || [], scanNode);
    walkAll(program || [], scanNode);
    return T;
  }

  /* Type names, and the value that makes a declaration definite. Java and Dart
     both reject a local read on a path that may not have written it, and an
     uninitialised C++ local read is undefined behaviour — so a declaration here
     always initialises, even where the flowchart is about to overwrite it. */
  var DT = {
    java: { int: ['int', '0'], dec: ['double', '0'],
            str: ['String', 'null'], bool: ['boolean', 'false'] },
    dart: { int: ['int', '0'], dec: ['double', '0'],
            str: ['String', "''"], bool: ['bool', 'false'] },
    cpp:  { int: ['int', '0'], dec: ['double', '0'],
            str: ['std::string', '""'], bool: ['bool', 'false'] }
  };

  /* A read is a line of text; the operations on it may need a number. Applied
     only where the flowchart actually said so: int() on a name that holds a
     word raises, where the string it read would merely have printed. */
  var CAST = {
    python:     { int: 'int(%)', dec: 'float(%)' },
    javascript: { int: 'Number(%)', dec: 'Number(%)' },
    java:       { int: 'Integer.parseInt(%)', dec: 'Double.parseDouble(%)',
                  bool: 'Boolean.parseBoolean(%)' },
    dart:       { int: 'int.parse(%)', dec: 'double.parse(%)', bool: '% == "true"' }
  };

  function cast(lang, ty, read) {
    var c = CAST[lang] && CAST[lang][ty];
    return c ? c.replace('%', read) : read;
  }

  /* How long a fixed array has to be for a language that cannot grow one by
     subscript. A flowchart never states a length — this is the one invented
     number in the exporter, and every line that uses it says so. */
  var SIZE = 1024;

  /* What the file being written still needs at the top of it. Set from
     genExport, for the same non-reentrant reason as TYPES. */
  var NEEDS = {};

  /* Top-level pieces of an expression, split on the given two-character
     operators — the ones inside a string, a subscript or a call belong to it. */
  function topSplit(s, ops) {
    var parts = [], at = 0, i = 0, c;
    while (i < s.length) {
      c = s.charAt(i);
      if (c === '"' || c === "'") { i = litEnd(s, i); continue; }
      if (c === '(' || c === '[') { i = groupEnd(s, i); continue; }
      if (ops.indexOf(s.substr(i, 2)) >= 0) {
        parts.push(s.slice(at, i)); parts.push(s.substr(i, 2));
        at = i + 2; i += 2; continue;
      }
      i++;
    }
    parts.push(s.slice(at));
    return parts;
  }

  /* Does this operand hold text? Either the evidence says so, or it is text. */
  function holdsText(operand) {
    var t = trim(operand);
    return RE_ONLY_STR.test(t) || tyOf(t) === 'str';
  }

  /* Java compares object identity with `==`, so a flowchart's `a[i] == key` on
     two strings is false however equal the text is — silently wrong output,
     which is worse than a file that does not compile. Rewritten to
     Objects.equals, which is also null-safe, wherever the evidence says a side
     holds text. Only a whole comparison between two simple operands is touched;
     anything more involved keeps the operator it had. */
  function javaEq(expr) {
    var parts = topSplit(expr, ['&&', '||']), i, m, l, r;
    for (i = 0; i < parts.length; i += 2) {
      m = /^\s*([^=!<>]+?)\s*(==|!=)\s*([^=!<>]+?)\s*$/.exec(parts[i]);
      if (!m) continue;
      l = trim(m[1]); r = trim(m[3]);
      if (!lvalue(l) && !RE_ONLY_STR.test(l)) continue;
      if (!lvalue(r) && !RE_ONLY_STR.test(r)) continue;
      if (!holdsText(l) && !holdsText(r)) continue;
      NEEDS.objects = true;
      parts[i] = (m[2] === '!=' ? '!' : '') + 'Objects.equals(' + l + ', ' + r + ')';
    }
    return parts.join('');
  }

  var EXPORT = {
    python: {
      expr:    toPy,
      empty:   'pass',
      comment: function (t) { return '# ' + t; },
      input:   function (t) {
        var nm = ioName(t);
        return nm + ' = ' + cast('python', tyOf(nm), 'input("' + nm + ': ")');
      },
      output:  function (t) { return 'print(' + t + ')'; },
      call:    function (t) { return /\(/.test(t) ? t : t + '()'; },
      ret:     function (t) { return 'return' + (t ? ' ' + t : ''); },
      ifOpen:  function (c) { return 'if ' + c + ':'; },
      elseOpen:function ()  { return 'else:'; },
      elifOpen:function (c) { return 'elif ' + c + ':'; },
      whileOpen:function (c){ return 'while ' + c + ':'; },
      doOpen:  function ()  { return 'while True:'; },
      doClose: function (c, until) {
        return 'if ' + (until ? '(' + c + ')' : 'not (' + c + ')') + ': break';
      },
      close:   null,
      wrap:    function (body, ctx) {
        if (!ctx.ret) return body;
        /* `return` outside a function is a SyntaxError, and a flowchart has no
           functions to put one in — so the program becomes one. Indented whole
           rather than per-statement, which keeps every block's relative depth. */
        return 'def main():\n' + reindent(body, PAD) + '\n\nmain()\n';
      }
    },
    javascript: {
      expr:    toC,
      comment: function (t) { return '// ' + t; },
      input:   function (t) {
        /* No declarator, for the same reason Java and Dart carry none:
           declarations() puts every name this program writes at the top. It used
           to say `var` here, which read as if the input were the declaration —
           and then a `Set total = 0` the flowchart never routed through an Input
           had no declaration at all. */
        var nm = ioName(t);
        return nm + ' = ' + cast('javascript', tyOf(nm), 'prompt("' + nm + ':")') + ';';
      },
      output:  function (t) { return 'console.log(' + t + ');'; },
      call:    function (t) { return (/\(/.test(t) ? t : t + '()') + ';'; },
      ret:     function (t) { return 'return' + (t ? ' ' + t : '') + ';'; },
      ifOpen:  function (c) { return 'if (' + c + ') {'; },
      elseOpen:function ()  { return '} else {'; },
      elifOpen:function (c) { return '} else if (' + c + ') {'; },
      whileOpen:function (c){ return 'while (' + c + ') {'; },
      doOpen:  function ()  { return 'do {'; },
      doClose: function (c, until) {
        return '} while (' + (until ? '!(' + c + ')' : c) + ');';
      },
      close:   '}',
      stmt:    true,
      wrap:    function (body, ctx) {
        if (!ctx.ret) return body;
        /* `return` outside a function is a SyntaxError in JavaScript too — the
           engine refuses the whole file, not just that line. Same shape as
           Python's wrap, so the two read alike. */
        return 'function main() {\n' + reindent(body, PAD) + '\n}\n\nmain();\n';
      }
    },
    java: {
      expr:    function (t) { return javaEq(toC(t)); },
      comment: function (t) { return '// ' + t; },
      input:   function (t) {
        /* No declarator: every name this program writes is declared once at the
           top by declarations(), because a name first written inside an `If` is
           read after it and an inline declaration would be out of scope there. */
        var nm = ioName(t);
        return nm + ' = ' + cast('java', tyOf(nm), 'scanner.nextLine()') + ';';
      },
      output:  function (t) { return 'System.out.println(' + t + ');'; },
      call:    function (t) { return (/\(/.test(t) ? t : t + '()') + ';'; },
      ret:     function (t) { return 'return' + (t ? ' ' + t : '') + ';'; },
      ifOpen:  function (c) { return 'if (' + c + ') {'; },
      elseOpen:function ()  { return '} else {'; },
      elifOpen:function (c) { return '} else if (' + c + ') {'; },
      whileOpen:function (c){ return 'while (' + c + ') {'; },
      doOpen:  function ()  { return 'do {'; },
      doClose: function (c, until) {
        return '} while (' + (until ? '!(' + c + ')' : c) + ');';
      },
      close:   '}',
      stmt:    true,
      wrap:    function (body, ctx) {
        /* `void main` cannot carry a flowchart's `Return i`, so a program that
           returns a value runs in a method that can, and main calls it. `Object`
           because two returns in one flowchart need not agree on a type, and a
           method that may fall off its end needs a value there — but only when
           the body does not already end in a return, which would make it
           unreachable and a compile error of its own. */
        var ret = ctx.retValue, b = reindent(body, '        ');
        return 'import java.util.Scanner;\n' +
               (ctx.needs.objects ? 'import java.util.Objects;\n' : '') +
               '\npublic class Main {\n' +
               '    static Scanner scanner = new Scanner(System.in);\n\n' +
               (ctx.stubs.length ? ctx.stubs.join('\n\n') + '\n\n' : '') +
               (ret ? '    static Object run() {\n' + b +
                      (ctx.tailReturn ? '' : '\n        return null;') +
                      '\n    }\n\n' +
                      '    public static void main(String[] args) {\n' +
                      '        run();\n    }\n}\n'
                    : '    public static void main(String[] args) {\n' + b +
                      '\n    }\n}\n');
      }
    },
    dart: {
      expr:    toC,
      comment: function (t) { return '// ' + t; },
      input:   function (t) {
        /* No declarator — declarations() puts every name at the top, where a
           name first written inside an `If` is still in scope after it. `!`
           because readLineSync returns String?, which neither a parse nor a
           non-nullable String will take. */
        var nm = ioName(t);
        return nm + ' = ' + cast('dart', tyOf(nm), 'stdin.readLineSync()!') + ';';
      },
      output:  function (t) { return 'print(' + t + ');'; },
      call:    function (t) { return (/\(/.test(t) ? t : t + '()') + ';'; },
      ret:     function (t) { return 'return' + (t ? ' ' + t : '') + ';'; },
      ifOpen:  function (c) { return 'if (' + c + ') {'; },
      elseOpen:function ()  { return '} else {'; },
      elifOpen:function (c) { return '} else if (' + c + ') {'; },
      whileOpen:function (c){ return 'while (' + c + ') {'; },
      doOpen:  function ()  { return 'do {'; },
      doClose: function (c, until) {
        return '} while (' + (until ? '!(' + c + ')' : c) + ');';
      },
      close:   '}',
      stmt:    true,
      wrap:    function (body, ctx) {
        /* Same reason as Java: `void main` cannot carry a `Return i`. Dart lets
           a `dynamic` function fall off its end, so no closing return is
           needed. */
        var b = reindent(body, '  ');
        return "import 'dart:io';\n\n" +
               (ctx.stubs.length ? ctx.stubs.join('\n\n') + '\n\n' : '') +
               (ctx.retValue
                 ? 'dynamic run() {\n' + b + '\n}\n\nvoid main() {\n  run();\n}\n'
                 : 'void main() {\n' + b + '\n}\n');
      }
    },
    cpp: {
      expr:    toC,
      comment: function (t) { return '// ' + t; },
      input:   function (t) { return 'std::cin >> ' + ioName(t) + ';'; },
      output:  function (t) { return 'std::cout << ' + t + ' << std::endl;'; },
      call:    function (t) { return (/\(/.test(t) ? t : t + '()') + ';'; },
      ret:     function (t) { return 'return' + (t ? ' ' + t : ' 0') + ';'; },
      ifOpen:  function (c) { return 'if (' + c + ') {'; },
      elseOpen:function ()  { return '} else {'; },
      elifOpen:function (c) { return '} else if (' + c + ') {'; },
      whileOpen:function (c){ return 'while (' + c + ') {'; },
      doOpen:  function ()  { return 'do {'; },
      doClose: function (c, until) {
        return '} while (' + (until ? '!(' + c + ')' : c) + ');';
      },
      close:   '}',
      stmt:    true,
      wrap:    function (body, ctx) {
        /* `int main()` already carries a flowchart's `Return -1`, so the shape
           stays; the closing `return 0;` is dropped when the body already ends
           in a return, where it would only be dead code. Only the includes the
           declarations actually asked for are added, so a program with no
           strings keeps the file it had. */
        var inc = ['#include <iostream>'];
        if (ctx.needs.string) inc.push('#include <string>');
        if (ctx.needs.map) inc.push('#include <map>');
        return inc.join('\n') + '\n\n' +
               (ctx.stubs.length ? ctx.stubs.join('\n\n') + '\n\n' : '') +
               'int main() {\n' + reindent(body, '    ') +
               (ctx.tailReturn ? '' : '\n    return 0;') + '\n}\n';
      }
    }
  };

  /* Statements emitted so far. Only the count matters, and only its difference
     across one block: a block that added none is empty in the language's eyes
     however many comments it put down, and Python has no empty block. */
  var stmts = 0;

  function exportBlock(block, lang, g, depth, out) {
    for (var i = 0; i < block.length; i++) {
      var n = block[i], pre = ind(depth), semi = g.stmt ? ';' : '';

      stmts++;   // taken back by each branch below that emits only a comment

      switch (n.type) {
        case 'start': case 'end':
          stmts--;
          out.push(pre + g.comment(n.text || (n.type === 'start' ? 'Start' : 'End')));
          break;
        case 'comment':
          stmts--;
          out.push(pre + g.comment(n.text));
          break;
        case 'input':
          /* One read per name, the way the runner splits it. A braced language
             declares its variables, and a name read a second time is not a
             second variable: `const order = …` twice is an error, not a re-read.
             A subscript never declares — the container did that already, and
             Python has no declarator so it never sees the flag. */
          var parts = commaParts(n.text), k, nm;
          if (!parts.length) { stmts--; out.push(pre + g.comment('@' + (n.symbol || 'input'))); break; }
          for (k = 0; k < parts.length; k++) {
            nm = ioName(parts[k]);
            out.push(pre + g.input(trim(parts[k]), !declarable(nm) || seen['@' + nm]));
            seen['@' + nm] = true;
          }
          break;
        case 'output':
          out.push(pre + g.output(g.expr(n.text)));
          break;
        case 'call':
          out.push(pre + g.call(g.expr(n.text)));
          break;
        case 'return':
          out.push(pre + g.ret(g.expr(n.text)));
          break;
        case 'break':
          out.push(pre + 'break' + semi);
          break;
        case 'continue':
          out.push(pre + 'continue' + semi);
          break;

        case 'if':
          out.push(pre + g.ifOpen(g.expr(n.text)));
          body(n.then || [], lang, g, depth + 1, out);
          exportElse(n, lang, g, depth, out);
          if (g.close) out.push(pre + g.close);
          break;

        case 'while':
          out.push(pre + g.whileOpen(g.expr(n.text)));
          body(n.body || [], lang, g, depth + 1, out);
          if (g.close) out.push(pre + g.close);
          break;

        case 'for':
          out.push(pre + forHeader(n.text, lang, g));
          body(n.body || [], lang, g, depth + 1, out);
          if (g.close) out.push(pre + g.close);
          break;

        case 'dowhile':
          out.push(pre + g.doOpen());
          body(n.body || [], lang, g, depth + 1, out);
          if (lang === 'python') {
            out.push(ind(depth + 1) + g.doClose(g.expr(n.text), n.until));
          } else {
            out.push(pre + g.doClose(g.expr(n.text), n.until));
          }
          break;

        default:
          /* A junction glyph — @or, @summing — is a shape with nothing written in
             it, so there is no statement in any language it could become. Naming
             the symbol in a comment keeps the step visible in the exported file;
             emitting `n.text` would have put down a blank line or a bare `;`. */
          if (!n.text) {
            stmts--;
            out.push(pre + g.comment('@' + (n.symbol || 'process')));
            break;
          }
          /* A connector or an off-page marker labels a jump — `A`, `page 2`. The
             runner walks past those as labels; as a statement `A;` would be a
             name the program never defined. */
          if (n.symbol === 'connector' || n.symbol === 'offpage') {
            stmts--;
            out.push(pre + g.comment(n.text));
            break;
          }
          /* Same argument for a box holding a sentence: there is no statement it
             could become, and a comment keeps the step in the file instead of
             breaking the whole export on it. */
          if (looksLikeProse(n.text)) { stmts--; out.push(pre + g.comment(n.text)); break; }
          /* Only an assignment is translated. A process box is as likely to hold
             a sentence as an expression, and "sort and merge" is prose whose
             `and` is not an operator — leave it exactly as written and let it
             read as the note it is. */
          out.push(pre + (looksLikeAssignment(n.text) ? g.expr(n.text) : n.text) + semi);
      }
    }
    return out;
  }

  /* The body of a block header. Python has no empty block, so one that turned
     out to hold nothing a language would call a statement — a single prose box,
     or nothing at all — needs a `pass` standing in the space. Braces are happy
     with nothing between them. */
  function body(block, lang, g, depth, out) {
    var was = stmts;
    exportBlock(block, lang, g, depth, out);
    if (stmts === was && g.empty) out.push(ind(depth) + g.empty);
    return out;
  }

  /* Braced languages need the else to close the previous block, so this is
     structured differently from the canonical generator. */
  function exportElse(n, lang, g, depth, out) {
    var els = n['else'] || [];
    if (!els.length) return;
    var pre = ind(depth);
    if (els.length === 1 && els[0].type === 'if') {
      var e = els[0];
      out.push(pre + g.elifOpen(g.expr(e.text)));
      body(e.then || [], lang, g, depth + 1, out);
      exportElse(e, lang, g, depth, out);
    } else {
      out.push(pre + g.elseOpen());
      body(els, lang, g, depth + 1, out);
    }
  }

  FF.EXPORT_LANGS = [
    { id: 'python',     label: 'Python' },
    { id: 'javascript', label: 'JavaScript / TypeScript' },
    { id: 'java',       label: 'Java' },
    { id: 'dart',       label: 'Dart' },
    { id: 'cpp',        label: 'C++' }
  ];

  /* Names a braced language has already declared, for the duration of one
     export. Reset per run rather than threaded through, because exportBlock
     recurses and genExport is never reentrant. */
  var seen = {};

  /* Every node in a program, headers and the blocks under them. */
  function walkAll(block, fn) {
    for (var i = 0; i < block.length; i++) {
      var n = block[i];
      fn(n);
      if (n.then) walkAll(n.then, fn);
      if (n['else']) walkAll(n['else'], fn);
      if (n.body) walkAll(n.body, fn);
    }
  }

  /* A flowchart says `Input a[i]` and never says where `a` came from: the
     pseudocode runner conjures the container on first use, and conjures every
     scalar the same way. Python and JavaScript are nearly as forgiving; Java,
     Dart and C++ are not at all, and a file that assigns a name it never
     declared does not compile.

     So every name a program writes gets one line at the top. At the top, and
     not at the point of first assignment, because `Set grade = "A"` inside an
     `If` is read by the `Display grade` after it and an inline declaration
     would put it out of scope. Loop variables are left out: forHeader already
     declares them, and a second declaration of the same local is an error.

     `whole` is a plain name; `byIndex` is a container the program only ever
     fills through a subscript. C++ gets a map, not a list: the subscripts in a
     flowchart start at 1, and `a[1]` on an empty vector is undefined where
     `a[1]` on an empty map simply stores. Java and Dart have no subscript
     operator on a growable collection, so those two get a fixed array — the one
     place here where something is invented rather than read, and the line says
     so where a reader will see it. */
  var DECL = {
    python: {
      byIndex: function (v) { return v + ' = {}   # the flowchart fills this by index'; }
    },
    javascript: {
      /* `let`, not `var`: the block scoping is the point once every name is
         declared here, and no type is needed to write the line — which is why
         JavaScript, unlike the other three, never has to fall back to a comment
         saying it could not declare something. No initialiser either: the
         flowchart does not say what it holds, and the assignment that made this
         line necessary is the one that says. */
      whole: function (v) { return 'let ' + v + ';'; },
      byIndex: function (v) { return 'const ' + v + ' = [];   // the flowchart fills this by index'; }
    },
    java: {
      whole: function (v, ty) {
        return DT.java[ty] ? DT.java[ty][0] + ' ' + v + ' = ' + DT.java[ty][1] + ';' : null;
      },
      byIndex: function (v, ty) {
        return DT.java[ty]
          ? DT.java[ty][0] + '[] ' + v + ' = new ' + DT.java[ty][0] + '[' + SIZE +
            '];   // the flowchart never states a size — raise if needed'
          : null;
      }
    },
    dart: {
      whole: function (v, ty) {
        return DT.dart[ty] ? DT.dart[ty][0] + ' ' + v + ' = ' + DT.dart[ty][1] + ';' : null;
      },
      byIndex: function (v, ty) {
        return DT.dart[ty]
          ? 'List<' + DT.dart[ty][0] + '> ' + v + ' = List.filled(' + SIZE + ', ' +
            DT.dart[ty][1] + ');   // the flowchart never states a size'
          : null;
      }
    },
    cpp: {
      whole: function (v, ty) {
        return DT.cpp[ty] ? DT.cpp[ty][0] + ' ' + v + ' = ' + DT.cpp[ty][1] + ';' : null;
      },
      byIndex: function (v, ty) {
        return DT.cpp[ty]
          ? 'std::map<int, ' + DT.cpp[ty][0] + '> ' + v +
            ';   // the flowchart fills this by index'
          : null;
      }
    }
  };

  var NOT_A_TARGET = { start: 1, end: 1, comment: 1, output: 1, call: 1,
                       'return': 1, 'if': 1, 'while': 1, dowhile: 1,
                       'break': 1, 'continue': 1 };

  function declarations(program, lang, needs) {
    var d = DECL[lang];
    if (!d) return [];
    var whole = [], byIndex = [], seenW = {}, seenI = {}, loop = {}, out = [];
    var say = EXPORT[lang].comment;

    function target(t) {
      if (!trim(String(t || ''))) return;
      var name = ioName(t);
      if (declarable(name)) {
        if (!seenW['@' + name]) { seenW['@' + name] = true; whole.push(name); }
        return;
      }
      var root = lvalueRoot(name);
      /* Only a *target* counts. A program that merely reads `a[i]` without ever
         filling it has a bug this would paper over. */
      if (root && !seenI['@' + root]) { seenI['@' + root] = true; byIndex.push(root); }
    }

    walkAll(program || [], function (n) {
      if (n.type === 'input') { commaParts(n.text).forEach(target); return; }
      if (n.type === 'for') {
        var m = /^\s*([A-Za-z_$][\w$]*)\s*(?:=|\bin\b)/.exec(String(n.text || ''));
        if (m) { loop['@' + m[1]] = true; target(m[1]); }
        return;
      }
      /* Whatever is left is a process box, the same set exportBlock's `default`
         branch sees. A condition is excluded on purpose: pseudocode writes
         `If x = 1` for a comparison, which is not a target. */
      if (NOT_A_TARGET[n.type]) return;
      if (n.text && looksLikeAssignment(n.text)) target(lhsOf(n.text));
    });

    /* A declaration the language can carry, or a line saying why it cannot. */
    function put(line, ty, why, isMap) {
      if (!line) { out.push(say(why)); return; }
      if (ty === 'str') needs.string = true;
      if (isMap) needs.map = true;
      out.push(line);
    }

    whole.forEach(function (v) {
      if (!d.whole || loop['@' + v]) return;
      var ty = tagOf(TYPES[v]);
      put(d.whole(v, ty), ty,
          '`' + v + '` — the flowchart never says what this holds, so it is not ' +
          'declared here');
    });
    byIndex.forEach(function (v) {
      if (seenW['@' + v]) return;
      var ty = tagOf(TYPES[v + '[]']);
      put(d.byIndex && d.byIndex(v, ty), ty,
          '`' + v + '` is filled by index — declare it with a size and an element ' +
          'type before use', true);
    });
    return out;
  }

  /* A `Call` names a function the flowchart never defines — a flowchart has no
     way to define one. The runner walks past such a call and says so in a note,
     and Python and JavaScript raise at that line, which is the same honest
     signal. Java, Dart and C++ refuse to compile the file at all, so each gets a
     stub carrying the name and the arity the flowchart did state, and a comment
     saying the body is empty on purpose. Only a `Call` node: a function buried
     inside an expression is not one of these and stays undeclared. */
  var STUB = {
    java: function (fn, args) {
      return '    static void ' + fn + '(' +
        args.map(function (a) { return 'Object ' + a.name; }).join(', ') +
        ') {\n        // the flowchart names this call but defines no function\n    }';
    },
    dart: function (fn, args) {
      return 'void ' + fn + '(' +
        args.map(function (a) { return 'dynamic ' + a.name; }).join(', ') +
        ') {\n  // the flowchart names this call but defines no function\n}';
    },
    cpp: function (fn, args, needs) {
      /* C++ has no `Object`, so a parameter needs a type the flowchart stated.
         Without one there is no stub to write, and the call stays undeclared. */
      var ps = [], ok = true;
      args.forEach(function (a) {
        if (!DT.cpp[a.ty]) { ok = false; return; }
        if (a.ty === 'str') needs.string = true;
        ps.push(DT.cpp[a.ty][0] + ' ' + a.name);
      });
      return ok
        ? 'void ' + fn + '(' + ps.join(', ') +
          ') {\n    // the flowchart names this call but defines no function\n}'
        : null;
    }
  };

  function stubs(program, lang, needs) {
    var mk = STUB[lang];
    if (!mk) return [];
    var out = [], made = {};
    walkAll(program || [], function (n) {
      if (n.type !== 'call') return;
      var m = /^([A-Za-z_$][\w$]*)\s*(?:\(([\s\S]*)\))?$/.exec(trim(String(n.text || '')));
      if (!m || made['@' + m[1]]) return;
      made['@' + m[1]] = true;
      var args = (m[2] && trim(m[2]) ? commaParts(m[2]) : []).map(function (p, i) {
        var nm = trim(p);
        return { name: /^[A-Za-z_$][\w$]*$/.test(nm) ? nm : 'arg' + (i + 1), ty: tyOf(nm) };
      });
      var line = mk(m[1], args, needs);
      if (line) out.push(line);
    });
    return out;
  }

  /* Does this block always leave by a return? Java rejects both a statement
     after one that does and a value-returning method that might fall off its
     end, so the closing `return null;` goes in exactly when it is not already
     there. Comments emit no statement, so they do not count. */
  function alwaysReturns(block) {
    var b = block || [], i = b.length - 1, n;
    while (i >= 0 && /^(?:start|end|comment)$/.test(b[i].type)) i--;
    n = i >= 0 ? b[i] : null;
    if (!n) return false;
    if (n.type === 'return') return true;
    if (n.type === 'if' && n['else'] && n['else'].length) {
      return alwaysReturns(n.then || []) && alwaysReturns(n['else']);
    }
    return false;
  }

  FF.genExport = function (program, lang) {
    var g = EXPORT[lang];
    if (!g) throw new Error('Unsupported export language: ' + lang);
    seen = {};
    TYPES = classify(program);
    /* What the wrap needs to know about the whole program before it can choose
       a shape: a flowchart's `Return` is always top-level, and `void main` and
       Python's module scope cannot carry one. */
    var ctx = { ret: false, retValue: false, tailReturn: false, needs: {} };
    NEEDS = ctx.needs;
    walkAll(program || [], function (n) {
      if (n.type !== 'return') return;
      ctx.ret = true;
      if (trim(String(n.text || ''))) ctx.retValue = true;
    });
    ctx.tailReturn = alwaysReturns(program);
    var lines = exportBlock(program || [], lang, g, 0, []);
    var decls = declarations(program, lang, ctx.needs);
    ctx.stubs = stubs(program, lang, ctx.needs);
    /* Under the Start comment, which the first node emitted as one line. */
    if (decls.length) {
      var at = (program && program[0] && program[0].type === 'start') ? 1 : 0;
      lines.splice.apply(lines, [at, 0].concat(decls));
    }
    return g.wrap(lines.join('\n'), ctx);
  };

})(window.FF);
