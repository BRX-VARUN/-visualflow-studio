/* ==========================================================================
   detect.js — what the project is built out of, and what went wrong reading it
   --------------------------------------------------------------------------
   Three questions the Project tab asks, answered from files already in memory
   and models already extracted. Nothing here parses a language a second time.

     FF.detectStack(proj)      languages, frameworks, databases, with evidence
     FF.diagnose(proj)         one flat INFO/WARNING/ERROR/UNSUPPORTED list
     FF.projectOverview(proj)  the numbers the overview panel prints

   Detection is evidence-based on purpose. A filename is the weakest thing a
   project can say about itself — `models.py` exists in projects with no ORM at
   all — so every claim carries a band, a confidence and a quotable line, and a
   claim made *only* by a filename is dropped when the ecosystem's own manifest
   was read and did not name the thing. A dependency list is a declaration; a
   filename is a habit, and the declaration wins.
   ========================================================================== */

(function (FF) {
  'use strict';

  /* ---------- manifests -------------------------------------------------- */
  /* The file in which each ecosystem declares what it depends on. Finding one
     is what makes a filename-only guess refutable rather than merely weak. */
  var MANIFEST = {
    npm:   /(^|\/)package\.json$/i,
    pip:   /(^|\/)(?:requirements[^/]*\.txt|Pipfile|pyproject\.toml|setup\.py|setup\.cfg)$/i,
    maven: /(^|\/)(?:pom\.xml|build\.gradle(?:\.kts)?)$/i,
    pub:   /(^|\/)pubspec\.ya?ml$/i
  };

  function ecoOf(path) {
    for (var k in MANIFEST) {
      if (MANIFEST.hasOwnProperty(k) && MANIFEST[k].test(path)) return k;
    }
    return '';
  }

  var JS  = ['javascript', 'typescript', 'vue', 'svelte'];
  var PY  = ['python'];
  var JVM = ['java', 'kotlin', 'groovy', 'xml'];

  /* ---------- what to look for ------------------------------------------ */
  /* Witnesses, strongest first:
       dep   the ecosystem's manifest names it        declared
       url   a connection string names the engine     declared
       ddl   dialect-only SQL syntax                  declared
       imp   source imports or annotates it           framework-declared
       call  an idiomatic call, no import seen        weak-inferred
       file  a filename convention only               weak-inferred, droppable  */
  var STACK = [
    { id: 'react', name: 'React', kind: 'framework', eco: 'npm', langs: JS,
      dep: /"react"\s*:/,
      imp: /from\s+['"]react['"]|require\s*\(\s*['"]react['"]/,
      file: /\.[jt]sx$/ },

    { id: 'node', name: 'Node.js', kind: 'framework', eco: 'npm', langs: JS,
      dep: /"(?:dependencies|engines|main|scripts)"\s*:/,
      imp: /require\s*\(\s*['"](?:fs|path|http|os|crypto|events|stream)['"]\s*\)|from\s+['"]node:/,
      call: /\bprocess\s*\.\s*env\b|\bmodule\s*\.\s*exports\b|\b__dirname\b/ },

    { id: 'express', name: 'Express', kind: 'framework', eco: 'npm', langs: JS,
      dep: /"express"\s*:/,
      imp: /from\s+['"]express['"]|require\s*\(\s*['"]express['"]/,
      call: /\bexpress\s*\(\s*\)|\bapp\s*\.\s*(?:get|post|put|patch|delete|use)\s*\(\s*['"]\// },

    { id: 'django', name: 'Django', kind: 'framework', eco: 'pip', langs: PY,
      dep: /^\s*django\b|['"]django['"]/im,
      imp: /\bfrom\s+django[\w.]*\s+import\b|^\s*import\s+django\b/m,
      call: /\bmodels\s*\.\s*Model\b|\bINSTALLED_APPS\b/,
      file: /(^|\/)manage\.py$/ },

    { id: 'flask', name: 'Flask', kind: 'framework', eco: 'pip', langs: PY,
      dep: /^\s*flask\b|['"]flask['"]/im,
      imp: /\bfrom\s+flask[\w.]*\s+import\b|^\s*import\s+flask\b/m,
      call: /\bFlask\s*\(\s*__name__/ },

    { id: 'fastapi', name: 'FastAPI', kind: 'framework', eco: 'pip', langs: PY,
      dep: /^\s*fastapi\b|['"]fastapi['"]/im,
      imp: /\bfrom\s+fastapi[\w.]*\s+import\b|^\s*import\s+fastapi\b/m,
      call: /\bFastAPI\s*\(/ },

    { id: 'spring', name: 'Spring', kind: 'framework', eco: 'maven', langs: JVM,
      dep: /spring-boot|springframework/i,
      imp: /^\s*import\s+org\.springframework\b/m,
      call: /@(?:SpringBootApplication|RestController|Service|Repository)\b/ },

    { id: 'jpa', name: 'JPA / Hibernate', kind: 'framework', eco: 'maven', langs: JVM,
      dep: /(?:jakarta|javax)\.persistence|hibernate-core|spring-boot-starter-data-jpa/i,
      imp: /^\s*import\s+(?:jakarta|javax)\.persistence\b|^\s*import\s+org\.hibernate\b/m,
      call: /@Entity\b/ },

    { id: 'typeorm', name: 'TypeORM', kind: 'framework', eco: 'npm', langs: JS,
      dep: /"typeorm"\s*:/,
      imp: /from\s+['"]typeorm['"]|require\s*\(\s*['"]typeorm['"]/,
      call: /@Entity\s*\(|\bnew\s+DataSource\s*\(/ },

    { id: 'prisma', name: 'Prisma', kind: 'framework', eco: 'npm', langs: JS,
      dep: /"(?:prisma|@prisma\/client)"\s*:/,
      imp: /from\s+['"]@prisma\/client['"]|require\s*\(\s*['"]@prisma\/client['"]/,
      call: /\bnew\s+PrismaClient\s*\(/ },

    { id: 'sqlalchemy', name: 'SQLAlchemy', kind: 'framework', eco: 'pip', langs: PY,
      dep: /^\s*sqlalchemy\b|['"]sqlalchemy['"]|flask-sqlalchemy/im,
      imp: /\bfrom\s+sqlalchemy[\w.]*\s+import\b|^\s*import\s+sqlalchemy\b/m,
      call: /\bdeclarative_base\s*\(|\b__tablename__\b/ },

    { id: 'sequelize', name: 'Sequelize', kind: 'framework', eco: 'npm', langs: JS,
      dep: /"sequelize"\s*:/,
      imp: /from\s+['"]sequelize['"]|require\s*\(\s*['"]sequelize['"]/,
      call: /\bnew\s+Sequelize\s*\(|\bsequelize\s*\.\s*define\s*\(/ },

    { id: 'mongoose', name: 'Mongoose', kind: 'framework', eco: 'npm', langs: JS,
      dep: /"mongoose"\s*:/,
      imp: /from\s+['"]mongoose['"]|require\s*\(\s*['"]mongoose['"]/,
      call: /\bnew\s+(?:mongoose\.)?Schema\s*\(/ },

    /* ---- databases ---- */
    { id: 'postgres', name: 'PostgreSQL', kind: 'db', eco: '', langs: null,
      dep: /"(?:pg|pg-promise|postgres)"\s*:|^\s*psycopg2?[\w-]*\b|['"]psycopg2?['"]|postgresql:jdbc|org\.postgresql/im,
      url: /\bpostgres(?:ql)?:\/\//i,
      imp: /provider\s*=\s*"postgresql"|django\.db\.backends\.postgresql|dialect\s*:\s*['"]postgres/i,
      ddl: /\b(?:BIG)?SERIAL\b|\bRETURNING\b|::\s*\w+|\bGENERATED\s+(?:ALWAYS|BY DEFAULT)\s+AS\s+IDENTITY\b/i },

    { id: 'mysql', name: 'MySQL', kind: 'db', eco: '', langs: null,
      dep: /"mysql2?"\s*:|^\s*(?:PyMySQL|mysqlclient)\b|['"](?:PyMySQL|mysqlclient)['"]|mysql-connector/im,
      url: /\bmysql(?:\+\w+)?:\/\//i,
      imp: /provider\s*=\s*"mysql"|django\.db\.backends\.mysql|dialect\s*:\s*['"]mysql/i,
      ddl: /\bAUTO_INCREMENT\b|\bENGINE\s*=\s*\w+|\bUNSIGNED\b/i },

    { id: 'sqlite', name: 'SQLite', kind: 'db', eco: '', langs: null,
      dep: /"(?:sqlite3|better-sqlite3)"\s*:|org\.xerial|sqlite-jdbc/i,
      url: /\bsqlite(?:\+\w+)?:\/\/|\bjdbc:sqlite:/i,
      imp: /provider\s*=\s*"sqlite"|django\.db\.backends\.sqlite3|dialect\s*:\s*['"]sqlite|^\s*import\s+sqlite3\b/im,
      ddl: /\bAUTOINCREMENT\b|\bPRAGMA\b/i,
      file: /\.(?:sqlite3?|db)$/i },

    { id: 'mongodb', name: 'MongoDB', kind: 'db', eco: '', langs: null,
      dep: /"(?:mongodb|mongoose)"\s*:|^\s*pymongo\b|['"]pymongo['"]|mongodb-driver/im,
      url: /\bmongodb(?:\+srv)?:\/\//i,
      imp: /provider\s*=\s*"mongodb"|\bMongoClient\s*\(|from\s+['"]mongodb['"]/,
      call: /\bnew\s+(?:mongoose\.)?Schema\s*\(/ }
  ];

  /* ---------- language names --------------------------------------------- */
  var LABEL = {
    javascript: 'JavaScript', typescript: 'TypeScript', python: 'Python',
    java: 'Java', kotlin: 'Kotlin', scala: 'Scala', groovy: 'Groovy',
    c: 'C', cpp: 'C++', csharp: 'C#', dart: 'Dart', go: 'Go', rust: 'Rust',
    swift: 'Swift', ruby: 'Ruby', php: 'PHP', perl: 'Perl', lua: 'Lua',
    r: 'R', objc: 'Objective-C', vb: 'Visual Basic', fsharp: 'F#',
    elixir: 'Elixir', erlang: 'Erlang', haskell: 'Haskell', ocaml: 'OCaml',
    julia: 'Julia', nim: 'Nim', zig: 'Zig', sql: 'SQL', html: 'HTML',
    css: 'CSS', vue: 'Vue', svelte: 'Svelte', shell: 'Shell',
    powershell: 'PowerShell', batch: 'Batch', json: 'JSON', yaml: 'YAML',
    toml: 'TOML', ini: 'INI', xml: 'XML', markdown: 'Markdown',
    text: 'Text', data: 'Data', config: 'Config', docker: 'Docker',
    make: 'Make', cmake: 'CMake', other: 'Other'
  };

  /* A written-in language, as opposed to a data or markup file that happens to
     be in the folder. Part of what "Languages: TypeScript, SQL" means. */
  var CODEY = { sql: 1, scala: 1, groovy: 1, r: 1, perl: 1, lua: 1, shell: 1,
                powershell: 1, elixir: 1, erlang: 1, haskell: 1, ocaml: 1,
                julia: 1, nim: 1, zig: 1, objc: 1, vb: 1, fsharp: 1,
                vue: 1, svelte: 1 };

  FF.langLabel = function (id) {
    return LABEL[id] || (id ? id.charAt(0).toUpperCase() + id.slice(1) : '');
  };
  function isCode(id) { return FF.isFlowable(id) || !!CODEY[id]; }

  /* ---------- reading the witnesses -------------------------------------- */
  var BAND = { 'declared': 0.97, 'framework-declared': 0.90, 'weak-inferred': 0.68 };
  var DDL_ANY = /\b(?:create|alter)\s+table\b/i;

  function lineOf(text, idx) {
    var n = 1;
    for (var i = 0; i < idx; i++) if (text.charCodeAt(i) === 10) n++;
    return n;
  }

  function quoteAt(text, idx) {
    var a = text.lastIndexOf('\n', idx) + 1;
    var b = text.indexOf('\n', idx);
    var s = text.slice(a, b < 0 ? text.length : b).trim();
    return s.length > 120 ? s.slice(0, 117) + '…' : s;
  }

  /* A connection string carries a password, and this line is about to be printed
     in a panel. Quote the engine, never the credentials. */
  function mask(s) {
    return String(s)
      .replace(/(:\/\/)[^\s'"@\/]+@/g, '$1…@')
      .replace(/\b(pass(?:word)?|pwd|secret|token|api[_-]?key)(\s*[:=]\s*['"]?)[^\s'";,]+/ig,
               '$1$2…');
  }

  function hit(acc, r, wit, ev, path, line, quote) {
    var h = acc[r.id];
    if (!h) {
      h = acc[r.id] = { id: r.id, name: r.name, kind: r.kind, eco: r.eco || '',
                        evidence: 'weak-inferred', conf: 0, wit: wit,
                        solid: false, ddl: false, why: [] };
    }
    if (wit !== 'file') h.solid = true;
    if (wit === 'ddl') h.ddl = true;
    if (BAND[ev] > h.conf) { h.conf = BAND[ev]; h.evidence = ev; h.wit = wit; }
    for (var i = 0; i < h.why.length; i++) {
      if (h.why[i].path === path && h.why[i].line === line) return;
    }
    if (h.why.length < 4) {
      h.why.push({ path: path, line: line, text: mask(quote), how: wit });
    }
  }

  function scan(acc, f, eco) {
    var text = f.text || '', r, m, j, gate;
    var hasUrl = text.indexOf('://') >= 0, hasDdl = !!text && DDL_ANY.test(text);
    for (j = 0; j < STACK.length; j++) {
      r = STACK[j];
      /* Path tests run even on a file that was never read: a `.sqlite` next to
         the code is binary, skipped, and still evidence of SQLite. */
      if (r.file && r.file.test(f.path)) {
        hit(acc, r, 'file', 'weak-inferred', f.path, 1, f.path.split('/').pop());
      }
      if (!text) continue;
      /* A framework's dep test belongs to its own ecosystem; a database driver
         may be declared in any manifest. */
      if (r.dep && (r.eco ? r.eco === eco : !!eco) && (m = r.dep.exec(text))) {
        hit(acc, r, 'dep', 'declared', f.path, lineOf(text, m.index), quoteAt(text, m.index));
      }
      if (r.url && hasUrl && (m = r.url.exec(text))) {
        hit(acc, r, 'url', 'declared', f.path, lineOf(text, m.index), quoteAt(text, m.index));
      }
      if (r.ddl && hasDdl && (m = r.ddl.exec(text))) {
        hit(acc, r, 'ddl', 'declared', f.path, lineOf(text, m.index), quoteAt(text, m.index));
      }
      gate = !r.langs || r.langs.indexOf(f.lang) >= 0;
      if (!gate) continue;
      if (r.imp && (m = r.imp.exec(text))) {
        hit(acc, r, 'imp', 'framework-declared', f.path, lineOf(text, m.index),
            quoteAt(text, m.index));
      }
      if (r.call && (m = r.call.exec(text))) {
        hit(acc, r, 'call', 'weak-inferred', f.path, lineOf(text, m.index),
            quoteAt(text, m.index));
      }
    }
  }

  function byRank(a, b) {
    return b.conf - a.conf || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  }

  /* ---------- the stack -------------------------------------------------- */
  var MIG_PATH = /(^|\/)(?:migrations?|alembic|versions|migrate)(\/|$)/i;

  /* Cached on the project: a project is immutable once loaded, and a new upload
     builds a new object — the same contract extractSchema() works to. */
  FF.detectStack = function (proj) {
    if (!proj) return null;
    if (proj.stack) return proj.stack;

    var files = proj.files || [], manifests = {}, acc = {}, i, f;

    for (i = 0; i < files.length; i++) {
      f = files[i];
      if (!f.skip && f.text) {
        var e = ecoOf(f.path);
        if (e && !manifests[e]) manifests[e] = f.path;
      }
    }
    for (i = 0; i < files.length; i++) scan(acc, files[i], ecoOf(files[i].path));

    var frameworks = [], databases = [], refuted = [];
    Object.keys(acc).forEach(function (id) {
      var h = acc[id];
      /* "Never claim a framework from a filename alone if stronger evidence
         conflicts": the manifest was read, it does not name this, and nothing
         but a filename ever said it was here. Report the refusal, not the claim. */
      if (!h.solid && h.eco && manifests[h.eco]) {
        h.refutedBy = manifests[h.eco];
        refuted.push(h);
        return;
      }
      (h.kind === 'db' ? databases : frameworks).push(h);
    });
    frameworks.sort(byRank);
    databases.sort(byRank);

    /* languages, by number of files read */
    var count = {}, langs = [];
    files.forEach(function (g) { if (!g.skip) count[g.lang] = (count[g.lang] || 0) + 1; });
    Object.keys(count).forEach(function (id) {
      langs.push({ id: id, name: FF.langLabel(id), files: count[id], code: isCode(id) });
    });
    langs.sort(function (a, b) { return b.files - a.files; });

    /* Schema and migration files come from the model that was actually built,
       not from a second guess at which files look schema-shaped. Only when that
       model is a database, though: a code model's entities are TypeScript
       interfaces and Python dataclasses, and calling the file they live in a
       schema file puts "Schema: types.ts" on a panel whose next line reads "no
       database schema declared". The .sql/.prisma sweep below is unconditional,
       so a schema file that failed to parse is still listed as one. */
    var m = FF.extractSchema ? FF.extractSchema(proj) : null;
    var schemaFiles = [], migFiles = [];
    function push(list, p) { if (p && list.indexOf(p) < 0) list.push(p); }
    ((m && m.mode === 'database' && m.entities) || []).forEach(function (ent) {
      if (!ent.file) return;
      if (ent.src === 'migration' || ent.src === 'alembic' || MIG_PATH.test(ent.file)) {
        push(migFiles, ent.file);
      } else if (ent.src !== 'class') {
        push(schemaFiles, ent.file);
      }
    });
    ((m && m.migUnres) || []).forEach(function (x) { push(migFiles, x.file); });
    files.forEach(function (g) {
      if (g.skip || !g.text) return;
      if (MIG_PATH.test(g.path) && (g.lang === 'sql' || FF.isFlowable(g.lang))) push(migFiles, g.path);
      else if (/\.(?:sql|prisma)$/i.test(g.path)) push(schemaFiles, g.path);
    });
    migFiles.sort(); schemaFiles.sort();

    proj.stack = {
      languages: langs,
      frameworks: frameworks,
      databases: databases,
      refuted: refuted,
      manifests: manifests,
      schemaFiles: schemaFiles,
      migrationFiles: migFiles
    };
    return proj.stack;
  };

  /* ---------- diagnostics ------------------------------------------------ */
  /* Four levels, in the order a reader should meet them. INFO is not filler: a
     limitation nobody is told about is a limitation the reader attributes to
     their own project instead of to this tool. */
  var RANK = { ERROR: 0, UNSUPPORTED: 1, WARNING: 2, INFO: 3 };

  function base(p) { return String(p).split('/').pop(); }
  function cut(s, n) {
    s = String(s == null ? '' : s);
    return s.length > n ? s.slice(0, n - 1) + '…' : s;
  }
  function plural(n, one, many) { return n + ' ' + (n === 1 ? one : many); }
  function few(list, n) {
    return list.slice(0, n).map(base).join(', ') +
           (list.length > n ? ', and ' + (list.length - n) + ' more' : '');
  }

  /* Readers that exist to declare a table. A migration or a Sequelize
     association file legitimately declares none, so a fruitless pass over one is
     not a failure and must not be reported as one. */
  var DECLARERS = { sql: 1, prisma: 1, django: 1, sqlalchemy: 1, mongoose: 1,
                    typeorm: 1, jpa: 1 };

  FF.diagnose = function (proj) {
    if (!proj) return [];
    if (proj.diagnostics) return proj.diagnostics;

    var out = [];
    function say(level, code, msg, path, line) {
      out.push({ level: level, code: code, msg: msg,
                 path: path || '', line: line || 0 });
    }

    /* ---- ingestion ---- */
    (proj.unsafe || []).forEach(function (p) {
      say('ERROR', 'unsafe-path', 'Refused an archive entry named "' + cut(p, 90) +
          '" — the path escapes the project folder.');
    });

    var skips = {}, dirs = [];
    (proj.files || []).forEach(function (f) {
      if (f.skip) (skips[f.skip] || (skips[f.skip] = [])).push(f.path);
    });
    Object.keys(skips).forEach(function (k) { if (/\/$/.test(k)) dirs.push(k); });
    if (dirs.length) {
      var nd = 0;
      dirs.forEach(function (k) { nd += skips[k].length; });
      say('INFO', 'skipped-dir', plural(nd, 'file was', 'files were') +
          ' listed but not read, under ' + dirs.sort().join(', ') +
          ' — dependency, build, VCS and cache folders are never analysed.');
    }
    if (skips.binary) {
      say('INFO', 'skipped-binary', plural(skips.binary.length, 'binary file was',
          'binary files were') + ' not read.');
    }
    if (skips['over 1 MB']) {
      say('WARNING', 'skipped-large', plural(skips['over 1 MB'].length,
          'file is', 'files are') + ' over 1 MB and was not read: ' +
          few(skips['over 1 MB'], 3) + '.');
    }
    if (skips.unreadable) {
      say('ERROR', 'unreadable', plural(skips.unreadable.length, 'file could',
          'files could') + ' not be read at all: ' + few(skips.unreadable, 3) + '.');
    }

    /* ---- what the project is built out of ---- */
    var st = FF.detectStack(proj);
    st.databases.concat(st.frameworks).forEach(function (h) {
      var w = h.why[0] || {};
      if (h.evidence === 'weak-inferred') {
        say('INFO', 'detect-weak', h.name + ' may be present, but only weak ' +
            'evidence was found (' + (h.wit === 'file' ? 'a filename' :
            'an idiomatic call, no import or dependency') + ') — it is reported ' +
            'with low confidence, not claimed.', w.path, w.line);
      } else {
        say('INFO', 'detect', 'Detected ' + h.name + (h.ddl ? ' DDL' : '') + '.',
            w.path, w.line);
      }
    });
    st.refuted.forEach(function (h) {
      say('INFO', 'refuted', h.name + ' was suggested by a filename only, and ' +
          base(h.refutedBy) + ' does not list it — not claimed.', h.refutedBy, 0);
    });

    /* A language this build cannot turn into a flowchart is a limitation of the
       tool, not an absence in the project, and is named as one. */
    var unsup = {}, nUnsup = 0;
    (proj.files || []).forEach(function (f) {
      if (f.skip || !f.text || f.lang === 'sql') return;
      if (isCode(f.lang) && !FF.isFlowable(f.lang)) {
        unsup[f.lang] = (unsup[f.lang] || 0) + 1;
        nUnsup++;
      }
    });
    if (nUnsup) {
      say('UNSUPPORTED', 'lang-unsupported', plural(nUnsup, 'file is', 'files are') +
          ' in a language the control-flow reader does not parse (' +
          Object.keys(unsup).map(FF.langLabel).sort().join(', ') +
          ') — they are counted and listed, but produce no flowchart.');
    }

    /* ---- the schema readers ---- */
    var m = FF.extractSchema ? FF.extractSchema(proj) : null;
    if (m) {
      Object.keys(m.read || {}).forEach(function (p) {
        if (m.where[p]) return;                     // it declared something
        var readers = m.read[p].filter(function (r) { return DECLARERS[r]; });
        if (!readers.length) return;                // a migration declares nothing
        var f = proj.byPath && proj.byPath[p], at = 0;
        if (readers.length === 1 && readers[0] === 'sql') {
          var mm = /\bcreate\s+table\b/i.exec(f && f.text || '');
          if (!mm) return;                          // ALTER-only: nothing to declare
          at = lineOf(f.text, mm.index);
        }
        say('ERROR', 'schema-parse', 'Could not parse ' + base(p) +
            (at ? ' line ' + at : '') + ' — it was read as ' +
            readers.map(FF.srcLabel).join(' and ') + ' but no declaration in it ' +
            'could be resolved.', p, at);
      });

      (m.migUnres || []).forEach(function (x) {
        /* `what` is the call as it was written, so it starts at the dot:
           `.renameColumn(…)`. The reader wants the operation, not the syntax. */
        var op = /\.?([\w$]+)\s*\(/.exec(x.what);
        if (/batch_alter_table/.test(x.what)) {
          say('UNSUPPORTED', 'migration-computed',
              'batch_alter_table operation contains a computed table name.',
              x.file, x.line);
        } else if (op) {
          say('WARNING', 'migration-unresolved', 'Migration ' + op[1] +
              '() could not be statically resolved.', x.file, x.line);
        } else {
          say('WARNING', 'migration-unresolved', 'A migration operation could ' +
              'not be statically resolved: ' + cut(x.what, 70), x.file, x.line);
        }
      });

      (m.diag || []).forEach(function (d) {
        say(d.level, d.code, d.msg, d.path, d.line);
      });
      if (m.mode === 'empty') {
        say('INFO', 'no-schema', 'No database schema detected — no SQL DDL, ORM ' +
            'model or migration in the files read declared a table.');
      }
    }

    out.sort(function (a, b) {
      return RANK[a.level] - RANK[b.level] ||
             (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
    });
    proj.diagnostics = out;
    return out;
  };

  /* ---------- the overview panel's numbers ------------------------------- */
  /* One object so the panel is a renderer and nothing else: every count here is
     read off a model that was already built, never recomputed from the text. */
  FF.projectOverview = function (proj) {
    if (!proj) return null;
    var st = FF.detectStack(proj);
    var m = FF.extractSchema ? FF.extractSchema(proj) : null;
    var an = proj.analysis;
    var diag = FF.diagnose(proj);
    var pk = 0, fk = 0, flow = 0, i;

    ((m && m.entities) || []).forEach(function (e) {
      (e.attrs || []).forEach(function (a) {
        if (a.pk) pk++;
        if (a.fk) fk++;
      });
    });

    var read = an ? an.totals.read : 0;
    if (an) {
      Object.keys(an.files).forEach(function (p) { if (an.files[p].flowable) flow++; });
    }
    var algos = an ? Object.keys(an.totals.algos).length : 0;

    /* "DFD available" has to mean the same thing here as on the canvas, or the
       panel promises a diagram and the canvas answers "No data flow information
       detected." Ask the builder, with the level-0 arguments the canvas opens on,
       and use its own emptiness test. */
    var d0 = (FF.buildDFD && an) ? FF.buildDFD(proj, an, 0, null) : null;
    var hasDfd = !!(d0 && (d0.flows.length || d0.nodes.length > 1));

    /* Part 14's headline, computed rather than phrased at the call site: a reader
       who sees a diagram built from 24 of 27 files should be told so where the
       diagram is, not left to find it in a list. */
    var lost = 0;
    (proj.files || []).forEach(function (f) {
      if (f.skip === 'unreadable' || f.skip === 'over 1 MB') lost++;
    });
    var lostLine = lost
      ? plural(lost, 'file could', 'files could') + ' not be analyzed. ' +
        'Everything below was built from the remaining ' + read +
        (read === 1 ? ' file.' : ' files.')
      : '';

    var counts = { ERROR: 0, UNSUPPORTED: 0, WARNING: 0, INFO: 0 };
    for (i = 0; i < diag.length; i++) counts[diag[i].level]++;

    return {
      name: proj.name,
      files: (proj.files || []).length,
      read: read,
      lines: an ? an.totals.lines : 0,
      languages: st.languages,
      frameworks: st.frameworks,
      databases: st.databases,
      schemaFiles: st.schemaFiles,
      migrationFiles: st.migrationFiles,
      mode: m ? m.mode : 'empty',
      tables: m ? m.entities.length : 0,
      rels: m ? m.rels.length : 0,
      pk: pk,
      fk: fk,
      views: {
        er: !!(m && m.entities.length),
        dfd: hasDfd,
        flow: flow > 0,
        algo: algos > 0
      },
      flowFiles: flow,
      algos: algos,
      unreadable: lost,
      lostLine: lostLine,
      diagnostics: diag,
      counts: counts,
      warnings: diag.filter(function (d) { return d.level !== 'INFO'; })
    };
  };

})(window.FF = window.FF || {});
