/* ==========================================================================
   editor.js — the comforts that make a textarea feel like an editor
   --------------------------------------------------------------------------
   Attaches to the Code tab's <textarea> and gives it:

     · a coloured mirror behind the text, scrolled in lock-step
     · bracket matching (the pair under the caret lights up)
     · Ctrl+/ to comment or uncomment the selected lines
     · auto-closing brackets and quotes, and Backspace that removes both
     · Alt+↑/↓ to move lines, Ctrl+D to duplicate one
     · Ctrl+Enter to run
     · row highlights the run panel drives: the current step, the failing line

   Two rules hold the whole thing together. First, every text change goes
   through execCommand('insertText') so the browser's own undo stack survives —
   assigning to .value would throw it away, and an editor you cannot Ctrl+Z is
   not an editor. Second, anything that has to know code from text asks
   FF.highlight.mask(), never a regex on the raw line, so a bracket or a `#`
   inside a string is invisible to it.

   This file does NOT listen for 'input'. The host does: app.js repaints the
   mirror from the same function that renumbers the gutter, so every path that
   changes the text — typing, an example, a loaded file, a flowchart edit — is
   covered once, and a keystroke costs one scan of the file instead of two.

   Tab, Shift+Tab and Enter live in app.js's wireEditor because the Algorithm
   tab needs them too. This file adds the rest, and only to the Code tab.
   ========================================================================== */

