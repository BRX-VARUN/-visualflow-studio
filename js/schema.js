/* ==========================================================================
   schema.js — the declared data model, pulled out of the source
   --------------------------------------------------------------------------
   An ER diagram is only worth drawing if every box on it was declared
   somewhere. So nothing here is inferred from control flow, from a file name,
   or from an import: this file reads the places where a developer writes a
   schema down, and reports what is written there — with the file and line
   behind every entity, attribute and relationship.

   Sources, strongest first:
     sql         CREATE TABLE / ALTER TABLE … FOREIGN KEY
     prisma      model blocks in a .prisma schema
     django      class X(models.Model) with ForeignKey / ManyToManyField
     sqlalchemy  Column(...) / ForeignKey('t.c') / relationship(...)
     mongoose    new Schema({...}) with ref:
     typeorm     @Entity + @Column + @ManyToOne …   (TypeScript)
     jpa         @Entity + @Column + @ManyToOne …   (Java / Kotlin)
     sequelize   define(...) / init(...) + hasMany / belongsTo

   and, only when none of those matched anywhere in the project:
     class       plain data holders — dataclass, Pydantic, TS interface, Go
                 struct, Java record, Kotlin data class, Rust struct. A class
                 is not a table, so this produces a *code model* and says so:
                 `m.mode` is 'code-model', nothing gets a primary key, a field
                 that points at another record is an association and not a
                 foreign key, and no database cardinality is claimed.

   Cardinality is read, not assumed. A foreign key makes its holder the many
   side; UNIQUE or PRIMARY KEY on those same columns makes it one-to-one; NOT
   NULL makes the parent end mandatory. Where the source cannot say, the model
   says `0..N` rather than inventing a `1`.

   Every entity, attribute and relationship carries how well it is supported:

     declared            the file says it — SQL DDL, a .prisma schema
     framework-declared  an ORM says it, in its own words
     weak-inferred       worked out from a name or a type, not declared
     unsupported         no evidence at all; never rendered as an ER fact

   with a confidence to go with it, so a reader — and the details panel — can
   tell a foreign key that was written down from one that was guessed at.
   ========================================================================== */

