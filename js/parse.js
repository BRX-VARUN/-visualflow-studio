/* ==========================================================================
   parse.js — text views -> IR (stack-based indentation & block parser)
   --------------------------------------------------------------------------
   Two entry points:
     FF.parseCode(text)      Code tab   -> IR
     FF.parseAlgorithm(text) Algorithm  -> IR

   They share ONE grammar. The Algorithm format is deliberately just numbered
   code ("3. Set total = 0"), so parseAlgorithm strips the numbering and hands
   the result to the same line classifier. One grammar, two skins — no second
   parser to keep in sync.

   Blocks are tracked via an explicit stack of indentation frames so every
   IF / ELIF / ELSE / ENDIF / WHILE / FOR / DO structure validates exact
   block nesting, matching indentation levels, and non-empty bodies before any
   flowchart is constructed.
   ========================================================================== */

(function (FF) {
  'use strict';

  var TAB_WIDTH = 4;

  function ParseError(message, line, expectedIndent, actualIndent) {
    this.name = 'ParseError';
    this.message = message;
    this.line = line || 0;
    this.expectedIndent = typeof expectedIndent === 'number' ? expectedIndent : null;
    this.actualIndent = typeof actualIndent === 'number' ? actualIndent : null;
  }
  ParseError.prototype = Object.create(Error.prototype);
  FF.ParseError = ParseError;

  /* ---------- tokenise into indented logical lines ---------------------- */

  /* A one-line suite: `if x: break`, `else: total = 0`, `while n: n = n - 1`.
     The colon that ends the head is the first one at bracket depth 0 outside
     quotes: `if d[k] == {1: 2}: break` has three colons and only the last is a
     suite, `if s == "a:b": break` has two and only the last is real. */
  var SUITE_HEAD = /^(?:if|elif|elsif|else\s*if|elseif|else|otherwise|while|for(?:\s+each)?|foreach|loop)\b/i;

  function suiteColon(s) {
    var depth = 0, q = null, i, c;
    for (i = 0; i < s.length; i++) {
      c = s.charAt(i);
      if (q) {
        if (c === '\\') i++;
        else if (c === q) q = null;
        continue;
      }
      if (c === '"' || c === "'") { q = c; continue; }
      if (c === '(' || c === '[' || c === '{') depth++;
      else if (c === ')' || c === ']' || c === '}') depth--;
      else if (c === ':' && depth === 0) return i;
    }
    return -1;
  }

  function findSplitKwOutside(s, kwRe) {
    var depth = 0, q = null, i, c;
    for (i = 0; i < s.length; i++) {
      c = s.charAt(i);
      if (q) {
        if (c === '\\') i++;
        else if (c === q) q = null;
        continue;
      }
      if (c === '"' || c === "'") { q = c; continue; }
      if (c === '(' || c === '[' || c === '{') { depth++; continue; }
      if (c === ')' || c === ']' || c === '}') { depth--; continue; }
      if (depth === 0 && (!i || /\s|[)\]]/.test(s.charAt(i - 1)))) {
        var sub = s.slice(i);
        var m = sub.match(kwRe);
        if (m) return { index: i, match: m };
      }
    }
    return null;
  }

  function stripTrailingOpenBrace(s) {
    var depth = 0, q = null, lastOpen = -1, i, c;
    for (i = 0; i < s.length; i++) {
      c = s.charAt(i);
      if (q) {
        if (c === '\\') i++;
        else if (c === q) q = null;
        continue;
      }
      if (c === '"' || c === "'") { q = c; continue; }
      if (c === '{') { depth++; lastOpen = i; }
      else if (c === '}') { depth--; }
    }
    if (depth > 0 && lastOpen >= 0 && !s.slice(lastOpen + 1).trim()) {
      return s.slice(0, lastOpen).trim();
    }
    return s;
  }

  function pushTokenizedSuite(out, indent, lineNum, body) {
    var thenHit;
    var c = suiteColon(body), tail = c < 0 ? '' : body.slice(c + 1).trim();
    if (tail) {
      out.push({ indent: indent, text: body.slice(0, c + 1), line: lineNum });
      if (/^(?:#|\/\/|--)/.test(tail)) return true;
      tail = stripTrailingOpenBrace(tail.replace(/;$/, '').trim());
      if (tail) out.push({ indent: indent + 1, text: tail, line: lineNum });
      return true;
    }

    if (c < 0 && /^(?:if|elif|elsif|else\s*if|elseif)\b/i.test(body)) {
      thenHit = findSplitKwOutside(body, /^then(?=\s+\S)/i);
      if (thenHit) {
        var head = body.slice(0, thenHit.index).trim();
        var rest = body.slice(thenHit.index + thenHit.match[0].length).trim();
        var elseHit = findSplitKwOutside(rest, /^(?:else\s*if|elif|elsif|elseif|else|otherwise)(?=\s)/i);
        if (elseHit) {
          var thenPart = rest.slice(0, elseHit.index).trim().replace(/;$/, '');
          var elseKw = elseHit.match[0].toLowerCase();
          var elseRest = rest.slice(elseHit.index + elseHit.match[0].length).trim();
          out.push({ indent: indent, text: head + ':', line: lineNum });
          if (thenPart) out.push({ indent: indent + 1, text: thenPart, line: lineNum });
          if (elseKw === 'else' || elseKw === 'otherwise') {
            out.push({ indent: indent, text: 'Else:', line: lineNum });
            if (elseRest) out.push({ indent: indent + 1, text: elseRest.replace(/;$/, ''), line: lineNum });
          } else {
            pushTokenizedSuite(out, indent, lineNum, elseKw + ' ' + elseRest);
          }
          return true;
        }
        out.push({ indent: indent, text: head + ':', line: lineNum });
        out.push({ indent: indent + 1, text: rest.replace(/;$/, ''), line: lineNum });
        return true;
      }
    }
    return false;
  }

  function tokenize(text) {
    var raw = String(text || '').replace(/\r\n?/g, '\n').split('\n');
    var out = [];
    for (var i = 0; i < raw.length; i++) {
      var line = raw[i].replace(/\s+$/, '');
      if (!line.trim()) continue;                       // blank

      // Expand tabs using fixed tab stops so indent arithmetic is consistent.
      var expanded = line.replace(/^[ \t]+/, function (ws) {
        var n = 0;
        for (var j = 0; j < ws.length; j++) {
          n += ws[j] === '\t' ? (TAB_WIDTH - (n % TAB_WIDTH)) : 1;
        }
        return new Array(n + 1).join(' ');
      });
      var indent = expanded.length - expanded.replace(/^ +/, '').length;
      var body = expanded.trim();

      // Normalize brace-delimited block continuations (`} else {`, `If x {`, `Else {`)
      // without corrupting dictionary literals or bare `}` closers.
      if (body === '}') continue;
      body = body.replace(/^\}\s*(?=(?:else\b|elif\b|elsif\b|elseif\b|otherwise\b))/i, '');
      if (/^(?:if|elif|elsif|else\s*if|elseif|else|otherwise|while|for(?:\s+each)?|foreach|loop|do|repeat)\b/i.test(body)) {
        body = stripTrailingOpenBrace(body);
        if (!body) continue;
      }

      if (SUITE_HEAD.test(body) && pushTokenizedSuite(out, indent, i + 1, body)) {
        continue;
      }
      out.push({ indent: indent, text: body, line: i + 1 });
    }
    return out;
  }

  /* ---------- line classifier ------------------------------------------ */

  var OPENER    = 'opener';
  var LEAF      = 'leaf';
  var ELIF      = 'elif';
  var ELSE      = 'else';
  var BLOCK_END = 'block_end';
  var DO_CLOSER = 'do_closer';

  function stripConditionTail(raw) {
    return String(raw || '').replace(/\s*(?:\bthen\b\s*)?:?\s*$/i, '').trim();
  }

  var DB_SQL_RE = /\b(?:SELECT\s+[\s\S]+\bFROM\b|INSERT\s+INTO\b|UPDATE\s+\w+\s+SET\b|DELETE\s+FROM\b|CREATE\s+TABLE\b|ALTER\s+TABLE\b|DROP\s+TABLE\b)/i;
  var DB_OP_RE  = /^(?:save|store|persist|fetch|query|load|write|read|delete|remove|update|lock|unlock|connect(?:\s+to)?|log\s+to)\b[\s\S]*\b(?:database|db|sql|table|collection|storage|repository)\b/i;

  function buildProcess(text) {
    var sym = (DB_SQL_RE.test(text) || DB_OP_RE.test(text)) ? 'database' : 'process';
    return FF.node('process', text, sym);
  }

  var RULES = [
    /* --- comments (must win over everything) --- */
    { kind: LEAF, re: /^(?:#|\/\/|--)\s*(.*)$/,
      build: function (m) { return FF.node('comment', m[1]); } },

    /* --- explicit block terminators (checked before `end` terminator) --- */
    { kind: BLOCK_END, closes: 'if',      re: /^(?:end\s*if|endif|fi)\s*;?\s*$/i },
    { kind: LEAF, re: /^(?:end\s*if|endif|fi)\s+\S/i,
      build: function () { throw new Error('Unexpected text after "end if" — "end if" takes no condition or arguments'); } },
    { kind: BLOCK_END, closes: 'while',   re: /^(?:end\s*while|endwhile)\s*;?\s*$/i },
    { kind: LEAF, re: /^(?:end\s*while|endwhile)\s+\S/i,
      build: function () { throw new Error('Unexpected text after "end while"'); } },
    { kind: BLOCK_END, closes: 'for',     re: /^(?:end\s*for|endfor)\s*;?\s*$/i },
    { kind: LEAF, re: /^(?:end\s*for|endfor)\s+\S/i,
      build: function () { throw new Error('Unexpected text after "end for"'); } },
    { kind: BLOCK_END, closes: 'loop',    re: /^(?:end\s*loop|endloop|done)\s*;?\s*$/i },
    { kind: BLOCK_END, closes: 'dowhile', re: /^(?:end\s*(?:do|repeat))\s*;?\s*$/i },

    /* --- program terminators --- */
    { kind: LEAF, re: /^(?:start|begin)\b\s*(.*)$/i,
      build: function (m) { return FF.node('start', m[1] || 'Start'); } },
    { kind: LEAF, re: /^(?:end|stop|halt|terminate)\b\s*(.*)$/i,
      build: function (m) { return FF.node('end', m[1] || 'End'); } },

    /* --- do / repeat openers (checked before `while`) --- */
    { kind: OPENER, re: /^(?:do|repeat)\s*:?\s*$/i, opens: 'dowhile', label: 'do',
      build: function () { return FF.node('dowhile', ''); } },

    /* --- conditional chain --- */
    { kind: LEAF, re: /^(?:elif|elsif|else\s*if|elseif)\s*(?:\bthen\b)?\s*:?\s*$/i,
      build: function () { throw new Error('"else if" is missing a condition'); } },
    { kind: ELIF, re: /^(?:elif|elsif|else\s*if|elseif)\s+([\s\S]+)$/i,
      build: function (m) {
        var cond = stripConditionTail(m[1]);
        if (!cond) throw new Error('"else if" is missing a condition');
        return FF.node('if', cond);
      } },

    { kind: ELSE, re: /^(?:else|otherwise)\s*:?\s*$/i, build: function () { return null; } },
    { kind: LEAF, re: /^(?:else|otherwise)\s+([\s\S]+)$/i,
      build: function (m) {
        throw new Error('Unexpected condition/text after "else" — use "else if ' + m[1].trim() + '" for a conditional branch');
      } },

    { kind: LEAF, re: /^if\s*(?:\bthen\b)?\s*:?\s*$/i,
      build: function () { throw new Error('"if" is missing a condition'); } },
    { kind: OPENER, re: /^if\s+([\s\S]+)$/i, opens: 'if', label: 'if',
      build: function (m) {
        var cond = stripConditionTail(m[1]);
        if (!cond) throw new Error('"if" is missing a condition');
        return FF.node('if', cond);
      } },

    /* --- loops --- */
    { kind: LEAF, re: /^(?:repeat\s+)?while\s*(?:\bdo\b)?\s*:?\s*$/i,
      build: function () { throw new Error('"while" is missing a condition'); } },
    { kind: LEAF, re: /^until\s*:?\s*$/i,
      build: function () { throw new Error('"until" is missing a condition'); } },
    { kind: DO_CLOSER, re: /^(while|until)\s+([^:]+?)\s*;?\s*$/i,
      build: function (m) {
        var c = m[2].replace(/\s+\bdo\b\s*$/i, '').trim();
        if (!c) throw new Error('"' + m[1].toLowerCase() + '" is missing a condition');
        return { kw: m[1].toLowerCase(), cond: c };
      } },
    { kind: OPENER, re: /^(?:repeat\s+)?while\s+(.+?)\s*(?::|\bdo\b)\s*$/i, opens: 'while', label: 'while',
      build: function (m) {
        var c = m[1].trim();
        if (!c) throw new Error('"while" is missing a condition');
        return FF.node('while', c);
      } },

    { kind: LEAF, re: /^(?:for(?:\s+each)?|foreach|loop)\s*(?::|\bdo\b)?\s*$/i,
      build: function () { throw new Error('"for" is missing a loop specification'); } },
    { kind: OPENER, re: /^for\s+(?:each\s+)?(.+?)\s*(?::|\bdo\b)\s*$/i, opens: 'for', label: 'for',
      build: function (m) { return FF.node('for', m[1].trim()); } },
    { kind: OPENER, re: /^(?:loop|foreach)\s+(.+?)\s*:?\s*$/i, opens: 'for', label: 'for',
      build: function (m) { return FF.node('for', m[1].trim()); } },

    /* --- I/O --- */
    { kind: LEAF, re: /^(?:manual\s*input)\s*$/i,
      build: function () { throw new Error('"manual input" requires a variable or prompt label'); } },
    { kind: LEAF, re: /^(?:input|read|get|accept|prompt(?:\s+for)?)\s*$/i,
      build: function () { throw new Error('"input" requires a variable or input label'); } },
    { kind: LEAF, re: /^(?:display|show|output|print|write|puts|echo)\s*$/i,
      build: function () { throw new Error('"output" requires a value or message'); } },
    { kind: LEAF, re: /^(?:manual\s*input)\s+(.+)$/i,
      build: function (m) { var n = FF.node('input', m[1]); n.symbol = 'manual_input'; return n; } },
    { kind: LEAF, re: /^(?:input|read|get|accept|prompt(?:\s+for)?)\s+(.+)$/i,
      build: function (m) { return FF.node('input', m[1]); } },
    { kind: LEAF, re: /^(?:display|show)\s+(.+)$/i,
      build: function (m) { var n = FF.node('output', m[1]); n.symbol = 'display'; return n; } },
    { kind: LEAF, re: /^(?:output|print|write|puts|echo)\s+(.+)$/i,
      build: function (m) { return FF.node('output', m[1]); } },

    /* --- jumps --- */
    { kind: LEAF, re: /^(?:return|give\s+back)\b\s*(.*)$/i,
      build: function (m) { return FF.node('return', m[1]); } },
    { kind: LEAF, re: /^(?:break|exit\s+loop)\s*$/i,
      build: function () { return FF.node('break', 'break'); } },
    { kind: LEAF, re: /^(?:continue|next)\s*$/i,
      build: function () { return FF.node('continue', 'continue'); } },

    /* --- subroutine call (Predefined Process) --- */
    { kind: LEAF, re: /^(?:call|invoke|perform|execute)\s*$/i,
      build: function () { throw new Error('"call" requires a subroutine or function name'); } },
    { kind: LEAF, re: /^(?:call|invoke|perform|execute)\s+(.+)$/i,
      build: function (m) { return FF.node('call', m[1]); } },

    /* --- assignment / plain process (last resort) --- */
    { kind: LEAF, re: /^(?:set|let|assign|compute)\s*$/i,
      build: function () { throw new Error('"set" requires an assignment or expression'); } },
    { kind: LEAF, re: /^(?:set|let|assign|compute)\s+(.+)$/i,
      build: function (m) { return buildProcess(m[1]); } },
    { kind: LEAF, re: /^(.+)$/,
      build: function (m) { return buildProcess(m[1]); } }
  ];

  var SYMBOL_PREFIX = /^@([A-Za-z_][A-Za-z0-9_]*)\s*(.*)$/;
  var EMPTY_RULE = { kind: LEAF, build: function () { return FF.node('process', ''); } };

  function classify(tok) {
    var text = tok.text, override = null;

    var pm = text.match(SYMBOL_PREFIX);
    if (pm) {
      var sym = pm[1].toLowerCase();
      if (!FF.SYMBOLS[sym]) {
        throw new ParseError('Unknown symbol "@' + pm[1] + '". Pick one from the Symbols panel.', tok.line);
      }
      override = sym;
      text = pm[2].replace(/^:\s*/, '').trim();
      if (!text) return { rule: EMPTY_RULE, m: [''], symbol: override };
    }

    for (var i = 0; i < RULES.length; i++) {
      var m = text.match(RULES[i].re);
      if (m) return { rule: RULES[i], m: m, symbol: override };
    }
    return null;
  }

  /* ---------- stack-based block & indentation parser -------------------- */

  function labelOf(frame) {
    if (frame.kind === 'if') return frame.phase === 'else' ? 'else' : (frame.phase === 'elif' ? 'else if' : 'if');
    if (frame.kind === 'dowhile') return 'do';
    return frame.kind;
  }

  function closerMatches(closes, kind) {
    if (closes === kind) return true;
    if (closes === 'loop' && (kind === 'while' || kind === 'for' || kind === 'dowhile')) return true;
    return false;
  }

  function expectedCloserFor(frame) {
    if (frame.kind === 'if') return '"end if"';
    if (frame.kind === 'dowhile') return '"while <condition>" / "until <condition>"';
    return '"end ' + frame.kind + '"';
  }

  function findOpenFrame(frames, kind) {
    for (var k = frames.length - 1; k >= 1; k--) {
      if (frames[k].kind === kind) return frames[k];
    }
    return null;
  }

  function findCloserFrame(frames, closes) {
    for (var k = frames.length - 1; k >= 1; k--) {
      if (closerMatches(closes, frames[k].kind)) return frames[k];
    }
    return null;
  }

  function findFrameAtIndent(frames, indent) {
    for (var k = frames.length - 1; k >= 1; k--) {
      if (frames[k].indent === indent) return k;
    }
    return -1;
  }

  function findTargetIfForError(frames, tokIndent, maxIdx) {
    var limit = typeof maxIdx === 'number' ? maxIdx : frames.length - 1;
    var k;
    // Prefer an open unmatched IF strictly enclosing tokIndent (`indent < tokIndent`),
    // then any eligible open IF on the stack (preserving deeper unclosed IFs rather
    // than discarding them prematurely), then any open IF even with an ELSE branch.
    for (k = limit; k >= 1; k--) {
      if (frames[k].kind === 'if' && frames[k].phase !== 'else' && frames[k].indent < tokIndent) return frames[k];
    }
    for (k = limit; k >= 1; k--) {
      if (frames[k].kind === 'if' && frames[k].phase !== 'else') return frames[k];
    }
    for (k = limit; k >= 1; k--) {
      if (frames[k].kind === 'if') return frames[k];
    }
    return findOpenFrame(frames, 'if');
  }

  function findTargetCloserForError(frames, closes, tokIndent) {
    var k;
    for (k = frames.length - 1; k >= 1; k--) {
      if (closerMatches(closes, frames[k].kind) && frames[k].indent < tokIndent) return frames[k];
    }
    return findCloserFrame(frames, closes);
  }

  function validateAndPop(frames, errLine) {
    var frame = frames[frames.length - 1];
    if (frame.kind === 'dowhile' && !frame.closedByDoCloser) {
      throw new ParseError(
        '"do" block from line ' + frame.headLine + ' requires a closing "while <condition>" or "until <condition>" at indent ' +
        frame.indent + ' spaces',
        errLine || frame.headLine,
        frame.indent,
        errLine ? undefined : null
      );
    }
    if (!frame.targetBlock.length) {
      throw new ParseError(
        '"' + labelOf(frame) + '" on line ' + frame.branchLine +
        ' has an empty body — expected indented statements (greater than ' +
        frame.indent + ' spaces, e.g. ' + (frame.indent + TAB_WIDTH) + ' spaces)',
        frame.branchLine,
        frame.indent + TAB_WIDTH,
        frame.indent
      );
    }
    frames.pop();
  }

  function buildNode(hit, tok) {
    var node;
    try {
      node = hit.rule.build(hit.m);
    } catch (e) {
      throw new ParseError(e.message, tok.line);
    }
    if (node && hit.symbol) node.symbol = hit.symbol;
    if (node && node.srcLine === undefined) node.srcLine = tok.line;
    return node;
  }

  function parseTokens(toks) {
    var rootBlock = [];
    var frames = [{
      kind: 'root',
      indent: -1,
      bodyIndent: 0,
      headLine: 0,
      branchLine: 0,
      targetBlock: rootBlock
    }];

    for (var i = 0; i < toks.length; i++) {
      var tok = toks[i];
      var hit = classify(tok);
      if (!hit) throw new ParseError('Cannot understand this line', tok.line);

      var kind = hit.rule.kind;

      /* `while cond` / `until cond` without a colon acts as DO_CLOSER when
         aligned with an open `do` block, and as a standard `while` opener
         everywhere else (unless it is `until`, which requires a `do`). */
      if (kind === DO_CLOSER) {
        var doPreview = buildNode(hit, tok);
        var doIdx = findFrameAtIndent(frames, tok.indent);

        if (doIdx > 0 && frames[doIdx].kind === 'dowhile') {
          while (frames.length - 1 > doIdx) validateAndPop(frames, tok.line);
          var doFrame = frames[doIdx];
          if (!doFrame.targetBlock.length) {
            throw new ParseError(
              '"do" on line ' + doFrame.headLine + ' has an empty body — expected indented statements at indent ' +
              (doFrame.indent + TAB_WIDTH) + ' spaces',
              doFrame.headLine,
              doFrame.indent + TAB_WIDTH,
              tok.indent
            );
          }
          doFrame.node.text = doPreview.cond;
          doFrame.node.until = (doPreview.kw === 'until');
          doFrame.closedByDoCloser = true;
          frames.pop();
          continue;
        }

        if (doPreview.kw === 'until') {
          var openDo = findOpenFrame(frames, 'dowhile');
          if (openDo) {
            throw new ParseError(
              'Indentation error on "until" at line ' + tok.line + ': got ' + tok.indent +
              ' spaces, expected ' + openDo.indent + ' spaces to match "do" on line ' + openDo.headLine,
              tok.line,
              openDo.indent,
              tok.indent
            );
          }
          throw new ParseError(
            'Unmatched "until" on line ' + tok.line + ' — no open "do" / "repeat" block (expected at indent of matching "do")',
            tok.line,
            null,
            tok.indent
          );
        }

        // Bare `while cond` not closing a `do`: treat as an ordinary while opener.
        hit = {
          rule: {
            kind: OPENER, opens: 'while', label: 'while',
            build: function () { return FF.node('while', doPreview.cond); }
          },
          m: null,
          symbol: hit.symbol
        };
        kind = OPENER;
      }

      /* --- Explicit block closer (`end if`, `endif`, `fi`, `end while`, etc.) --- */
      if (kind === BLOCK_END) {
        var closes = hit.rule.closes;
        var endIdx = findFrameAtIndent(frames, tok.indent);
        if (endIdx > 0) {
          while (frames.length - 1 > endIdx) validateAndPop(frames, tok.line);
          var endTop = frames[endIdx];
          if (!closerMatches(closes, endTop.kind)) {
            throw new ParseError(
              'Unmatched "' + tok.text + '" on line ' + tok.line + ' — expected ' +
              expectedCloserFor(endTop) + ' at indent ' + endTop.indent + ' spaces to close "' +
              labelOf(endTop) + '" from line ' + endTop.headLine,
              tok.line,
              endTop.indent,
              tok.indent
            );
          }
          validateAndPop(frames, tok.line);
          continue;
        }

        var matchFrame = findTargetCloserForError(frames, closes, tok.indent);
        if (matchFrame) {
          throw new ParseError(
            'Indentation error on "' + tok.text + '" at line ' + tok.line + ': got ' + tok.indent +
            ' spaces, expected ' + matchFrame.indent + ' spaces to match "' +
            labelOf(matchFrame) + '" on line ' + matchFrame.headLine,
            tok.line,
            matchFrame.indent,
            tok.indent
          );
        }
        throw new ParseError(
          'Unmatched "' + tok.text + '" on line ' + tok.line + ' — no open "' +
          (closes === 'loop' ? 'while" / "for' : closes) + '" block to close',
          tok.line,
          null,
          tok.indent
        );
      }

      /* --- Conditional continuation (`else if` / `elif` / `else`) ---
         Match the target `if` frame on the stack BEFORE modifying/popping the
         stack so an enclosing or mis-aligned `if` is never prematurely lost. */
      if (kind === ELIF || kind === ELSE) {
        var kwName = kind === ELSE ? 'else' : 'else if';
        var ifIdx = findFrameAtIndent(frames, tok.indent);

        if (ifIdx > 0 && frames[ifIdx].kind === 'if') {
          while (frames.length - 1 > ifIdx) validateAndPop(frames, tok.line);
          var ifTop = frames[ifIdx];
          if (!ifTop.targetBlock.length) {
            throw new ParseError(
              '"' + labelOf(ifTop) + '" on line ' + ifTop.branchLine +
              ' has an empty body — expected indented statements (greater than ' +
              ifTop.indent + ' spaces, e.g. ' + (ifTop.indent + TAB_WIDTH) + ' spaces) before "' + kwName + '"',
              ifTop.branchLine,
              ifTop.indent + TAB_WIDTH,
              tok.indent
            );
          }
          if (ifTop.phase === 'else') {
            throw new ParseError(
              'Unexpected "' + kwName + '" on line ' + tok.line + ' — "if" from line ' +
              ifTop.headLine + ' already has an "else" branch at line ' + ifTop.branchLine +
              ' (indent ' + ifTop.indent + ' spaces)',
              tok.line,
              ifTop.indent,
              tok.indent
            );
          }

          if (kind === ELIF) {
            var elifNode = buildNode(hit, tok);
            ifTop.node['else'] = [elifNode];
            ifTop.node = elifNode;
            ifTop.targetBlock = elifNode.then;
            ifTop.phase = 'elif';
            ifTop.branchLine = tok.line;
            ifTop.bodyIndent = null;
          } else {
            ifTop.targetBlock = ifTop.node['else'];
            ifTop.phase = 'else';
            ifTop.branchLine = tok.line;
            ifTop.bodyIndent = null;
          }
          continue;
        }

        // Either an `if` is open at a different indent (misaligned ELIF/ELSE)
        // or no `if` is open on the stack at all.
        var openIf = findTargetIfForError(frames, tok.indent, ifIdx > 0 ? ifIdx - 1 : frames.length - 1);
        if (openIf) {
          throw new ParseError(
            'Indentation error on "' + kwName + '" at line ' + tok.line + ': got ' + tok.indent +
            ' spaces, expected ' + openIf.indent + ' spaces to match "if" on line ' + openIf.headLine,
            tok.line,
            openIf.indent,
            tok.indent
          );
        }
        throw new ParseError(
          'Unmatched "' + kwName + '" on line ' + tok.line + ' — no open "if" block (expected at indent of matching "if")',
          tok.line,
          null,
          tok.indent
        );
      }

      /* --- Same-level/dedented statement closes completed frames above `tok.indent` --- */
      while (frames.length > 1 &&
             (tok.indent < frames[frames.length - 1].indent ||
              (tok.indent === frames[frames.length - 1].indent && frames[frames.length - 1].targetBlock.length > 0))) {
        validateAndPop(frames, tok.line);
      }
      var top = frames[frames.length - 1];

      /* --- Enforce uniform indentation inside the active block --- */
      if (top.bodyIndent === null) {
        if (top.kind !== 'root' && tok.indent <= top.indent) {
          throw new ParseError(
            '"' + labelOf(top) + '" on line ' + top.branchLine + ' requires an indented body (expected > ' +
            top.indent + ' spaces, got ' + tok.indent + ' spaces on line ' + tok.line + ')',
            tok.line,
            top.indent + TAB_WIDTH,
            tok.indent
          );
        }
        top.bodyIndent = tok.indent;
      } else if (tok.indent !== top.bodyIndent) {
        throw new ParseError(
          'Indentation mismatch on line ' + tok.line + ': got ' + tok.indent +
          ' spaces, expected ' + top.bodyIndent + ' spaces' +
          (top.branchLine ? ' to match block opened on line ' + top.branchLine : ''),
          tok.line,
          top.bodyIndent,
          tok.indent
        );
      }

      /* --- Emit leaf or push new opener frame onto the stack --- */
      var stmtNode = buildNode(hit, tok);
      top.targetBlock.push(stmtNode);

      if (kind === OPENER) {
        frames.push({
          kind: hit.rule.opens,
          indent: tok.indent,
          bodyIndent: null,
          node: stmtNode,
          headLine: tok.line,
          branchLine: tok.line,
          phase: hit.rule.opens === 'if' ? 'then' : 'body',
          targetBlock: hit.rule.opens === 'if' ? stmtNode.then : stmtNode.body,
          closedByDoCloser: false
        });
      }
    }

    var eofLine = toks.length ? toks[toks.length - 1].line : 0;
    while (frames.length > 1) {
      validateAndPop(frames, eofLine);
    }

    return rootBlock;
  }

  /* ---------- public: code -> IR --------------------------------------- */
  FF.parseCode = function (text) {
    var toks = tokenize(text);
    if (!toks.length) return FF.normalize([]);
    return FF.normalize(parseTokens(toks));
  };

  /* ---------- public: algorithm -> IR ---------------------------------- */
  /* Strip "1." / "2.3." / "4)" step numbers but KEEP the leading whitespace,
     because indentation is what carries the nesting.                        */
  FF.stripNumbering = function (text) {
    return String(text || '').replace(/\r\n?/g, '\n').split('\n').map(function (line) {
      return line.replace(/^(\s*)(?:step\s+)?\d+(?:\.\d+)*(?:(?:\.(?!\d)|\))\s*|\s*:\s+)/i, '$1');
    }).join('\n');
  };

  FF.parseAlgorithm = function (text) {
    return FF.parseCode(FF.stripNumbering(text));
  };

})(window.FF);
