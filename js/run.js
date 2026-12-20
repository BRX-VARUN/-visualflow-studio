/* ===========================================================================
   run.js -- the engine behind the Run panel.

   Three things run here, and they do not share a path:

     pseudocode  walks the IR itself, one node at a time, so every step can be
                 recorded: which shape, which variables, how much output. That
                 is what makes the flowchart light up while the program runs.
     javascript  runs as written, after one `var` line for the names the
                 generator leaves undeclared and after the loop guard.
     python      is translated to JavaScript line for line (lang.js) and then
                 runs down the same road as javascript.

   Nothing here is asynchronous, and nothing suspends. Stepping is a *replay*:
   the run records a trace and the panel walks it afterwards. That keeps one
   promise -- a program either finishes or hits a limit -- and it is the only
   way to step at all, since user code cannot be paused mid-expression.

   Input is a queue. The Input box is read line by line; if the program asks
   for more than it was given, the browser's prompt() is asked, and if that is
   not there either the run stops with a plain sentence saying so.
   =========================================================================== */
(function (FF) {
  'use strict';

  var L = FF.lang;

  var CAPS = {
    steps: 400000,        // interpreter steps
    ms: 6000,             // wall clock
    out: 4000,            // output lines kept
    trace: 24000,         // recorded steps
    vars: 60              // names shown per step
  };
  FF.RUN_CAPS = CAPS;

  /* ------------------------------------------------------------------ io ---
     One sink for all three modes: output lines, and input pulled from the
     queue the panel filled in. */
  function makeIO(stdin, out, notes) {
    var queue = String(stdin == null ? '' : stdin).length
      ? String(stdin).replace(/\r\n?/g, '\n').replace(/\n$/, '').split('\n')
      : [];
    var asked = 0;
    return {
      print: function (s) {
        if (out.length < CAPS.out) out.push(String(s));
        else if (out.length === CAPS.out) out.push('… output stopped after ' + CAPS.out + ' lines');
      },
      input: function (prompt) {
        asked++;
        if (queue.length) return queue.shift();
        var p = (prompt == null ? '' : String(prompt)) || 'input';
        if (typeof window !== 'undefined' && typeof window.prompt === 'function') {
          /* A browser is allowed to refuse the dialog — automation, a sandboxed
             frame — and it refuses by throwing. That is still the Input box
             being empty, so say that rather than repeating Chrome's wording. */
          var v = null;
          try { v = window.prompt(p); } catch (e) { v = null; }
          if (v !== null) { notes.push('one value came from a pop-up — put it in the Input box to keep the run repeatable'); return v; }
        }
        throw new Error('the program asked for input ' + asked + ' time' + (asked === 1 ? '' : 's') +
                        ' and the Input box is empty');
      },
      left: function () { return queue.length; }
    };
  }
  /* ------------------------------------------------- pseudocode -> JS bits ---
     The text in an IR node is pseudocode, which is *nearly* a JavaScript
     expression. These are the differences worth closing: the words people
     write instead of operators, the symbols a textbook uses, and `=` meaning
     equality inside a condition. Strings are never touched — every rewrite
     goes through the masking scanner in lang.js. */
  var PW = {
    mod: '%', MOD: '%', Mod: '%',
    and: '&&', AND: '&&', And: '&&', or: '||', OR: '||', Or: '||',
    not: '!', NOT: '!', Not: '!',
    'true': 'true', TRUE: 'true', True: 'true',
    'false': 'false', FALSE: 'false', False: 'false',
    NULL: 'null', NIL: 'null', None: 'null', nil: 'null'
  };

  function jsify(src) {
    var s = String(src == null ? '' : src);
    s = s.replace(/[←⟵]/g, '=').replace(/:=/g, '=');
    s = s.replace(/≠/g, '!=').replace(/≤/g, '<=').replace(/≥/g, '>=')
         .replace(/×/g, '*').replace(/÷/g, '/').replace(/<>/g, '!=');
    s = L.binop(s, /\bdiv\b/gi, function (a, b) { return 'Math.trunc(' + a + ' / ' + b + ')'; }, false);
    s = L.binop(s, /\^/g, function (a, b) { return 'Math.pow(' + a + ', ' + b + ')'; }, false);
    s = L.swap(s, PW);
    return s;
  }

  /* A condition, where a single `=` means "is equal to". */
  function condOf(src) {
    var s = jsify(src), m = L.maskOf(s, false), out = '', i, p, q;
    for (i = 0; i < s.length; i++) {
      if (m.charAt(i) === '=') {
        p = i > 0 ? m.charAt(i - 1) : ' ';
        q = m.charAt(i + 1) || ' ';
        if (q !== '=' && !/[=!<>+\-*/%&|^]/.test(p)) { out += '=='; continue; }
      }
      out += s.charAt(i);
    }
    return out;
  }

  var F_RANGE = /^([A-Za-z_$][\w$]*)\s*=\s*([\s\S]+?)\s+(down\s*to|downto|to)\s+([\s\S]+?)(?:\s+step\s+([\s\S]+))?$/i;
  var F_IN = /^(?:each\s+)?([A-Za-z_$][\w$]*)\s+(?:in|of|from)\s+([\s\S]+)$/i;

  function forSpec(text) {
    var t = String(text == null ? '' : text).trim().replace(/\s*:\s*$/, ''), m;
    if ((m = F_RANGE.exec(t))) {
      return { kind: 'range', v: m[1], a: m[2], b: m[4], step: m[5] || '',
               down: /down/i.test(m[3]) };
    }
    if ((m = F_IN.exec(t))) return { kind: 'in', v: m[1], it: m[2] };
    return { kind: 'bad', text: t };
  }
  /* ------------------------------------------------------ the interpreter ---
     Walks the IR. Every node ticks: that is where the step budget is spent and
     where the trace entry is written, which is what the flowchart replays. */
  var BRK = { sig: 'break' }, CNT = { sig: 'continue' }, FIN = { sig: 'end' };

  function friendly(e, src) {
    if (e instanceof SyntaxError) return new Error('I cannot work out “' + src + '”');
    if (e instanceof Error) return e;
    return new Error(String(e));
  }

  function runIR(program, o) {
    var vars = L.vars(o.builtins), scope = L.scope(vars);
    var steps = 0, t0 = Date.now(), said = {}, ret;

    function snap() {
      var ks = Object.keys(vars), s = {}, i, v;
      for (i = 0; i < ks.length && i < CAPS.vars; i++) {
        v = vars[ks[i]];
        if (typeof v === 'function') continue;
        s[ks[i]] = L.repr(v);
      }
      return s;
    }

    function tick(n) {
      if (++steps > CAPS.steps) {
        throw blame(new Error('stopped after ' + CAPS.steps +
                              ' steps — a loop is probably not ending'), n);
      }
      if (!(steps & 511) && Date.now() - t0 > CAPS.ms) {
        throw blame(new Error('stopped after ' + (CAPS.ms / 1000) +
                              ' seconds — a loop is probably not ending'), n);
      }
      if (o.trace.length < CAPS.trace) {
        o.trace.push({ id: n.id, line: n.srcLine || 0, o: o.out.length, vars: snap() });
      }
    }

    function blame(e, n) {
      if (e === BRK || e === CNT || e === FIN) return e;
      if (e && e.ffNode === undefined) { e.ffNode = n.id; e.ffLine = n.srcLine || 0; }
      return e;
    }

    function ev(n, src, asCond) {
      var js = asCond ? condOf(src) : jsify(src);
      try { return L.expr(js)(scope); }
      catch (e) { throw blame(friendly(e, src), n); }
    }

    function num(v, n, src) {
      var x = Number(v);
      if (isNaN(x)) throw blame(new Error('“' + src + '” is ' + L.repr(v) + ', which is not a number'), n);
      return x;
    }
    function note(m) { if (!said[m]) { said[m] = 1; o.notes.push(m); } }

    /* Bare words with no operator in them are a *label*, not an expression:
       “Audit log”, “Merge streams”, the connector “A”. Half the symbol tour is
       made of them, so they are walked past instead of failing the run. */
    var WORDS = /^[A-Za-z_$][\w$]*(?:\s+[\w$]+)*$/;
    function wordy(s) { return WORDS.test(String(s == null ? '' : s).trim()); }

    /* Split on commas that are not inside brackets, so `Input a[i, j], b` is
       two targets rather than three. */
    function commas(src) {
      var m = L.maskOf(src, false), out = [], d = 0, at = 0, i, c;
      for (i = 0; i < m.length; i++) {
        c = m.charAt(i);
        if (c === '(' || c === '[' || c === '{') d++;
        else if (c === ')' || c === ']' || c === '}') d--;
        else if (!d && c === ',') { out.push(src.slice(at, i)); at = i + 1; }
      }
      out.push(src.slice(at));
      return out;
    }

    /* The target of an assignment, if the text is one: everything left of the
       first `=` that is not part of `==`, `<=`, `+=` and friends. */
    function lhsOf(src) {
      var m = L.maskOf(src, false), d = 0, i, c, p, q;
      for (i = 0; i < m.length; i++) {
        c = m.charAt(i);
        if (c === '(' || c === '[' || c === '{') { d++; continue; }
        if (c === ')' || c === ']' || c === '}') { d--; continue; }
        if (d || c !== '=') continue;
        q = m.charAt(i + 1);
        p = i ? m.charAt(i - 1) : ' ';
        if (q === '=' || /[=!<>]/.test(p)) continue;
        return src.slice(0, /[+\-*/%]/.test(p) ? i - 1 : i).trim();
      }
      return '';
    }

    /* `Input a[i]` and `Set a[i] = …` are how pseudocode builds a list, and the
       list is never declared first — so create it the moment it is indexed. */
    var LIST = /^([A-Za-z_$][\w$]*)\s*\[/;
    function vivify(target) {
      var m = LIST.exec(String(target == null ? '' : target).trim());
      if (m && !(m[1] in vars)) {
        vars[m[1]] = [];
        note('“' + m[1] + '” was indexed before it existed, so it starts as an empty list');
      }
    }

    /* Assign to whatever the user wrote as a target: a name, `a[i]`, `p.x`. The
       value travels on the *builtins* object, which Object.keys(vars) never
       lists, so it cannot leak into the Variables panel. */
    function put(n, target, v) {
      var t = jsify(target).trim();
      if (/^[A-Za-z_$][\w$]*$/.test(t)) { vars[t] = v; return; }
      vivify(t);
      o.builtins.__v = v;
      try { L.stmt(t + ' = __v')(scope); }
      catch (e) { throw blame(friendly(e, target), n); }
    }

    function block(b) { var i; for (i = 0; i < b.length; i++) exec(b[i]); }

    function doProcess(n) {
      var t = String(n.text || '').trim();
      if (!t) return;
      if (wordy(t)) { note('“' + t + '” reads as a label, so the run walked past it'); return; }
      vivify(lhsOf(t));
      try { L.stmt(jsify(t))(scope); }
      catch (e) { throw blame(friendly(e, t), n); }
    }
    /* `Input n`, `Input a, b`, `Input a[i]` — and `Manual input order id`,
       which is a phrase rather than a name, so it gets one. */
    function doInput(n) {
      var raw = String(n.text || '').trim();
      if (!raw) return;
      var parts = commas(raw), i, t, v, name;
      for (i = 0; i < parts.length; i++) {
        t = parts[i].trim();
        if (!t) continue;
        try { v = L.coerce(o.io.input(t)); }
        catch (e) { throw blame(e, n); }
        if (wordy(t) && /\s/.test(t)) {
          name = t.replace(/\s+/g, '_');
          note('“' + t + '” is a phrase, not a name — the value went into ' + name);
          vars[name] = v;
        } else {
          put(n, t, v);
        }
      }
    }

    /* An output node holds an argument list, exactly like print. Several bare
       words are a message; anything else is evaluated and joined with spaces. */
    function doOutput(n) {
      var t = String(n.text || '').trim(), f, v, parts = [], i;
      if (!t) { o.io.print(''); return; }
      if (wordy(t) && /\s/.test(t)) { o.io.print(t); return; }
      try { f = L.expr('[' + jsify(t) + ']'); }
      catch (e) {
        note('“' + t + '” is not something I can work out, so it printed as it stands');
        o.io.print(t);
        return;
      }
      try { v = f(scope); }
      catch (e) { throw blame(friendly(e, t), n); }
      for (i = 0; i < v.length; i++) parts.push(L.show(v[i]));
      o.io.print(parts.join(' '));
    }

    /* Pseudocode has no way to *define* a subroutine, so a call to something
       that was never defined is a diagram, not a mistake: say so once and walk
       on. A call to a builtin (`Call print("hi")`) really does run. */
    function doCall(n) {
      var t = String(n.text || '').trim(), m = /^([A-Za-z_$][\w$]*)/.exec(t);
      if (!t) return;
      if (!m || !(m[1] in vars)) {
        note('nothing here defines “' + (m ? m[1] : t) + '”, so the call was walked past');
        return;
      }
      try { L.stmt(jsify(/\(/.test(t) ? t : t + '()'))(scope); }
      catch (e) { throw blame(friendly(e, t), n); }
    }
    function doIf(n) {
      if (L.truthy(ev(n, n.text, true))) block(n.then || []);
      else block(n['else'] || []);
    }

    /* One pass of a loop body. false means `break` happened. */
    function pass(n) {
      try { block(n.body || []); }
      catch (e) { if (e === BRK) return false; if (e !== CNT) throw e; }
      return true;
    }

    function doWhile(n) {
      for (;;) {
        if (!L.truthy(ev(n, n.text, true))) return;
        if (!pass(n)) return;
        tick(n);                       // the condition is about to be re-tested
      }
    }

    /* Do/While and Do/Until are one node; `until` only flips the test. */
    function doDo(n) {
      var c;
      for (;;) {
        if (!pass(n)) return;
        tick(n);
        c = L.truthy(ev(n, n.text, true));
        if (n.until ? c : !c) return;
      }
    }

    function doFor(n) {
      var s = forSpec(n.text), i, xs, a, b, st, down;
      if (s.kind === 'bad') {
        throw blame(new Error('I cannot read the loop “' + s.text + '” — write it as ' +
                              '“For i = 1 to n:” or “For each x in items:”'), n);
      }
      if (s.kind === 'in') {
        xs = L.iter(ev(n, s.it));
        for (i = 0; i < xs.length; i++) {
          vars[s.v] = xs[i];
          if (!pass(n)) return;
          tick(n);
        }
        return;
      }
      a = num(ev(n, s.a), n, s.a);
      b = num(ev(n, s.b), n, s.b);
      st = s.step ? num(ev(n, s.step), n, s.step) : 1;
      if (!st) throw blame(new Error('a step of 0 would never finish'), n);
      down = s.down || st < 0;                    // “down to”, or a negative step
      st = Math.abs(st) * (down ? -1 : 1);
      for (i = a; down ? i >= b : i <= b; i += st) {
        vars[s.v] = i;
        if (!pass(n)) return;
        tick(n);
      }
    }
    function exec(n) {
      tick(n);
      switch (n.type) {
        case 'start': case 'comment': return;
        case 'end': throw FIN;
        case 'input': return doInput(n);
        case 'output': return doOutput(n);
        case 'call': return doCall(n);
        case 'if': return doIf(n);
        case 'while': return doWhile(n);
        case 'for': return doFor(n);
        case 'dowhile': return doDo(n);
        case 'break': throw BRK;
        case 'continue': throw CNT;
        case 'return':
          ret = String(n.text || '').trim() ? ev(n, n.text) : undefined;
          throw FIN;
      }
      return doProcess(n);            // process, and any type added later
    }

    try {
      block(program || []);
    } catch (e) {
      if (e === BRK) note('“Break” with no loop around it ended the run');
      else if (e === CNT) note('“Continue” with no loop around it ended the run');
      else if (e !== FIN) throw e;
    } finally {
      o.vars = snap();          // an error still leaves something worth showing
    }
    if (ret !== undefined) note('the program returned ' + L.repr(ret));
    return o.vars;
  }
  /* --------------------------------------------- source mode: line marks ---
     JavaScript and Python run as text, so the trace has to come from the text:
     `__at(N);` in front of each statement. Three things keep that honest.

     It is only ever spliced at a *statement* position — after the braces a line
     closes, never inside brackets (that would be an expression), never in a
     class body, never before a line that continues the one above it, and never
     before the keyword half of a split construct (`else`, `catch`, the `while`
     of a do-while).

     It adds no newline, so line 12 is still line 12.

     And the rewrite is compiled before it is used: if it will not build, the
     run goes ahead without stepping rather than refusing to run.
     --------------------------------------------------------------------- */
  var CONT = /^[)\]},.?:+*/%&|^=<>!-]/;
  var TAIL = /^(?:else|catch|finally|case|default)\b/;
  var CLS = /\bclass\b[^{}]*$/;

  function marks(code) {
    var src = String(code).split('\n');
    var mask = L.maskOf(String(code), false).split('\n');
    var st = [], out = [], q = 0, i, k, n, c, m, pos, rest, closed, open, top, ok;

    for (i = 0; i < src.length; i++) {
      m = mask[i] == null ? '' : mask[i];
      n = m.length;
      k = 0;
      closed = false;
      open = !q;                                  // a line inside a string is text
      if (open) {
        while (k < n && /\s/.test(m.charAt(k))) k++;
        while (k < n && m.charAt(k) === '}') {     // blocks that end on this line
          st.pop(); closed = true; k++;
          while (k < n && /\s/.test(m.charAt(k))) k++;
        }
      }
      pos = k;
      rest = open ? m.slice(k) : '';
      top = st.length ? st[st.length - 1] : null;
      ok = !!rest.trim() &&
           (!top || (top.ch === '{' && !top.cls)) &&
           !CONT.test(rest) && !TAIL.test(rest) &&
           !(closed && /^(?:while|do)\b/.test(rest));

      for (; k < n; k++) {                        // keep the stack honest
        c = m.charAt(k);
        if (q) { if (c === String.fromCharCode(q)) q = 0; continue; }
        if (c === '"' || c === "'" || c === '`') { q = c.charCodeAt(0); continue; }
        if (c === '{') st.push({ ch: '{', cls: CLS.test(m.slice(0, k)) });
        else if (c === '(' || c === '[') st.push({ ch: c, cls: false });
        else if (c === '}' || c === ')' || c === ']') st.pop();
      }
      out.push(ok ? src[i].slice(0, pos) + '__at(' + (i + 1) + '); ' + src[i].slice(pos)
                  : src[i]);
    }

    var joined = out.join('\n');
    try { new Function('__at', joined); }
    catch (e) {
      try { new Function(String(code)); }
      catch (e2) { return { code: String(code) }; }   // the source itself is broken
      return { code: String(code), failed: true };    // only the marks are
    }
    return { code: joined, marked: true };
  }
  /* ------------------------------------------------- javascript / python ---
     Source runs as written. Everything the runner adds sits on two lines of
     its own — one in front, one behind — so a stack trace maps back onto the
     user's line numbers by subtracting exactly one.

     Worth saying out loud: this is `new Function`, in the page, not a sandbox.
     The name list shadows document/window/fetch and friends, which prevents an
     accident, not an attack. It is the same trust you extend to a script you
     wrote and ran yourself.
     --------------------------------------------------------------------- */
  var BAD_PARAM = /^(?:arguments|eval|let|static|yield|await|enum|implements|interface|package|private|protected|public)$/;
  var IDENT = /^[A-Za-z_$][\w$]*$/;

  /* `typeof` first, so a name that only exists inside a function reads as
     undefined here instead of throwing on the way out. */
  function snapList(names) {
    var parts = [], i, nm;
    for (i = 0; i < names.length && parts.length < CAPS.vars; i++) {
      nm = names[i];
      if (!IDENT.test(nm)) continue;
      parts.push(nm + ': typeof ' + nm + ' === "undefined" ? undefined : ' + nm);
    }
    return parts.join(', ');
  }

  function reprs(obj) {
    var out = {}, ks = obj ? Object.keys(obj) : [], i, v;
    for (i = 0; i < ks.length; i++) {
      v = obj[ks[i]];
      if (v === undefined || typeof v === 'function') continue;
      out[ks[i]] = L.repr(v);
    }
    return out;
  }

  function bagOf(o, extra) {
    var bag = {}, G = L.jsGlobals(o.io), k;
    for (k in o.builtins) if (IDENT.test(k) && !BAD_PARAM.test(k)) bag[k] = o.builtins[k];
    for (k in G) if (IDENT.test(k) && !BAD_PARAM.test(k)) bag[k] = G[k];
    for (k in extra) bag[k] = extra[k];
    return bag;
  }
  function runSrc(text, mode, o) {
    var code = String(text == null ? '' : text), py = mode === 'python', tr = null, i;

    if (py) {
      tr = L.py2js(code);
      code = tr.code;
      o.js = code;
      for (i = 0; i < tr.notes.length; i++) o.notes.push(tr.notes[i]);
    }

    var mk = marks(code);
    if (mk.failed) o.notes.push('stepping is off for this run — the line marks would not compile');
    var g = L.guard(mk.code);
    if (g.failed) o.notes.push('the runaway-loop guard is off for this run');

    var prep = L.jsPrep(code);
    var names = py ? tr.vars : prep.vars;
    var steps = 0, t0 = Date.now(), line = 0, saved = null;

    function tick() {
      if (++steps > CAPS.steps) {
        throw new Error('stopped after ' + CAPS.steps + ' steps — a loop is probably not ending');
      }
      if (!(steps & 511) && Date.now() - t0 > CAPS.ms) {
        throw new Error('stopped after ' + (CAPS.ms / 1000) + ' seconds — a loop is probably not ending');
      }
    }

    function at(n) {
      line = n;
      tick();
      if (o.trace.length < CAPS.trace) o.trace.push({ id: null, line: n, o: o.out.length });
    }

    var bag = bagOf(o, { __tick: tick, __at: at, __save: function (v) { saved = v; } });
    var keys = Object.keys(bag), args = [];
    for (i = 0; i < keys.length; i++) args.push(bag[keys[i]]);

    /* One line in front, one behind. The `finally` is what lets the Variables
       panel still have something to show after an error. */
    var head = '"use strict"; ' + (prep.prelude || '') + ' try {';
    var tail = '\n} finally { __save({' + snapList(names) + '}); }';
    var fn;
    try {
      fn = new Function(keys.join(','), head + '\n' + g.code + tail);
    } catch (e) {
      if (!(e instanceof SyntaxError)) throw e;
      var h = L.syntaxHint(code), se = new Error(h ? h.why : e.message);
      se.ffLine = h ? h.line : 0;
      throw se;
    }

    try {
      fn.apply(null, args);
    } catch (e) {
      var er = (e instanceof Error) ? e : new Error(L.errText(e));
      if (er.ffLine === undefined) er.ffLine = L.errLine(er, 1) || line;
      if (e && e.ffExit) er.ffExit = e.ffExit;
      o.vars = reprs(saved);
      throw er;
    }
    o.vars = reprs(saved);
    /* One last entry, so the scrubber can land on "the program is over".
       Every other entry is the state as a line is ENTERED — both the output
       count and the variables are read before that line runs — so without this
       the final step would sit on the line that prints and truthfully report
       that nothing had printed yet. The pseudocode road gets this for free
       from its End node; source code has no line after the last one. */
    if (o.trace.length && o.trace.length < CAPS.trace) {
      o.trace.push({ id: null, line: line, o: o.out.length, vars: o.vars });
    }
    return o.vars;
  }
  /* ---------------------------------------------------------------- run ---
     One call, one result object, nothing asynchronous. The panel gets output,
     a trace to step through, the variables at the end, an error with a line
     number if there was one, and any notes the run wants to admit to.

       FF.run({ mode:'pseudocode'|'javascript'|'python',
                program: IR,        // pseudocode
                code: '…',          // javascript / python
                stdin: '…' })       // the Input box, one value per line
     --------------------------------------------------------------------- */
  function uniq(a) {
    var out = [], i;
    for (i = 0; i < a.length; i++) if (out.indexOf(a[i]) < 0) out.push(a[i]);
    return out;
  }

  FF.run = function (opts) {
    var q = opts || {};
    var mode = q.mode === 'javascript' || q.mode === 'python' ? q.mode : 'pseudocode';
    var out = [], notes = [], trace = [];
    var io = makeIO(q.stdin, out, notes);
    var o = { out: out, notes: notes, trace: trace, io: io, vars: {}, js: '',
              builtins: L.builtins(io) };
    var t0 = Date.now(), res = {
      ok: true, mode: mode, out: out, trace: trace, vars: {}, notes: notes,
      error: null, js: '', ms: 0
    };

    try {
      if (mode === 'pseudocode') runIR(q.program || [], o);
      else runSrc(q.code || '', mode, o);
    } catch (e) {
      if (e && e.ffExit) {
        notes.push('the program stopped itself' +
                   (e.ffExit.code ? ' (exit ' + e.ffExit.code + ')' : ''));
      } else {
        res.ok = false;
        res.error = {
          msg: L.errText(e),
          line: (e && e.ffLine) || 0,
          id: (e && e.ffNode) || null
        };
      }
    }

    if (io.left()) {
      notes.push(io.left() + ' input line' + (io.left() === 1 ? '' : 's') + ' went unused');
    }
    res.vars = o.vars || {};
    res.js = o.js || '';
    res.notes = uniq(notes);
    res.ms = Date.now() - t0;
    return res;
  };
})(window.FF = window.FF || {});