(function (FF) {
  'use strict';

  /* Ceilings, not editorial judgement. They exist so that a 500-table warehouse
     cannot lock the browser up, and every one of them is counted and reported:
     `m.found` against `m.entities.length` is what lets the diagram say "240 of
     317 entities displayed" instead of quietly showing part of a schema as if it
     were the whole of it. */
  var MAX_ENT  = 240;
  var MAX_ATTR = 120;
  var MAX_EXT  = 60;    /* referenced-but-never-declared stubs */

  /* ---------- text preparation ------------------------------------------ */

  var LINE_MARK = {
    sql: ['--', '#'], python: ['#'], ruby: ['#'], shell: ['#'], perl: ['#'],
    yaml: ['#'], toml: ['#'], r: ['#'], elixir: ['#'], ini: [';', '#']
  };

  function marksFor(lang, path) {
    if (/\.prisma$/i.test(path)) return ['//'];
    if (LINE_MARK[lang]) return LINE_MARK[lang];
    var tr = FF.srcTraits(lang);
    return tr && tr.line ? tr.line : ['//'];
  }

  /* Blank the comments, keep every string body — including Python's triple
     quoted ones, which srcparse's `bare` throws away (rightly, for its own
     purposes). `cursor.execute("""CREATE TABLE …""")` is a declared schema and
     losing it would mean drawing nothing for half the Python projects in the
     world. Same length in, same length out, so an offset found here still
     indexes the raw text and the line table. */
  function noComments(text, marks) {
    var n = text.length, out = new Array(n), i = 0;

    function blank(a, b) {
      for (var k = a; k < b && k < n; k++) {
        var c = text.charAt(k);
        out[k] = c === '\n' ? c : ' ';
      }
    }
    function keep(a, b) { for (var k = a; k < b && k < n; k++) out[k] = text.charAt(k); }

    while (i < n) {
      var mk = null;
      for (var L = 0; L < marks.length; L++) {
        if (text.substr(i, marks[L].length) === marks[L]) { mk = marks[L]; break; }
      }
      if (mk) {
        var eol = text.indexOf('\n', i);
        if (eol < 0) eol = n;
        blank(i, eol); i = eol; continue;
      }
      if (text.substr(i, 2) === '/*') {
        var be = text.indexOf('*/', i + 2);
        be = be < 0 ? n : be + 2;
        blank(i, be); i = be; continue;
      }
      var t3 = text.substr(i, 3);
      if (t3 === '"""' || t3 === "'''") {
        var c3 = text.indexOf(t3, i + 3);
        c3 = c3 < 0 ? n : c3 + 3;
        keep(i, c3); i = c3; continue;
      }
      var q = text.charAt(i);
      if (q === '"' || q === "'" || q === '`') {
        var j = strEnd(text, i);
        keep(i, j); i = j; continue;
      }
      out[i] = text.charAt(i); i++;
    }
    return out.join('');
  }

  /* ---------- balanced spans -------------------------------------------- */

  var PAIR = { '(': ')', '[': ']', '{': '}' };

  /* Index just past the closing quote of the string starting at `i`. An
     unterminated single-quote is a stray apostrophe, not a string that eats the
     rest of the file — stop at the newline. */
  function strEnd(s, i) {
    var q = s.charAt(i), n = s.length, k = i + 1;
    while (k < n) {
      var c = s.charAt(k);
      if (c === '\\') { k += 2; continue; }
      if (c === q) return k + 1;
      if (c === '\n' && q !== '`') return k;
      k++;
    }
    return n;
  }

  /* Rewrite only the parts of `s` that are not inside a quoted string, leaving
     every literal exactly as written. Any text substitution that means a keyword
     has to go through here, or it edits the data as well as the code. */
  function outside(s, fn) {
    var out = '', run = 0, i = 0, n = s.length;
    while (i < n) {
      var c = s.charAt(i);
      if (c === '"' || c === "'") {
        var e = strEnd(s, i);
        out += fn(s.slice(run, i)) + s.slice(i, e);
        run = i = e;
        continue;
      }
      i++;
    }
    return out + fn(s.slice(run));
  }

  /* Index just past the bracket that closes the one at `i`, or -1 if the file
     is unbalanced. Quoted text is skipped, so a `)` inside a default value
     cannot close a column list early. */
  function span(s, i) {
    if (!PAIR[s.charAt(i)]) return -1;
    var d = 0, k = i, n = s.length;
    while (k < n) {
      var c = s.charAt(k);
      if (c === '"' || c === "'" || c === '`') { k = strEnd(s, k); continue; }
      if (PAIR[c]) { d++; k++; continue; }
      if (c === ')' || c === ']' || c === '}') { d--; if (d <= 0) return k + 1; k++; continue; }
      k++;
    }
    return -1;
  }

  /* Index just past the `>` that closes the generic argument list opened at `i`,
     or -1 when that `<` was a comparison. `Record<string, string>` and
     `Map<string, () => void>` are single type expressions however they wrap, so
     the search crosses newlines; the characters that can only occur outside an
     argument list end it. */
  function genEnd(s, i) {
    if (s.charAt(i) !== '<') return -1;
    var d = 0, k = i, n = s.length;
    while (k < n) {
      var c = s.charAt(k);
      if (c === '"' || c === "'" || c === '`') { k = strEnd(s, k); continue; }
      if (c === '(' || c === '[') { var p = span(s, k); if (p < 0) return -1; k = p; continue; }
      if (c === '<') d++;
      else if (c === '>') {
        if (s.charAt(k - 1) !== '=') { d--; if (d <= 0) return k + 1; }
      } else if (c === ';' || c === '{' || c === '}' || c === ')') return -1;
      k++;
    }
    return -1;
  }

  /* Split on `ch`, but only at bracket depth zero and never inside a string —
     which is the whole difference between reading `NUMERIC(10,2)` as one column
     and reading it as two. */
  function splitTop(s, ch) {
    var out = [], start = 0, d = 0, k = 0, n = s.length;
    while (k < n) {
      var c = s.charAt(k);
      if (c === '"' || c === "'" || c === '`') { k = strEnd(s, k); continue; }
      if (PAIR[c]) { d++; k++; continue; }
      if (c === ')' || c === ']' || c === '}') { d--; k++; continue; }
      if (c === ch && d === 0) { out.push(s.slice(start, k)); start = k + 1; }
      k++;
    }
    out.push(s.slice(start));
    return out;
  }

  /* The text between the bracket at `i` and its partner, spanned across the
     whole file. Field declarations wrap over several lines far more often than
     not, and reading only the first line of
     `author = models.ForeignKey(\n  User,\n  on_delete=CASCADE)`
     would lose both the target and every option. Falls back to the remainder of
     the line when the brackets do not balance. */
  function callArgs(s, i) {
    if (i < 0) return '';
    var end = span(s, i);
    if (end > 0) return s.slice(i + 1, end - 1);
    var nl = s.indexOf('\n', i);
    return s.slice(i + 1, nl < 0 ? s.length : nl);
  }

  /* ---------- per-file text views --------------------------------------- */

  function lineTable(text) {
    var at = [0];
    for (var i = 0; i < text.length; i++) if (text.charAt(i) === '\n') at.push(i + 1);
    return at;
  }
  function lineAt(at, off) {
    var lo = 0, hi = at.length - 1;
    while (lo < hi) { var mid = (lo + hi + 1) >> 1; if (at[mid] <= off) lo = mid; else hi = mid - 1; }
    return lo + 1;
  }

  function indentOf(s) { return /^[ \t]*/.exec(s)[0].replace(/\t/g, '    ').length; }

  /* Three views of one file, all the same length so one offset indexes all of
     them: `code` for structure (strings blanked), `bare` for names that live
     inside strings, `ncom` for embedded SQL. */
  function prep(file) {
    var tr = FF.srcTraits(file.lang);
    var st = tr ? FF._strip(file.text, tr) : null;
    var nc = noComments(file.text, marksFor(file.lang, file.path));
    return {
      code: st ? st.code : nc,
      bare: st ? st.bare : nc,
      ncom: nc,
      at: lineTable(file.text)
    };
  }

  /* ---------- the model -------------------------------------------------- */

  function key(s) {
    return String(s == null ? '' : s).toLowerCase().replace(/[^a-z0-9]/g, '');
  }

  function clean(id) {
    return String(id == null ? '' : id).replace(/[`"\[\]]/g, '').split('.').pop().trim();
  }

  function trimTo(s, n) {
    s = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
    return s.length > n ? s.slice(0, n - 1) + '…' : s;
  }

  /* Naive de-pluralising, used for one job only: matching a model called `Post`
     to the table it was declared against, `posts`. It is not grammar, and the
     model records when it had to guess. */
  function forms(name) {
    var k = key(name), out = [k];
    if (/ies$/.test(k)) out.push(k.slice(0, -3) + 'y');
    if (/(?:s|x|z|ch|sh)es$/.test(k)) out.push(k.slice(0, -2));
    if (/s$/.test(k)) out.push(k.slice(0, -1));
    if (/y$/.test(k)) out.push(k.slice(0, -1) + 'ies');
    out.push(k + 's');
    return out;
  }

  var seq = 0;

  function model() {
    return { entities: [], rels: [], byKey: {}, pend: [], notes: [], src: {},
             where: {}, dropped: 0, droppedExt: 0, found: 0, guessed: 0,
             migDrop: false, mode: 'empty', rejected: [], cur: '',
             migOps: [], migUnres: [], migCons: {}, read: {}, diag: [] };
  }

  /* `notes` is the prose a reader sees; `diag` is the same disclosure with a
     severity on it, for the project-wide diagnostics list. One call writes both
     so the two can never drift — a note that exists only in prose is a note the
     diagnostics panel silently loses. */
  function note(m, s, level, code) {
    if (m.notes.indexOf(s) >= 0) return;
    m.notes.push(s);
    m.diag.push({ level: level || 'WARNING', code: code || 'schema',
                  msg: s, path: '', line: 0 });
  }

  function lookup(m, name) {
    var f = forms(name);
    for (var i = 0; i < f.length; i++) if (m.byKey[f[i]]) return m.byKey[f[i]];
    return null;
  }

  /* One entity per declared table or model. A second source describing the same
     thing — a schema.sql *and* the ORM classes mapped onto it — fills in what
     the first left blank instead of adding a second box for the same table. */
  function entity(m, name, o) {
    o = o || {};
    name = clean(name);
    if (!name) return null;

    var hit = lookup(m, name) || (o.table ? lookup(m, o.table) : null);
    if (hit) {
      if (o.table && !hit.table) { hit.table = o.table; m.byKey[key(o.table)] = hit; }
      /* An `ALTER TABLE users ADD …` read before anything declares `users` creates
         the entity, and its citation then points at the alteration rather than the
         declaration. Path order decides which of the two is read first, so a table
         defined in schema.sql and altered under migrations/ loses the coin toss on
         the alphabet. A declaring statement corrects a location a mention set. */
      if (hit.mention && !o.mention && o.file) {
        hit.mention = false; hit.file = o.file; hit.line = o.line || 0;
      }
      if (hit.external && !o.external) {          /* a stub just got declared */
        hit.external = false; hit.name = name;
        hit.file = o.file || ''; hit.line = o.line || 0;
        hit.kind = o.kind || hit.kind; hit.source = o.source || hit.source;
        if (o.source) m.src[o.source] = (m.src[o.source] || 0) + 1;
      }
      return hit;
    }
    if (m.entities.length >= MAX_ENT) { m.dropped++; m.found++; return null; }

    m.found++;
    var e = { id: 'E' + (++seq), name: name, table: o.table || '',
              kind: o.kind || 'table', source: o.source || '',
              file: o.file || '', line: o.line || 0,
              attrs: [], byAttr: {}, notes: [],
              assoc: false, junction: false, weak: false, abstract: !!o.abstract,
              external: !!o.external, mention: !!o.mention, deg: 0, pair: null, moreAttrs: 0,
              score: o.score || 0, pkCols: [], evidence: '', conf: 0 };
    m.entities.push(e);
    m.byKey[key(name)] = e;
    if (o.table) m.byKey[key(o.table)] = e;
    if (o.source) m.src[o.source] = (m.src[o.source] || 0) + 1;
    if (o.file) m.where[o.file] = (m.where[o.file] || 0) + 1;
    return e;
  }

  /* Attributes merge the same way: two sources may each know half of it.
     `fk` is a declared foreign key. `ref` is the code model's answer to it — a
     field whose type is another record — and is deliberately a different field
     so that nothing downstream can print it as a key the database enforces. */
  function attr(m, e, o) {
    if (!e) return null;
    var nm = clean(o.name);
    if (!nm || /^[0-9]/.test(nm)) return null;
    var k = key(nm);
    var a = e.byAttr[k];
    if (!a) {
      if (e.attrs.length >= MAX_ATTR) {
        e.moreAttrs = (e.moreAttrs || 0) + 1;
        return null;
      }
      a = { name: nm, type: '', pk: false, fk: '', ref: '', uniq: false,
            req: false, opt: false, list: false, note: '', line: 0, file: '',
            evidence: '', conf: 0 };
      e.attrs.push(a); e.byAttr[k] = a;
    }
    if (o.type && !a.type) a.type = trimTo(o.type, 34);
    if (o.pk)   { a.pk = true; a.req = true; }
    if (o.uniq)  a.uniq = true;
    if (o.req)   a.req = true;
    if (o.opt)   a.opt = true;
    if (o.list)  a.list = true;
    if (o.fk && !a.fk) a.fk = o.fk;
    if (o.ref && !a.ref) a.ref = o.ref;
    if (o.note && !a.note) a.note = o.note;
    /* File and line are set together or not at all. A column can be added by a
       migration in a file the entity was never declared in, so the entity's own
       file is not a substitute — and half a citation is worse than none, because
       it points a reader at the wrong line of the right file. `m.cur` is the file
       the current reader is inside; it is blank outside that pass. */
    if (o.line && !a.line) { a.line = o.line; a.file = o.file || m.cur || ''; }
    return a;
  }

  /* `from` is the side that carries the reference — the child, the many side.
     The target is recorded as a name because a schema may point at a table
     declared later in the file, or in a file not read yet. `side` says whether
     the declaration that produced this edge was a collection or a single
     reference, which is how a pair of ORM back-references is turned into one
     honest edge in finish(). `cols` always names the foreign-key columns on the
     child, whichever end declared them, and `colGuess` records that the name is
     the framework's default rather than something the source spelled out. */
  function rel(m, o) {
    if (!o.from || !o.toName) return;
    var side = o.side || (o.owned ? 'one' : '');
    m.pend.push({
      from: o.from, toName: clean(o.toName), kind: o.kind || '1:N',
      label: o.label || '', via: trimTo(o.via, 88), owned: !!o.owned,
      /* A declaration that describes the collection end, or that points back at
         somebody else's foreign key, has said nothing about whether that key is
         mandatory — `required` on an array of refs constrains the array. Dropping
         it here rather than at each call site keeps every reader honest by
         default; a witness on the child end can still set it in mergeRel. */
      side: side, req: !!o.req && side !== 'list' && !o.back, back: !!o.back,
      inferred: !!o.inferred,
      through: o.through || '', identifying: !!o.identifying,
      cols: o.cols || null, refCols: o.refCols || null,
      colGuess: !!o.colGuess, code: !!o.code, source: o.source || '',
      cons: o.cons || '', dead: false,
      file: o.file || '', line: o.line || 0
    });
  }

  /* ---------- 1. SQL DDL ------------------------------------------------- */

  /* Keywords that end a column's type and begin its constraints. Without this
     list a column reads as `status VARCHAR NOT NULL DEFAULT active` typed
     "VARCHAR NOT NULL DEFAULT active". */
  var COL_STOP = {
    primary: 1, foreign: 1, unique: 1, not: 1, 'null': 1, 'default': 1,
    references: 1, check: 1, constraint: 1, auto_increment: 1, autoincrement: 1,
    generated: 1, identity: 1, collate: 1, comment: 1, on: 1, as: 1,
    stored: 1, virtual: 1, key: 1, always: 1, first: 1, after: 1
  };

  /* A table body holds constraints as well as columns, and `KEY idx_a (a)` is
     MySQL for an index — reading it as a column would invent an attribute
     called "KEY". */
  var NOT_COL = /^(?:PRIMARY\s+KEY|FOREIGN\s+KEY|UNIQUE\b|KEY\b|INDEX\b|CHECK\b|CONSTRAINT\b|EXCLUDE\b|PERIOD\b|LIKE\b|INHERITS\b|FULLTEXT\b|SPATIAL\b|PARTITION\b)/i;

  /* One notion of "a SQL identifier", used by every pattern below that has to
     name a table or a column. A quoted identifier is whatever sits between the
     quotes — `"order items"`, `[Order Items]`, `` `order items` `` are all legal
     and all appear in real dumps — so it cannot be spelled as a character class,
     which is what six copies of `[`"\[\]\w.$]+` were doing: they read
     `CREATE TABLE "order items"` as nothing at all. Newlines stay excluded so an
     unbalanced quote in a broken file cannot swallow the rest of it. Dotted
     qualifiers are one or more parts, which is how `[dbo].[Users]` and
     `` `db`.`t` `` arrive; clean() drops the quotes and keeps the last part. */
  var ID = '(?:`[^`\\n]+`|"[^"\\n]+"|\\[[^\\]\\n]+\\]|[\\w$]+)';
  var QN = ID + '(?:\\s*\\.\\s*' + ID + ')*';

  var RE_TABLE = new RegExp('\\bCREATE\\s+(?:OR\\s+REPLACE\\s+)?' +
    '(?:(?:GLOBAL|LOCAL)\\s+)?(?:TEMP(?:ORARY)?\\s+)?(?:UNLOGGED\\s+)?TABLE\\s+' +
    '(?:IF\\s+NOT\\s+EXISTS\\s+)?(' + QN + ')\\s*\\(', 'gi');
  /* Postgres and MySQL dumps put every foreign key, primary key and unique
     constraint in an `ALTER TABLE` after the fact, so a reader that looks only
     inside `CREATE TABLE` finds a schema with no relationships in it at all.
     Each `ADD` clause is handed to the same reader the column list uses. */
  var RE_ALTER = new RegExp('\\bALTER\\s+TABLE\\s+(?:(?:ONLY|IF\\s+EXISTS)\\s+)*(' +
    QN + ')\\s+([\\s\\S]*?)(?:;|$)', 'gi');
  var RE_ADD = /^\s*ADD\s+(?:COLUMN\s+(?:IF\s+NOT\s+EXISTS\s+)?)?([\s\S]*)$/i;

  function colList(s) {
    return splitTop(String(s == null ? '' : s), ',').map(function (x) {
      return clean(x.trim().replace(/\s+(?:ASC|DESC)$/i, ''));
    }).filter(Boolean);
  }

  function sqlType(rest) {
    var s = rest.replace(/^\s+/, ''), out = '', k = 0;
    while (k < s.length) {
      var w = /^([A-Za-z_][\w]*)/.exec(s.slice(k));
      if (!w || COL_STOP[w[1].toLowerCase()]) break;
      out += (out ? ' ' : '') + w[1];
      k += w[1].length;
      var p = /^\s*\(/.exec(s.slice(k));
      if (p) {
        var st = k + p[0].length - 1, en = span(s, st);
        if (en > 0) { out += s.slice(st, en).replace(/\s+/g, ''); k = en; }
      }
      if (/^\s*\[\s*\]/.test(s.slice(k))) { out += '[]'; break; }
      var sp = /^\s+/.exec(s.slice(k));
      if (!sp) break;
      k += sp[0].length;
    }
    return out;
  }

  function sqlFk(m, child, cs, target, pcs, o) {
    cs.forEach(function (c, i) {
      attr(m, child, { name: c, fk: clean(target) + (pcs[i] ? '.' + pcs[i] : ''), line: o.line });
    });
    rel(m, { from: child.id, toName: target, kind: '1:N', owned: true, side: 'one',
             label: cs.join(', '), via: o.via, cols: cs, refCols: pcs,
             source: 'sql', file: o.file, line: o.line });
  }

  function sqlPass(m, file, t) {
    var s = t.ncom, hit;

    RE_TABLE.lastIndex = 0;
    while ((hit = RE_TABLE.exec(s))) {
      var open = hit.index + hit[0].length - 1;
      var end = span(s, open);
      if (end < 0) { RE_TABLE.lastIndex = open + 1; continue; }

      var name = clean(hit[1]);
      var e = entity(m, name, { table: name, kind: 'table', source: 'sql',
                                file: file.path, line: lineAt(t.at, hit.index) });
      RE_TABLE.lastIndex = end;
      if (!e) continue;

      var body = s.slice(open + 1, end - 1);
      var parts = splitTop(body, ','), at = open + 1;
      for (var i = 0; i < parts.length; i++) {
        sqlPart(m, e, parts[i], file,
                lineAt(t.at, at + (/^\s*/.exec(parts[i]) || [''])[0].length));
        at += parts[i].length + 1;
      }
    }

    RE_ALTER.lastIndex = 0;
    while ((hit = RE_ALTER.exec(s))) {
      var ln = lineAt(t.at, hit.index);
      var body2 = hit[2];
      if (!/^\s*ADD\b/i.test(body2)) continue;
      var owner = entity(m, clean(hit[1]), { table: clean(hit[1]), kind: 'table',
                                             source: 'sql', file: file.path, line: ln,
                                             mention: true });
      if (!owner) continue;
      splitTop(body2, ',').forEach(function (clause) {
        var add = RE_ADD.exec(clause);
        if (add) sqlPart(m, owner, add[1], file, ln);
      });
    }
  }

  function sqlPart(m, e, part, file, ln) {
    var d = part.trim();
    if (!d) return;
    if (/^CONSTRAINT\b/i.test(d)) d = d.replace(new RegExp('^CONSTRAINT\\s+' + QN + '\\s*', 'i'), '');

    var mm = /^PRIMARY\s+KEY\s*\(([\s\S]*)\)\s*$/i.exec(d);
    if (mm) {
      colList(mm[1]).forEach(function (c) { attr(m, e, { name: c, pk: true, line: ln }); });
      return;
    }
    mm = new RegExp('^FOREIGN\\s+KEY\\s*\\(([\\s\\S]*?)\\)\\s*REFERENCES\\s+(' + QN +
                    ')\\s*(?:\\(([\\s\\S]*?)\\))?', 'i').exec(d);
    if (mm) {
      sqlFk(m, e, colList(mm[1]), clean(mm[2]), colList(mm[3]),
            { file: file.path, line: ln, via: d });
      return;
    }
    mm = new RegExp('^UNIQUE(?:\\s+(?:KEY|INDEX))?(?:\\s+' + QN +
                    ')?\\s*\\(([\\s\\S]*)\\)\\s*$', 'i').exec(d);
    if (mm) {
      var cs = colList(mm[1]);
      if (cs.length === 1) attr(m, e, { name: cs[0], uniq: true, line: ln });
      else if (cs.length) e.notes.push('unique together: ' + cs.join(', '));
      return;
    }
    if (NOT_COL.test(d)) return;

    var nm = new RegExp('^(' + ID + ')').exec(d);
    if (!nm) return;
    var rest = d.slice(nm[0].length);
    var isPk = /\bPRIMARY\s+KEY\b/i.test(rest);
    attr(m, e, {
      name: clean(nm[0]), type: sqlType(rest), line: ln, pk: isPk,
      uniq: /\bUNIQUE\b/i.test(rest),
      req: isPk || /\bNOT\s+NULL\b/i.test(rest)
    });
    var r = new RegExp('\\bREFERENCES\\s+(' + QN + ')\\s*(?:\\(([\\s\\S]*?)\\))?', 'i').exec(rest);
    if (r) {
      sqlFk(m, e, [clean(nm[0])], clean(r[1]), colList(r[2]),
            { file: file.path, line: ln, via: d });
    }
  }

  /* ---------- 2. Prisma -------------------------------------------------- */

  var PRISMA_SCALAR = { Int:1, BigInt:1, Float:1, Decimal:1, String:1, Boolean:1,
                        DateTime:1, Json:1, Bytes:1, Unsupported:1 };

  function prismaPass(m, file, t) {
    var s = t.ncom, hit;

    /* Enums first: an enum-typed field is a scalar, and mistaking one for a
       relation would draw an edge to a box that is not an entity. */
    var enums = {}, re = /\benum\s+(\w+)\s*\{/g;
    while ((hit = re.exec(s))) enums[hit[1]] = 1;

    var rm = /\bmodel\s+(\w+)\s*\{/g;
    while ((hit = rm.exec(s))) {
      var open = hit.index + hit[0].length - 1, end = span(s, open);
      if (end < 0) { rm.lastIndex = open + 1; continue; }
      var e = entity(m, hit[1], { kind: 'model', source: 'prisma',
                                  file: file.path, line: lineAt(t.at, hit.index) });
      rm.lastIndex = end;
      if (e) prismaBody(m, e, s.slice(open + 1, end - 1), file, t, open + 1, enums);
    }
  }

  function prismaBody(m, e, body, file, t, base, enums) {
    var off = base;
    body.split('\n').forEach(function (raw) {
      var ln = lineAt(t.at, off);
      off += raw.length + 1;
      var d = raw.trim();
      if (!d) return;

      if (d.charAt(0) === '@') {                       /* block attribute */
        var bm = /^@@(id|unique)\s*\(\s*(?:fields\s*:\s*)?\[([^\]]*)\]/.exec(d);
        if (bm) {
          var mem = bm[2].split(',').map(function (c) { return c.trim(); }).filter(Boolean);
          /* A composite key is unique as a tuple, not column by column: marking
             each member UNIQUE would make a two-column key look like two 1:1
             ends. Only a one-column key makes its column unique. */
          mem.forEach(function (c) {
            attr(m, e, { name: c, pk: bm[1] === 'id', uniq: mem.length === 1, line: ln });
          });
        }
        var tm = /^@@map\s*\(\s*"([^"]+)"/.exec(d);
        if (tm && !e.table) { e.table = tm[1]; m.byKey[key(tm[1])] = e; }
        return;
      }

      var fm = /^(\w+)\s+(\w+)(\[\])?(\?)?/.exec(d);
      if (!fm) return;
      prismaField(m, e, fm, d, ln, file, enums);
    });
  }

  function prismaField(m, e, fm, d, ln, file, enums) {
    var name = fm[1], type = fm[2], list = !!fm[3], opt = !!fm[4];

    if (PRISMA_SCALAR[type] || enums[type]) {
      attr(m, e, { name: name, type: type + (list ? '[]' : ''), line: ln,
                   pk: /@id\b/.test(d), uniq: /@unique\b/.test(d),
                   req: !opt, list: list });
      return;
    }

    /* A relation field. Prisma says outright which side stores the key, so the
       edge does not have to be guessed from the field name. */
    var own = /@relation\s*\([^)]*\bfields\s*:\s*\[([^\]]*)\]/.exec(d);
    if (own) {
      var cs = own[1].split(',').map(function (c) { return c.trim(); }).filter(Boolean);
      /* `references:` names the parent's columns. Keeping them means the panel can
         say `Post.authorId → User.id` rather than leaving the far end blank. */
      var far = /@relation\s*\([^)]*\breferences\s*:\s*\[([^\]]*)\]/.exec(d);
      var pcs = far ? far[1].split(',').map(function (c) { return c.trim(); }).filter(Boolean)
                    : [];
      cs.forEach(function (c, i) {
        attr(m, e, { name: c, fk: type + (pcs[i] ? '.' + pcs[i] : ''), line: ln });
      });
      rel(m, { from: e.id, toName: type, kind: '1:N', owned: true, side: 'one',
               label: name, via: d, cols: cs, refCols: pcs, req: !opt,
               source: 'prisma', file: file.path, line: ln });
      return;
    }
    /* No `fields:` means the other end stores the key, whether this field is a
       list or a single back-reference. So the declaration describes the parent
       end and has to be turned around, and `req` says nothing about the child's
       column. Two list ends facing each other is Prisma's implicit many-to-many,
       which is settled once both have been read. */
    rel(m, { from: e.id, toName: type, kind: '1:N', owned: false, back: true,
             side: list ? 'list' : '', label: name, via: d,
             source: 'prisma', file: file.path, line: ln });
  }

  /* ---------- python: one class walker, two ORMs ------------------------- */

  /* Both Django and SQLAlchemy declare a table as a class body, so the extent
     finding is shared. Structure is read off `code` (strings blanked, so a
     stray `class` in a docstring cannot open a block) and field text off
     `bare`, where a target name like ForeignKey('Tag') still exists. */
  function pyClasses(t) {
    var code = t.code.split('\n'), out = [];
    for (var i = 0; i < code.length; i++) {
      var mm = /^([ \t]*)class\s+(\w+)\s*(?:\(([^)]*)\))?\s*:/.exec(code[i]);
      if (!mm) continue;
      var base = indentOf(mm[1]), j = i + 1;
      while (j < code.length) {
        if (code[j].trim() && indentOf(code[j]) <= base) break;
        j++;
      }
      var dec = [];
      for (var k = i - 1; k >= 0 && (!code[k].trim() || /^\s*@/.test(code[k])); k--) {
        if (/^\s*@/.test(code[k])) dec.unshift(code[k].trim());
      }
      out.push({ name: mm[2], indent: base, line: i + 1, from: i + 1, to: j,
                 bases: (mm[3] || '').split(',').map(function (x) { return x.trim(); })
                          .filter(Boolean), dec: dec });
    }
    return out;
  }

  /* Body lines of a class, minus anything inside a nested class — otherwise
     `ordering = ['-created']` in a Django Meta becomes an attribute. */
  function pyBody(cls, c, lines) {
    var out = [];
    for (var i = c.from; i < c.to && i < lines.length; i++) {
      var inner = false;
      for (var k = 0; k < cls.length; k++) {
        var n = cls[k];
        if (n !== c && n.from > c.from && n.to <= c.to && i >= n.line - 1 && i < n.to) inner = true;
      }
      if (!inner) out.push({ text: lines[i], line: i + 1 });
    }
    return out;
  }

  function pyNested(cls, c, name) {
    for (var k = 0; k < cls.length; k++) {
      var n = cls[k];
      if (n !== c && n.name === name && n.from > c.from && n.to <= c.to) return n;
    }
    return null;
  }

  /* ---------- 3. Django (and Django-shaped ORMs) ------------------------- */

  var DJ_REL = { ForeignKey: '1:N', OneToOneField: '1:1', ManyToManyField: 'N:M',
                 ForeignKeyField: '1:N', ManyToManyRel: 'N:M' };

  function djangoPass(m, file, t, cls, tag) {
    var bare = t.bare.split('\n');
    var mine = {}, round = 0;

    /* A subclass of a model is a model too, so the marking has to settle. */
    function isModel(c) {
      return c.bases.some(function (b) {
        var p = b.split('.').pop();
        return p === 'Model' || (mine[p] && p !== c.name);
      });
    }
    while (round++ < 4) {
      cls.forEach(function (c) { if (!mine[c.name] && isModel(c)) mine[c.name] = c; });
    }

    Object.keys(mine).forEach(function (nm) {
      var c = mine[nm];
      var body = pyBody(cls, c, bare);
      var meta = pyNested(cls, c, 'Meta');
      var table = '', abstract = false;
      if (meta) {
        for (var i = meta.from; i < meta.to && i < bare.length; i++) {
          var tm = /\bdb_table\s*=\s*['"]([^'"]+)['"]/.exec(bare[i]);
          if (tm) table = tm[1];
          if (/\babstract\s*=\s*True\b/.test(bare[i])) abstract = true;
        }
      }
      c.abstract = abstract;
      var e = entity(m, c.name, { table: table, kind: 'model', source: tag,
                                  abstract: abstract, file: file.path, line: c.line });
      if (!e) return;
      if (abstract) e.notes.push('abstract base — no table of its own');
      djangoBody(m, e, body, file, t, mine, c);
    });
  }

  /* The first positional argument of a relation field is the target: a class,
     a quoted name, or `'app.Model'`. `settings.AUTH_USER_MODEL` is Django's
     indirection for the user model, which is a real reference to a real table
     even though the name is not spelled out. */
  function djTarget(args, own) {
    var a = splitTop(args, ',')[0];
    if (a == null) return '';
    a = a.trim();
    var q = /^['"]([^'"]+)['"]$/.exec(a);
    if (q) {
      if (q[1] === 'self') return own;
      return q[1].split('.').pop();
    }
    if (/AUTH_USER_MODEL/.test(a)) return 'User';
    var w = /^([\w.]+)$/.exec(a);
    return w ? w[1].split('.').pop() : '';
  }

  function djangoBody(m, e, body, file, t, mine, c) {
    var sawPk = false;

    body.forEach(function (row) {
      var d = row.text.trim();
      var fm = /^(\w+)\s*=\s*(?:[\w.]*\.)?(\w+)\s*\(/.exec(d);
      if (!fm) return;
      var field = fm[2], name = fm[1];
      if (!/Field$|^ForeignKey$/.test(field)) return;

      /* A field declaration often runs over several lines, so the argument list
         is spanned in the whole file rather than in this one line. */
      var args = callArgs(t.bare, t.at[row.line - 1] + row.text.indexOf('(', row.text.indexOf(fm[2])));
      var pk = /\bprimary_key\s*=\s*True\b/.test(args);
      var uniq = /\bunique\s*=\s*True\b/.test(args) || field === 'OneToOneField';
      var opt = /\bnull\s*=\s*True\b/.test(args);
      if (pk) sawPk = true;

      var kind = DJ_REL[field];
      if (!kind) {
        attr(m, e, { name: name, type: field.replace(/Field$/, ''), line: row.line,
                     pk: pk, uniq: uniq, req: !opt });
        return;
      }
      var target = djTarget(args, e.name);
      if (!target) return;
      if (kind === 'N:M') {
        var thr = /\bthrough\s*=\s*['"]?([\w.]+)/.exec(args);
        rel(m, { from: e.id, toName: target, kind: 'N:M', owned: true, side: 'list',
                 label: name, via: d, through: thr ? thr[1].split('.').pop() : '',
                 source: 'django', file: file.path, line: row.line });
        return;
      }
      /* Django names the column `<field>_id` unless `db_column` overrides it, and
         points it at the parent's primary key unless `to_field` names another
         column. Both are read here rather than assumed, so the diagram can print
         the far end of the arrow when the source spelled it out. */
      var dbc = /\bdb_column\s*=\s*['"]([^'"]+)['"]/.exec(args);
      var tof = /\bto_field\s*=\s*['"]([^'"]+)['"]/.exec(args);
      var col = dbc ? dbc[1] : name + '_id';
      attr(m, e, { name: col, type: 'FK', fk: target + (tof ? '.' + tof[1] : ''),
                   line: row.line, uniq: kind === '1:1', req: !opt, note: name });
      rel(m, { from: e.id, toName: target, kind: kind, owned: true, side: 'one',
               label: name, via: d, req: !opt, cols: [col],
               refCols: tof ? [tof[1]] : null,
               source: 'django', file: file.path, line: row.line });
    });

    /* Django adds an integer `id` when nothing else claims the primary key.
       Saying so is more accurate than drawing a table with no key at all. */
    if (!sawPk && !e.abstract && !e.byAttr.id) {
      attr(m, e, { name: 'id', type: 'AutoField', pk: true, note: 'implicit', line: e.line });
    }

    /* Concrete inheritance really is a one-to-one link to the parent's table. */
    c.bases.forEach(function (b) {
      var p = b.split('.').pop();
      if (mine[p] && !mine[p].abstract && p !== c.name) {
        rel(m, { from: e.id, toName: p, kind: '1:1', owned: true, side: 'one',
                 label: 'is a', via: 'class ' + c.name + '(' + b + ')',
                 identifying: true, source: 'django', file: file.path, line: e.line });
      }
    });
  }

  /* ---------- 4. SQLAlchemy ---------------------------------------------- */

  var RE_SACOL = /\b(?:sa\.|sqlalchemy\.|db\.|orm\.)?(?:mapped_column|Column)\s*\(/;
  var RE_SAREL = /\b(?:sa\.|sqlalchemy\.|db\.|orm\.)?relationship\s*\(/;
  var SA_NOTCOL = /^(?:sa\.|sqlalchemy\.|db\.)?(?:ForeignKey|Index|UniqueConstraint|CheckConstraint|PrimaryKeyConstraint|ForeignKeyConstraint|Computed|Identity|Sequence|server_default|deferred)\b/;
  var SA_BOX = /^(?:Mapped|WriteOnlyMapped|DynamicMapped|List|list|Set|set|Tuple|Sequence|Iterable|Collection|Optional|Union|Dict|dict|str|int)$/;

  /* A mapped class is recognised by `__tablename__` / `__table__` rather than by
     the name of its base, because projects call that base `Base`, `db.Model`,
     `SQLModel`, or something entirely local. */
  function saPass(m, file, t, cls) {
    saTables(m, file, t);
    var bare = t.bare.split('\n'), info = {}, mine = {}, round = 0;

    cls.forEach(function (c) {
      var body = pyBody(cls, c, bare), table = '', decl = false, cols = 0;
      body.forEach(function (row) {
        var tm = /__tablename__\s*=\s*['"]([^'"]+)['"]/.exec(row.text);
        if (tm) { table = tm[1]; decl = true; }
        if (/__table__\s*=/.test(row.text)) decl = true;
        if (RE_SACOL.test(row.text)) cols++;
      });
      info[c.name] = { c: c, body: body, table: table, decl: decl, cols: cols };
      if (decl) mine[c.name] = 1;
    });

    /* A subclass that adds columns of its own is joined-table inheritance, so it
       has a table too. One that adds none shares its parent's and does not. */
    while (round++ < 4) {
      Object.keys(info).forEach(function (n) {
        if (mine[n] || !info[n].cols) return;
        if (info[n].c.bases.some(function (b) {
          var p = b.split('.').pop(); return p !== n && mine[p];
        })) mine[n] = 1;
      });
    }
    saEmit(m, file, t, info, mine);
  }

  function saEmit(m, file, t, info, mine) {
    Object.keys(mine).forEach(function (n) {
      var it = info[n];
      var e = entity(m, n, { table: it.table, kind: 'model', source: 'sqlalchemy',
                             file: file.path, line: it.c.line });
      if (!e) return;
      saBody(m, e, it.body, file, t);
      it.c.bases.forEach(function (b) {
        var p = b.split('.').pop();
        if (mine[p] && p !== n) {
          rel(m, { from: e.id, toName: p, kind: '1:1', owned: true, side: 'one',
                   label: 'is a', via: 'class ' + n + '(' + b + ')', identifying: true,
                   source: 'sqlalchemy', file: file.path, line: it.c.line });
        }
      });
    });
  }

  /* `Table('post_tags', Base.metadata, Column(...), ...)` — the imperative form,
     and the usual way an association table is spelled. */
  function saTables(m, file, t) {
    var s = t.bare, re = /\b(?:sa\.|sqlalchemy\.|db\.)?Table\s*\(\s*['"]([^'"]+)['"]\s*,/g, hit;
    while ((hit = re.exec(s))) {
      var open = s.indexOf('(', hit.index), end = span(s, open);
      if (end < 0) { re.lastIndex = open + 1; continue; }
      var e = entity(m, hit[1], { table: hit[1], kind: 'table', source: 'sqlalchemy',
                                  file: file.path, line: lineAt(t.at, hit.index) });
      re.lastIndex = end;
      if (!e) continue;
      var parts = splitTop(s.slice(open + 1, end - 1), ','), at = open + 1;
      for (var i = 0; i < parts.length; i++) {
        saColumn(m, e, parts[i], file, lineAt(t.at, at), '');
        at += parts[i].length + 1;
      }
    }
  }

  /* Both the classic `x = Column(...)` and the 2.0 `x: Mapped[T] = mapped_column(...)`
     shapes, plus `relationship(...)`. The call text is re-sliced out of the whole
     file so a declaration wrapped over several lines is read in full. */
  function saBody(m, e, body, file, t) {
    body.forEach(function (row) {
      var d = row.text;
      var am = /^\s*(\w+)\s*(?::([^=]*))?=\s*\S/.exec(d);
      if (!am || /^__/.test(am[1])) {
        if (/__table_args__/.test(d)) saArgs(m, e, whole(t, row, d.indexOf('(')), file, row.line, '');
        return;
      }
      var name = am[1], hint = (am[2] || '').trim();
      var cm = RE_SACOL.exec(d);
      if (cm) { saColumn(m, e, whole(t, row, cm.index + cm[0].length - 1), file, row.line, name); return; }
      var rm = RE_SAREL.exec(d);
      if (rm) saRel(m, e, name, whole(t, row, rm.index + rm[0].length - 1), hint, file, row.line);
    });
  }

  /* The text of one call, spanned across line breaks. */
  function whole(t, row, openInLine) {
    if (openInLine < 0) return row.text;
    var abs = t.at[row.line - 1] + openInLine;
    var end = span(t.bare, abs);
    return end > 0 ? t.bare.slice(t.at[row.line - 1], end) : row.text;
  }

  /* `__table_args__ = (UniqueConstraint('a', 'b'), ...)`, and the two constraints
     that are the only way to spell a *composite* key in SQLAlchemy:
     `PrimaryKeyConstraint('a','b')` and
     `ForeignKeyConstraint(['a','b'], ['parent.x','parent.y'])`. Reading only the
     per-column form would report a two-column key as no key at all.

     `t` and `base` are optional: when the caller can say where in the file `text`
     came from, each constraint reports its own line instead of the statement's. */
  function saArgs(m, e, text, file, ln, src, t, base) {
    strList(text, /\bUniqueConstraint\s*\(/g).forEach(function (cols) {
      if (cols.length === 1) attr(m, e, { name: cols[0], uniq: true });
      else if (cols.length > 1) e.notes.push('unique (' + cols.join(', ') + ')');
    });
    strList(text, /\bPrimaryKeyConstraint\s*\(/g).forEach(function (cols) {
      cols.forEach(function (c) { attr(m, e, { name: c, pk: true, line: ln }); });
    });
    saFkConstraint(m, e, text, file, ln, src, t, base);
  }

  /* Every quoted argument of each call the pattern finds, one list per call. */
  function strList(text, re) {
    var out = [], hit;
    re.lastIndex = 0;
    while ((hit = re.exec(text))) {
      var open = hit.index + hit[0].length - 1;
      out.push(splitTop(callArgs(text, open), ',').map(function (p) {
        var q = /^\s*['"]([^'"]+)['"]\s*$/.exec(p); return q ? q[1] : '';
      }).filter(Boolean));
      re.lastIndex = open + 1;
    }
    return out;
  }

  function saFkConstraint(m, e, text, file, ln, src, t, base) {
    var re = /\bForeignKeyConstraint\s*\(/g, hit;
    while ((hit = re.exec(text))) {
      var open = hit.index + hit[0].length - 1;
      var parts = splitTop(callArgs(text, open), ',');
      re.lastIndex = open + 1;
      if (parts.length < 2) continue;
      var cs = bracketList(parts[0]), ps = bracketList(parts[1]);
      if (!cs.length || ps.length !== cs.length) continue;
      var target = clean(ps[0].split('.').slice(0, -1).join('.'));
      if (!target) continue;
      var at = t && base != null ? lineAt(t.at, base + hit.index) : ln;
      var pcols = ps.map(function (p) { return clean(p.split('.').pop()); });
      cs.forEach(function (c, i) {
        attr(m, e, { name: c, fk: target + '.' + pcols[i], line: at });
      });
      rel(m, { from: e.id, toName: target, kind: '1:N', owned: true, side: 'one',
               label: cs.join(', '), cols: cs, refCols: pcols,
               via: trimTo('ForeignKeyConstraint(' + parts[0] + ', ' + parts[1] + ')', 88),
               source: src || 'sqlalchemy', file: file ? file.path : '', line: at });
    }
  }

  /* `['a', 'b']` → `['a','b']`, quotes and brackets off. */
  function bracketList(s) {
    var t = String(s == null ? '' : s).trim().replace(/^[[(]/, '').replace(/[\])]$/, '');
    return splitTop(t, ',').map(function (p) {
      var q = /^\s*['"]([^'"]+)['"]\s*$/.exec(p); return q ? q[1] : '';
    }).filter(Boolean);
  }

  function saColumn(m, e, part, file, ln, given, src) {
    var cm = RE_SACOL.exec(part);
    if (!cm) return null;
    var args = callArgs(part, cm.index + cm[0].length - 1);
    var pieces = splitTop(args, ','), name = clean(given), type = '';

    for (var i = 0; i < pieces.length; i++) {
      var p = pieces[i].trim();
      if (!p || /^\w+\s*=[^=]/.test(p)) continue;         /* keyword argument */
      var q = /^['"]([^'"]*)['"]$/.exec(p);
      if (q) { if (!name) name = q[1]; continue; }
      if (!type && !SA_NOTCOL.test(p)) type = p.replace(/^(?:sa\.|sqlalchemy\.|db\.)/, '');
    }
    if (!name) return null;

    var pk = /\bprimary_key\s*=\s*True\b/.test(args);
    var a = attr(m, e, { name: name, type: type, line: ln, pk: pk,
                         uniq: /\bunique\s*=\s*True\b/.test(args),
                         req: pk || /\bnullable\s*=\s*False\b/.test(args) });

    /* `ForeignKey('users.id')` names the *table*, and — unlike most ORMs — the
       column as well. Both halves are kept: `orders.user_id → users.id` is what
       the file said, and dropping the `id` would throw away a fact that is
       written down right there. A bare `ForeignKey('users')` still resolves the
       table and leaves the column to be filled in from the parent's key later. */
    var fk = /\bForeignKey\s*\(\s*['"]([^'"]+)['"]/.exec(args);
    if (fk && a) {
      var seg = fk[1].split('.');
      var target = seg.length > 1 ? seg[seg.length - 2] : seg[0];
      var pcol = seg.length > 1 ? seg[seg.length - 1] : '';
      if (!a.fk) a.fk = target + (pcol ? '.' + pcol : '');
      rel(m, { from: e.id, toName: target, kind: '1:N', owned: true, side: 'one',
               via: trimTo(part.trim(), 88), req: a.req, cols: [a.name],
               refCols: pcol ? [pcol] : null,
               source: src || 'sqlalchemy', file: file.path, line: ln });
    }
    return a;
  }

  function saRel(m, e, name, part, hint, file, ln) {
    var args = callArgs(part, part.indexOf('(', part.search(RE_SAREL)));
    var pieces = splitTop(args, ','), target = '';

    for (var i = 0; i < pieces.length && !target; i++) {
      var p = pieces[i].trim(), kw = /^argument\s*=\s*(.+)$/.exec(p);
      if (kw) p = kw[1].trim();
      else if (/^\w+\s*=[^=]/.test(p)) continue;
      var q = /^['"]([\w.]+)['"]$/.exec(p) || /^([A-Za-z_][\w.]*)$/.exec(p);
      if (q) target = q[1].split('.').pop();
    }
    /* No explicit argument means the target is in the annotation: `Mapped[List["Post"]]`. */
    if (!target && hint) {
      var ids = hint.match(/[A-Za-z_]\w*/g) || [];
      for (var j = ids.length - 1; j >= 0 && !target; j--) if (!SA_BOX.test(ids[j])) target = ids[j];
    }
    if (!target) return;
    saEdge(m, e, name, part, hint, args, target, file, ln);
  }

  /* `secondary=` is a declared join table, so the edge really is N:M. Otherwise
     the declaration says which *end* it describes — a collection or a single
     reference — and `finish()` turns a mirrored pair into one edge. An explicit
     `uselist=False` is SQLAlchemy's way of writing one-to-one, so it is read as
     one; a bare `Mapped["X"]` is not, because the same text spells the many side
     of a many-to-one. */
  function saEdge(m, e, name, part, hint, args, target, file, ln) {
    var solo = /\buselist\s*=\s*False\b/.test(args);
    var listy = solo || /\buselist\s*=\s*True\b/.test(args) ||
      /\b(?:List|list|Set|set|Tuple|Sequence|Collection|Iterable|WriteOnlyMapped|DynamicMapped)\s*\[/.test(hint);
    var scalar = !listy && /\bMapped\s*\[/.test(hint);
    var sec = /\bsecondary\s*=\s*(?:['"]([\w.]+)['"]|([\w.]+))/.exec(args);
    var via = trimTo(part.trim().replace(/\s+/g, ' '), 88);

    if (sec) {
      rel(m, { from: e.id, toName: target, kind: 'N:M', owned: true, side: 'list',
               label: name, via: via, through: (sec[1] || sec[2] || '').split('.').pop(),
               source: 'sqlalchemy', file: file.path, line: ln });
      return;
    }
    rel(m, { from: e.id, toName: target, kind: solo ? '1:1' : '1:N', owned: false,
             side: listy ? 'list' : (scalar ? 'one' : ''), label: name, via: via,
             source: 'sqlalchemy', file: file.path, line: ln });
  }

  /* ---------- 5. Mongoose ------------------------------------------------- */

  var MG_TYPE = /^(?:mongoose\.)?(?:Schema\.Types\.|Types\.)?(\w+)$/;

  function mgPass(m, file, t) {
    var s = t.bare, defs = [], hit;
    var re = /\bnew\s+(?:mongoose\.|db\.)?Schema\s*(?:<[^>{(]*>)?\s*\(/g;

    while ((hit = re.exec(s))) {
      var open = hit.index + hit[0].length - 1;
      var end = span(s, open), lb = s.indexOf('{', open);
      if (end < 0 || lb < 0 || lb > end) { re.lastIndex = open + 1; continue; }
      var bodyEnd = span(s, lb);
      re.lastIndex = end;
      if (bodyEnd < 0) continue;

      /* The variable a schema is assigned to is how `mongoose.model()` names it
         further down the file, so it is worth keeping. The search is confined to
         the statement the `new` sits in: a `ref:` two fields above is not a
         declaration of anything, and a match allowed to run past a line break
         finds one. `model('User', new Schema({…}))` names it on the spot. */
      var head = s.slice(Math.max(0, hit.index - 200), hit.index);
      var last = head.split(/[;{}\n]/).pop();
      var vm = /([A-Za-z_$][\w$]*)\s*(?::[^=;]*)?=\s*$/.exec(last);
      var dm = /\bmodel\s*(?:<[^>(]*>)?\s*\(\s*['"]([^'"]+)['"]\s*,\s*$/.exec(last);
      defs.push({ v: vm ? vm[1] : '', name: dm ? dm[1] : '',
                  at: lb + 1, to: bodyEnd - 1,
                  opt: s.slice(bodyEnd, end), line: lineAt(t.at, hit.index) });
    }
    if (defs.length) mgNames(m, file, t, s, defs);
  }

  function mgNames(m, file, t, s, defs) {
    var names = {}, hit;
    var re = /\b(?:mongoose\.|db\.)?model\s*(?:<[^>(]*>)?\s*\(\s*['"]([^'"]+)['"]\s*,\s*([A-Za-z_$][\w$]*)/g;
    while ((hit = re.exec(s))) names[hit[2]] = hit[1];

    defs.forEach(function (d) {
      var nm = d.name || names[d.v] || d.v.replace(/(?:[Ss]chema|Model)$/, '');
      var e = entity(m, nm, { kind: 'collection', source: 'mongoose',
                              file: file.path, line: d.line });
      if (!e) return;
      mgFields(m, e, s.slice(d.at, d.to), d.at, file, t);
      /* Mongoose gives every document an `_id` unless it is switched off. */
      if (!/_id\s*:\s*false/.test(d.opt) && !e.byAttr.id) {
        attr(m, e, { name: '_id', type: 'ObjectId', pk: true, note: 'implicit', line: d.line });
      }
      mgIndexes(m, e, s, d.v);
      mgVirtuals(m, e, s, d.v, file, t);
    });
  }

  /* `postSchema.virtual('comments', { ref: 'Comment', localField: '_id',
     foreignField: 'post' })` is the one place Mongoose names both ends of a join.
     The document holding `foreignField` is the child, so the edge is declared from
     the parent's end — `side: 'list'` — and finish() turns it the right way up. A
     virtual missing either field is a computed property, not a join, and is
     skipped rather than half-read. */
  function mgVirtuals(m, e, s, v, file, t) {
    if (!/^[A-Za-z_$][\w$]*$/.test(v || '')) return;
    var re = new RegExp('\\b' + v + '\\s*\\.\\s*virtual\\s*\\(', 'g'), hit;
    while ((hit = re.exec(s))) {
      var open = hit.index + hit[0].length - 1, end = span(s, open);
      re.lastIndex = open + 1;
      if (end < 0) continue;
      var parts = splitTop(s.slice(open + 1, end - 1), ',');
      var nm = /^\s*['"]([^'"]+)['"]\s*$/.exec(parts[0] || '');
      var bag = (parts.slice(1).join(',') || '').trim();
      if (!nm || bag.charAt(0) !== '{') continue;
      var inner = bag.slice(1, Math.max(1, span(bag, 0) - 1));
      var ref = mgKey(inner, 'ref').replace(/^['"]|['"]$/g, '');
      var loc = mgKey(inner, 'localField').replace(/^['"]|['"]$/g, '');
      var far = mgKey(inner, 'foreignField').replace(/^['"]|['"]$/g, '');
      if (!/^[A-Za-z_$][\w$]*$/.test(ref) || !loc || !far) continue;
      var one = /\bjustOne\s*:\s*true\b/.test(inner);
      rel(m, { from: e.id, toName: ref, kind: one ? '1:1' : '1:N', owned: true,
               side: 'list', label: nm[1], cols: [far], refCols: [loc],
               via: trimTo(v + '.virtual(\'' + nm[1] + '\', { ref: \'' + ref +
                           '\', localField: \'' + loc + '\', foreignField: \'' +
                           far + '\' })', 88),
               source: 'mongoose', file: file.path, line: lineAt(t.at, hit.index) });
    }
  }

  function mgFields(m, e, body, off, file, t) {
    var parts = splitTop(body, ','), at = off;
    for (var i = 0; i < parts.length; i++) {
      mgField(m, e, parts[i], at, file, t);
      at += parts[i].length + 1;
    }
  }

  /* The value of one top-level key of an object literal, text and all. */
  function mgKey(s, k) {
    var parts = splitTop(s, ',');
    for (var i = 0; i < parts.length; i++) {
      var c = splitTop(parts[i], ':');
      if (c.length > 1 && c[0].trim().replace(/^['"]|['"]$/g, '') === k) {
        return c.slice(1).join(':').trim();
      }
    }
    return '';
  }

  function mgField(m, e, part, off, file, t) {
    var i0 = part.search(/\S/);
    if (i0 < 0) return;
    var cut = splitTop(part, ':');
    if (cut.length < 2) return;
    var name = cut[0].trim().replace(/^['"]|['"]$/g, '');
    if (!/^[A-Za-z_$][\w$]*$/.test(name)) return;

    var val = cut.slice(1).join(':').trim(), ln = lineAt(t.at, off + i0);
    var list = val.charAt(0) === '[';
    if (list) { var q = span(val, 0); val = (q > 0 ? val.slice(1, q - 1) : val.slice(1)).trim(); }

    var bag = val.charAt(0) === '{' ? val : '';
    var inner = bag ? bag.slice(1, Math.max(1, span(bag, 0) - 1)) : '';
    var typed = bag ? mgKey(inner, 'type') : val;

    /* A `{ … }` with no `type` key is an embedded document, not an option bag.
       Recording it as one field is honest; splitting it into its own box would
       invent a collection that Mongo never stores separately. */
    if (bag && !typed) {
      attr(m, e, { name: name, type: 'Object' + (list ? '[]' : ''), list: list,
                   line: ln, note: 'embedded' });
      return;
    }
    mgTyped(m, e, name, part, typed, inner, bag, list, ln, file);
  }

  /* `ref:` is the only thing in a Mongoose schema that declares a reference, so
     it is the only thing that draws an edge. An array of refs is read as N:M:
     nothing in Mongo stops two documents from listing the same target. */
  function mgTyped(m, e, name, part, typed, inner, bag, list, ln, file) {
    var tm = MG_TYPE.exec((typed || '').trim());
    var type = (tm ? tm[1] : trimTo((typed || '').trim(), 34)) + (list ? '[]' : '');
    var req = bag ? /\brequired\s*:\s*(?:true\b|\[)/.test(inner) : false;
    var uniq = bag ? /\bunique\s*:\s*true\b/.test(inner) : false;
    var ref = bag ? mgKey(inner, 'ref').replace(/^['"]|['"]$/g, '') : '';

    if (!ref || !/^[A-Za-z_$][\w$]*$/.test(ref)) {
      attr(m, e, { name: name, type: type, list: list, req: req, uniq: uniq, line: ln });
      return;
    }
    attr(m, e, { name: name, type: 'ObjectId' + (list ? '[]' : ''), fk: ref, list: list,
                 req: req, uniq: uniq, line: ln });
    rel(m, { from: e.id, toName: ref, kind: list ? 'N:M' : '1:N', owned: true,
             side: list ? 'list' : 'one', label: name, req: req, cols: [name],
             via: trimTo(part.trim().replace(/\s+/g, ' '), 88),
             source: 'mongoose', file: file.path, line: ln });
  }

  /* `schema.index({ email: 1 }, { unique: true })` is a real uniqueness
     declaration, and uniqueness is what turns a 1:N into a 1:1 later. */
  function mgIndexes(m, e, s, v) {
    if (!/^[A-Za-z_][\w]*$/.test(v || '')) return;
    var re = new RegExp('\\b' + v + '\\s*\\.\\s*index\\s*\\(', 'g'), hit;
    while ((hit = re.exec(s))) {
      var open = hit.index + hit[0].length - 1, end = span(s, open);
      re.lastIndex = open + 1;
      if (end < 0) continue;
      var a = splitTop(s.slice(open + 1, end - 1), ',');
      if (a.length < 2 || !/\bunique\s*:\s*true\b/.test(a[1])) continue;
      var cols = splitTop(a[0].replace(/^\s*\{/, '').replace(/\}\s*$/, ''), ',')
        .map(function (p) {
          var c = splitTop(p, ':')[0].trim().replace(/^['"]|['"]$/g, '');
          return /^[A-Za-z_$][\w$]*$/.test(c) ? c : '';
        }).filter(Boolean);
      if (cols.length === 1) attr(m, e, { name: cols[0], uniq: true });
      else if (cols.length > 1) e.notes.push('unique (' + cols.join(', ') + ')');
    }
  }

  /* ---------- 6. TypeORM and JPA (annotation-driven) --------------------- */

  var ANN_REL = { ManyToOne: '1:N', OneToMany: '1:N', OneToOne: '1:1', ManyToMany: 'N:M' };
  var ANN_COL = /^(?:Column|PrimaryColumn|PrimaryGeneratedColumn|ObjectIdColumn|CreateDateColumn|UpdateDateColumn|DeleteDateColumn|VersionColumn|Id|EmbeddedId|GeneratedValue|Basic|Lob|Enumerated|Temporal|Version)$/;

  function annPass(m, file, t, flavour) {
    var s = t.bare, re = /@Entity\b/g, hit;
    while ((hit = re.exec(s))) {
      var cm = /\bclass\s+([A-Za-z_$][\w$]*)/.exec(s.slice(hit.index, hit.index + 500));
      if (!cm) continue;
      var lb = s.indexOf('{', hit.index + cm.index + cm[0].length);
      var end = lb < 0 ? -1 : span(s, lb);
      if (end < 0) continue;
      re.lastIndex = end;
      var e = entity(m, cm[1], { table: annTable(s.slice(hit.index, hit.index + cm.index)),
                                 kind: 'model', source: flavour, file: file.path,
                                 line: lineAt(t.at, hit.index) });
      if (e) annBody(m, e, s.slice(lb + 1, end - 1), lb + 1, file, t, flavour);
    }
  }

  function annTable(head) {
    var em = /@(?:Entity|ViewEntity)\s*\(([^)]*)\)/.exec(head);
    var q = em && (/\bname\s*[:=]\s*['"]([^'"]+)['"]/.exec(em[1]) ||
                   /^\s*['"]([^'"]+)['"]/.exec(em[1]));
    if (q) return q[1];
    var tm = /@Table\s*\(([^)]*)\)/.exec(head);
    var q2 = tm && /\bname\s*[:=]\s*['"]([^'"]+)['"]/.exec(tm[1]);
    return q2 ? q2[1] : '';
  }

  /* Splits a class body into members: a run of annotations followed by the one
     declaration they apply to. Method bodies are skipped whole, so a `@Column`
     mentioned inside a method cannot attach itself to the next field. */
  function annMembers(body) {
    var out = [], k = 0, n = body.length, ann = {}, at = 0;
    while (k < n) {
      var c = body.charAt(k);
      if (c === ' ' || c === '\t' || c === '\r' || c === '\n' || c === ';') { k++; continue; }
      if (c === '@') {
        var am = /^@\s*([A-Za-z_]\w*)/.exec(body.substr(k, 64));
        if (!am) { k++; continue; }
        if (!Object.keys(ann).length) at = k;
        var p = k + am[0].length;
        while (p < n && /\s/.test(body.charAt(p))) p++;
        var args = '';
        if (body.charAt(p) === '(') {
          var ae = span(body, p);
          if (ae < 0) { k = p + 1; continue; }
          args = body.slice(p + 1, ae - 1); p = ae;
        }
        if (ann[am[1]] === undefined) ann[am[1]] = args;
        k = p; continue;
      }
      if (c === '{') { var b = span(body, k); k = b > 0 ? b : k + 1; ann = {}; continue; }
      if (!Object.keys(ann).length) at = k;

      var stop = n;
      for (var j = k; j < n; j++) {
        var d = body.charAt(j);
        if (d === '"' || d === "'" || d === '`') { j = strEnd(body, j) - 1; continue; }
        if (d === '(' || d === '[') { var s2 = span(body, j); if (s2 < 0) break; j = s2 - 1; continue; }
        /* `=>` belongs to a function type — `onChange: (v: string) => void` — and
           cutting the member at that `=` leaves `> void` behind to be read as a
           field called `void`. */
        if (d === '=' && body.charAt(j + 1) === '>') { j++; continue; }
        /* A generic argument list is one type however many lines it spans, so
           `Record<\n  string,\n  string\n>` must not stop at the first newline. */
        if (d === '<') { var ge = genEnd(body, j); if (ge > 0) { j = ge - 1; continue; } }
        if (d === ';' || d === '\n' || d === '=' || d === '{') { stop = j; break; }
      }
      out.push({ ann: ann, decl: body.slice(k, stop), at: at });
      ann = {};
      k = body.charAt(stop) === '{' ? stop : stop + 1;
    }
    return out;
  }

  var ANN_MOD = /\b(?:public|private|protected|internal|readonly|static|final|volatile|abstract|export|declare|open|override|lateinit|val|var|let|const)\b/g;
  var ANN_BOX = /^(?:List|Set|Collection|Iterable|Array|Optional|Mutable(?:List|Set)|Seq)\s*</;
  /* Names a broken parse leaves behind rather than names a developer chose. */
  var RESERVED = { 'void': 1, 'return': 1, 'else': 1, 'new': 1, 'this': 1,
                   'extends': 1, 'implements': 1, 'typeof': 1, 'keyof': 1,
                   'null': 1, 'undefined': 1, 'true': 1, 'false': 1 };

  /* `email: string` (TS) and `private String email` (Java) both reduce to a name
     and a type. A `?` marks the field optional; a `!` is TypeScript's promise
     that it will be assigned, which says nothing about the column. */
  function annDecl(decl) {
    /* Modifiers and decorators are stripped as text, so quoted text has to be
       held out of the way: `status: "open" | "closed"` declares two literals, not
       a Kotlin `open` member, and `visibility: "public" | "private"` even less. */
    var d = outside(decl, function (part) {
      return part.replace(/`[^`]*`/g, ' ').replace(/@\s*\w+\s*/g, ' ').replace(ANN_MOD, ' ');
    }).trim();
    var gm = /\bget([A-Z]\w*)\s*\(/.exec(d);
    if (gm) return { name: gm[1].charAt(0).toLowerCase() + gm[1].slice(1), type: '',
                     list: false, opt: false, get: true };
    if (!d) return null;

    var ts = splitTop(d, ':'), name = '', type = '';
    if (ts.length > 1) { name = ts[0].trim(); type = ts.slice(1).join(':').trim(); }
    else {
      /* No colon: a Java or Go field, `String email`. Parens here mean a method,
         and a method is not an attribute. */
      if (d.indexOf('(') >= 0) return null;
      var w = d.match(/[A-Za-z_$][\w$]*/g);
      if (!w || !w.length) return null;
      name = w[w.length - 1];
      type = d.slice(0, d.lastIndexOf(name)).trim();
    }
    /* `run(x: A): B` is a method — the parens are on the *name* side. A function
       type — `onChange: (v: string) => void` — is a field whose type happens to
       hold parens, and dropping it loses a property the record really has. */
    if (name.indexOf('(') >= 0) return null;
    var opt = /\?\s*$/.test(name) || /\|\s*(?:null|undefined)\b/.test(type) || /^Optional\s*</.test(type);
    name = name.replace(/[?!\s]+$/, '');
    if (!/^[A-Za-z_$][\w$]*$/.test(name) || RESERVED[name]) return null;
    var list = /\[\]\s*$/.test(type) || ANN_BOX.test(type);
    return { name: name, type: trimTo(type.replace(/\s+/g, ' '), 34), list: list, opt: opt };
  }

  /* The target of a relation is named by the annotation when TypeORM writes
     `() => Team`, and by the field's own type otherwise. */
  function annTarget(args, d) {
    var a = /=>\s*([A-Za-z_$][\w$]*)/.exec(args) ||
            /\btargetEntity\s*[:=]\s*([A-Za-z_$][\w$.]*)/.exec(args) ||
            /^\s*['"]([\w]+)['"]/.exec(args) ||
            /^\s*(?:type\s*[:=]\s*)?([A-Z][\w$.]*)\s*(?:,|$)/.exec(args);
    if (a) return a[1].replace(/\.class$/, '').split('.').pop();
    var ty = d.type || '';
    var inner = /<\s*([A-Za-z_$][\w$.]*)/.exec(ty);
    if (inner) return inner[1].split('.').pop();
    var plain = /^([A-Za-z_$][\w$.]*)/.exec(ty.replace(/\[\]\s*$/, ''));
    return plain ? plain[1].split('.').pop() : '';
  }

  /* JPA maps every non-transient field of an entity whether or not it carries an
     `@Column`; TypeORM maps only what is decorated. Reading both the same way
     would either invent columns in one or lose them in the other. */
  function annBody(m, e, body, off, file, t, flavour) {
    annMembers(body).forEach(function (mem) {
      var d = annDecl(mem.decl);
      if (!d) return;
      var ln = lineAt(t.at, off + mem.at);
      var keys = Object.keys(mem.ann);
      var which = null;
      for (var i = 0; i < keys.length; i++) if (ANN_REL[keys[i]]) { which = keys[i]; break; }
      if (which) { annRel(m, e, d, mem, which, ln, file, flavour); return; }
      if (mem.ann.Transient !== undefined || mem.ann.Formula !== undefined) return;

      var col = keys.some(function (a) { return ANN_COL.test(a); });
      if (!col && !(flavour === 'jpa' && !keys.length && !d.get)) return;

      var args = mem.ann.Column || mem.ann.PrimaryColumn || mem.ann.PrimaryGeneratedColumn || '';
      var named = /\bname\s*[:=]\s*['"]([^'"]+)['"]/.exec(args);
      var typed = /\btype\s*[:=]\s*['"]?([\w()]+)/.exec(args);
      attr(m, e, {
        name: named ? named[1] : d.name, line: ln, list: d.list,
        type: typed ? typed[1] : d.type,
        pk: mem.ann.Id !== undefined || mem.ann.EmbeddedId !== undefined ||
            mem.ann.PrimaryColumn !== undefined || mem.ann.ObjectIdColumn !== undefined ||
            mem.ann.PrimaryGeneratedColumn !== undefined,
        uniq: /\bunique\s*[:=]\s*true\b/.test(args),
        req: /\bnullable\s*[:=]\s*false\b/.test(args) ||
             (!d.opt && /^(?:int|long|short|byte|double|float|boolean|char)$/.test(d.type))
      });
    });
  }

  function annRel(m, e, d, mem, which, ln, file, flavour) {
    var args = mem.ann[which] || '', target = annTarget(args, d);
    if (!target) return;
    var mapped = /\bmappedBy\s*[:=]/.test(args);
    /* Which end stores the key. JPA marks the *inverse* end with `mappedBy`, so
       anything else owns it. TypeORM has no `mappedBy`: it marks the *owning* end
       with `@JoinColumn`, and both ends carry the same inverse-side lambda, so an
       inverse `@OneToOne` read as owning would invent a column that the database
       does not have — and a second edge for a relationship already drawn. */
    var owned = which === 'ManyToOne' ? true
              : which === 'OneToMany' ? false
              : which === 'ManyToMany' ? mem.ann.JoinTable !== undefined
              : mem.ann.JoinColumn !== undefined ||
                (flavour !== 'typeorm' && !mapped);                    /* OneToOne */
    var kind = ANN_REL[which];
    var jc = mem.ann.JoinColumn;
    /* `nullable = false` sits either on the relation — `@ManyToOne(optional =
       false)`, TypeORM's `{ nullable: false }` — or on the join column itself,
       which is where JPA usually puts it. Either one makes the far end mandatory. */
    var req = /\b(?:nullable|optional)\s*[:=]\s*false\b/.test(args) ||
              (jc !== undefined && /\bnullable\s*[:=]\s*false\b/.test(jc));
    var via = trimTo(('@' + which + ' ' + d.name).replace(/\s+/g, ' '), 88);

    if (kind === 'N:M') {
      var jt = mem.ann.JoinTable;
      var thr = jt !== undefined && /\bname\s*[:=]\s*['"]([^'"]+)['"]/.exec(jt);
      rel(m, { from: e.id, toName: target, kind: 'N:M', owned: owned, side: 'list',
               label: d.name, via: via, through: thr ? thr[1] : '',
               source: flavour, file: file.path, line: ln });
      return;
    }
    /* The end that carries the column is the child. `side: 'list'` marks a
       declaration written from the parent's end, which finish() turns around.
       `@JoinColumn` is where both halves of the arrow are spelled out — `name` is
       the column on this table, `referencedColumnName` the one it points at —
       and TypeORM and JPA differ only in whether they write `:` or `=`. */
    var col = '', ref = null;
    if (owned) {
      var nm = jc !== undefined && /\bname\s*[:=]\s*['"]([^'"]+)['"]/.exec(jc);
      var rc = jc !== undefined && /\breferencedColumnName\s*[:=]\s*['"]([^'"]+)['"]/.exec(jc);
      col = nm ? nm[1] : d.name + (flavour === 'jpa' ? '_id' : 'Id');
      if (rc) ref = [rc[1]];
      attr(m, e, { name: col, type: 'FK', fk: target + (rc ? '.' + rc[1] : ''),
                   line: ln, req: req,
                   uniq: kind === '1:1', note: nm ? d.name : d.name + ' (implicit)' });
    }
    rel(m, { from: e.id, toName: target, kind: kind, owned: owned,
             side: owned ? 'one' : 'list', label: d.name, via: via, req: req,
             cols: col ? [col] : null, refCols: ref,
             source: flavour, file: file.path, line: ln });
  }

  /* ---------- 7. Sequelize ----------------------------------------------- */

  var SQZ_ASSOC = { hasMany: '1:N', hasOne: '1:1', belongsTo: '1:N', belongsToMany: 'N:M' };

  function sqzPass(m, file, t) {
    var s = t.bare, hit;

    var rd = /\b[\w$]+\s*\.\s*define\s*\(\s*['"]([^'"]+)['"]\s*,/g;
    while ((hit = rd.exec(s))) {
      var o1 = s.indexOf('(', hit.index), e1 = span(s, o1);
      if (e1 < 0) { rd.lastIndex = o1 + 1; continue; }
      rd.lastIndex = e1;
      sqzModel(m, file, t, hit[1], s.slice(o1 + 1, e1 - 1), lineAt(t.at, hit.index), o1 + 1);
    }

    var ri = /\b([A-Z][\w$]*)\s*\.\s*init\s*\(/g;
    while ((hit = ri.exec(s))) {
      var o2 = hit.index + hit[0].length - 1, e2 = span(s, o2);
      if (e2 < 0) { ri.lastIndex = o2 + 1; continue; }
      ri.lastIndex = e2;
      sqzModel(m, file, t, hit[1], s.slice(o2 + 1, e2 - 1), lineAt(t.at, hit.index), o2 + 1);
    }
    sqzAssoc(m, file, t, s);
  }

  /* The attribute map is the first object argument, the model options the second.
     Sequelize's automatic `createdAt`/`updatedAt` are left out — they are real
     columns but say nothing about the shape of the data — while the automatic
     `id` is kept, because an entity drawn without a key would be wrong. */
  function sqzModel(m, file, t, name, args, ln, base) {
    var parts = splitTop(args, ','), fields = '', opts = '', fat = 0, at = base;
    for (var i = 0; i < parts.length; i++) {
      var p = parts[i].trim();
      if (p.charAt(0) === '{') {
        if (!fields) { fields = p; fat = at + parts[i].indexOf('{'); }
        else if (!opts) opts = p;
      }
      at += parts[i].length + 1;
    }
    var tn = /\btableName\s*:\s*['"]([^'"]+)['"]/.exec(opts);
    var e = entity(m, name, { table: tn ? tn[1] : '', kind: 'model',
                              source: 'sequelize', file: file.path, line: ln });
    if (!e) return;
    if (fields) {
      var body = fields.slice(1, Math.max(1, span(fields, 0) - 1));
      var pieces = splitTop(body, ','), bat = fat + 1;
      for (var j = 0; j < pieces.length; j++) {
        sqzField(m, e, pieces[j], file, lineAt(t.at, bat));
        bat += pieces[j].length + 1;
      }
    }
    if (!e.attrs.some(function (a) { return a.pk; })) {
      attr(m, e, { name: 'id', type: 'INTEGER', pk: true, note: 'implicit', line: ln });
    }
  }

  function sqzField(m, e, part, file, ln, src) {
    var cut = splitTop(part, ':');
    if (cut.length < 2) return;
    var name = cut[0].trim().replace(/^['"]|['"]$/g, '');
    if (!/^[A-Za-z_$][\w$]*$/.test(name)) return;

    var val = cut.slice(1).join(':').trim();
    var bag = val.charAt(0) === '{' ? val.slice(1, Math.max(1, span(val, 0) - 1)) : '';
    var typed = (bag ? mgKey(bag, 'type') : val) || '';
    var pk = /\bprimaryKey\s*:\s*true\b/.test(bag);
    var a = attr(m, e, {
      name: name, line: ln, pk: pk,
      type: trimTo(typed.replace(/^(?:DataTypes|Sequelize|S)\s*\.\s*/, '').replace(/\s+/g, ' '), 34),
      uniq: /\bunique\s*:\s*(?:true\b|['"])/.test(bag),
      req: pk || /\ballowNull\s*:\s*false\b/.test(bag)
    });
    /* `references: { model: 'users', key: 'id' }` names both halves of the arrow;
       `key` is optional and only reported when it is there. */
    var refs = bag && mgKey(bag, 'references');
    var mm = refs && /\bmodel\s*:\s*['"]?([\w$]+)/.exec(refs);
    if (!mm || !a) return;
    var kk = /\bkey\s*:\s*['"]([\w$]+)['"]/.exec(refs);
    if (kk && !a.fk) a.fk = mm[1] + '.' + kk[1];
    rel(m, { from: e.id, toName: mm[1], kind: '1:N', owned: true, side: 'one',
             via: trimTo(part.trim().replace(/\s+/g, ' '), 88), req: a.req, cols: [a.name],
             refCols: kk ? [kk[1]] : null,
             source: src || 'sequelize', file: file.path, line: ln });
  }

  /* `User.hasMany(Post)` describes the same edge as `Post.belongsTo(User)`; only
     the end doing the talking differs, which is what `side` records. Sequelize's
     default column name is the source model plus `Id`, so it is written down as a
     guess rather than as something the file said. */
  function sqzAssoc(m, file, t, s) {
    var re = /\b([A-Z][\w$]*)\s*\.\s*(hasMany|hasOne|belongsToMany|belongsTo)\s*\(/g, hit;
    while ((hit = re.exec(s))) {
      var open = hit.index + hit[0].length - 1, end = span(s, open);
      re.lastIndex = open + 1;
      if (end < 0) continue;

      var parts = splitTop(s.slice(open + 1, end - 1), ',');
      var target = (parts[0] || '').trim().replace(/^['"]|['"]$/g, '').split('.')[0];
      if (!/^[A-Za-z_$][\w$]*$/.test(target)) continue;
      var opts = parts.slice(1).join(','), ln = lineAt(t.at, hit.index);
      var self = lookup(m, hit[1]) || entity(m, hit[1], { kind: 'model', source: 'sequelize',
                                                          file: file.path, line: ln });
      if (!self) continue;
      var kind = SQZ_ASSOC[hit[2]], list = hit[2] !== 'belongsTo';
      var parent = list ? hit[1] : target;
      var fkm = /\bforeignKey\s*:\s*(?:['"]([^'"]+)['"]|\{[^}]*\bname\s*:\s*['"]([^'"]+)['"])/.exec(opts);
      var fk = fkm ? (fkm[1] || fkm[2]) : parent.charAt(0).toLowerCase() + parent.slice(1) + 'Id';
      var via = trimTo(hit[1] + '.' + hit[2] + '(' + target + ')', 88);

      if (kind === 'N:M') {
        var th = /\bthrough\s*:\s*(?:['"]([^'"]+)['"]|\{[^}]*\bmodel\s*:\s*['"]?([\w$]+)|([\w$]+))/.exec(opts);
        rel(m, { from: self.id, toName: target, kind: 'N:M', owned: true, side: 'list',
                 label: '', via: via, through: th ? (th[1] || th[2] || th[3]) : '',
                 source: 'sequelize', file: file.path, line: ln });
        continue;
      }
      /* `targetKey` (on a belongsTo) and `sourceKey` (on a hasMany/hasOne) both
         name the column on the *parent* end. Which keyword applies depends on
         which end is doing the talking, which is exactly what `list` records. */
      var pkm = list ? /\bsourceKey\s*:\s*['"]([\w$]+)['"]/.exec(opts)
                     : /\btargetKey\s*:\s*['"]([\w$]+)['"]/.exec(opts);
      rel(m, { from: self.id, toName: target, kind: kind, owned: !list,
               side: list ? 'list' : 'one', via: via, cols: [fk], colGuess: !fkm,
               refCols: pkm ? [pkm[1]] : null,
               req: /\ballowNull\s*:\s*false\b/.test(opts),
               source: 'sequelize', file: file.path, line: ln });
    }
  }

  /* ---------- 7b. programmatic migrations -------------------------------- */
  /* A migration is DDL written through a function call, and for a great many
     projects it is the only place the schema is written down at all. Nothing here
     runs any of it: `knex.schema.createTable('users', t => …)` and
     `op.create_table('users', sa.Column(…))` are read as text, exactly as the SQL
     reader reads `CREATE TABLE`, and a call whose arguments are computed rather
     than written out is skipped instead of guessed at.

     Nothing here replays a computation, but it does replay the *sequence*: the
     files are read in path order, which for a migrations directory is the order
     they ran in, and a table or column dropped by a later migration is removed
     from the model rather than left drawn. Every operation read is written into
     `m.migOps` so the count can be shown, and an operation that is recognised
     but cannot be read — a name built from a variable, a constraint whose
     columns are computed — goes into `m.migUnres` and is disclosed as
     unresolved rather than guessed at. */

  var MIG_SKIP = { primary: 1, unique: 1, index: 1, foreign: 1, timestamps: 1,
                   dropTimestamps: 1, comment: 1, engine: 1, charset: 1, collate: 1,
                   inherits: 1, check: 1, queryContext: 1, dropIndex: 1,
                   dropUnique: 1, dropPrimary: 1, renameColumn: 1, withSchema: 1 };

  /* The bookkeeping Part 8 asks for: what each migration did, in order. Counts
     are what gets shown; the list is capped because a mature project can have
     hundreds of migrations and the number is the useful part. */
  function migLog(m, file, ln, op, table, col) {
    if (m.migOps.length < 500) {
      m.migOps.push({ op: op, table: table || '', col: col || '',
                      file: file.path, line: ln || 0 });
    }
  }

  /* Recognised, not readable. Said out loud instead of quietly dropped. */
  function migUnread(m, file, ln, what) {
    if (m.migUnres.length < 60) {
      m.migUnres.push({ what: trimTo(what, 88), file: file.path, line: ln || 0 });
    }
  }

  /* ---- replay: the destructive half ---- */

  function migDropTable(m, name) {
    var e = lookup(m, clean(name));
    if (!e) return false;
    var i = m.entities.indexOf(e);
    if (i >= 0) m.entities.splice(i, 1);
    Object.keys(m.byKey).forEach(function (k) {
      if (m.byKey[k] === e) delete m.byKey[k];
    });
    m.pend.forEach(function (r) {
      if (r.from === e.id || key(r.toName) === key(e.name) ||
          (e.table && key(r.toName) === key(e.table))) r.dead = true;
    });
    if (m.found > 0) m.found--;
    return true;
  }

  function migDropCol(m, table, col) {
    var e = lookup(m, clean(table));
    if (!e) return false;
    var k = key(clean(col)), a = e.byAttr[k];
    if (!a) return false;
    var i = e.attrs.indexOf(a);
    if (i >= 0) e.attrs.splice(i, 1);
    delete e.byAttr[k];
    m.pend.forEach(function (r) {
      if (r.from !== e.id || !r.cols) return;
      if (r.cols.some(function (c) { return key(c) === k; })) r.dead = true;
    });
    return true;
  }

  /* A constraint can only be dropped by name if a name was recorded when it was
     added — which is why `cons` is carried on the pending edge. */
  function migDropCons(m, name) {
    var n = clean(name);
    if (!n) return false;
    var hit = false;
    m.pend.forEach(function (r) {
      if (r.cons && key(r.cons) === key(n)) { r.dead = true; hit = true; }
    });
    return hit;
  }

  /* `table.dropForeign(['customer_id'])` names columns rather than a constraint,
     so the edge is found by the columns it was declared over. */
  function migDropFk(m, e, cols) {
    var want = cols.map(key).sort().join(','), hit = false;
    m.pend.forEach(function (r) {
      if (r.from !== e.id || !r.cols || r.cols.length !== cols.length) return;
      if (r.cols.map(key).sort().join(',') !== want) return;
      r.dead = true; hit = true;
    });
    cols.forEach(function (c) {
      var a = e.byAttr[key(c)];
      if (a) a.fk = '';
    });
    return hit;
  }

  /* One quoted argument and nothing else, or ''. */
  function strOf(s) {
    var q = /^\s*['"]([^'"]*)['"]\s*$/.exec(String(s == null ? '' : s));
    return q ? q[1] : '';
  }

  /* The statements of a builder callback. A chain wraps over as many lines as it
     likes — `.references()` two lines below the column it belongs to is the
     ordinary way to write it — so a newline ends a statement only when the next
     line does not carry the chain on. */
  function stmts(body) {
    var out = [], cur = '', d = 0, k = 0, n = body.length;
    while (k < n) {
      var c = body.charAt(k);
      if (c === '"' || c === "'" || c === '`') {
        var e = strEnd(body, k); cur += body.slice(k, e); k = e; continue;
      }
      if (PAIR[c]) d++;
      else if (c === ')' || c === ']' || c === '}') d--;
      if (d <= 0 && (c === ';' || c === '\n')) {
        if (c === '\n' && /^\s*[.)\]},]/.test(body.slice(k + 1))) { cur += c; k++; continue; }
        out.push(cur); cur = ''; k++; continue;
      }
      cur += c; k++;
    }
    out.push(cur);
    return out;
  }

  /* `up` runs; `down` un-runs. A migration file almost always contains both, so
     reading the file as one lump would create a table in `up` and drop it again
     in `down`. The down half is located and skipped outright — and only when the
     file has an `up` half to skip it in favour of, so that a file which merely
     happens to call something named `down` is left alone. */
  function downSpans(s) {
    var out = [];
    var py = /\bdef\s+downgrade\s*\(/.exec(s);
    if (py) {
      if (!/\bdef\s+upgrade\s*\(/.test(s)) return out;
      var nl = /\n(?=\S)/g;
      nl.lastIndex = py.index;
      var stop = nl.exec(s);
      out.push([py.index, stop ? stop.index : s.length]);
      return out;
    }
    if (!/\bexports\s*\.\s*up\b|\bup\s*:|\b(?:async\s+)?up\s*\(|\bfunction\s+up\b/.test(s)) return out;
    var re = /\bexports\s*\.\s*down\b|\bdown\s*:|\b(?:async\s+)?(?:function\s+)?down\s*\(/g, hit;
    while ((hit = re.exec(s))) {
      var b = s.indexOf('{', hit.index);
      if (b < 0 || b - hit.index > 120) continue;
      var e = span(s, b);
      if (e > b) out.push([hit.index, e]);
    }
    return out;
  }

  function inSpans(spans, i) {
    for (var k = 0; k < spans.length; k++) {
      if (i >= spans[k][0] && i < spans[k][1]) return true;
    }
    return false;
  }

  /* The operations a JavaScript migration may contain, written once. This list
     feeds both the matcher below and the test in srcKinds() that decides a file
     is a migration at all — and those were two hand-kept lists that had drifted.
     A migration whose only operation was a rename matched neither, so instead of
     being disclosed as unresolvable it was never read: the one outcome Part 5
     rules out.

     `table` is deliberately absent. Knex spells an alter as `.table('x', cb)`,
     and so does every query builder that has never migrated anything, so that
     spelling is matched only inside a file this list has already identified.
     Order matters as alternation order: the longer spellings must follow the
     prefixes they extend, which is what lets backtracking reach them. */
  var MIG_OPS = ['createTable', 'createTableIfNotExists', 'alterTable', 'addColumn',
                 'addConstraint', 'removeColumn', 'removeConstraint', 'dropTable',
                 'dropTableIfExists', 'renameTable', 'renameColumn'];
  var MIG_TRIGGER = new RegExp('\\.\\s*(?:' + MIG_OPS.join('|') + ')\\s*\\(');
  var MIG_RE = new RegExp('\\.\\s*(' + MIG_OPS.slice(0, 3).concat('table')
                          .concat(MIG_OPS.slice(3)).join('|') + ')\\s*\\(', 'g');

  function migPass(m, file, t) {
    var s = t.bare, hit, skip = downSpans(s);
    var re = MIG_RE;
    re.lastIndex = 0;

    while ((hit = re.exec(s))) {
      var op = hit[1], open = hit.index + hit[0].length - 1, end = span(s, open);
      re.lastIndex = open + 1;
      if (end < 0 || inSpans(skip, hit.index)) continue;
      migOp(m, file, t, op, s.slice(open + 1, end - 1), open + 1,
            lineAt(t.at, hit.index), s.slice(hit.index, Math.min(end, hit.index + 140)));
    }
  }

  function migOp(m, file, t, op, body, base, ln, raw) {
    var parts = splitTop(body, ','), name = strOf(parts[0]);

    /* Replay, in path order — which for a migrations folder is run order. */
    if (op === 'dropTable' || op === 'dropTableIfExists') {
      if (!name) { migUnread(m, file, ln, raw); return; }
      migLog(m, file, ln, 'drop table', name, '');
      if (!migDropTable(m, name)) m.migDrop = true;
      return;
    }
    if (op === 'removeColumn') {
      var rc = strOf(parts[1]);
      if (!name || !rc) { migUnread(m, file, ln, raw); return; }
      migLog(m, file, ln, 'remove column', name, rc);
      if (!migDropCol(m, name, rc)) m.migDrop = true;
      return;
    }
    if (op === 'removeConstraint') {
      var rn = strOf(parts[1]);
      migLog(m, file, ln, 'remove constraint', name, rn);
      if (!migDropCons(m, rn)) m.migDrop = true;
      return;
    }
    if (op === 'renameTable' || op === 'renameColumn') {
      migUnread(m, file, ln, raw);
      return;
    }
    if (!name) { migUnread(m, file, ln, raw); return; }

    var e = entity(m, name, { table: name, kind: 'table', source: 'migration',
                              file: file.path, line: ln,
                              mention: op !== 'createTable' &&
                                       op !== 'createTableIfNotExists' });
    if (!e) return;

    if (op === 'addColumn') {
      var col = strOf(parts[1]);
      if (!col || parts.length < 3) { migUnread(m, file, ln, raw); return; }
      migLog(m, file, ln, 'add column', name, col);
      sqzField(m, e, '\'' + col + '\':' + parts.slice(2).join(','), file, ln, 'migration');
      return;
    }
    if (op === 'addConstraint') {
      migCons(m, e, parts.slice(1).join(','), file, ln, raw);
      return;
    }

    migLog(m, file, ln, op === 'createTable' || op === 'createTableIfNotExists'
                        ? 'create table' : 'alter table', name, '');

    /* Two spellings of the second argument: a builder callback (Knex) or a map
       of columns (Sequelize's `queryInterface`). */
    var rest = parts.slice(1).join(','), lb = rest.indexOf('{');
    if (lb < 0) { migUnread(m, file, ln, raw); return; }
    var inner = rest.slice(lb + 1, Math.max(lb + 1, span(rest, lb) - 1));
    var bat = base + parts[0].length + 1 + lb + 1;
    var cb = /(?:function\s*)?\(\s*([A-Za-z_$][\w$]*)\s*\)\s*(?:=>\s*)?\{/.exec(rest) ||
             /([A-Za-z_$][\w$]*)\s*=>\s*\{/.exec(rest);
    if (cb && cb.index < lb) migTable(m, e, cb[1], inner, file, t, bat, 'migration');
    else if (rest.trim().charAt(0) === '{') migFields(m, e, inner, file, t, bat, 'migration');
    else migUnread(m, file, ln, raw);
  }

  /* `queryInterface.addConstraint('orders', { fields: ['customer_id'],
     type: 'foreign key', name: 'fk_x', references: { table: 'customers',
     field: 'id' } })`. Only the three types that say something about shape are
     read; a constraint whose fields are computed is left unresolved. */
  function migCons(m, e, opts, file, ln, raw) {
    var lb = opts.indexOf('{');
    var bag = lb < 0 ? '' : opts.slice(lb + 1, Math.max(lb + 1, span(opts, lb) - 1));
    var type = (/\btype\s*:\s*['"]([^'"]+)['"]/.exec(bag) || [, ''])[1].toLowerCase();
    var cols = bracketList(mgKey(bag, 'fields') || '');
    var cname = (/\bname\s*:\s*['"]([^'"]+)['"]/.exec(bag) || [, ''])[1];

    if (!cols.length || !type) { migUnread(m, file, ln, raw); return; }
    migLog(m, file, ln, 'add constraint', e.name, cols.join('+'));

    if (type === 'primary key') {
      cols.forEach(function (c) { attr(m, e, { name: c, pk: true, line: ln }); });
      return;
    }
    if (type === 'unique') {
      if (cols.length === 1) attr(m, e, { name: cols[0], uniq: true, line: ln });
      else e.notes.push('unique (' + cols.join(', ') + ')');
      return;
    }
    if (type !== 'foreign key') { migUnread(m, file, ln, raw); return; }

    var refs = mgKey(bag, 'references') || '';
    if (refs.charAt(0) === '{') refs = refs.slice(1, Math.max(1, span(refs, 0) - 1));
    var tab = (/\btable\s*:\s*['"]([^'"]+)['"]/.exec(refs) || [, ''])[1];
    var fld = (/\b(?:field|key)\s*:\s*['"]([^'"]+)['"]/.exec(refs) || [, ''])[1];
    var flds = bracketList(mgKey(refs, 'fields') || '');
    var pcols = fld ? [fld] : flds;
    if (!tab) { migUnread(m, file, ln, raw); return; }

    cols.forEach(function (c, i) {
      attr(m, e, { name: c, type: 'FK', line: ln,
                   fk: tab + (pcols[i] ? '.' + pcols[i] : '') });
    });
    rel(m, { from: e.id, toName: tab, kind: '1:N', owned: true, side: 'one',
             label: cols.join(', '), via: trimTo(raw, 88), cols: cols,
             refCols: pcols.length === cols.length ? pcols : null, cons: cname,
             source: 'migration', file: file.path, line: ln });
  }

  /* A map of columns, `{ id: { type: … }, … }`, read by the reader that already
     understands that shape. */
  function migFields(m, e, body, file, t, at, src) {
    var parts = splitTop(body, ','), p = at;
    for (var i = 0; i < parts.length; i++) {
      sqzField(m, e, parts[i], file, lineAt(t.at, p), src);
      p += parts[i].length + 1;
    }
  }

  function migTable(m, e, v, body, file, t, at, src) {
    if (!/^[A-Za-z_$][\w$]*$/.test(v)) return;
    var list = stmts(body), p = at;
    for (var i = 0; i < list.length; i++) {
      migStmt(m, e, v, list[i], file, lineAt(t.at, p), src);
      p += list[i].length + 1;
    }
  }

  /* One statement of a builder callback. The method name is the column type —
     `table.string('email')`, `table.uuid('org_id')` — except for the handful that
     declare a constraint over columns instead of declaring one. */
  function migStmt(m, e, v, s, file, ln, src) {
    var hit = new RegExp('\\b' + v + '\\s*\\.\\s*([A-Za-z_$][\\w$]*)\\s*\\(').exec(s);
    if (!hit) return;
    var meth = hit[1], open = hit.index + hit[0].length - 1;
    var args = splitTop(callArgs(s, open), ',');
    var one = strOf(args[0]), cols = one ? [one] : bracketList(args[0]);
    var via = trimTo(s.trim().replace(/\s+/g, ' '), 88);

    if (meth === 'primary') {
      cols.forEach(function (c) { attr(m, e, { name: c, pk: true, line: ln }); });
      return;
    }
    if (meth === 'unique') {
      if (cols.length === 1) attr(m, e, { name: cols[0], uniq: true, line: ln });
      else if (cols.length > 1) e.notes.push('unique (' + cols.join(', ') + ')');
      return;
    }
    if (meth === 'foreign') {
      var fr = migRefs(s);
      if (!fr || !cols.length || fr.cols.length !== cols.length) return;
      cols.forEach(function (c, i) {
        attr(m, e, { name: c, type: 'FK', fk: fr.table + '.' + fr.cols[i], line: ln });
      });
      rel(m, { from: e.id, toName: fr.table, kind: '1:N', owned: true, side: 'one',
               label: cols.join(', '), via: via, cols: cols, refCols: fr.cols,
               source: src, file: file.path, line: ln });
      return;
    }
    if (meth === 'dropColumn' || meth === 'dropColumns') {
      if (!cols.length) { migUnread(m, file, ln, s); return; }
      cols.forEach(function (c) {
        migLog(m, file, ln, 'remove column', e.name, c);
        if (!migDropCol(m, e.name, c)) m.migDrop = true;
      });
      return;
    }
    if (meth === 'dropForeign') {
      if (!cols.length) { migUnread(m, file, ln, s); return; }
      migLog(m, file, ln, 'remove constraint', e.name, cols.join('+'));
      if (!migDropFk(m, e, cols)) m.migDrop = true;
      return;
    }
    if (MIG_SKIP[meth] || !one) return;

    var auto = /^(?:big|small|medium)?[iI]ncrements$/.test(meth);
    var pk = auto || /\.\s*primary\s*\(\s*\)/.test(s);
    var len = (args[1] || '').trim();
    var a = attr(m, e, {
      name: one, line: ln, pk: pk,
      type: meth + (/^\d+$/.test(len) ? '(' + len + ')' : ''),
      uniq: /\.\s*unique\s*\(\s*\)/.test(s),
      req: pk || (/\.\s*notNullable\s*\(\s*\)/.test(s) && !/\.\s*nullable\s*\(\s*\)/.test(s))
    });
    var r = a && migRefs(s);
    if (!r) return;
    if (!a.fk) a.fk = r.table + '.' + r.cols[0];
    rel(m, { from: e.id, toName: r.table, kind: '1:N', owned: true, side: 'one',
             via: via, req: a.req, cols: [a.name], refCols: [r.cols[0]],
             source: src, file: file.path, line: ln });
  }

  /* `.references('id').inTable('users')` and `.references('users.id')` are two
     spellings of one fact. `inTable` names the table when it is there; otherwise
     the qualified column has to, and a `references` that names neither is not
     enough to draw an arrow from. */
  function migRefs(s) {
    var rm = /\.\s*references\s*\(/.exec(s);
    if (!rm) return null;
    var raw = callArgs(s, rm.index + rm[0].length - 1).trim();
    var one = strOf(raw), list = one ? [one] : bracketList(raw);
    if (!list.length) return null;
    var it = /\.\s*inTable\s*\(\s*['"]([^'"]+)['"]\s*\)/.exec(s);
    var table = it ? it[1] : '';
    var cols = list.map(function (c) {
      var seg = c.split('.');
      if (seg.length > 1 && !table) table = seg.slice(0, -1).join('.');
      return seg[seg.length - 1];
    });
    return table ? { table: clean(table), cols: cols } : null;
  }

  /* Alembic. Every operation names its table as a string, and the column bodies
     are ordinary SQLAlchemy constructs — so the SQLAlchemy reader does the work
     and this only has to say which table each statement is about. */
  function almPass(m, file, t) {
    var s = t.bare, hit, skip = downSpans(s);

    var re = /\bop\s*\.\s*(create_table|add_column|create_foreign_key|create_primary_key|create_unique_constraint|create_index|batch_alter_table|drop_table|drop_column|drop_constraint|alter_column|rename_table)\s*\(/g;
    while ((hit = re.exec(s))) {
      var open = hit.index + hit[0].length - 1, end = span(s, open);
      re.lastIndex = open + 1;
      if (end < 0 || inSpans(skip, hit.index)) continue;
      var ln = lineAt(t.at, hit.index);
      if (hit[1] === 'batch_alter_table') almBatch(m, file, t, s, open, end, ln);
      else almOp(m, file, t, hit[1], s.slice(open + 1, end - 1), open + 1, ln);
    }
  }

  /* `with op.batch_alter_table('orders') as batch_op:` — SQLite's rebuild-the-table
     dance, and the only Alembic form where the table is named once and the
     operations inside it leave it out. The block is the indented run of lines
     after the colon; the alias is whatever the `as` clause called it. */
  function almBatch(m, file, t, s, open, end, ln) {
    var name = strOf(splitTop(s.slice(open + 1, end - 1), ',')[0]);
    if (!name) { migUnread(m, file, ln, s.slice(open - 22, end)); return; }
    var e = entity(m, name, { table: name, kind: 'table', source: 'alembic',
                              file: file.path, line: ln, mention: true });
    if (!e) return;
    migLog(m, file, ln, 'alter table', name, '');

    var tail = s.slice(end, end + 80);
    var av = /^\s*as\s+([A-Za-z_$][\w$]*)\s*:/.exec(tail);
    if (!av) { migUnread(m, file, ln, 'batch_alter_table(' + name + ') — no alias'); return; }
    var b = pyBlock(s, end);
    var body = s.slice(b[0], b[1]);
    var re = new RegExp('\\b' + av[1] +
      '\\s*\\.\\s*(add_column|create_foreign_key|create_primary_key|create_unique_constraint|create_index|drop_column|drop_constraint|alter_column)\\s*\\(', 'g');
    var hit;
    while ((hit = re.exec(body))) {
      var o = hit.index + hit[0].length - 1, x = span(body, o);
      re.lastIndex = o + 1;
      if (x < 0) continue;
      almBatchOp(m, e, file, hit[1], body.slice(o + 1, x - 1),
                 lineAt(t.at, b[0] + hit.index), body.slice(hit.index, x));
    }
  }

  /* The indented block opened by the colon after `from`. */
  function pyBlock(s, from) {
    var nl = s.indexOf('\n', from);
    if (nl < 0) return [s.length, s.length];
    var ls = s.lastIndexOf('\n', from) + 1;
    var le = s.indexOf('\n', ls);
    var base = indentOf(s.slice(ls, le < 0 ? s.length : le));
    var i = nl + 1, stop = nl + 1;
    while (i < s.length) {
      var e = s.indexOf('\n', i);
      if (e < 0) e = s.length;
      var line = s.slice(i, e);
      if (line.trim() && indentOf(line) <= base) break;
      stop = e;
      i = e + 1;
    }
    return [nl + 1, stop];
  }

  /* Inside a batch block the table is implied, so every signature loses its table
     argument: `create_foreign_key(name, referent_table, local_cols, remote_cols)`. */
  function almBatchOp(m, e, file, op, body, ln, raw) {
    var parts = splitTop(body, ',');

    if (op === 'add_column') {
      migLog(m, file, ln, 'add column', e.name, '');
      saColumn(m, e, body, file, ln, '', 'alembic');
      return;
    }
    if (op === 'drop_column') {
      var dc = strOf(parts[0]);
      if (!dc) { migUnread(m, file, ln, raw); return; }
      migLog(m, file, ln, 'remove column', e.name, dc);
      if (!migDropCol(m, e.name, dc)) m.migDrop = true;
      return;
    }
    if (op === 'drop_constraint') {
      migLog(m, file, ln, 'remove constraint', e.name, '');
      if (!migDropCons(m, strOf(parts[0]))) m.migDrop = true;
      return;
    }
    if (op === 'alter_column') { migUnread(m, file, ln, raw); return; }

    if (op === 'create_primary_key') {
      migLog(m, file, ln, 'add constraint', e.name, '');
      bracketList(parts[1]).forEach(function (c) {
        attr(m, e, { name: c, pk: true, line: ln });
      });
      return;
    }
    if (op === 'create_unique_constraint' || op === 'create_index') {
      var uc = bracketList(parts[1]);
      if (op === 'create_index' && !/\bunique\s*=\s*True\b/.test(body)) return;
      migLog(m, file, ln, 'add constraint', e.name, uc.join('+'));
      if (uc.length === 1) attr(m, e, { name: uc[0], uniq: true, line: ln });
      else if (uc.length > 1) e.notes.push('unique (' + uc.join(', ') + ')');
      return;
    }

    var ptab = strOf(parts[1]), cs = bracketList(parts[2]), ps = bracketList(parts[3]);
    if (!ptab || !cs.length) { migUnread(m, file, ln, raw); return; }
    migLog(m, file, ln, 'add constraint', e.name, cs.join('+'));
    almFk(m, e, file, ln, ptab, cs, ps, strOf(parts[0]), raw);
  }

  function almFk(m, e, file, ln, ptab, cs, ps, cons, via) {
    cs.forEach(function (c, i) {
      attr(m, e, { name: c, type: 'FK', line: ln,
                   fk: ptab + (ps[i] ? '.' + ps[i] : '') });
    });
    rel(m, { from: e.id, toName: ptab, kind: '1:N', owned: true, side: 'one',
             label: cs.join(', '), via: trimTo(via, 88),
             cols: cs, refCols: ps.length === cs.length ? ps : null, cons: cons,
             source: 'alembic', file: file.path, line: ln });
  }

  function almOp(m, file, t, op, body, base, ln) {
    var parts = splitTop(body, ',');

    if (op === 'rename_table' || op === 'alter_column') {
      migUnread(m, file, ln, op + '(' + trimTo(body, 60) + ')');
      return;
    }
    if (op === 'drop_table') {
      var dt = strOf(parts[0]);
      if (!dt) { migUnread(m, file, ln, 'drop_table(' + trimTo(body, 60) + ')'); return; }
      migLog(m, file, ln, 'drop table', dt, '');
      if (!migDropTable(m, dt)) m.migDrop = true;
      return;
    }
    if (op === 'drop_column') {
      var dtab = strOf(parts[0]), dcol = strOf(parts[1]);
      if (!dtab || !dcol) { migUnread(m, file, ln, 'drop_column(' + trimTo(body, 60) + ')'); return; }
      migLog(m, file, ln, 'remove column', dtab, dcol);
      if (!migDropCol(m, dtab, dcol)) m.migDrop = true;
      return;
    }
    if (op === 'drop_constraint') {
      migLog(m, file, ln, 'remove constraint', strOf(parts[1]), '');
      if (!migDropCons(m, strOf(parts[0]))) m.migDrop = true;
      return;
    }

    /* `create_foreign_key` and friends take the constraint name first and the
       table second; the rest take the table first. Either may be written with
       keywords instead, in which case the keyword is the better witness. */
    var kw = almKw(body);
    var ti = op === 'create_table' || op === 'add_column' ? 0 : 1;
    var name = kw.source_table || kw.table_name || strOf(parts[ti]);
    if (!name) {
      migUnread(m, file, ln, op + '(' + trimTo(body, 60) + ')');
      return;
    }
    var e = entity(m, name, { table: name, kind: 'table', source: 'alembic',
                              file: file.path, line: ln,
                              mention: op !== 'create_table' });
    if (!e) return;

    if (op === 'create_table' || op === 'add_column') {
      migLog(m, file, ln, op === 'create_table' ? 'create table' : 'add column', name, '');
      var at = base + parts[0].length + 1;
      for (var i = 1; i < parts.length; i++) {
        saColumn(m, e, parts[i], file, lineAt(t.at, at), '', 'alembic');
        at += parts[i].length + 1;
      }
      if (op === 'create_table') saArgs(m, e, body, file, ln, 'alembic', t, base);
      return;
    }
    if (op === 'create_primary_key') {
      migLog(m, file, ln, 'add constraint', name, '');
      bracketList(kw.cols || parts[2]).forEach(function (c) {
        attr(m, e, { name: c, pk: true, line: ln });
      });
      return;
    }
    if (op === 'create_unique_constraint') {
      var uc = bracketList(kw.cols || parts[2]);
      migLog(m, file, ln, 'add constraint', name, uc.join('+'));
      if (uc.length === 1) attr(m, e, { name: uc[0], uniq: true, line: ln });
      else if (uc.length > 1) e.notes.push('unique (' + uc.join(', ') + ')');
      return;
    }
    if (op === 'create_index') {
      var ic = bracketList(kw.cols || parts[2]);
      if (ic.length === 1 && /\bunique\s*=\s*True\b/.test(body)) {
        attr(m, e, { name: ic[0], uniq: true, line: ln });
      }
      return;
    }
    /* create_foreign_key(name, source_table, referent_table, local, remote) */
    var ptab = kw.referent_table || strOf(parts[2]);
    var cs = bracketList(kw.local_cols || parts[3]);
    var ps = bracketList(kw.remote_cols || parts[4]);
    if (!ptab || !cs.length) {
      migUnread(m, file, ln, 'create_foreign_key(' + trimTo(body, 60) + ')');
      return;
    }
    migLog(m, file, ln, 'add constraint', name, cs.join('+'));
    almFk(m, e, file, ln, ptab, cs, ps, strOf(parts[0]),
          'create_foreign_key(' + body + ')');
  }

  /* The keyword arguments of an Alembic call, when it was written that way. */
  function almKw(body) {
    var out = {}, parts = splitTop(body, ',');
    for (var i = 0; i < parts.length; i++) {
      var eq = /^\s*([A-Za-z_]\w*)\s*=([\s\S]*)$/.exec(parts[i]);
      if (!eq) continue;
      var v = eq[2].trim(), q = strOf(v);
      out[eq[1]] = q || v;
    }
    return out;
  }

  /* ---------- 8. plain records — the code model -------------------------- */
  /* Only reached when the project declares no schema anywhere. A class is not a
     table: this pass produces a *code model*, claims no keys, and calls a field
     that points at another record an association rather than a foreign key.

     It is also where a front-end project can go badly wrong. `interface
     ButtonProps { onClick: () => void; children: React.ReactNode }` is a
     component's argument list, not a stored record, and drawing it as a table
     with a foreign key to `React.ReactNode` is a lie about the project. So every
     candidate is scored before it becomes a box, on what it looks like as much as
     on what it is called, and the ones that are plainly not data are dropped. */

  var REC_PRIM = /^(?:string|number|boolean|bigint|symbol|any|unknown|never|void|object|null|undefined|Date|Buffer|Blob|Map|Set|WeakMap|WeakSet|Array|Object|Function|Promise|Record|JSON|RegExp|Error|int|uint|long|short|byte|char|float|double|bool|rune|error|str|bytes|f32|f64|i8|i16|i32|i64|u8|u16|u32|u64|usize|isize|String|Integer|Long|Double|Float|Boolean|Character|BigDecimal|BigInteger|LocalDate|LocalDateTime|OffsetDateTime|Instant|Duration|UUID|List|Optional|Any|Dict|Tuple|Decimal|datetime|date|time)$/;
  var REC_HEAD = /\b(?:export\s+|public\s+|private\s+|internal\s+|final\s+|abstract\s+|sealed\s+|open\s+|data\s+|pub\s+|declare\s+)*(?:interface|struct|class|record|type)\s+([A-Za-z_$][\w$]*)/g;
  var PAREN_HEAD = /\b(?:data\s+class|record)\s+([A-Za-z_$][\w$]*)\s*\(/g;

  /* A type the platform or the standard library owns. It can never be an entity
     of its own, and a field of this type is a value, not a reference. `Promise`
     is here rather than among the wrappers: a promise of a `User` is a pending
     call, not a stored reference to one, so it is not followed. */
  var TY_FRAME = /^(?:React|ReactDOM|JSX|NodeJS|Express|Next|Vue|Angular|Svelte)$|^(?:ReactNode|ReactElement|ReactChild|ReactChildren|FC|FunctionComponent|Component|CSSProperties|StyleProp|ViewStyle|TextStyle|Ref|RefObject|MutableRefObject|Dispatch|SetStateAction|Key|Element|HTMLElement|SVGElement|Node|NodeList|Event|SyntheticEvent|MouseEvent|KeyboardEvent|ChangeEvent|FocusEvent|FormEvent|DragEvent|TouchEvent|PointerEvent|WheelEvent|ClipboardEvent|AbortSignal|File|FileList|FormData|Headers|Request|Response|URL|URLSearchParams|Uint8Array|ArrayBuffer|Stream|Observable|Subject|Promise|PromiseLike|Thenable)$/;

  /* A type that wraps other types. `Partial<User>` is a shape derived from a
     record, not a record; `Record<string, string>` is a bag of strings. */
  var TY_UTIL = /^(?:Record|Partial|Pick|Omit|Readonly|ReadonlyArray|Required|Exclude|Extract|NonNullable|ReturnType|Parameters|InstanceType|Awaited|ThisType|Array|Iterable|Iterator|AsyncIterable|Promise|PromiseLike|Map|Set|WeakMap|WeakSet|Tuple)$/;

  /* Names that describe how a value is used rather than what is stored: props
     handed to a component, options handed to a constructor, the body of an HTTP
     response. Weight, not a verdict — a project really can have a table called
     `Event` — so it is one term in a score and not a filter of its own. */
  var TY_ROLE = /(?:Props|Options|Config|Configuration|Settings|Prefs|Preferences|State|Store|Params|Args|Input|Output|Request|Req|Response|Res|DTO|Dto|Payload|Result|Metadata|Meta|Context|Ctx|Event|Handler|Handlers|Callback|Listener|Ref|Style|Styles|Theme|Slots|Variants|Query|Mutation|Reducer|Action|Actions|Selector|Hook|Api|Client|Adapter|Factory|Builder|Visitor|Mapper|Helper|Util|Utils)$/;

  /* Is this type expression a function? Both spellings count. */
  function isFnType(ty) {
    return /=>/.test(ty) || /^(?:Function|Callable\b)/.test(ty) ||
           /^\(\s*[^)]*\)\s*$/.test(ty);
  }

  /* The head of a type expression — what a reference in it would point at —
     stripped of every wrapper the language put around it. `Array<User>`,
     `User[]`, `Promise<User>` and `Partial<User>` all answer `User`; a bag whose
     head is a utility or a framework type answers with that instead, which is
     how it gets classified rather than followed. */
  function typeHead(ty) {
    var s = String(ty || '').trim().replace(/\s+/g, ' ');
    for (var i = 0; i < 4; i++) {
      var g = /^([A-Za-z_$][\w$.]*)\s*<([\s\S]*)>\s*$/.exec(s);
      if (!g) break;
      var outer = g[1].split('.').pop();
      if (!TY_UTIL.test(outer)) return outer;
      /* `Record<string, Item>` describes its values with the *last* argument. */
      var args = splitTop(g[2], ',');
      s = (args[args.length - 1] || '').trim();
    }
    s = s.replace(/\[\]\s*$/, '').replace(/\s*\|\s*(?:null|undefined)\b/g, '').trim();
    var h = /^([A-Za-z_$][\w$.]*)/.exec(s);
    return h ? h[1].split('.').pop() : '';
  }

  /* primitive | framework | utility | function | user — the only class of type
     whose head may become an association is `user`. */
  function classify(ty) {
    var s = String(ty || '').trim();
    if (!s) return 'unknown';
    if (isFnType(s)) return 'function';
    var first = (/^([A-Za-z_$][\w$.]*)/.exec(s) || ['', ''])[1];
    var outer = first.split('.').pop(), ns = first.indexOf('.') > 0 ? first.split('.')[0] : '';
    if (TY_FRAME.test(outer) || (ns && TY_FRAME.test(ns))) return 'framework';
    if (/^['"]/.test(s) || /\|/.test(s)) return 'primitive';   /* a union of literals */
    var head = typeHead(s);
    if (!head) return 'unknown';
    if (REC_PRIM.test(head)) return 'primitive';
    if (TY_FRAME.test(head)) return 'framework';
    if (TY_UTIL.test(head)) return 'utility';
    return 'user';
  }

  /* Is this candidate a record the project stores, or a bag of arguments? The
     weights are the ones in the brief: a name that describes a role costs 50, a
     type made only of callbacks costs 60, a wrapper around somebody else's type
     costs 60, and being a plain declared record is worth 20. Anything at or
     below zero is not drawn. Shape is scored as well as naming, so a `Config`
     full of ordinary columns is judged on more than its suffix. */
  function recScore(name, types) {
    var s = 20, n = types.length, fn = 0, frame = 0, data = 0;
    types.forEach(function (ty) {
      var c = classify(ty);
      if (c === 'function') fn++;
      else if (c === 'framework' || c === 'utility') frame++;
      else data++;
    });
    if (TY_ROLE.test(name)) s -= 50;
    if (n && fn >= Math.max(1, Math.ceil(n / 2))) s -= 60;      /* callbacks, not columns */
    else if (fn) s -= 12 * fn;
    if (n && frame + fn >= n) s -= 60;                          /* nothing of its own */
    if (data >= 3 && !fn) s += 20;                              /* looks like a row */
    if (/^(?:Base|Abstract|Any|Generic)/.test(name)) s -= 20;
    return s;
  }

  function commaToSemi(s) {
    var out = s.split(''), d = 0, g = 0;
    for (var i = 0; i < s.length; i++) {
      var c = s.charAt(i);
      if (c === '"' || c === "'" || c === '`') { i = strEnd(s, i) - 1; continue; }
      if (PAIR[c]) d++;
      else if (c === ')' || c === ']' || c === '}') d--;
      else if (c === '<') g++;
      else if (c === '>' && g > 0) g--;
      else if (c === ',' && d === 0 && g === 0) out[i] = ';';
    }
    return out.join('');
  }

  /* Two rounds: the first only learns which names are records, so the second can
     tell a field that points at another record from one that holds a date. */
  function recordPass(m, file, t, cls, names, emit) {
    if (file.lang === 'python') { pyRecords(m, file, t, cls, names, emit); return; }
    recBraced(m, file, t, names, emit);
    recParen(m, file, t, names, emit);
  }

  function recBraced(m, file, t, names, emit) {
    var s = t.bare, hit;
    REC_HEAD.lastIndex = 0;
    while ((hit = REC_HEAD.exec(s))) {
      var after = hit.index + hit[0].length;
      var lb = s.indexOf('{', after);
      /* `type Id = string` has no body of its own; the next `{` in the file
         belongs to something else entirely. */
      if (lb < 0 || lb - after > 160) continue;
      var gap = s.slice(after, lb);
      if (/[;)]/.test(gap) || /\n\s*\n/.test(gap)) continue;
      var end = span(s, lb);
      if (end < 0) continue;
      REC_HEAD.lastIndex = end;
      var body = s.slice(lb + 1, end - 1);
      if (file.lang === 'rust' || file.lang === 'go') body = commaToSemi(body);
      recEmit(m, file, t, hit[1], body, lb + 1, names, emit);
    }
  }

  function recParen(m, file, t, names, emit) {
    var s = t.bare, hit;
    PAREN_HEAD.lastIndex = 0;
    while ((hit = PAREN_HEAD.exec(s))) {
      var open = hit.index + hit[0].length - 1, end = span(s, open);
      if (end < 0) { PAREN_HEAD.lastIndex = open + 1; continue; }
      PAREN_HEAD.lastIndex = end;
      recEmit(m, file, t, hit[1], commaToSemi(s.slice(open + 1, end - 1)), open + 1, names, emit);
    }
  }

  function recEmit(m, file, t, name, body, off, names, emit) {
    var fields = [];
    annMembers(body).forEach(function (mem) {
      var d = annDecl(mem.decl);
      if (d && !d.get && d.name !== name) fields.push({ d: d, at: mem.at });
    });
    if (!fields.length) return;

    var score = recScore(name, fields.map(function (f) { return f.d.type; }));
    if (score <= 0) {
      if (!emit && !names[key(name)]) {
        m.rejected.push({ name: name, score: score, file: file.path,
                          line: lineAt(t.at, off) });
      }
      return;
    }
    if (!emit) { names[key(name)] = 1; return; }

    var e = entity(m, name, { kind: 'class', source: 'class', file: file.path,
                              score: score, line: lineAt(t.at, off) });
    if (!e) return;
    fields.forEach(function (f) {
      var d = f.d, ln = lineAt(t.at, off + f.at);
      var cls = classify(d.type), target = cls === 'user' ? typeHead(d.type) : '';
      /* Only a user-defined record may be pointed at, and only one this project
         actually declared: `children: React.ReactNode` and `Record<string,
         string>` are values, and an unknown name is not evidence of anything. */
      if (!target || !names[key(target)]) {
        attr(m, e, { name: d.name, type: d.type, list: d.list, opt: d.opt, line: ln });
        return;
      }
      attr(m, e, { name: d.name, type: d.type, list: d.list, opt: d.opt,
                   line: ln, ref: target });
      rel(m, { from: e.id, toName: target, kind: '1:N',
               owned: !d.list, side: d.list ? 'list' : 'one', label: d.name,
               inferred: true, code: true,
               via: trimTo(d.name + ': ' + d.type, 88),
               source: 'class', file: file.path, line: ln });
    });
  }

  var PY_REC = /^(?:BaseModel|NamedTuple|TypedDict|Struct|SQLModel|RootModel)$/;
  var PY_DEC = /^@(?:dataclasses\.)?(?:dataclass|attr\.s|attrs\.define|define|pydantic\.dataclasses\.dataclass)\b/;
  var PY_BOX = /^(?:Optional|List|list|Set|set|Sequence|Tuple|tuple|FrozenSet|frozenset|Iterable|Collection|Union|Annotated)\s*\[/;

  function pyRecords(m, file, t, cls, names, emit) {
    var bare = t.bare.split('\n');
    cls.forEach(function (c) {
      var dataish = c.dec.some(function (x) { return PY_DEC.test(x); }) ||
                    c.bases.some(function (b) { return PY_REC.test(b.split('.').pop()); });
      if (!dataish) return;

      var fields = [];
      pyBody(cls, c, bare).forEach(function (row) {
        var fm = /^\s*(\w+)\s*:\s*([^=]+?)\s*(?:=.*)?$/.exec(row.text);
        if (fm && !/^__/.test(fm[1])) fields.push({ name: fm[1], type: fm[2].trim(), line: row.line });
      });
      if (!fields.length) return;
      var score = recScore(c.name, fields.map(function (f) { return f.type; }));
      if (score <= 0) {
        if (!emit && !names[key(c.name)]) {
          m.rejected.push({ name: c.name, score: score, file: file.path, line: c.line });
        }
        return;
      }
      if (!emit) { names[key(c.name)] = 1; return; }

      var e = entity(m, c.name, { kind: 'class', source: 'class', file: file.path,
                                  score: score, line: c.line });
      if (!e) return;
      fields.forEach(function (f) {
        var ty = f.type, opt = /^Optional\s*\[/.test(ty) || /\bNone\b/.test(ty);
        var list = /^(?:List|list|Set|set|Sequence|Tuple|tuple|FrozenSet|frozenset|Iterable|Collection)\s*\[/.test(ty);
        var inner = ty, guard = 0;
        while (PY_BOX.test(inner) && guard++ < 4) inner = inner.replace(PY_BOX, '');
        var tm = /^['"]?([A-Za-z_][\w.]*)/.exec(inner);
        var target = tm ? tm[1].split('.').pop() : '';
        var known = target && !REC_PRIM.test(target) && names[key(target)];
        attr(m, e, { name: f.name, type: trimTo(ty, 34), list: list, opt: opt,
                     line: f.line, ref: known ? target : '' });
        if (!known) return;
        rel(m, { from: e.id, toName: target, kind: '1:N',
                 owned: !list, side: list ? 'list' : 'one', label: f.name,
                 inferred: true, code: true,
                 via: trimTo(f.name + ': ' + ty, 88),
                 source: 'class', file: file.path, line: f.line });
      });
    });
  }

  /* ---------- 9. resolution ---------------------------------------------- */

  /* Everything read so far names its target as a string, because a schema may
     point at a table declared in a file that had not been read yet. This is where
     names become edges, mirrored declarations become one edge, and cardinality is
     settled from the constraints that were actually found. */
  function finish(m) {
    var byId = {}, groups = {}, out = [], ext = 0;
    m.entities.forEach(function (e) { byId[e.id] = e; });

    /* Two collection ends facing each other, neither naming a column, is a
       many-to-many: Prisma's implicit form looks like this, and so does a pair of
       plain record types that each list the other. Reading either end on its own
       would draw a one-to-many, and reading both would draw two of them pointing
       opposite ways. A single collection end pointing back at its own table is a
       tree, not a mesh, so it is left alone. */
    var lists = {};
    m.pend.forEach(function (r) {
      if (r.dead) return;
      if (r.side !== 'list' || r.kind !== '1:N' || (r.cols && r.cols.length)) return;
      var b = lookup(m, r.toName);
      if (!b) return;
      var k = r.from + '>' + b.id;
      (lists[k] || (lists[k] = [])).push(r);
    });
    Object.keys(lists).forEach(function (k) {
      var cut = k.indexOf('>'), x = k.slice(0, cut), y = k.slice(cut + 1);
      var other = lists[y + '>' + x];
      if (!other || (x === y && other.length < 2)) return;
      lists[k].forEach(function (r) { r.kind = 'N:M'; });
    });

    /* A declaration that names its own columns is the better witness, so it is
       resolved first and the mirror image folds into it. */
    m.pend.sort(function (a, b) { return rank(b) - rank(a); });

    m.pend.forEach(function (r) {
      if (r.dead) return;
      var a = byId[r.from];
      if (!a) return;
      var b = lookup(m, r.toName);
      if (!b) {
        if (ext >= MAX_EXT) { m.droppedExt++; return; }
        b = entity(m, r.toName, { external: true, kind: 'external', source: r.source,
                                  file: r.file, line: r.line });
        if (!b) { return; }
        byId[b.id] = b; ext++;
      }
      var child = a, parent = b;
      if (r.kind !== 'N:M' && turned(m, r, a, b)) { child = b; parent = a; }
      groupPush(groups, out, r, child, parent, fkCols(m, r, child, parent));
    });

    m.rels = out;
    m.pend = [];
    refTargets(out, byId);
    cardinality(m, out, byId);
    shapes(m, out);
    evidence(m);
    return m;
  }

  function rank(r) {
    return (r.cols && r.cols.length ? 4 : 0) + (r.owned ? 2 : 0) + (r.side ? 1 : 0);
  }

  /* Which end holds the reference. `side` records what the declaration said, and
     `back` that it described the far end of somebody else's foreign key; when it
     said nothing, the foreign-key columns already read are asked instead, and only
     when they cannot answer either is anything guessed. */
  function turned(m, r, a, b) {
    /* A code-model reference has no key-holding end: `Library.books: User[]` and
       `Post.author: User` both only say "this type mentions that one". Ordering
       the pair by name instead lands every reference between the same two types
       in one group, so they collapse to a single association rather than drawing
       a line per field — and in opposite directions, which said nothing true. */
    if (r.code) return a.name > b.name;
    if (r.side === 'list' || r.back) return true;
    if (r.side === 'one') return false;
    if (holdsFk(a, b)) return false;
    if (holdsFk(b, a)) return true;
    m.guessed++;
    r.inferred = true;
    return false;
  }

  /* An `fk` may be written `users` or `users.id` — the readers keep the column
     when the file names it — so the table half is what gets compared. Matching on
     the whole string would ask whether a table is called `id`. */
  function holdsFk(child, parent) {
    var f = forms(parent.name);
    if (parent.table) f = f.concat(forms(parent.table));
    return child.attrs.some(function (x) {
      return x.fk && f.indexOf(key(String(x.fk).split('.')[0])) >= 0;
    });
  }

  /* The far end of the arrow. `refCols` is only ever filled from something the
     source wrote down: either the reference names the parent column outright
     (`REFERENCES users(id)`, `to_field=`, `referencedColumnName:`), or it does
     not, and the parent's declared primary key is what every one of these ORMs
     points an unqualified foreign key at. Which of the two it was stays visible
     in `refFrom`, so a reader can tell a quoted fact from a resolved one, and an
     edge whose parent declares no key keeps `refCols: []` — the column is
     reported as unknown rather than guessed at. */
  function refTargets(out, byId) {
    out.forEach(function (r) {
      if (r.refCols && r.refCols.length) { r.refFrom = 'declared'; return; }
      r.refCols = [];
      r.refFrom = '';
      if (r.code || r.kind === 'N:M' || !r.cols.length) return;
      var parent = byId[r.to];
      if (!parent || parent.external) return;
      var pk = parent.attrs.filter(function (a) { return a.pk; });
      if (!pk.length || pk.length !== r.cols.length) return;
      r.refCols = pk.map(function (a) { return a.name; });
      r.refFrom = 'pk';
      /* The child's own columns were written before the far end was resolved, so
         they still point at the table. Now that the column is known, they name it
         too: `References: Customer.id`, not `References: Customer`. `refFrom`
         still says this one was resolved rather than quoted. */
      var child = byId[r.from];
      r.cols.forEach(function (c, i) {
        var a = child && child.byAttr[key(c)];
        if (a && a.fk && a.fk.indexOf('.') < 0 && r.refCols[i]) {
          a.fk += '.' + r.refCols[i];
        }
      });
    });
  }

  /* The child gets the columns the relationship rides on, whichever end named
     them. A name the framework supplied rather than the file is marked as such.
     Where the source named the far column too, the attribute keeps it, so a
     panel can say `orders.customer_id → customers.id` and not stop at the table. */
  function fkCols(m, r, child, parent) {
    if (!r.cols || !r.cols.length || r.kind === 'N:M') return null;
    var out = [];
    r.cols.forEach(function (c, i) {
      var far = parent.name + ((r.refCols && r.refCols[i]) ? '.' + r.refCols[i] : '');
      var a = attr(m, child, { name: c, type: 'FK', fk: far, req: r.req,
                               note: r.colGuess ? 'implicit' : '', line: r.line });
      if (!a) return;
      if (!a.fk) a.fk = far;
      out.push(a);
    });
    return out.length ? out : null;
  }

  function groupPush(groups, out, r, child, parent, cols) {
    var pk = r.kind === 'N:M' ? [child.id, parent.id].sort().join('~') : child.id + '>' + parent.id;
    /* Two lists, and the difference matters. `order` is the declaration order,
       which is the only order that pairs with `refCols` — swap it and a composite
       key claims (order_id, line_no) points at (line_no, order_id). `names` is
       sorted, and is only ever a comparison key: the same two columns named in
       either order are the same edge. */
    var order = cols ? cols.map(function (a) { return a.name; }) : [];
    var names = order.slice().sort().join(',');
    var list = groups[pk] || (groups[pk] = []);

    for (var i = 0; i < list.length; i++) {
      var cn = list[i].cols.slice().sort().join(',');
      /* The same columns are the same edge. No columns on one of the two sides
         means one declaration is the mirror of the other: an ORM writes both ends
         of a single relationship, and drawing two lines would be wrong. */
      if ((names && cn === names) || !names || !cn) { mergeRel(list[i], r, order); return; }
    }
    /* A one-to-one where neither side names a column has no owning end to fix its
       direction, so two mirrored declarations can arrive pointing opposite ways —
       a TypeORM pair with `@JoinColumn` forgotten on both ends does exactly this.
       It is still one relationship, so look for it the other way round before
       drawing a second line between the same two boxes. */
    if (!names && r.kind === '1:1') {
      var back = groups[parent.id + '>' + child.id];
      for (var j = 0; back && j < back.length; j++) {
        if (!back[j].cols.length) { mergeRel(back[j], r, []); return; }
      }
    }
    var edge = { id: 'R' + (++seq), from: child.id, to: parent.id, kind: r.kind,
                 label: r.label || '', also: [], via: r.via || '', req: !!r.req,
                 through: r.through || '', throughId: '', identifying: !!r.identifying,
                 cols: order.slice(), refCols: r.refCols || [],
                 refFrom: '',
                 source: r.source || '', code: !!r.code,
                 inferred: !!r.inferred, colGuess: !!r.colGuess,
                 evidence: '', conf: 0, why: '',
                 file: r.file || '', line: r.line || 0 };
    list.push(edge);
    out.push(edge);
  }

  function mergeRel(edge, r, order) {
    edge.kind = (edge.kind === 'N:M' || r.kind === 'N:M') ? 'N:M'
              : (edge.kind === '1:1' || r.kind === '1:1') ? '1:1' : '1:N';
    if (order.length && !edge.cols.length) edge.cols = order.slice();
    if (r.refCols && r.refCols.length && !edge.refCols.length) edge.refCols = r.refCols;
    /* One declared witness is enough to stop calling the edge inferred. */
    if (!r.inferred) edge.inferred = false;
    if (!r.code) edge.code = false;
    if (!r.colGuess && order.length) edge.colGuess = false;
    if (r.req) edge.req = true;
    if (r.identifying) edge.identifying = true;
    if (r.through && !edge.through) edge.through = r.through;
    if (!edge.label) edge.label = r.label || '';
    else if (r.label && r.label !== edge.label && edge.also.indexOf(r.label) < 0) {
      edge.also.push(r.label);
    }
    if (!edge.via) edge.via = r.via || '';
  }

  /* One-to-one is not a style choice: it is what a UNIQUE or PRIMARY KEY on the
     foreign-key columns means. A foreign key that is only *part* of a composite
     key does not make the row unique, which is what keeps a junction table's two
     halves from each being read as one-to-one. The reason is written down beside
     the answer, because a cardinality a reader cannot check is a rumour. */
  function cardinality(m, out, byId) {
    out.forEach(function (r) {
      var child = byId[r.from], parent = byId[r.to];
      var cn = r.cols.join(', '), pn = parent ? parent.name : r.to;

      if (r.code) {
        r.why = 'read from a field type, not from a database constraint — the ' +
                'code model does not know how many rows there are';
        return;
      }
      if (r.kind === 'N:M') {
        r.why = r.through ? 'declared many-to-many through ' + r.through
                          : 'declared many-to-many';
        return;
      }
      if (!child || !r.cols.length) {
        r.why = (r.inferred
          ? 'no columns were named and no declaration said which end holds the ' +
            'key, so the direction was inferred from naming'
          : 'the ' + (SRC_LABEL[r.source] || r.source || 'source') +
            ' named the ends but not the columns') + '; referenced column unknown';
        return;
      }
      var held = [];
      r.cols.forEach(function (n) { var a = child.byAttr[key(n)]; if (a) held.push(a); });
      if (held.length !== r.cols.length) {
        r.why = cn + ' is the declared foreign key; the column itself was not found ' +
                'on ' + child.name;
        return;
      }

      var pk = child.attrs.filter(function (a) { return a.pk; });
      var allPk = held.every(function (a) { return a.pk; }) && pk.length === held.length;
      var allUq = held.every(function (a) { return a.uniq; });
      if (allPk) {
        r.kind = '1:1';
        r.why = cn + ' is the whole primary key of ' + child.name +
                ', so at most one ' + child.name + ' row can point at a ' + pn + ' row';
      } else if (allUq) {
        r.kind = '1:1';
        r.why = cn + ' is UNIQUE, so at most one ' + child.name +
                ' row can point at a ' + pn + ' row';
      } else {
        r.why = cn + ' is a foreign key on ' + child.name + ' and is not UNIQUE, so ' +
                'many ' + child.name + ' rows may point at one ' + pn + ' row';
      }
      if (held.every(function (a) { return a.req; })) {
        r.req = true;
        r.why += '; it is NOT NULL, so the ' + pn + ' end is mandatory';
      } else {
        r.why += '; it is nullable, so the ' + pn + ' end is optional';
      }
      /* Said out loud, because an arrow that stops at the table rather than at a
         column is a gap in what was read, and a reader who is not told will
         assume the primary key. */
      if (!r.refCols.length) r.why += '; referenced column unknown';
      else if (r.refFrom === 'pk') {
        r.why += '; the reference does not name a column, so it resolves to ' +
                 pn + '’s primary key (' + r.refCols.join(', ') + ')';
      }
    });
  }

  /* Junction tables, weak entities, and how busy each box is. */
  function shapes(m, out) {
    var deg = {}, kids = {};
    out.forEach(function (r) {
      deg[r.from] = (deg[r.from] || 0) + 1;
      deg[r.to] = (deg[r.to] || 0) + 1;
      if (r.kind !== 'N:M') (kids[r.from] || (kids[r.from] = [])).push(r);
      if (r.through) {
        var th = lookup(m, r.through);
        if (th) { th.assoc = true; r.throughId = th.id; }
      }
    });

    m.entities.forEach(function (e) {
      e.deg = deg[e.id] || 0;
      e.pkCols = e.attrs.filter(function (a) { return a.pk; })
                  .map(function (a) { return a.name; });
      if (e.external) return;
      var pk = e.attrs.filter(function (a) { return a.pk; });
      var fk = e.attrs.filter(function (a) { return a.fk; });
      var pkfk = pk.filter(function (a) { return a.fk; });
      var plain = e.attrs.filter(function (a) { return !a.fk && !a.pk; });

      /* Nothing but keys and two references: the table exists to join two others. */
      var joins = (fk.length === 2 && !plain.length) ||
                  (pk.length >= 2 && pkfk.length === pk.length);
      var up = (kids[e.id] || []).map(function (r) { return r.to; });
      if (joins && up.length === 2 && up[0] !== up[1]) {
        e.junction = true;
        e.pair = up;
        /* A junction that carries columns of its own — `enrolled_at`, `role`,
           `quantity`, `grade` — is a table in its own right, and folding it into
           a plain many-to-many would throw those columns away. So it is reported
           as a junction but not offered up for collapsing. */
        if (!plain.length) e.assoc = true;
        else e.notes.push('a join table that also carries ' +
          plain.map(function (a) { return a.name; }).join(', ') +
          ', so it is drawn as an entity of its own rather than folded away');
      }

      /* A key made of a parent's key plus something else is a weak entity. */
      if (pkfk.length && pk.length > pkfk.length) {
        e.weak = true;
        (kids[e.id] || []).forEach(function (r) {
          if (r.cols.some(function (n) { var a = e.byAttr[key(n)]; return a && a.pk; })) {
            r.identifying = true;
          }
        });
      }
    });
  }

  /* ---------- 9b. how well supported is any of this ---------------------- */

  /* A number nobody can trace is worse than no number, so the level and the
     confidence are derived here, in one place, from what each reader actually
     had in front of it — never passed in by a reader that would like its own
     finding to look stronger. */
  var EVID = {
    sql:        ['declared',           0.98],
    prisma:     ['declared',           0.96],
    django:     ['framework-declared', 0.90],
    sqlalchemy: ['framework-declared', 0.90],
    typeorm:    ['framework-declared', 0.90],
    jpa:        ['framework-declared', 0.90],
    mongoose:   ['framework-declared', 0.88],
    sequelize:  ['framework-declared', 0.86],
    /* A migration is the DDL, so what it says about a column is not a guess. It
       sits below `sql` only because the replay is a static one: the operations are
       applied in file order, but a name computed at runtime cannot be read, and a
       drop whose target was never declared cannot be applied. */
    migration:  ['framework-declared', 0.92],
    alembic:    ['framework-declared', 0.92],
    'class':    ['weak-inferred',      0.40]
  };

  function level(src) { return EVID[src] || ['weak-inferred', 0.35]; }

  function evidence(m) {
    m.entities.forEach(function (e) {
      var L = level(e.source);
      e.evidence = L[0];
      e.conf = e.external ? Math.round(L[1] * 70) / 100 : L[1];
      if (e.external) e.evidence = 'weak-inferred';

      /* Whether this entity's primary key is a fact or a blank. Only a
         declaration counts; a framework's guaranteed implicit id counts as the
         framework's word, and is kept visibly apart from a declared one. */
      var pk = e.attrs.filter(function (a) { return a.pk; });
      e.pkEv = !pk.length ? 'unsupported'
             : pk.every(function (a) { return a.note === 'implicit'; }) ? 'framework-declared'
             : L[0];

      e.attrs.forEach(function (a) {
        var A = a.note === 'implicit' ? ['framework-declared', 0.75]
              : a.ref ? ['weak-inferred', 0.45]
              : L;
        a.evidence = A[0];
        a.conf = A[1];
      });
    });

    m.rels.forEach(function (r) {
      var L = level(r.source);
      if (r.code)          { r.evidence = 'weak-inferred'; r.conf = 0.40; }
      else if (r.inferred) { r.evidence = 'weak-inferred'; r.conf = 0.50; }
      else if (r.colGuess) { r.evidence = 'framework-declared'; r.conf = Math.min(L[1], 0.72); }
      else                 { r.evidence = L[0]; r.conf = L[1]; }
    });
  }

  /* ---------- 10. entry point -------------------------------------------- */

  var SRC_LABEL = { sql: 'SQL DDL', prisma: 'Prisma schema', django: 'Django models',
                    sqlalchemy: 'SQLAlchemy models', mongoose: 'Mongoose schemas',
                    typeorm: 'TypeORM entities', jpa: 'JPA entities',
                    sequelize: 'Sequelize models', migration: 'migration scripts',
                    alembic: 'Alembic migrations', class: 'class declarations' };

  /* One name per source, shared by the box, the details panel and the notes: three
     copies of this map would drift the first time a reader was added. */
  FF.srcLabel = function (src) { return SRC_LABEL[src] || src || ''; };

  /* Which readers a file is worth handing to. Cheap tests, because this runs over
     every file in the project before any of them is parsed. */
  function triggers(f) {
    var s = f.text, lang = f.lang, out = [];
    if ((lang === 'sql' || FF.isFlowable(lang)) && /\b(?:create|alter)\s+table\b/i.test(s)) out.push('sql');
    if (/\.prisma$/i.test(f.path) ||
        (/\bmodel\s+\w+\s*\{/.test(s) && /@(?:id|relation|unique|default)\b/.test(s))) out.push('prisma');
    if (lang === 'python') {
      if (/\bmodels\.\w*Field\b|\bmodels\.Model\b/.test(s)) out.push('django');
      if (/__tablename__|declarative_base|DeclarativeBase|mapped_column|\bColumn\s*\(/.test(s)) out.push('sqlalchemy');
    }
    if (/\bnew\s+(?:mongoose\.|db\.)?Schema\s*[<(]/.test(s)) out.push('mongoose');
    if (/@Entity\b/.test(s)) out.push(lang === 'java' || lang === 'kotlin' ? 'jpa' : 'typeorm');
    if ((lang === 'javascript' || lang === 'typescript') && MIG_TRIGGER.test(s)) {
      out.push('migration');
    }
    if (lang === 'python' &&
        /\bop\s*\.\s*(?:create_table|add_column|create_foreign_key|create_primary_key|create_unique_constraint|create_index|batch_alter_table)\s*\(/.test(s)) {
      out.push('alembic');
    }
    if ((lang === 'javascript' || lang === 'typescript') &&
        /\.define\s*\(\s*['"]|\.init\s*\(\s*\{|\bbelongsToMany\s*\(|\bbelongsTo\s*\(|\bhasMany\s*\(|\bhasOne\s*\(/.test(s)) {
      out.push('sequelize');
    }
    return out;
  }

  function recTrigger(f) {
    return FF.isFlowable(f.lang) &&
      (/\b(?:interface|struct|class|record|type)\s+[A-Za-z_$]/.test(f.text) ||
       /@dataclass|BaseModel|NamedTuple|TypedDict/.test(f.text));
  }

  /* What the reader can say about its own result. The counts of guessed ends and
     dropped declarations are part of the model, not a debug aid: a diagram that
     shows an inferred cardinality without saying so is claiming more than it
     knows. */
  function summary(m) {
    var used = Object.keys(m.src).filter(function (k) { return m.src[k] > 0; });
    used.sort(function (a, b) { return m.src[b] - m.src[a]; });
    m.sources = used;
    m.from = used.map(function (k) { return SRC_LABEL[k] || k; }).join(' + ');
    var n = m.entities.length, r = m.rels.length;
    var word = m.mode === 'code-model'
      ? (n === 1 ? ' record type, ' : ' record types, ')
      : (n === 1 ? ' entity, ' : ' entities, ');
    var link = m.mode === 'code-model'
      ? (r === 1 ? ' association' : ' associations')
      : (r === 1 ? ' relationship' : ' relationships');
    m.summary = n
      ? n + word + r + link + (m.from ? ' from ' + m.from : '')
      : 'no database schema detected in this project';
    if (m.dropped) {
      note(m, m.entities.length + ' of ' + m.found + ' entities displayed — ' +
        m.dropped + ' ' + (m.dropped === 1 ? 'was' : 'were') + ' found in the source ' +
        'and left out because the diagram is capped at ' + MAX_ENT + '. This is not ' +
        'the whole schema.', 'WARNING', 'entity-cap');
    }
    if (m.droppedExt) {
      note(m, m.droppedExt + ' ' + (m.droppedExt === 1 ? 'table was' : 'tables were') +
        ' referenced by a foreign key but never declared in the files read, and ' +
        (m.droppedExt === 1 ? 'was' : 'were') + ' left out: the placeholder boxes ' +
        'for undeclared tables are capped at ' + MAX_EXT + '.', 'WARNING', 'external-cap');
    }
    var cut = m.entities.filter(function (e) { return e.moreAttrs; });
    if (cut.length) {
      note(m, cut.length + ' ' + (cut.length === 1 ? 'entity has' : 'entities have') +
        ' more than ' + MAX_ATTR + ' columns; the rest are counted on the box but ' +
        'not listed (' + cut.slice(0, 4).map(function (e) {
          return e.name + ' +' + e.moreAttrs;
        }).join(', ') + (cut.length > 4 ? ', …' : '') + ').', 'WARNING', 'column-cap');
    }
    if (m.migOps.length) {
      var tally = {};
      m.migOps.forEach(function (o) { tally[o.op] = (tally[o.op] || 0) + 1; });
      var ORDER = ['create table', 'alter table', 'add column', 'remove column',
                   'add constraint', 'remove constraint', 'drop table'];
      var bits = ORDER.filter(function (k) { return tally[k]; })
                      .map(function (k) { return tally[k] + ' × ' + k; });
      m.migTally = tally;
      note(m, m.migOps.length + ' migration ' +
        (m.migOps.length === 1 ? 'operation was' : 'operations were') +
        ' read, in file order, and applied in that order: ' + bits.join(', ') +
        '. The `down` half of each migration is skipped.', 'INFO', 'migration-replay');
    }
    if (m.migUnres.length) {
      /* Its own code, not the per-operation one: this is the headline for a
         reader who wants a count, the entries beside it are the citations, and
         one code across both would have the overview reporting two problems
         where there is one. */
      note(m, m.migUnres.length + ' migration ' +
        (m.migUnres.length === 1 ? 'operation was' : 'operations were') +
        ' recognised but could not be read statically, and ' +
        (m.migUnres.length === 1 ? 'was' : 'were') + ' left out rather than ' +
        'guessed at: ' + m.migUnres.slice(0, 4).map(function (x) {
          return x.what + ' (' + x.file.split('/').pop() + ':' + x.line + ')';
        }).join('; ') + (m.migUnres.length > 4 ? '; …' : '') + '.',
        'WARNING', 'migration-unresolved-count');
    }
    if (m.migDrop) {
      note(m, 'A migration drops a table, column or constraint that was not ' +
        'found in the files read — it was declared before the earliest migration ' +
        'here, or in a file that could not be parsed. That drop could not be ' +
        'applied, so the diagram may show something the database no longer has.',
        'WARNING', 'migration-drop');
    }
    if (m.guessed) {
      note(m, m.guessed + ' relationship ' + (m.guessed === 1 ? 'end was' : 'ends were') +
        ' inferred from naming, not declared. Those are marked on the diagram.',
        'WARNING', 'inferred-end');
    }
    /* Silence about what was left out is its own kind of dishonesty: a reader who
       cannot find `ButtonProps` should be told it was read and judged, not left to
       assume the parser missed it. */
    if (m.rejected.length) {
      var shown = m.rejected.slice(0, 6).map(function (x) { return x.name; }).join(', ');
      note(m, m.rejected.length + ' type ' +
        (m.rejected.length === 1 ? 'declaration was' : 'declarations were') +
        ' read and left out as component props, options, callbacks or other ' +
        'non-data shapes: ' + shown +
        (m.rejected.length > 6 ? ', and ' + (m.rejected.length - 6) + ' more' : '') + '.',
        'INFO', 'not-a-table');
    }
  }

  /* Reads every schema the project declares. One pass over the file list to see
     which readers each file needs, then one parse per file however many readers
     want it. Cached on the project, because a project is immutable once loaded —
     a new upload builds a new object. */
  FF.extractSchema = function (proj) {
    if (!proj) return null;
    if (proj.schema) return proj.schema;

    var files = (proj.files || []).filter(function (f) { return !f.skip && f.text; });
    var m = model();
    seq = 0;

    files.forEach(function (f) {
      var hits = triggers(f);
      if (!hits.length) return;
      /* Which readers this file was handed to. Compared afterwards against
         `m.where` so a file a reader took and could make nothing of is reported
         as a failure rather than as an absence. */
      m.read[f.path] = hits.slice();
      var t = prep(f), cls = null;
      /* Which file every line number recorded below belongs to. Stamped here rather
         than threaded through forty readers: this loop and the record loop are the
         only two places where "the file being read" is a single answer. */
      m.cur = f.path;
      hits.forEach(function (h) {
        if (h === 'sql') sqlPass(m, f, t);
        else if (h === 'prisma') prismaPass(m, f, t);
        else if (h === 'mongoose') mgPass(m, f, t);
        else if (h === 'sequelize') sqzPass(m, f, t);
        else if (h === 'migration') migPass(m, f, t);
        else if (h === 'alembic') almPass(m, f, t);
        else if (h === 'typeorm' || h === 'jpa') annPass(m, f, t, h);
        else if (h === 'django' || h === 'sqlalchemy') {
          cls = cls || pyClasses(t);
          if (h === 'django') djangoPass(m, f, t, cls, 'django');
          else saPass(m, f, t, cls);
        }
      });
    });

    /* A source that declared something and then dropped it again still counts as
       a project with a schema: the answer is "no tables", not "here are some
       classes instead". */
    var declared = m.entities.length > 0 || Object.keys(m.src).length > 0;

    /* A class is not a table, so the record reader only runs when nothing in the
       project declared a schema. Two rounds: the first learns which names are
       records, the second draws them. */
    if (!declared) {
      var recs = files.filter(recTrigger), names = {};
      [false, true].forEach(function (emit) {
        recs.forEach(function (f) {
          var t = prep(f);
          m.cur = f.path;
          recordPass(m, f, t, f.lang === 'python' ? pyClasses(t) : null, names, emit);
        });
      });
      if (m.entities.length) {
        note(m, 'No database schema was detected. Showing code type relationships ' +
          'instead: these boxes are record types the code declares, the lines are ' +
          'associations between types rather than foreign keys, and no primary key ' +
          'or row count is claimed for any of them.', 'INFO', 'code-model');
      }
    }

    m.mode = !m.entities.length ? 'empty' : declared ? 'database' : 'code-model';

    /* No reader is running any more, so nothing after this point may claim a file:
       finish() resolves references across the whole model and the one column it
       creates there belongs to no single source file. */
    m.cur = '';
    finish(m);
    summary(m);
    proj.schema = m;
    return m;
  };
})(window.FF);
