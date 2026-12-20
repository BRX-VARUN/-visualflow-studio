/* ==========================================================================
   lang.js — the language layer under the Run panel
   --------------------------------------------------------------------------
   Four jobs, all DOM-free so the lot can be exercised from node:

     1. A scope object that behaves like a running program's variable table,
        and a cached compiler that evaluates one expression or one statement
        inside it. That is what the pseudocode interpreter in run.js steps.
     2. A builtin library — print / input / len / range / str / … — small
        enough to read in one sitting and shared by all three run modes.
     3. A line-preserving Python -> JavaScript translation, because the
        runtime is the browser's own engine (nothing to download, works from
        file://) and Python still has to run.
     4. The error plumbing: where a thrown error happened in *your* source,
        and a best guess at where a syntax error is, since the engine will not
        say.

   The one rule that shapes all of part 3: a translated line stays on its own
   line. Nothing in py2js emits a newline, so an error on JavaScript line 12
   is Python line 12, and the gutter can mark it.
   ========================================================================== */
(function (FF) {
  'use strict';

  var L = {};
  FF.lang = L;

  /* -------------------------------------------------------- line numbers ---
     `new Function(body)` compiles the body inside a wrapper of its own, so a
     stack trace reports lines shifted by however tall that wrapper is — two
     lines in V8 today, but that is an implementation detail, not a promise.
     So measure it instead of hardcoding it: compile a probe whose throw sits
     on a line we chose, and subtract.
     --------------------------------------------------------------------- */
  var OFF = null;

  function probe() {
    if (OFF !== null) return OFF;
    OFF = 2;
    try {
      new Function('\n\n\nthrow new Error("ffprobe")')();
    } catch (e) {
      var m = /<anonymous>:(\d+):/.exec(String((e && e.stack) || ''));
      if (m) OFF = Number(m[1]) - 4;          // the throw is body line 4
    }
    return OFF;
  }
  L.probe = probe;
  /* Map a thrown error back onto a line of the user's own source. `delta` is
     how many lines the runner prepended to it. 0 when the stack says nothing,
     which happens for anything thrown from inside a builtin. */
  L.errLine = function (err, delta) {
    var st = String((err && err.stack) || '');
    var m = /<anonymous>:(\d+):/.exec(st);
    if (!m) return 0;
    var n = Number(m[1]) - probe() - (delta || 0);
    return n > 0 ? n : 0;
  };

  /* A one-line summary of a thrown value, whatever it is. User code can throw
     a string, a number or nothing at all. */
  L.errText = function (err) {
    if (err instanceof Error) {
      return (err.name === 'Error' ? '' : err.name + ': ') + err.message;
    }
    if (err === undefined) return 'threw undefined';
    try { return String(err); } catch (e) { return 'threw something unprintable'; }
  };

  /* ------------------------------------------------------------ scanning ---
     Every rewrite below has to tell code from text. One scanner does it: walk
     the characters once, and hand back a same-length copy with the inside of
     every string and comment blanked out. Search that, splice the original.
     --------------------------------------------------------------------- */
  function maskOf(text, py) {
    var s = String(text), out = '', i = 0, n = s.length, q = 0, c, d;
    while (i < n) {
      c = s.charAt(i);
      if (q) {                                          // inside a string
        if (c === '\\' && i + 1 < n) { out += '  '; i += 2; continue; }
        if (c === String.fromCharCode(q)) { out += c; q = 0; i++; continue; }
        out += (c === '\n' ? '\n' : ' ');
        i++;
        continue;
      }
      d = s.charAt(i + 1);
      if (py && c === '#') { while (i < n && s.charAt(i) !== '\n') { out += ' '; i++; } continue; }
      if (!py && c === '/' && d === '/') { while (i < n && s.charAt(i) !== '\n') { out += ' '; i++; } continue; }
      if (!py && c === '/' && d === '*') {
        while (i < n && !(s.charAt(i) === '*' && s.charAt(i + 1) === '/')) { out += (s.charAt(i) === '\n' ? '\n' : ' '); i++; }
        out += '  '; i += 2; continue;
      }
      if (c === '"' || c === "'" || c === '`') { q = c.charCodeAt(0); out += c; i++; continue; }
      out += c; i++;
    }
    return out;
  }
  L.maskOf = maskOf;
  /* ------------------------------------------------------- syntax errors ---
     A SyntaxError out of `new Function` carries a message and no position at
     all — the engine compiled a string, not a file. Since "SyntaxError:
     Unexpected token" with no line is close to useless, guess: first the
     bracket that never closes (that is the real answer most of the time),
     then, failing that, the first line that will not compile on its own.
     --------------------------------------------------------------------- */
  var PAIR = { ')': '(', ']': '[', '}': '{' };

  function bracketHint(code) {
    var m = maskOf(code, false), stack = [], line = 1, i, c;
    for (i = 0; i < m.length; i++) {
      c = m.charAt(i);
      if (c === '\n') { line++; continue; }
      if (c === '(' || c === '[' || c === '{') { stack.push({ c: c, line: line }); continue; }
      if (PAIR[c]) {
        if (!stack.length) return { line: line, why: 'a stray "' + c + '"' };
        var top = stack.pop();
        if (top.c !== PAIR[c]) return { line: line, why: '"' + c + '" closes a "' + top.c + '" opened on line ' + top.line };
      }
    }
    if (stack.length) {
      var open = stack[stack.length - 1];
      return { line: open.line, why: 'this "' + open.c + '" is never closed' };
    }
    return null;
  }

  /* A line that fails to compile alone is only evidence if it is meant to be a
     whole statement — a block opener, a lone `else`, a chained `.then(` or an
     unterminated argument list all fail in isolation and are perfectly fine in
     place. */
  var FRAGMENT = /(?:[-+*/%,=<>!&|?:([{.]|\b(?:else|try|do|case|default|return|typeof|new|in|of|await)\s*)$/;
  var OPENS_BLOCK = /^\s*(?:\}|else\b|catch\b|finally\b|case\b|default\b)/;

  function lineHint(code) {
    var lines = String(code).split('\n'), i, t;
    for (i = 0; i < lines.length; i++) {
      t = lines[i].replace(/\/\/.*$/, '').trim();
      if (!t || OPENS_BLOCK.test(lines[i]) || FRAGMENT.test(t)) continue;
      if (/^[)\]}]+;?$/.test(t)) continue;
      try { new Function(t); } catch (e) {
        if (e instanceof SyntaxError) return { line: i + 1, why: e.message };
      }
    }
    return null;
  }

  L.syntaxHint = function (code) { return bracketHint(code) || lineHint(code); };
  /* --------------------------------------------------------------- scope ---
     A `new Function` body is sloppy mode, which is the only reason `with` is
     available at all — and `with` over a Proxy whose `has` always answers yes
     is the one way to route *every* bare name in a snippet through an object
     we own. That is what turns a typo into "conut is not defined" instead of a
     silent undefined, and what fills the Variables panel.

     Two details are load bearing. `get` must answer for symbols without
     throwing, because `with` reads Symbol.unscopables off the scope object
     before every single lookup. And the vars object is created with the
     builtins as its *prototype*, so `k in t` finds `print` while
     Object.keys() still lists only what the program itself has set.
     --------------------------------------------------------------------- */
  L.vars = function (builtins) { return Object.create(builtins || null); };

  L.scope = function (vars) {
    if (typeof Proxy !== 'function') return vars;   // no Proxy: no typo checks
    return new Proxy(vars, {
      has: function () { return true; },
      get: function (t, k) {
        if (typeof k !== 'string') return undefined;
        if (k in t) return t[k];
        throw new ReferenceError(k + ' is not defined');
      },
      set: function (t, k, v) { t[k] = v; return true; },
      deleteProperty: function (t, k) { delete t[k]; return true; }
    });
  };

  /* Compiling is the expensive half of stepping a loop, and a loop runs the
     same handful of strings thousands of times, so keep them. */
  var CACHE = {}, CACHE_N = 0;

  function cached(key, make) {
    if (CACHE[key]) return CACHE[key];
    if (CACHE_N > 3000) { CACHE = {}; CACHE_N = 0; }
    CACHE_N++;
    return (CACHE[key] = make());
  }

  /* The `\n` before the closing paren matters: without it a trailing `# note`
     or `// note` swallows it and every commented line becomes a syntax error. */
  L.expr = function (src) {
    return cached('e:' + src, function () {
      return new Function('__s', 'with (__s) { return (' + src + '\n); }');
    });
  };

  L.stmt = function (src) {
    return cached('s:' + src, function () {
      return new Function('__s', 'with (__s) { ' + src + '\n; }');
    });
  };
  /* An empty list is false in every language people write pseudocode in
     except JavaScript, and `While queue:` is a normal thing to write. */
  L.truthy = function (v) {
    if (Array.isArray(v)) return v.length > 0;
    if (v instanceof Map || v instanceof Set) return v.size > 0;
    return !!v;
  };

  /* ------------------------------------------------------------- display ---
     One formatter for the console, the Variables panel and `print`. Depth and
     width limited, and cycle safe, because a run that prints a linked list
     should not lock the tab.
     --------------------------------------------------------------------- */
  function fmt(v, depth, seen) {
    if (v === null) return 'null';
    if (v === undefined) return 'undefined';
    var t = typeof v, i, parts, ks;
    if (t === 'number' || t === 'boolean' || t === 'bigint') return String(v);
    if (t === 'string') return depth ? JSON.stringify(v) : v;
    if (t === 'function') return '<function ' + (v.name || 'anonymous') + '>';
    if (t === 'symbol') return String(v);
    if (v instanceof Error) return v.name + ': ' + v.message;
    if (seen.indexOf(v) >= 0) return '<circular>';
    if (depth > 3) return Array.isArray(v) ? '[…]' : '{…}';
    seen.push(v);
    var out;
    if (Array.isArray(v)) {
      parts = [];
      for (i = 0; i < v.length && i < 50; i++) parts.push(fmt(v[i], depth + 1, seen));
      if (v.length > 50) parts.push('… ' + (v.length - 50) + ' more');
      out = '[' + parts.join(', ') + ']';
    } else if (v instanceof Set) {
      out = 'set{' + Array.from(v).slice(0, 50).map(function (x) { return fmt(x, depth + 1, seen); }).join(', ') + '}';
    } else if (v instanceof Map) {
      out = 'map{' + Array.from(v.entries()).slice(0, 50).map(function (e) {
        return fmt(e[0], depth + 1, seen) + ': ' + fmt(e[1], depth + 1, seen);
      }).join(', ') + '}';
    } else {
      ks = Object.keys(v); parts = [];
      for (i = 0; i < ks.length && i < 40; i++) parts.push(ks[i] + ': ' + fmt(v[ks[i]], depth + 1, seen));
      if (ks.length > 40) parts.push('…');
      out = '{' + parts.join(', ') + '}';
    }
    seen.pop();
    return out;
  }

  L.show = function (v) { var s = fmt(v, 0, []); return s.length > 4000 ? s.slice(0, 4000) + '…' : s; };
  L.repr = function (v) { var s = fmt(v, 1, []); return s.length > 300 ? s.slice(0, 300) + '…' : s; };
  /* Everything typed into the input queue arrives as text, but `total + n` has
     to add rather than concatenate, so an answer that looks like a number
     becomes one. Quoting is the escape hatch for when you meant the string. */
  L.coerce = function (s) {
    var t = String(s == null ? '' : s).trim();
    if (!t) return '';
    if (/^-?\d+$/.test(t) && Math.abs(Number(t)) <= Number.MAX_SAFE_INTEGER) return parseInt(t, 10);
    if (/^-?(?:\d+\.\d*|\.\d+|\d+(?:e[-+]?\d+))$/i.test(t)) return parseFloat(t);
    if (/^true$/i.test(t)) return true;
    if (/^false$/i.test(t)) return false;
    if (/^"[\s\S]*"$/.test(t) || /^'[\s\S]*'$/.test(t)) return t.slice(1, -1);
    return String(s);
  };

  /* ------------------------------------------------------------ builtins ---
     `with` claims every name, so this list is also the whitelist: a name that
     is not here and not a program variable is reported as undefined. Which is
     the point — it is why a mistyped `lenght` is caught at the line that has
     it rather than becoming NaN three lines later.

     `io` supplies the two effects: io.print(string) and io.input(prompt).
     --------------------------------------------------------------------- */
  function cmp(a, b) {
    if (typeof a === 'number' && typeof b === 'number') return a - b;
    return String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0;
  }

  function iter(x) {
    if (x == null) throw new TypeError('cannot loop over ' + L.repr(x));
    if (Array.isArray(x)) return x;
    if (typeof x === 'string') return x.split('');
    if (x instanceof Set) return Array.from(x);
    if (x instanceof Map) return Array.from(x.keys());
    if (typeof x.length === 'number') return Array.prototype.slice.call(x);
    if (typeof x === 'object') return Object.keys(x);
    throw new TypeError('cannot loop over ' + L.repr(x));
  }
  L.iter = iter;

  function has(needle, hay) {
    if (typeof hay === 'string') return hay.indexOf(String(needle)) >= 0;
    if (Array.isArray(hay)) return hay.indexOf(needle) >= 0;
    if (hay instanceof Set || hay instanceof Map) return hay.has(needle);
    if (hay && typeof hay === 'object') return Object.prototype.hasOwnProperty.call(hay, needle);
    return false;
  }
  var MAX_RANGE = 2000000;

  function range(a, b, step) {
    var start = b === undefined ? 0 : Number(a);
    var stop = b === undefined ? Number(a) : Number(b);
    var by = step === undefined ? 1 : Number(step);
    if (!by || !isFinite(by)) throw new RangeError('range() step must not be 0');
    var n = Math.max(0, Math.ceil((stop - start) / by));
    if (!isFinite(n) || n > MAX_RANGE) {
      throw new RangeError('range() would make ' + (isFinite(n) ? n : 'endlessly many') +
                           ' values — that is more than this runner will hold');
    }
    var out = [], i;
    for (i = 0; i < n; i++) out.push(start + i * by);
    return out;
  }
  L.range = range;

  function spec(v, s) {                             // the `:.2f` half of f-strings
    var m = /^0?(\d+)?(?:\.(\d+))?([dfs%])?$/.exec(s || '');
    if (!m) return L.show(v);
    var out = v;
    if (m[3] === '%') out = (Number(v) * 100).toFixed(m[2] === undefined ? 6 : Number(m[2])) + '%';
    else if (m[2] !== undefined) out = Number(v).toFixed(Number(m[2]));
    else if (m[3] === 'd') out = String(Math.trunc(Number(v)));
    else out = L.show(v);
    if (m[1]) {
      var w = Number(m[1]), pad = /^0/.test(s) ? '0' : ' ';
      out = String(out);
      while (out.length < w) out = pad + out;
    }
    return String(out);
  }
  L.builtins = function (io) {
    var B = {
      /* the safe half of the host, named one by one */
      Math: Math, JSON: JSON, Number: Number, String: String, Boolean: Boolean,
      Array: Array, Object: Object, Date: Date, RegExp: RegExp, Map: Map, Set: Set,
      Error: Error, TypeError: TypeError, RangeError: RangeError,
      parseInt: parseInt, parseFloat: parseFloat, isNaN: isNaN, isFinite: isFinite,
      NaN: NaN, Infinity: Infinity, undefined: undefined,

      print: function () {
        var parts = [], i;
        for (i = 0; i < arguments.length; i++) parts.push(L.show(arguments[i]));
        io.print(parts.join(' '));
      },
      /* Coerced, like the pseudocode runner's `Input`: the Input box calls the
         three readers one mechanism, so `n = input()` followed by `range(n)`
         has to mean what it says. CPython would hand back a string here and
         want `int()` around it. */
      input: function (p) { return L.coerce(io.input(p == null ? '' : L.show(p))); },

      len: function (x) {
        if (x == null) throw new TypeError('len() of ' + L.repr(x));
        if (typeof x.length === 'number') return x.length;
        if (x instanceof Set || x instanceof Map) return x.size;
        if (typeof x === 'object') return Object.keys(x).length;
        throw new TypeError('len() of ' + L.repr(x));
      },
      range: range,
      int: function (x, base) {
        if (typeof x === 'string') {
          var v = parseInt(x.trim(), base || 10);
          if (isNaN(v)) throw new Error('int(' + JSON.stringify(x) + ') is not a whole number');
          return v;
        }
        return Math.trunc(Number(x)) || 0;
      },
      float: function (x) {
        var v = Number(x);
        if (isNaN(v) && String(x).trim().toLowerCase() !== 'nan') {
          throw new Error('float(' + L.repr(x) + ') is not a number');
        }
        return v;
      },
      str: function (x) { return L.show(x); },
      repr: function (x) { return L.repr(x); },
      bool: function (x) { return L.truthy(x); },
      abs: Math.abs, pow: function (a, b, m) {
        var r = Math.pow(a, b); return m === undefined ? r : ((r % m) + m) % m;
      },
      round: function (x, d) { return d ? Number(Number(x).toFixed(d)) : Math.round(Number(x)); },
      divmod: function (a, b) { return [Math.floor(a / b), ((a % b) + b) % b]; },
      ord: function (c) { return String(c).charCodeAt(0); },
      chr: function (n) { return String.fromCharCode(Number(n)); },
      min: function () { return pick(arguments, -1); },
      max: function () { return pick(arguments, 1); },
      sum: function (xs, start) {
        return iter(xs).reduce(function (a, b) { return a + Number(b); }, start === undefined ? 0 : start);
      },
      sorted: function (xs, key) {
        var a = iter(xs).slice();
        if (typeof key === 'function') return a.sort(function (x, y) { return cmp(key(x), key(y)); });
        return a.sort(cmp);
      },
      reversed: function (xs) { return iter(xs).slice().reverse(); },
      enumerate: function (xs, start) {
        return iter(xs).map(function (v, i) { return [i + (start || 0), v]; });
      },
      zip: function () {
        var as = Array.prototype.map.call(arguments, iter), out = [], i, j, row;
        var n = as.length ? Math.min.apply(null, as.map(function (a) { return a.length; })) : 0;
        for (i = 0; i < n; i++) { row = []; for (j = 0; j < as.length; j++) row.push(as[j][i]); out.push(row); }
        return out;
      },
      list: function (x) { return x === undefined ? [] : iter(x).slice(); },
      tuple: function (x) { return x === undefined ? [] : iter(x).slice(); },
      dict: function (x) { return x === undefined ? {} : Object.assign({}, x); },
      set: function (x) { return x === undefined ? new Set() : new Set(iter(x)); },
      any: function (xs) { return iter(xs).some(L.truthy); },
      all: function (xs) { return iter(xs).every(L.truthy); },
      type: function (x) {
        if (x === null) return 'NoneType';
        if (Array.isArray(x)) return 'list';
        if (x instanceof Set) return 'set';
        if (x instanceof Map) return 'dict';
        var t = typeof x;
        return t === 'number' ? (Number.isInteger(x) ? 'int' : 'float')
             : t === 'string' ? 'str' : t === 'boolean' ? 'bool'
             : t === 'function' ? 'function' : 'dict';
      },

      /* --- the helpers the Python translator emits ------------------------ */
      __in: has,
      __iter: iter,
      __cmp: cmp,
      __fmt: spec,
      __t: L.truthy,
      __join: function (sep, xs) { return iter(xs).map(function (v) { return L.show(v); }).join(String(sep)); },
      __keys: function (x) {
        if (x instanceof Map) return Array.from(x.keys());
        if (Array.isArray(x)) return x.map(function (_, i) { return i; });
        return x == null ? [] : Object.keys(x);
      },
      __values: function (x) {
        if (x instanceof Map) return Array.from(x.values());
        if (Array.isArray(x)) return x.slice();
        return x == null ? [] : Object.keys(x).map(function (k) { return x[k]; });
      },
      __items: function (x) {
        if (x instanceof Map) return Array.from(x.entries());
        if (x == null) return [];
        return Object.keys(x).map(function (k) { return [k, x[k]]; });
      },
      __count: function (x, v) {
        if (typeof x === 'string') return String(v) === '' ? 0 : x.split(String(v)).length - 1;
        return iter(x).filter(function (e) { return e === v; }).length;
      },
      __get: function (x, k, dflt) {
        var d = dflt === undefined ? null : dflt;
        if (x instanceof Map) return x.has(k) ? x.get(k) : d;
        return x && Object.prototype.hasOwnProperty.call(x, k) ? x[k] : d;
      },
      __remove: function (x, v) {
        if (x instanceof Set || x instanceof Map) { x.delete(v); return null; }
        var i = iter(x).indexOf(v);
        if (i < 0) throw new Error('remove(' + L.repr(v) + '): not in the list');
        x.splice(i, 1);
        return null;
      },
      __del: function (x, k) {
        if (x instanceof Set || x instanceof Map) { x.delete(k); return null; }
        if (Array.isArray(x)) { x.splice(Number(k), 1); return null; }
        if (x) delete x[k];
        return null;
      },

      /* --- the three modules that show up in beginner Python ------------- */
      math: {
        pi: Math.PI, e: Math.E, tau: Math.PI * 2, inf: Infinity, nan: NaN,
        sqrt: Math.sqrt, floor: Math.floor, ceil: Math.ceil, fabs: Math.abs,
        pow: Math.pow, exp: Math.exp, sin: Math.sin, cos: Math.cos, tan: Math.tan,
        atan: Math.atan, atan2: Math.atan2, asin: Math.asin, acos: Math.acos,
        hypot: Math.hypot, trunc: Math.trunc, degrees: function (r) { return r * 180 / Math.PI; },
        radians: function (d) { return d * Math.PI / 180; },
        log: function (x, base) { return base === undefined ? Math.log(x) : Math.log(x) / Math.log(base); },
        log2: Math.log2, log10: Math.log10,
        gcd: function (a, b) { a = Math.abs(a); b = Math.abs(b); while (b) { var t = a % b; a = b; b = t; } return a; },
        factorial: function (n) { var r = 1, i; for (i = 2; i <= n; i++) r *= i; return r; },
        isqrt: function (n) { return Math.floor(Math.sqrt(n)); }
      },
      random: {
        random: Math.random,
        seed: function () { return null; },
        randint: function (a, b) { return Math.floor(Math.random() * (b - a + 1)) + a; },
        randrange: function (a, b, s) {
          var xs = range(a, b, s);
          return xs[Math.floor(Math.random() * xs.length)];
        },
        uniform: function (a, b) { return a + Math.random() * (b - a); },
        choice: function (xs) {
          var a = iter(xs);
          if (!a.length) throw new Error('choice() of nothing');
          return a[Math.floor(Math.random() * a.length)];
        },
        shuffle: function (xs) {
          var i, j, t;
          for (i = xs.length - 1; i > 0; i--) { j = Math.floor(Math.random() * (i + 1)); t = xs[i]; xs[i] = xs[j]; xs[j] = t; }
          return null;
        },
        sample: function (xs, k) {
          var a = iter(xs).slice(), out = [], i;
          for (i = 0; i < k && a.length; i++) out.push(a.splice(Math.floor(Math.random() * a.length), 1)[0]);
          return out;
        }
      },
      sys: {
        argv: ['program'],
        maxsize: Number.MAX_SAFE_INTEGER,
        version: 'VisualFlow Studio runner',
        exit: function (c) { var e = new Error('exit'); e.ffExit = c === undefined ? 0 : c; throw e; },
        stdout: { write: function (s) { io.print(String(s)); return String(s).length; } },
        stderr: { write: function (s) { io.print(String(s)); return String(s).length; } }
      }
    };

    function pick(args, dir) {
      var xs = args.length === 1 ? iter(args[0]) : Array.prototype.slice.call(args);
      if (!xs.length) throw new Error((dir > 0 ? 'max' : 'min') + '() of nothing');
      return xs.reduce(function (a, b) { return cmp(b, a) * dir > 0 ? b : a; });
    }
    return B;
  };
  /* In JavaScript mode the source runs as written, so the only names worth
     replacing are the effects: console and prompt become the run panel, and
     the page's own handles are shadowed with undefined. That is a courtesy
     rather than a sandbox — see the note in run.js — but it does stop a stray
     `document.body.innerHTML = ''` from taking the app with it. */
  L.jsGlobals = function (io) {
    var log = function () {
      var parts = [], i;
      for (i = 0; i < arguments.length; i++) parts.push(L.show(arguments[i]));
      io.print(parts.join(' '));
    };
    return {
      console: {
        log: log, info: log, debug: log, trace: log, dir: log,
        warn: function () { io.print('⚠ ' + Array.prototype.map.call(arguments, L.show).join(' ')); },
        error: function () { io.print('✖ ' + Array.prototype.map.call(arguments, L.show).join(' ')); },
        table: log, group: log, groupEnd: function () {}, time: function () {}, timeEnd: function () {},
        assert: function (c) { if (!c) io.print('✖ assertion failed'); }
      },
      /* Same reader, same coercion — see `input` above. A real browser's
         prompt() answers with a string; here `total + n` has to add. */
      prompt: function (p) { return L.coerce(io.input(p == null ? '' : String(p))); },
      alert: function (m) { io.print(L.show(m)); },
      print: log,
      document: undefined, window: undefined, globalThis: undefined, self: undefined,
      fetch: undefined, XMLHttpRequest: undefined, localStorage: undefined,
      sessionStorage: undefined, indexedDB: undefined, require: undefined, process: undefined,
      FF: undefined, importScripts: undefined
    };
  };

  /* ------------------------------------------------------- infinite loops ---
     A `while (true)` with no exit would hang the tab, and the tab is the only
     thread there is. So every loop condition gets a counter call spliced into
     it: `while (c)` becomes `while (__tick(), (c))`. __tick throws once the
     budget is spent, which surfaces as an ordinary runtime error on the line
     of the loop.

     Splicing inside the existing parens is what keeps this honest — nothing is
     added, nothing is reordered, and above all no newline is introduced, so
     every line number in the file still means what it meant.
     --------------------------------------------------------------------- */
  function closer(mask, open) {
    var d = 0, i;
    for (i = open; i < mask.length; i++) {
      var c = mask.charAt(i);
      if (c === '(' || c === '[' || c === '{') d++;
      else if (c === ')' || c === ']' || c === '}') { d--; if (!d) return i; }
    }
    return -1;
  }
  function tops(mask, from, to, ch) {           // positions of ch at depth 0
    var d = 0, out = [], i, c;
    for (i = from; i < to; i++) {
      c = mask.charAt(i);
      if (c === '(' || c === '[' || c === '{') d++;
      else if (c === ')' || c === ']' || c === '}') d--;
      else if (!d && c === ch) out.push(i);
    }
    return out;
  }

  L.guard = function (code) {
    var src = String(code), mask = maskOf(src, false), edits = [], m, end, semis;
    var W = /\bwhile\s*\(/g, F = /\bfor\s*\(/g;
    while ((m = W.exec(mask))) {
      end = closer(mask, m.index + m[0].length - 1);
      if (end < 0) continue;
      edits.push({ at: m.index + m[0].length, text: '__tick(), (' });
      edits.push({ at: end, text: ')' });
    }
    while ((m = F.exec(mask))) {
      var open = m.index + m[0].length - 1;
      end = closer(mask, open);
      if (end < 0) continue;
      semis = tops(mask, open + 1, end, ';');
      if (semis.length !== 2) continue;         // for..of / for..in: nothing to splice
      var a = semis[0] + 1, b = semis[1];
      if (!mask.slice(a, b).trim()) { edits.push({ at: a, text: ' __tick(), true ' }); continue; }
      edits.push({ at: a, text: '(__tick(), (' });
      edits.push({ at: b, text: '))' });
    }
    if (!edits.length) return { code: src, guarded: false };
    edits.sort(function (x, y) { return y.at - x.at; });
    var out = src, i;
    for (i = 0; i < edits.length; i++) out = out.slice(0, edits[i].at) + edits[i].text + out.slice(edits[i].at);

    /* If the rewrite is the only thing that will not compile, the rewrite is
       wrong — run the original and say the guard is off rather than refuse. */
    try { new Function('__tick', out); }
    catch (e) {
      try { new Function(src); } catch (e2) { return { code: src, guarded: false }; }
      return { code: src, guarded: false, failed: true };
    }
    return { code: out, guarded: true };
  };
  /* --------------------------------------------------------- name lists ----
     Two scanners, both over masked code. `declared` is what the source already
     binds — re-declaring one of those with var would be a SyntaxError for let,
     const and class. `assigned` is every name written to without a keyword;
     those are what the runner pre-declares, so a program's variables land in
     the run's own frame instead of on window, and so the Variables panel can
     list them afterwards.
     --------------------------------------------------------------------- */
  var RESERVED = /^(?:break|case|catch|class|const|continue|debugger|default|delete|do|else|export|extends|finally|for|function|if|import|in|instanceof|new|return|super|switch|this|throw|try|typeof|var|void|while|with|yield|let|static|enum|await|implements|package|protected|interface|private|public|true|false|null|undefined|NaN|Infinity|arguments|eval)$/;

  function names(re, code, group) {
    var out = [], m;
    re.lastIndex = 0;
    while ((m = re.exec(code))) {
      if (m.index === re.lastIndex) re.lastIndex++;   // a zero-width match would spin
      var raw = m[group];
      var parts = String(raw).split(/[,\s:\[\]{}]+/);
      for (var i = 0; i < parts.length; i++) {
        var p = parts[i].replace(/\.\.\./, '').trim();
        if (p && /^[A-Za-z_$][\w$]*$/.test(p) && !RESERVED.test(p) && out.indexOf(p) < 0) out.push(p);
      }
    }
    return out;
  }

  L.declared = function (code) {
    var m = maskOf(code, false);
    return names(/\b(?:var|let|const)\s+([^=;\n]+)/g, m, 1)
      .concat(names(/\bfunction\s*\*?\s*([A-Za-z_$][\w$]*)/g, m, 1))
      .concat(names(/\bclass\s+([A-Za-z_$][\w$]*)/g, m, 1))
      .filter(function (v, i, a) { return a.indexOf(v) === i; });
  };

  L.assigned = function (code) {
    var m = maskOf(code, false), out = [], re, mm;
    re = /(?:^|[;{}()\n]|\bvar\s|\blet\s|\bconst\s)\s*([A-Za-z_$][\w$]*)\s*(?:=(?!=)|\+=|-=|\*=|\/=|%=|\*\*=|\|\|=|&&=|\?\?=)/g;
    while ((mm = re.exec(m))) {
      if (!RESERVED.test(mm[1]) && out.indexOf(mm[1]) < 0) out.push(mm[1]);
    }
    /* `for (i = 0; …)` and `for (var [a, b] of …)` heads, plus tuple targets. */
    re = /\bfor\s*\(\s*(?:var|let|const)?\s*([\[{]?[^;)=]*[\]}]?)\s*(?:=|\bof\b|\bin\b)/g;
    while ((mm = re.exec(m))) {
      var ns = names(/^([\s\S]*)$/g, mm[1], 1), i;
      for (i = 0; i < ns.length; i++) if (out.indexOf(ns[i]) < 0) out.push(ns[i]);
    }
    return out;
  };
  /* Raw JavaScript, ready to run. Hand-written code assigns names it never
     declared — fine in sloppy mode, but it would leak onto the page, so every
     assigned-but-undeclared name gets one `var` line in front. It has to be one
     line: two would shift every line number under it. (`FF.genExport` declares
     its own names now, so generated code arrives here with nothing to add.) */
  L.jsPrep = function (code) {
    var declared = L.declared(code);
    var free = L.assigned(code).filter(function (n) { return declared.indexOf(n) < 0; });
    return {
      prelude: free.length ? 'var ' + free.join(', ') + ';' : '',
      vars: declared.concat(free)
    };
  };
  /* ========================== Python -> JavaScript =======================
     Line for line, deliberately. Indentation becomes braces, and the brace
     that closes a block is *prefixed onto the line that dedented* rather than
     put on a line of its own — which is the whole trick: the file keeps its
     shape, so line 12 is still line 12 and the gutter can point at it.

     What follows is a translator, not a Python implementation. It covers the
     Python people write in an algorithms class: def, class, if/elif/else,
     while, for..in/range, try/except, f-strings, slices, list and dict
     literals, comprehensions of the plain kind, lambdas, and the builtins
     above. Everything it cannot do it says so, by name, in `notes`.
     ===================================================================== */

  var WORD = /[\w$À-￿]/;

  /* The operand that ends just before `i`, walking left over a member chain
     and any balanced brackets in it. `a[i].b(c)` is one operand. */
  function leftOf(m, i) {
    var j = i, k, d, c;
    while (j > 0 && /\s/.test(m.charAt(j - 1))) j--;
    var end = j;
    for (;;) {
      c = m.charAt(j - 1);
      if (j > 0 && (c === ')' || c === ']')) {
        d = 0;
        for (k = j - 1; k >= 0; k--) {
          c = m.charAt(k);
          if (c === ')' || c === ']' || c === '}') d++;
          else if (c === '(' || c === '[' || c === '{') { if (!--d) break; }
        }
        if (k < 0) break;
        j = k;
        continue;
      }
      if (j > 0 && (c === '"' || c === "'" || c === '`')) {   // a string literal
        k = m.lastIndexOf(c, j - 2);
        if (k < 0) break;
        j = k;
        continue;
      }
      if (j > 0 && (WORD.test(c) || c === '.')) {
        while (j > 0 && (WORD.test(m.charAt(j - 1)) || m.charAt(j - 1) === '.')) j--;
        continue;
      }
      break;
    }
    /* `-7 // 2` is floor(-7/2) in Python, so a sign that starts the expression
       belongs to the operand. One that follows a value is a subtraction. */
    var p = j - 2;                              // the character before a sign
    while (p >= 0 && /\s/.test(m.charAt(p))) p--;
    if (j > 0 && /[-+]/.test(m.charAt(j - 1)) &&
        (p < 0 || /[-+*/%(,[=<>!&|:;{]/.test(m.charAt(p)))) j--;
    return { start: j, end: end };
  }
  /* The operand that starts at `i`. Mirror image, plus the unary prefixes. */
  function rightOf(m, i) {
    var j = i, c, k;
    while (j < m.length && /\s/.test(m.charAt(j))) j++;
    var start = j;
    while (j < m.length && /[-+!~]/.test(m.charAt(j))) { j++; while (j < m.length && /\s/.test(m.charAt(j))) j++; }
    for (;;) {
      c = m.charAt(j);
      if (c === '(' || c === '[' || c === '{') {
        k = closer(m, j);
        if (k < 0) { j = m.length; break; }
        j = k + 1;
        continue;
      }
      if (j < m.length && (WORD.test(c) || c === '.')) {
        while (j < m.length && (WORD.test(m.charAt(j)) || m.charAt(j) === '.')) j++;
        continue;
      }
      if (c === '"' || c === "'" || c === '`') {       // a whole string literal
        k = m.indexOf(c, j + 1);
        if (k < 0) { j = m.length; break; }
        j = k + 1;
        continue;
      }
      break;
    }
    return { start: start, end: j };
  }

  /* Rewrite every top-level occurrence of a binary operator, right to left so
     the earlier positions stay valid. `make(a, b)` returns the replacement. */
  function binop(src, re, make, py) {
    var out = String(src), m = maskOf(out, py !== false), hits = [], mm, i;
    re.lastIndex = 0;
    while ((mm = re.exec(m))) {
      if (mm.index === re.lastIndex) re.lastIndex++;
      hits.push({ at: mm.index, len: mm[0].length });
    }
    for (i = hits.length - 1; i >= 0; i--) {
      var h = hits[i];
      var l = leftOf(m, h.at), r = rightOf(m, h.at + h.len);
      if (l.end <= l.start || r.end <= r.start) continue;
      out = out.slice(0, l.start) + make(out.slice(l.start, l.end), out.slice(r.start, r.end)) + out.slice(r.end);
      m = maskOf(out, py !== false);
    }
    return out;
  }
  L.binop = binop;
  /* `not x` reaches across a comparison — `not a == b` is `not (a == b)` in
     Python but `(!a) == b` in JavaScript, and that difference is silent. */
  var CMP_NEXT = /^\s*(?:===|!==|==|!=|<=|>=|<|>)/;

  function unary(src, re, make) {
    var out = String(src), m = maskOf(out, true), hits = [], mm, i;
    re.lastIndex = 0;
    while ((mm = re.exec(m))) {
      if (mm.index === re.lastIndex) re.lastIndex++;
      hits.push({ at: mm.index, len: mm[0].length });
    }
    for (i = hits.length - 1; i >= 0; i--) {
      var h = hits[i], r = rightOf(m, h.at + h.len), cm;
      if (r.end <= r.start) continue;
      while ((cm = CMP_NEXT.exec(m.slice(r.end)))) {
        var r2 = rightOf(m, r.end + cm[0].length);
        if (r2.end <= r2.start) break;
        r.end = r2.end;
      }
      out = out.slice(0, h.at) + make(out.slice(r.start, r.end)) + out.slice(r.end);
      m = maskOf(out, true);
    }
    return out;
  }

  /* Word swaps, mask guided so a `None` inside a string survives. */
  function swap(src, map) {
    var out = String(src), m = maskOf(out, true), keys = Object.keys(map);
    var re = new RegExp('\\b(?:' + keys.join('|') + ')\\b', 'g'), hits = [], mm, i;
    while ((mm = re.exec(m))) hits.push({ at: mm.index, was: mm[0] });
    for (i = hits.length - 1; i >= 0; i--) {
      out = out.slice(0, hits[i].at) + map[hits[i].was] + out.slice(hits[i].at + hits[i].was.length);
    }
    return out;
  }
  L.swap = swap;

  var WORDS = {
    'True': 'true', 'False': 'false', 'None': 'null',
    'and': '&&', 'or': '||', 'self': 'this', 'elif': 'else if'
  };
  function depthMap(m) {
    var d = 0, a = new Array(m.length), i, c;
    for (i = 0; i < m.length; i++) {
      c = m.charAt(i);
      if (c === '(' || c === '[' || c === '{') { a[i] = ++d; continue; }
      if (c === ')' || c === ']' || c === '}') { a[i] = d--; continue; }
      a[i] = d;
    }
    return a;
  }

  function firstAt(m, from, to, re, dm, base) {
    var mm;
    re.lastIndex = from;
    while ((mm = re.exec(m))) {
      if (mm.index >= to) return -1;
      if (dm[mm.index] === base) return mm.index;
      if (mm.index === re.lastIndex) re.lastIndex++;
    }
    return -1;
  }

  /* [f(x) for x in xs if c]  ->  __iter(xs).filter(…).map(…)
     A generator expression inside a call is the same shape, so both brackets
     are scanned. Nested and dict comprehensions are left alone and named. */
  function comps(src, notes) {
    var out = String(src), m = maskOf(out, true), dm = depthMap(m), open, close;
    for (open = 0; open < m.length; open++) {
      var ch = m.charAt(open);
      if (ch !== '[' && ch !== '(' && ch !== '{') continue;
      close = closer(m, open);
      if (close < 0) continue;
      var base = dm[open];
      var f = firstAt(m, open + 1, close, /\bfor\b/g, dm, base);
      if (f < 0) continue;
      if (ch === '{') { notes.push('dict and set comprehensions are not translated'); continue; }
      var inx = firstAt(m, f + 3, close, /\bin\b/g, dm, base);
      if (inx < 0) continue;
      var ifx = firstAt(m, inx + 2, close, /\bif\b/g, dm, base);
      var expr = out.slice(open + 1, f).trim();
      var tgt = out.slice(f + 3, inx).trim();
      var it = out.slice(inx + 2, ifx < 0 ? close : ifx).trim();
      var cond = ifx < 0 ? '' : out.slice(ifx + 2, close).trim();
      if (/\bfor\b/.test(maskOf(it, true))) { notes.push('nested comprehensions are not translated'); continue; }
      if (/,/.test(maskOf(tgt, true))) tgt = '[' + tgt + ']';
      var rep = '__iter(' + xfe(it, notes) + ')' +
        (cond ? '.filter(function (' + tgt + ') { return ' + truth(xfe(cond, notes)) + '; })' : '') +
        '.map(function (' + tgt + ') { return ' + xfe(expr, notes) + '; })';
      out = out.slice(0, open) + rep + out.slice(close + 1);
      m = maskOf(out, true); dm = depthMap(m); open = -1;
    }
    return out;
  }
  /* lambda a, b: a + b  ->  (function (a, b) { return a + b; }) */
  function lambdas(src, notes) {
    var out = String(src), m = maskOf(out, true), dm = depthMap(m), re = /\blambda\b/g, mm;
    while ((mm = re.exec(m))) {
      var base = dm[mm.index];
      var colon = firstAt(m, mm.index + 6, m.length, /:/g, dm, base);
      if (colon < 0) break;
      var end = m.length, i;
      for (i = colon + 1; i < m.length; i++) {
        if (dm[i] < base) { end = i; break; }
        if (dm[i] === base && /[,)\]}]/.test(m.charAt(i))) { end = i; break; }
      }
      var args = out.slice(mm.index + 6, colon).trim();
      var body = out.slice(colon + 1, end).trim();
      out = out.slice(0, mm.index) + '(function (' + args + ') { return ' + xfe(body, notes) + '; })' + out.slice(end);
      m = maskOf(out, true); dm = depthMap(m); re.lastIndex = 0;
    }
    return out;
  }

  /* a if c else b  ->  (c ? (a) : (b)). Only at the top level of a pure
     expression, which is why the statement translator hands the two sides of
     an assignment over separately. */
  function xfe(src, notes) {
    var s = String(src), m = maskOf(s, true), dm = depthMap(m);
    var i = firstAt(m, 0, m.length, /\bif\b/g, dm, 0);
    if (i > 0) {
      var e = firstAt(m, i + 2, m.length, /\belse\b/g, dm, 0);
      if (e > 0) {
        return '(' + truth(xfe(s.slice(i + 2, e), notes)) + ' ? (' + xfe(s.slice(0, i), notes) +
               ') : (' + xfe(s.slice(e + 4), notes) + '))';
      }
    }
    return xf(s, notes);
  }

  /* Python's idea of true is not JavaScript's: `[]` and `{}` are false there
     and true here. Every condition therefore goes through __t, which also
     fixes `and`/`or` chains, since it is the *result* that gets tested. */
  function truth(js) {
    var s = String(js).trim();
    if (/^(?:true|false)$/.test(s) || /^!/.test(s)) return s;
    return '__t(' + s + ')';
  }

  function xf(src, notes) {
    var s = String(src);
    s = s.replace(/\bsuper\s*\(\s*\)\s*\.\s*__init__\s*\(/g, 'super(');
    s = s.replace(/\bsuper\s*\(\s*\)\s*\./g, 'super.');
    s = kwargs(s, notes);
    s = tuples(s);
    s = comps(s, notes);
    s = lambdas(s, notes);
    s = binop(s, /\bnot\s+in\b/g, function (a, b) { return '!__in(' + a + ', ' + b + ')'; });
    s = binop(s, /\bin\b/g, function (a, b) { return '__in(' + a + ', ' + b + ')'; });
    s = binop(s, /\bis\s+not\b/g, function (a, b) { return '(' + a + ' !== ' + b + ')'; });
    s = binop(s, /\bis\b/g, function (a, b) { return '(' + a + ' === ' + b + ')'; });
    s = binop(s, /\/\//g, function (a, b) { return 'Math.floor(' + a + ' / ' + b + ')'; });
    s = swap(s, WORDS);
    s = unary(s, /\bnot\b/g, function (a) { return '!__t(' + a + ')'; });
    s = slices(s, notes);
    s = methods(s, notes);
    s = fstr(s, notes);
    return s;
  }
  /* x[a:b] -> x.slice(a, b) · x[::-1] -> reversed · x[-1] -> x.at(-1) */
  function slices(src, notes) {
    var out = String(src), m = maskOf(out, true), dm = depthMap(m), i, close;
    for (i = 1; i < m.length; i++) {
      if (m.charAt(i) !== '[') continue;
      if (!/[\w$)\]'"`]/.test(m.charAt(i - 1))) continue;        // a literal, not a subscript
      close = closer(m, i);
      if (close < 0) continue;
      var inner = out.slice(i + 1, close);
      var parts = [], cuts = [], j, base = dm[i];
      for (j = i + 1; j < close; j++) if (dm[j] === base && m.charAt(j) === ':') cuts.push(j);
      if (!cuts.length) {
        if (/^\s*-/.test(inner)) {
          out = out.slice(0, i) + '.at(' + inner.trim() + ')' + out.slice(close + 1);
          m = maskOf(out, true); dm = depthMap(m); i = 0;
        }
        continue;
      }
      parts = [out.slice(i + 1, cuts[0])];
      for (j = 0; j < cuts.length; j++) parts.push(out.slice(cuts[j] + 1, j + 1 < cuts.length ? cuts[j + 1] : close));
      var a = parts[0].trim(), b = (parts[1] || '').trim(), st = (parts[2] || '').trim(), rep;
      if (st && st !== '-1') { notes.push('a slice step other than -1 is not translated'); continue; }
      if (st === '-1') rep = '.slice(' + (a || '') + (b ? ', ' + b : '') + ').reverse()';
      else if (!a && !b) rep = '.slice()';
      else if (!b) rep = '.slice(' + a + ')';
      else rep = '.slice(' + (a || '0') + ', ' + b + ')';
      out = out.slice(0, i) + rep + out.slice(close + 1);
      m = maskOf(out, true); dm = depthMap(m); i = 0;
    }
    return out;
  }

  var METH = [
    [/\.append\(/g, '.push('], [/\.extend\(/g, '.push(...'], [/\.upper\(\)/g, '.toUpperCase()'],
    [/\.lower\(\)/g, '.toLowerCase()'], [/\.strip\(\)/g, '.trim()'], [/\.lstrip\(\)/g, '.trimStart()'],
    [/\.rstrip\(\)/g, '.trimEnd()'], [/\.startswith\(/g, '.startsWith('], [/\.endswith\(/g, '.endsWith('],
    [/\.find\(/g, '.indexOf('], [/\.index\(/g, '.indexOf('], [/\.replace\(/g, '.replaceAll('],
    [/\.split\(\)/g, '.split(/\\s+/)'], [/\.sort\(\)/g, '.sort(__cmp)'],
    [/\.isdigit\(\)/g, '.match(/^\\d+$/)'], [/\.isalpha\(\)/g, '.match(/^[A-Za-z]+$/)'],
    [/\.title\(\)/g, '.replace(/\\b\\w/g, function (c) { return c.toUpperCase(); })']
  ];

  function splitArgs(text, mask) {
    var d = 0, out = [], last = 0, i, c;
    for (i = 0; i < mask.length; i++) {
      c = mask.charAt(i);
      if (c === '(' || c === '[' || c === '{') d++;
      else if (c === ')' || c === ']' || c === '}') d--;
      else if (!d && c === ',') { out.push(text.slice(last, i).trim()); last = i + 1; }
    }
    if (text.slice(last).trim()) out.push(text.slice(last).trim());
    return out;
  }

  /* The methods whose *receiver* has to move — `sep.join(xs)` is
     `__join(sep, xs)`, and a dict's keys() is a free function in JavaScript.
     Every replacement is chosen so it cannot match its own pattern again. */
  var RECV = {
    join:   function (r, a) { return '__join(' + r + ', ' + (a[0] || '[]') + ')'; },
    keys:   function (r) { return '__keys(' + r + ')'; },
    values: function (r) { return '__values(' + r + ')'; },
    items:  function (r) { return '__items(' + r + ')'; },
    count:  function (r, a) { return '__count(' + r + ', ' + (a[0] || '') + ')'; },
    get:    function (r, a) { return '__get(' + r + ', ' + (a[0] || '') + (a[1] ? ', ' + a[1] : '') + ')'; },
    remove: function (r, a) { return '__remove(' + r + ', ' + (a[0] || '') + ')'; },
    insert: function (r, a) { return r + '.splice(' + (a[0] || 0) + ', 0, ' + (a[1] || 'null') + ')'; },
    pop:    function (r, a) { return a.length ? r + '.splice(' + a[0] + ', 1)[0]' : null; }
  };

  function methods(src, notes) {
    var out = String(src), i, m, re, mm;
    for (i = 0; i < METH.length; i++) out = maskedReplace(out, METH[i][0], METH[i][1]);
    Object.keys(RECV).forEach(function (name) {
      m = maskOf(out, true);
      re = new RegExp('\\.' + name + '\\s*\\(', 'g');
      var guard = 0;
      while ((mm = re.exec(m)) && guard++ < 200) {
        var open = mm.index + mm[0].length - 1, close = closer(m, open);
        if (close < 0) break;
        var l = leftOf(m, mm.index);
        if (l.end <= l.start) { re.lastIndex = close; continue; }
        var rep = RECV[name](out.slice(l.start, l.end),
                             splitArgs(out.slice(open + 1, close), m.slice(open + 1, close)));
        if (rep === null) { re.lastIndex = close; continue; }
        out = out.slice(0, l.start) + rep + out.slice(close + 1);
        m = maskOf(out, true);
        re.lastIndex = 0;
      }
    });
    if (/\.format\s*\(/.test(maskOf(out, true))) notes.push('.format() is not translated — use an f-string');
    return out;
  }
  function maskedReplace(src, re, rep) {
    var out = String(src), m = maskOf(out, true), hits = [], mm, i;
    re.lastIndex = 0;
    while ((mm = re.exec(m))) {
      if (mm.index === re.lastIndex) re.lastIndex++;
      hits.push({ at: mm.index, len: mm[0].length });
    }
    for (i = hits.length - 1; i >= 0; i--) {
      out = out.slice(0, hits[i].at) + rep + out.slice(hits[i].at + hits[i].len);
    }
    return out;
  }

  /* f"got {n} at {p:.2f}"  ->  `got ${n} at ${__fmt(p, '.2f')}`
     The interior of every {…} is a real expression, so it goes back through
     the translator — an f-string holding a comprehension still works. */
  function fstr(src, notes) {
    var out = String(src), m = maskOf(out, true), re = /\b(?:f|rf|fr)(['"])/gi, mm, guard = 0;
    while ((mm = re.exec(m)) && guard++ < 200) {
      var q = mm[1], qi = mm.index + mm[0].length - 1, end = m.indexOf(q, qi + 1);
      if (end < 0) break;
      var body = out.slice(qi + 1, end), res = '', i = 0, ch;
      while (i < body.length) {
        ch = body.charAt(i);
        if (ch === '{' && body.charAt(i + 1) === '{') { res += '{'; i += 2; continue; }
        if (ch === '}' && body.charAt(i + 1) === '}') { res += '}'; i += 2; continue; }
        if (ch === '{') {
          var d = 1, j = i + 1;
          for (; j < body.length && d; j++) {
            if (body.charAt(j) === '{') d++;
            else if (body.charAt(j) === '}') d--;
          }
          var inner = body.slice(i + 1, j - 1), sp = '';
          var cut = inner.lastIndexOf(':');
          if (cut > 0 && !/[)\]}'"]/.test(inner.slice(cut))) { sp = inner.slice(cut + 1); inner = inner.slice(0, cut); }
          res += '${' + (sp ? '__fmt(' + xfe(inner, notes) + ', ' + JSON.stringify(sp) + ')' : xfe(inner, notes)) + '}';
          i = j;
          continue;
        }
        if (ch === '`') { res += '\\`'; i++; continue; }
        if (ch === '$') { res += '\\$'; i++; continue; }
        res += ch; i++;
      }
      out = out.slice(0, mm.index) + '`' + res + '`' + out.slice(end + 1);
      m = maskOf(out, true);
      re.lastIndex = 0;
    }
    return out;
  }
  /* ------------------------------------------------------------ statements -- */
  function hasTopComma(s) {
    var m = maskOf(s, true), dm = depthMap(m), i;
    for (i = 0; i < m.length; i++) if (dm[i] === 0 && m.charAt(i) === ',') return true;
    return false;
  }

  var AUG = /^(?:\+|-|\*\*|\*|\/\/|\/|%|&|\||\^|>>|<<)=$/;

  function topAssign(body) {
    var m = maskOf(body, true), dm = depthMap(m), i, c, prev;
    for (i = 0; i < m.length; i++) {
      if (dm[i] !== 0) continue;
      c = m.charAt(i);
      if (c !== '=') continue;
      if (m.charAt(i + 1) === '=') { i++; continue; }               // ==
      prev = m.charAt(i - 1);
      if (prev === '!' || prev === '<' || prev === '>') continue;    // != <= >=
      var op = '=', start = i;
      if (/[-+*/%&|^]/.test(prev)) {
        start = i - 1;
        if (m.charAt(i - 2) === prev || (prev === '/' && m.charAt(i - 2) === '/')) start = i - 2;
        op = body.slice(start, i + 1);
        if (!AUG.test(op)) continue;
      }
      return { lhs: body.slice(0, start), op: op, rhs: body.slice(i + 1) };
    }
    return null;
  }

  function pyStmt(body, ctx) {
    var m, notes = ctx.notes;
    if (!body) return '';
    if (body === 'pass' || body === '...') return ';';
    if (body === 'break' || body === 'continue') return body + ';';
    if ((m = /^return\b\s*([\s\S]*)$/.exec(body))) {
      var v = m[1].trim();
      if (!v) return 'return;';
      return 'return ' + (hasTopComma(v) ? '[' + xfe(v, notes) + ']' : xfe(v, notes)) + ';';
    }
    if ((m = /^raise\b\s*([\s\S]*)$/.exec(body))) {
      var e = m[1].trim();
      if (!e) return 'throw __e;';
      if (/^[A-Za-z_$][\w$.]*\s*\(/.test(e)) {
        var open = e.indexOf('('), args = e.slice(open + 1, e.lastIndexOf(')'));
        return 'throw new Error(' + (args.trim() ? xfe(args, notes) : JSON.stringify(e.slice(0, open))) + ');';
      }
      return 'throw new Error(' + JSON.stringify(e) + ');';
    }
    if ((m = /^assert\b\s*([\s\S]*)$/.exec(body))) {
      var parts = splitArgs(m[1], maskOf(m[1], true));
      return 'if (!' + truth(xfe(parts[0] || 'false', notes)) + ') throw new Error(' +
             (parts[1] ? xfe(parts[1], notes) : '"assertion failed"') + ');';
    }
    if ((m = /^del\b\s*([\s\S]*)$/.exec(body))) {
      var dt = m[1].trim(), sub = /^([\s\S]+)\[([\s\S]+)\]$/.exec(dt);
      if (sub) return '__del(' + xfe(sub[1], notes) + ', ' + xfe(sub[2], notes) + ');';
      return 'delete ' + xfe(dt, notes) + ';';
    }
    if ((m = /^(?:global|nonlocal)\b\s*([\s\S]*)$/.exec(body))) {
      m[1].split(',').forEach(function (n) { ctx.global(n.trim()); });
      return ';';
    }
    if (/^(?:import|from)\b/.test(body)) {
      notes.push('imports are ignored — math, random and sys are built in');
      return '// ' + body;
    }
    if (/^@/.test(body)) { notes.push('decorators are ignored'); return '// ' + body; }
    if ((m = /^print\s+([^(=].*)$/.exec(body))) {
      notes.push('Python 2 print statement read as print(…)');
      return 'print(' + xfe(m[1], notes) + ');';
    }
    if (/^(?:async|await|yield)\b/.test(body)) {
      notes.push('async / await / yield are not supported by this runner');
      return '// ' + body;
    }

    var eq = topAssign(body);
    if (eq) {
      var tgt = eq.lhs.trim().replace(/\s*:\s*[^=]+$/, '');       // drop a type hint
      var rhs = xfe(eq.rhs.trim(), notes);
      if (eq.op === '=' && /^[A-Za-z_$][\w$]*$/.test(tgt)) {
        var fresh = !ctx.known(tgt);
        ctx.declare(tgt);
        return (fresh ? 'var ' : '') + tgt + ' = ' + rhs + ';';
      }
      if (eq.op === '=' && hasTopComma(tgt)) {
        var ns = tgt.split(','), any = false;
        ns.forEach(function (n) {
          n = n.trim();
          if (/^[A-Za-z_$][\w$]*$/.test(n)) { if (!ctx.known(n)) any = true; ctx.declare(n); }
        });
        return (any ? 'var ' : '') + '[' + xf(tgt, notes) + '] = ' +
               (hasTopComma(eq.rhs) ? '[' + rhs + ']' : rhs) + ';';
      }
      if (eq.op === '//=') return xf(tgt, notes) + ' = Math.floor(' + xf(tgt, notes) + ' / (' + rhs + '));';
      return xf(tgt, notes) + ' ' + eq.op + ' ' + rhs + ';';
    }
    return xfe(body, notes) + ';';
  }
  function params(text, notes, drop) {
    var parts = splitArgs(text, maskOf(text, true)), names = [], out = [];
    parts.forEach(function (p) {
      p = p.trim();
      if (!p) return;
      if (drop && (p === 'self' || p === 'cls')) return;
      if (/^\*\*/.test(p)) { notes.push('**kwargs is not supported'); return; }
      var star = /^\*/.test(p);
      p = p.replace(/^\*+/, '');
      var eq = p.indexOf('=');
      var nm = (eq < 0 ? p : p.slice(0, eq)).replace(/\s*:[\s\S]*$/, '').trim();
      var def = eq < 0 ? '' : p.slice(eq + 1).trim();
      if (!/^[A-Za-z_$][\w$]*$/.test(nm)) return;
      names.push(nm);
      out.push((star ? '...' : '') + nm + (def ? ' = ' + xfe(def, notes) : ''));
    });
    return { text: out.join(', '), names: names };
  }

  function headerJs(head, ctx) {
    var m, notes = ctx.notes;
    if ((m = /^def\s+([A-Za-z_$][\w$]*)\s*\(([\s\S]*)\)\s*(?:->[\s\S]*)?$/.exec(head))) {
      var inClass = ctx.inClass(), name = m[1];
      if (inClass && name === '__init__') name = 'constructor';
      else if (inClass && name === '__str__') name = 'toString';
      var ps = params(m[2], notes, inClass);
      if (!inClass) ctx.declare(name);
      ctx.pushScope(ps.names);
      return { js: (inClass ? '' : 'function ') + name + '(' + ps.text + ') {', scope: true };
    }
    if ((m = /^class\s+([A-Za-z_$][\w$]*)\s*(?:\(([\s\S]*)\))?$/.exec(head))) {
      var base = (m[2] || '').trim();
      if (base === 'object') base = '';
      ctx.declare(m[1]);
      ctx.classes[m[1]] = true;
      ctx.pushScope([]);
      return { js: 'class ' + m[1] + (base ? ' extends ' + base : '') + ' {', scope: true, cls: true };
    }
    if ((m = /^if\s+([\s\S]+)$/.exec(head)))    return { js: 'if (' + truth(xfe(m[1], notes)) + ') {' };
    if ((m = /^elif\s+([\s\S]+)$/.exec(head)))  return { js: 'else if (' + truth(xfe(m[1], notes)) + ') {' };
    if (/^else$/.test(head))                    return { js: 'else {' };
    if ((m = /^while\s+([\s\S]+)$/.exec(head))) return { js: 'while (' + truth(xfe(m[1], notes)) + ') {' };
    if ((m = /^for\s+([\s\S]+?)\s+in\s+([\s\S]+)$/.exec(head))) {
      var t = m[1].trim();
      t.split(',').forEach(function (n) { ctx.declare(n.trim()); });
      return { js: 'for (var ' + (hasTopComma(t) ? '[' + t + ']' : t) + ' of __iter(' + xfe(m[2], notes) + ')) {' };
    }
    if (/^try$/.test(head)) { ctx.caught = false; return { js: 'try {' }; }
    if ((m = /^except\b\s*([\s\S]*)$/.exec(head))) {
      var as = /\bas\s+([A-Za-z_$][\w$]*)/.exec(m[1]);
      if (ctx.caught) {
        notes.push('only the first except clause runs — JavaScript has one catch per try');
        return { js: 'if (true) {' };
      }
      ctx.caught = true;
      ctx.declare(as ? as[1] : '__e');
      return { js: 'catch (' + (as ? as[1] : '__e') + ') {' };
    }
    if (/^finally$/.test(head)) return { js: 'finally {' };
    if ((m = /^with\s+([\s\S]+?)(?:\s+as\s+([A-Za-z_$][\w$]*))?$/.exec(head))) {
      notes.push('a with block runs its body but opens and closes nothing');
      if (m[2]) ctx.declare(m[2]);
      return { js: '{' + (m[2] ? ' var ' + m[2] + ' = ' + xfe(m[1], notes) + ';' : '') };
    }
    if (/^(?:match|case)\b/.test(head)) { notes.push('match / case is not translated'); return { js: '{ /* ' + head + ' */' }; }
    return null;
  }
  /* ------------------------------------------------- Python: line handling ---
     Everything below turns physical lines into logical ones and back, and it
     all obeys one rule: a logical line comes out as ONE physical line, and any
     extra lines it ate come back as blanks. Line 12 of the Python is line 12
     of the JavaScript, so a stack trace can be read straight off the editor.
     --------------------------------------------------------------------- */
  function indentOf(s) { var m = /^[ ]*/.exec(String(s)); return m[0]; }

  /* Safe inside a template literal. Backslashes are left alone so that "\n" in
     a docstring still means a newline; only a trailing one has to be doubled,
     or it would escape the closing backtick. */
  function esc(s) {
    return String(s).replace(/`/g, '\\`').replace(/\$\{/g, '\\${').replace(/\\$/, '\\\\');
  }

  /* Collapse newlines that are not inside a string, so a statement spread over
     four source lines still emits as one. */
  function flat(s) {
    var i = 0, n = s.length, out = '', q = '', c;
    while (i < n) {
      c = s.charAt(i);
      if (q) {
        if (c === '\\') { out += s.substr(i, 2); i += 2; continue; }
        if (c === q) q = '';
        out += c; i++; continue;
      }
      if (c === '"' || c === "'" || c === '`') { q = c; out += c; i++; continue; }
      out += (c === '\n' ? ' ' : c); i++;
    }
    return out;
  }

  /* The colon that ends a block header, or -1. Last one at bracket depth 0:
     `if d[k]:` and `if f(lambda x: x):` both have inner colons that do not
     count, and `xs = {1: 2}` has none at all. */
  function topColon(code) {
    var mask = maskOf(code, true), d = 0, last = -1, i, c;
    for (i = 0; i < mask.length; i++) {
      c = mask.charAt(i);
      if (c === '(' || c === '[' || c === '{') d++;
      else if (c === ')' || c === ']' || c === '}') d--;
      else if (c === ':' && d === 0 && mask.charAt(i + 1) !== '=') last = i;
    }
    return last;
  }

  var HEAD = /^(?:def|class|if|elif|else|for|while|try|except|finally|with|match|case)\b/;
  /* How much of `s` is still open: brackets left unclosed and the triple quote
     left unterminated. Both mean the statement continues on the next line. */
  function pyScan(s) {
    var i = 0, n = s.length, d = 0, q = '', tq = '', c, three;
    while (i < n) {
      c = s.charAt(i);
      if (tq) {
        if (s.substr(i, 3) === tq) { tq = ''; i += 3; continue; }
        i += (c === '\\' ? 2 : 1); continue;
      }
      if (q) {
        if (c === '\n') { q = ''; i++; continue; }        // Python: cannot span
        i += (c === '\\' ? 2 : 1);
        if (c === q) q = '';
        continue;
      }
      three = s.substr(i, 3);
      if (three === '"""' || three === "'''") { tq = three; i += 3; continue; }
      if (c === '"' || c === "'") { q = c; i++; continue; }
      if (c === '#') { while (i < n && s.charAt(i) !== '\n') i++; continue; }
      if (c === '(' || c === '[' || c === '{') d++;
      else if (c === ')' || c === ']' || c === '}') d--;
      i++;
    }
    return { d: d, tq: tq };
  }

  /* Split the comments out of a logical line: code with every `#…` removed
     (newlines kept, so the fold count still works) and the first one's text. */
  function pyCut(s) {
    var i = 0, n = s.length, q = '', tq = '', out = '', note = '', c, three, j;
    while (i < n) {
      c = s.charAt(i);
      if (tq) {
        if (s.substr(i, 3) === tq) { out += tq; i += 3; tq = ''; continue; }
        if (c === '\\') { out += s.substr(i, 2); i += 2; continue; }
        out += c; i++; continue;
      }
      if (q) {
        if (c === '\n') { q = ''; out += c; i++; continue; }
        if (c === '\\') { out += s.substr(i, 2); i += 2; continue; }
        if (c === q) q = '';
        out += c; i++; continue;
      }
      three = s.substr(i, 3);
      if (three === '"""' || three === "'''") { tq = three; out += three; i += 3; continue; }
      if (c === '"' || c === "'") { q = c; out += c; i++; continue; }
      if (c === '#') {
        j = s.indexOf('\n', i);
        if (j < 0) j = n;
        if (!note) note = s.slice(i + 1, j).trim();
        i = j;                                            // leave the newline
        continue;
      }
      out += c; i++;
    }
    return { code: out, note: note };
  }
  /* Triple-quoted strings become template literals — the one place a JavaScript
     string is allowed to hold the newlines the Python one held. */
  function tq2tpl(s) {
    var i = 0, n = s.length, out = '', q = '', c, three, end;
    while (i < n) {
      c = s.charAt(i);
      if (q) {
        if (c === '\\') { out += s.substr(i, 2); i += 2; continue; }
        if (c === q) q = '';
        out += c; i++; continue;
      }
      three = s.substr(i, 3);
      if (three === '"""' || three === "'''") {
        end = s.indexOf(three, i + 3);
        if (end < 0) end = n;
        out += '`' + esc(s.slice(i + 3, end)) + '`';
        i = Math.min(n, end + 3);
        continue;
      }
      if (c === '"' || c === "'") { q = c; out += c; i++; continue; }
      out += c; i++;
    }
    return out;
  }

  function newlines(s) { return (String(s).match(/\n/g) || []).length; }
  function uniq(xs) {
    var seen = {}, out = [];
    xs.forEach(function (x) { if (x && !seen[x]) { seen[x] = 1; out.push(x); } });
    return out;
  }

  /* ------------------------------------------------------------- L.py2js ---
     Python in, JavaScript out, one line for one line. Indentation drives a
     block stack, and a block's closing brace is PREFIXED onto the line that
     dedented — which is both why `} else if (…) {` forms itself and why
     nothing below ever shifts. Declarations are worked out as we go: the first
     bare assignment to a name in a scope gets `var`, so locals stay local and
     recursion still finds itself.
     --------------------------------------------------------------------- */
  L.py2js = function (text) {
    var lines = String(text == null ? '' : text).replace(/\r\n?/g, '\n').split('\n');
    var notes = [], out = [], stack = [], scopes = [{ names: {}, globals: {} }];
    var top = scopes[0], logical = [], buf = '', start = 0, eaten = 0, i, st;

    var ctx = {
      notes: notes,
      caught: false,
      classes: {},
      known: function (n) { var s = scopes[scopes.length - 1]; return !!(s.names[n] || s.globals[n]); },
      declare: function (n) { if (/^[A-Za-z_$][\w$]*$/.test(n || '')) scopes[scopes.length - 1].names[n] = true; },
      global: function (n) { if (/^[A-Za-z_$][\w$]*$/.test(n || '')) scopes[scopes.length - 1].globals[n] = true; },
      inClass: function () { return !!(stack.length && stack[stack.length - 1].cls); },
      pushScope: function (ps) {
        var s = { names: {}, globals: {} };
        (ps || []).forEach(function (p) { s.names[p] = true; });
        scopes.push(s);
      }
    };

    function fill(n) { var k; for (k = 0; k < n; k++) out.push(''); }

    /* Fold physical lines into logical ones: an open bracket, an open triple
       quote or a trailing backslash all mean "not finished yet". */
    for (i = 0; i < lines.length; i++) {
      if (buf === '') { start = i; buf = lines[i].replace(/\t/g, '    '); }
      else { buf += '\n' + lines[i].replace(/\t/g, '    '); eaten++; }
      st = pyScan(buf);
      if ((st.d > 0 || st.tq || /\\\s*$/.test(buf)) && i < lines.length - 1) continue;
      logical.push({ text: buf, eaten: eaten });
      buf = '';
      eaten = 0;
    }
    for (i = 0; i < logical.length; i++) {
      var cut = pyCut(logical[i].text);
      var code = tq2tpl(cut.code.replace(/\\\s*\n/g, ' ')).replace(/\s+$/, '');
      var note = cut.note, body = code.trim(), ind = indentOf(code);
      var pre = '', js, ci, h, inline;

      /* Blank and comment-only lines carry no indentation meaning. */
      if (!body) {
        out.push(note ? ind + '// ' + note : '');
        fill(logical[i].eaten);
        continue;
      }

      while (stack.length && ind.length <= stack[stack.length - 1].col) {
        if (stack.pop().scope) scopes.pop();
        pre += '} ';
      }

      ci = HEAD.test(body) ? topColon(body) : -1;
      h = ci >= 0 ? headerJs(body.slice(0, ci).trim(), ctx) : null;
      if (h) {
        inline = body.slice(ci + 1).trim();                 // `if x: y = 1`
        if (inline) {
          js = h.js + ' ' + pyStmt(inline, ctx) + ' }';
          if (h.scope) scopes.pop();
        } else {
          js = h.js;
          stack.push({ col: ind.length, scope: h.scope, cls: h.cls });
        }
      } else {
        js = pyStmt(body, ctx);
      }

      js = flat(ind + pre + js);
      out.push(js + (note ? ' // ' + note : ''));
      fill(logical[i].eaten - newlines(js));
    }

    if (stack.length) {                                    // close what is open
      var tail = '';
      while (stack.length) { if (stack.pop().scope) scopes.pop(); tail += '} '; }
      out.push(tail);
    }

    /* Python calls a class to build one; JavaScript insists on `new`. We know
       every class we translated, so put it in — but not on `x.Dog(`, not on
       `new Dog(` again, and not inside a string. */
    var cnames = Object.keys(ctx.classes);
    if (cnames.length) {
      var cre = new RegExp('(^|[^.\\w$])(' + cnames.join('|') + ')\\s*\\(', 'g');
      out = out.map(function (line) {
        var mask = maskOf(line, false), hits = [], mm, k;
        cre.lastIndex = 0;
        while ((mm = cre.exec(mask))) {
          if (mm.index === cre.lastIndex) cre.lastIndex++;
          if (/\bnew\s+$/.test(mask.slice(0, mm.index + mm[1].length))) continue;
          hits.push(mm.index + mm[1].length);
        }
        for (k = hits.length - 1; k >= 0; k--) line = line.slice(0, hits[k]) + 'new ' + line.slice(hits[k]);
        return line;
      });
    }

    return { code: out.join('\n'), notes: uniq(notes), vars: Object.keys(top.names) };
  };
  /* A parenthesised group with a comma in it is a tuple, and a tuple is an
     array here — otherwise `("a", 1)` would quietly evaluate to `1`. Anything
     that looks like a call is left alone, and so is `x in (1, 2)`, where the
     word before the bracket only looks like a callee. */
  var KWBEFORE = /(?:^|[^\w$.])(?:in|not|and|or|is|if|elif|else|while|for|return|assert|raise|yield|lambda|del)\s*$/;

  function tuples(src) {
    var out = String(src), m = maskOf(out, true), i, close, before, inner;
    for (i = out.length - 1; i >= 0; i--) {
      if (m.charAt(i) !== '(') continue;
      before = out.slice(0, i);
      if (/[\w$)\]]\s*$/.test(before) && !KWBEFORE.test(before)) continue;
      close = closer(m, i);
      if (close < 0) continue;
      inner = out.slice(i + 1, close);
      if (!hasTopComma(inner)) continue;
      out = out.slice(0, i) + '[' + inner + ']' + out.slice(close + 1);
      m = maskOf(out, true);
    }
    return out;
  }

  /* Keyword arguments. JavaScript has none, so they go positionally — which is
     right for the handful the builtins take (`key=`, `reverse=`, `start=`) and
     wrong quietly enough elsewhere that it earns a note. print's `sep=`/`end=`
     change the output rather than the value, so those arguments are dropped. */
  var KW_OK = /^(?:key|reverse|start|base|default)$/;
  var KW_PRINT = /^(?:sep|end|file|flush)$/;

  function kwargs(src, notes) {
    var out = String(src), m = maskOf(out, true), i, close, before, callee, parts, keep;
    for (i = out.length - 1; i >= 0; i--) {
      if (m.charAt(i) !== '(') continue;
      before = out.slice(0, i);
      callee = /([A-Za-z_$][\w$]*)\s*$/.exec(before);
      if (!callee || KWBEFORE.test(before)) continue;
      close = closer(m, i);
      if (close < 0) continue;
      parts = splitArgs(out.slice(i + 1, close), maskOf(out.slice(i + 1, close), true));
      keep = [];
      var hit = false;
      parts.forEach(function (p) {
        var kw = /^\s*([A-Za-z_$][\w$]*)\s*=(?!=)([\s\S]*)$/.exec(p);
        if (!kw) { keep.push(p); return; }
        hit = true;
        if (callee[1] === 'print' && KW_PRINT.test(kw[1])) {
          notes.push('print(' + kw[1] + '=…) is dropped — output spacing is fixed here');
          return;
        }
        if (!KW_OK.test(kw[1])) notes.push('keyword argument ' + kw[1] + '= is passed by position');
        keep.push(kw[2]);
      });
      if (!hit) continue;
      out = out.slice(0, i + 1) + keep.join(', ') + out.slice(close);
      m = maskOf(out, true);
    }
    return out;
  }
/*__NEXT__*/
})(window.FF = window.FF || {});