(function (FF) {
  'use strict';

  var Ed = {};
  FF.editor = Ed;

  /* Past this many characters the per-keystroke rescan stops being free, so
     colour and matching switch off and the mirror shows plain text. */
  var CAP = 120000;

  var OPEN = '([{', CLOSE = ')]}', BRACKETS = '([{)]}';
  var CLOSER = { '(': ')', '[': ']', '{': '}', '"': '"', "'": "'", '`': '`' };
  /* Auto-close only when what follows cannot be the start of an operand —
     otherwise typing `(` in front of an existing word buries it in a pair. */
  var FREE = /^[\s)\]}>,;:.+\-*\/%&|^!=?]|^$/;
  var COMMENT = { pseudocode: '#', javascript: '//', python: '#' };

  /* ---------- text edits that keep undo alive ---------------------------- */

  function edit(ta, from, to, text, a, b) {
    var ok = false, v;
    ta.focus();
    ta.setSelectionRange(from, to);
    try {
      ok = text === '' ? document.execCommand('delete')
                       : document.execCommand('insertText', false, text);
    } catch (e) { ok = false; }
    if (!ok) {
      v = ta.value;
      ta.value = v.slice(0, from) + text + v.slice(to);
    }
    if (a != null) ta.setSelectionRange(a, b == null ? a : b);
    if (!ok) ta.dispatchEvent(new Event('input'));
  }

  /* The full lines the selection touches. `to` stops before the last newline. */
  function lineBounds(v, a, b) {
    var from = v.lastIndexOf('\n', a - 1) + 1;
    var to = v.indexOf('\n', b);
    return { from: from, to: to < 0 ? v.length : to };
  }

  /* ---------- bracket matching ------------------------------------------ */

  /* Scan the MASK, so brackets inside strings and comments do not exist. */
  function matchAt(mask, pos) {
    var c = mask.charAt(pos), k = OPEN.indexOf(c), dir, want, depth = 0, i, d;
    if (k >= 0) { dir = 1; want = CLOSE.charAt(k); }
    else {
      k = CLOSE.indexOf(c);
      if (k < 0) return -1;
      dir = -1; want = OPEN.charAt(k);
    }
    for (i = pos; i >= 0 && i < mask.length; i += dir) {
      d = mask.charAt(i);
      if (d === c) depth++;
      else if (d === want && !--depth) return i;
    }
    return -1;
  }

  /* Prefer the bracket just behind the caret — that is the one you typed. */
  function pairAt(mask, pos) {
    var b;
    if (pos > 0 && BRACKETS.indexOf(mask.charAt(pos - 1)) >= 0) {
      b = matchAt(mask, pos - 1);
      if (b >= 0) return [pos - 1, b];
    }
    if (BRACKETS.indexOf(mask.charAt(pos)) >= 0) {
      b = matchAt(mask, pos);
      if (b >= 0) return [pos, b];
    }
    return [];
  }

  /* ---------- line-level editing ---------------------------------------- */

  function toggleComment(ta, mode) {
    var v = ta.value, tok = COMMENT[mode] || '#';
    var lb = lineBounds(v, ta.selectionStart, ta.selectionEnd);
    var lines = v.slice(lb.from, lb.to).split('\n');
    var live = lines.filter(function (l) { return l.trim(); });
    if (!live.length) return;

    var off = Infinity;
    live.forEach(function (l) { off = Math.min(off, l.match(/^ */)[0].length); });
    var all = live.every(function (l) { return l.replace(/^\s*/, '').indexOf(tok) === 0; });

    var out = lines.map(function (l) {
      if (!l.trim()) return l;
      if (all) {
        var m = /^(\s*)(.*)$/.exec(l);
        return m[1] + m[2].slice(tok.length).replace(/^ /, '');
      }
      return l.slice(0, off) + tok + ' ' + l.slice(off);
    }).join('\n');

    edit(ta, lb.from, lb.to, out, lb.from, lb.from + out.length);
  }

  function moveLines(ta, dir) {
    var v = ta.value, a = ta.selectionStart, b = ta.selectionEnd;
    var lb = lineBounds(v, a, b), chunk = v.slice(lb.from, lb.to), ps, pe, shift;

    if (dir < 0) {
      if (!lb.from) return;
      ps = v.lastIndexOf('\n', lb.from - 2) + 1;
      shift = lb.from - ps;
      edit(ta, ps, lb.to, chunk + '\n' + v.slice(ps, lb.from - 1), a - shift, b - shift);
    } else {
      if (lb.to >= v.length) return;
      pe = v.indexOf('\n', lb.to + 1);
      if (pe < 0) pe = v.length;
      shift = pe - lb.to;
      edit(ta, lb.from, pe, v.slice(lb.to + 1, pe) + '\n' + chunk, a + shift, b + shift);
    }
  }

  function dupLine(ta) {
    var v = ta.value, a = ta.selectionStart, b = ta.selectionEnd;
    var lb = lineBounds(v, a, b), chunk = v.slice(lb.from, lb.to);
    var shift = chunk.length + 1;
    edit(ta, lb.from, lb.from, chunk + '\n', a + shift, b + shift);
  }

  /* ---------- attach ----------------------------------------------------- */

  /* o = {ta, layer, gutter, mode: fn -> 'pseudocode'|…, run: fn, changed: fn} */
  Ed.attach = function (o) {
    var ta = o.ta, layer = o.layer;
    var rows = { 'is-step': 0, 'is-bad': 0 };
    var shown = null;               // marks currently painted, to skip no-ops
    var plain = false;

    function lineH() {
      return parseFloat(getComputedStyle(ta).lineHeight) || 21;
    }

    function rowClass(cls, line) {
      var kids = layer.children, i;
      for (i = 0; i < kids.length; i++) kids[i].classList.remove(cls);
      if (line >= 1 && line <= kids.length) kids[line - 1].classList.add(cls);
    }

    function sync() {
      layer.scrollTop = ta.scrollTop;
      layer.scrollLeft = ta.scrollLeft;
    }

    function paint(marks) {
      var text = ta.value;
      plain = text.length > CAP;
      layer.innerHTML = plain
        ? '<span class="ln">' + text.replace(/&/g, '&amp;').replace(/</g, '&lt;')
              .split('\n').join('</span><span class="ln">') + '</span>'
        : FF.highlight.html(text, o.mode(), marks);
      shown = marks && marks.length ? marks.join(',') : '';
      rowClass('is-step', rows['is-step']);
      rowClass('is-bad', rows['is-bad']);
      sync();
    }

    /* The bracket pair under the caret right now, or none if there is a
       selection or the file is too big to rescan per keystroke. */
    function marksNow() {
      if (plain || ta.selectionStart !== ta.selectionEnd) return [];
      return pairAt(FF.highlight.mask(ta.value, o.mode()), ta.selectionStart);
    }

    /* Caret moved: repaint only if the matched pair actually changed. */
    function caret() {
      if (plain) return;
      var marks = marksNow();
      var key = marks.length ? marks.join(',') : '';
      if (key !== shown) paint(marks);
    }

    /* There is deliberately NO 'input' listener here. The host owns "the text
       changed" — app.js repaints from the same place it renumbers the gutter —
       so a keystroke costs one scan of the file rather than two. */
    ta.addEventListener('scroll', sync);
    ta.addEventListener('click', caret);
    ta.addEventListener('keyup', function (e) {
      if (e.key && e.key.indexOf('Arrow') === 0) caret();
      else if (e.key === 'Home' || e.key === 'End' || e.key === 'PageUp' ||
               e.key === 'PageDown') caret();
    });

    /* Returns true when it consumed the key, so the wrapper below can settle the
       bracket highlight: execCommand fires 'input' — and therefore the host's
       repaint — BEFORE edit() puts the selection where it belongs. */
    function keys(e) {
      var v = ta.value, a = ta.selectionStart, b = ta.selectionEnd, c = e.key;
      var mod = e.ctrlKey || e.metaKey;

      if (mod && c === 'Enter') { e.preventDefault(); if (o.run) o.run(); return false; }
      if (mod && (c === '/' || c === '?')) { e.preventDefault(); toggleComment(ta, o.mode()); return true; }
      if (mod && (c === 'd' || c === 'D') && !e.shiftKey) { e.preventDefault(); dupLine(ta); return true; }
      if (e.altKey && (c === 'ArrowUp' || c === 'ArrowDown')) {
        e.preventDefault();
        moveLines(ta, c === 'ArrowUp' ? -1 : 1);
        return true;
      }
      if (mod || e.altKey) return false;

      /* wrap a selection, or open a pair */
      if (CLOSER[c]) {
        if (a !== b) {
          e.preventDefault();
          edit(ta, a, b, c + v.slice(a, b) + CLOSER[c], a + 1, b + 1);
          return true;
        }
        /* A quote right after a word is an apostrophe or a closing quote. */
        if (CLOSER[c] === c && /[\w$]/.test(v.charAt(a - 1))) return false;
        if (!FREE.test(v.slice(a, a + 1))) return false;
        e.preventDefault();
        edit(ta, a, a, c + CLOSER[c], a + 1);
        return true;
      }

      /* typing the closer that is already there: step over it */
      if (a === b && ')]}"\'`'.indexOf(c) >= 0 && v.charAt(a) === c) {
        e.preventDefault();
        ta.setSelectionRange(a + 1, a + 1);
        return true;
      }

      /* Backspace inside an empty pair takes both halves */
      if (c === 'Backspace' && a === b && a > 0 &&
          CLOSER[v.charAt(a - 1)] === v.charAt(a)) {
        e.preventDefault();
        edit(ta, a - 1, a + 1, '', a - 1);
        return true;
      }
      return false;
    }

    ta.addEventListener('keydown', function (e) { if (keys(e)) caret(); });

    var handle = {
      /* "the text changed" — recompute the pair from where the caret is now. */
      paint: function () { paint(marksNow()); },
      caret: caret,
      /* the run panel's row highlights */
      row: function (cls, line) {
        rows[cls] = line || 0;
        rowClass(cls, rows[cls]);
      },
      reveal: function (line) {
        var h = lineH(), top = (line - 1) * h, view = ta.clientHeight;
        if (top < ta.scrollTop || top + h > ta.scrollTop + view) {
          ta.scrollTop = Math.max(0, top - view / 2 + h);
          sync();
        }
      }
    };
    paint(marksNow());
    return handle;
  };

})(window.FF = window.FF || {});
