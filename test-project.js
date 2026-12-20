/* test-project.js — run with: node test-project.js
   Ingestion and detection. Two questions: does a project built from raw bytes
   describe itself correctly, and does it refuse to describe itself wrongly —
   a filename is not a framework, and an archive entry is not a path. */

var assert = require('assert'), fs = require('fs'),
    path = require('path'), vm = require('vm');

var g = { window: {}, console: console, TextDecoder: TextDecoder };
g.window.window = g.window;
['core.js', 'project.js', 'srcparse.js', 'analyze.js', 'dfd.js', 'schema.js',
 'detect.js']
  .forEach(function (f) {
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'js', f), 'utf8'), g,
                       { filename: f });
  });
var FF = g.window.FF;

var enc = new TextEncoder();
function raw(files) {
  return Object.keys(files).map(function (p) {
    return { path: p, bytes: enc.encode(files[p]) };
  });
}
function build(files, name) {
  var p = FF.buildProject(name || 'demo', raw(files));
  p.analysis = FF.analyzeProject(p);
  return p;
}
function ids(list) { return list.map(function (h) { return h.id; }).sort().join(','); }
function find(list, id) {
  for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
  return null;
}
function levels(d, level) {
  return d.filter(function (x) { return x.level === level; })
          .map(function (x) { return x.msg; }).join(' | ');
}

/* ---------------------------------------------------------------- 1. paths */
assert.strictEqual(FF.safePath('src/app.js'), 'src/app.js', 'a plain path survives');
assert.strictEqual(FF.safePath('src\\app.js'), 'src/app.js', 'backslashes normalise');
assert.strictEqual(FF.safePath('./src//app.js'), 'src/app.js', 'noise segments go');
assert.strictEqual(FF.safePath('/etc/passwd'), 'etc/passwd', 'the root is stripped');
assert.strictEqual(FF.safePath('C:\\Windows\\x'), 'Windows/x', 'the drive is stripped');
assert.strictEqual(FF.safePath('../../etc/passwd'), '', 'an escape is refused');
assert.strictEqual(FF.safePath('a/../../b'), '', 'a buried escape is refused too');
assert.strictEqual(FF.safePath('ok/\u0000evil'), '', 'a NUL is not a name');

/* 2. a refused entry never reaches the model, and is never silent */
var TRAV = build({
  'app/main.py': 'print(1)\n',
  '../../../.ssh/authorized_keys': 'ssh-rsa AAAA\n',
  '/etc/shadow': 'root:x\n'
});
/* joined, not the array: it is built inside the vm context, so its prototype is
   not this realm's Array and deepStrictEqual refuses it. */
assert.strictEqual(TRAV.files.map(function (f) { return f.path; }).sort().join(','),
                   'app/main.py,etc/shadow',
                   'the traversal is gone, the merely-absolute is kept as relative');
assert.strictEqual(TRAV.unsafe.length, 1, 'one entry refused');
assert.ok(/escapes the project folder/.test(levels(FF.diagnose(TRAV), 'ERROR')),
          'and it is reported as an ERROR');

/* ------------------------------------------------------- 3. what it is made of */
var APP = build({
  'package.json': '{"name":"shop","dependencies":{"react":"^18.2.0",' +
                  '"express":"^4.18.2","pg":"^8.11.0","typeorm":"^0.3.17"}}',
  'src/App.tsx': 'import React from "react";\nexport const App = () => <div/>;\n',
  'src/server.ts': 'import express from "express";\nconst app = express();\n' +
                   'app.get("/api", function (req, res) { res.json({}); });\n',
  'src/entity/User.ts':
    'import { Entity, PrimaryGeneratedColumn, Column } from "typeorm";\n' +
    '@Entity()\nexport class User {\n' +
    '  @PrimaryGeneratedColumn() id: number;\n' +
    '  @Column({ unique: true }) email: string;\n}\n',
  '.env': 'DATABASE_URL=postgresql://admin:hunter2@db.internal:5432/shop\n'
});
var st = FF.detectStack(APP);
assert.strictEqual(ids(st.frameworks), 'express,node,react,typeorm',
                   'four frameworks, each declared');
assert.strictEqual(ids(st.databases), 'postgres', 'one database');
assert.strictEqual(find(st.frameworks, 'react').evidence, 'declared',
                   'a dependency is a declaration');
assert.strictEqual(find(st.databases, 'postgres').evidence, 'declared',
                   'so is a driver plus a connection string');

/* the URL is evidence, and its password is not shown */
var why = find(st.databases, 'postgres').why.map(function (w) { return w.text; }).join(' ');
assert.ok(why.indexOf('hunter2') < 0, 'the password never reaches the panel');
assert.ok(/postgresql:\/\/…@/.test(why), 'the engine still does');

/* 4. languages, counted from files actually read */
assert.strictEqual(FF.langLabel('typescript'), 'TypeScript', 'display name');
assert.strictEqual(find(st.languages, 'typescript').files, 3, 'three .ts/.tsx files');

/* 5. a filename is not a framework */
var FAKE = build({
  'requirements.txt': 'sqlalchemy==2.0.21\npsycopg2-binary==2.9.9\n',
  'manage.py': 'import sys\nprint(sys.argv)\n',
  'app/models.py': 'from sqlalchemy.orm import declarative_base\n' +
                   'Base = declarative_base()\n' +
                   'class User(Base):\n    __tablename__ = "users"\n'
});
var fs2 = FF.detectStack(FAKE);
assert.ok(!find(fs2.frameworks, 'django'),
          'manage.py alone does not make it a Django project');
assert.ok(find(fs2.refuted, 'django'), 'the refusal is recorded, not forgotten');
assert.ok(/Django was suggested by a filename only/.test(levels(FF.diagnose(FAKE), 'INFO')),
          'and reported');
assert.ok(find(fs2.frameworks, 'sqlalchemy'), 'the declared ORM is claimed');

/* 6. and a filename with nothing to refute it is claimed, weakly */
var WEAK = build({
  'manage.py': 'import sys\nprint(sys.argv)\n',
  'app/views.py': 'def index(request):\n    return None\n'
});
var ws = FF.detectStack(WEAK);
assert.strictEqual(find(ws.frameworks, 'django').evidence, 'weak-inferred',
                   'no manifest to refute it, so it is offered with low confidence');

/* ------------------------------------------------- 7. schema and migration files */
var SQL = build({
  'README.md': '# shop\n',   /* so that `db/` is a folder and not the project root */
  'db/schema.sql': 'CREATE TABLE users (\n  id SERIAL PRIMARY KEY,\n' +
                   '  email TEXT UNIQUE NOT NULL\n);\n' +
                   'CREATE TABLE orders (\n  id SERIAL PRIMARY KEY,\n' +
                   '  user_id INTEGER NOT NULL REFERENCES users(id)\n);\n',
  'db/migrations/001_add_note.sql': 'ALTER TABLE orders ADD COLUMN note TEXT;\n'
});
var ss = FF.detectStack(SQL);
assert.strictEqual(ss.schemaFiles.join(','), 'db/schema.sql', 'the schema file');
assert.strictEqual(ss.migrationFiles.join(','), 'db/migrations/001_add_note.sql',
                   'and the migration, told apart by where it lives');
assert.strictEqual(find(ss.databases, 'postgres').ddl, true, 'SERIAL is Postgres DDL');
assert.ok(/Detected PostgreSQL DDL\./.test(levels(FF.diagnose(SQL), 'INFO')),
          'reported in those words');

var ov = FF.projectOverview(SQL);
assert.strictEqual(ov.tables, 2, 'two tables');
assert.strictEqual(ov.rels, 1, 'one relationship');
assert.strictEqual(ov.pk, 2, 'two primary-key columns');
assert.strictEqual(ov.fk, 1, 'one foreign-key column');
assert.strictEqual(ov.views.er, true, 'an ERD is available');
assert.strictEqual(ov.mode, 'database', 'and it is a database, not a code model');

/* 8. an ALTER-only file declares nothing and is not a parse failure */
assert.ok(levels(FF.diagnose(SQL), 'ERROR').indexOf('001_add_note') < 0,
          'a migration that declares no table is not an error');

/* 9. a file a reader took and could make nothing of IS one */
var BROKEN = build({
  'db/schema.sql': 'CREATE TABLE ;;;\nCREATE TABLE\n'
});
assert.ok(/Could not parse schema\.sql line 1/.test(levels(FF.diagnose(BROKEN), 'ERROR')),
          'named, with the line the declaration started on');

/* ---------------------------------------------------- 10. skips are disclosed */
var big = new Array(1024 * 1024 + 10).join('x');
var SKIP = build({
  'src/app.js': 'const a = 1;\n',
  'node_modules/left-pad/index.js': 'module.exports = 1;\n',
  'assets/logo.png': 'not really a png',
  'data/dump.json': big
});
var sd = FF.diagnose(SKIP);
assert.ok(/under node_modules\//.test(levels(sd, 'INFO')), 'the dependency folder');
assert.ok(/binary file/.test(levels(sd, 'INFO')), 'the image');
assert.ok(/over 1 MB/.test(levels(sd, 'WARNING')), 'the oversized file');
var so = FF.projectOverview(SKIP);
assert.strictEqual(so.read, 1, 'one file read');
assert.ok(/could not be analyzed\./.test(so.lostLine), 'and the headline says so');

/* 11. a language the flowchart reader cannot read is named, not ignored */
var HS = build({ 'Main.hs': 'main :: IO ()\nmain = print 1\n' });
assert.ok(/does not parse \(Haskell\)/.test(levels(FF.diagnose(HS), 'UNSUPPORTED')),
          'unsupported, and said so');

/* 12. no schema is an answer, not an empty screen */
var TS = build({
  'src/types.ts': 'export interface ButtonProps { label: string; onClick(): void; }\n',
  'src/util.ts': 'export function add(a: number, b: number) { return a + b; }\n'
});
var to = FF.projectOverview(TS);
assert.strictEqual(to.tables, 0, 'no tables');
assert.strictEqual(to.mode, 'empty', 'no schema');
assert.strictEqual(to.views.er, false, 'so no ERD is offered');
assert.ok(/No database schema detected/.test(levels(FF.diagnose(TS), 'INFO')),
          'and it is stated');
/* 12b. a project whose types do reference each other has a code model — and a
   code model is not a schema. The file those record types live in used to be
   listed under "Schema", one line above "Database: none detected". */
var CM = build({
  'src/types.ts': 'export interface Product { sku: string; }\n' +
                  'export interface CartLine { product: Product; qty: number; }\n'
});
var cm = FF.projectOverview(CM);
assert.strictEqual(cm.mode, 'code-model', 'referencing types make a code model');
assert.strictEqual(cm.tables, 2, 'two record types');
assert.strictEqual(cm.pk + cm.fk, 0, 'and nothing in it is a key');
assert.strictEqual(cm.schemaFiles.join(','), '',
                   'a code model declares no schema file');
assert.strictEqual(FF.projectOverview(SQL).schemaFiles.join(','), 'db/schema.sql',
                   'while a real one still names its own');

/* The panel's ✓/✗ for the DFD has to agree with what renderDFD would draw —
   it prints "No data flow information detected." on exactly this shape, and a
   ✓ over that sentence is worse than no panel at all. */
function dfdEmpty(p) {
  var d = FF.buildDFD(p, p.analysis, 0, null);
  return !d.flows.length && d.nodes.length <= 1;
}
var TINY = build({ 'notes.md': '# hello\n', 'util.js': 'var x = 1 + 2;\n' });
assert.strictEqual(dfdEmpty(TINY), true, 'nothing flows in or out of two loose files');
assert.strictEqual(FF.projectOverview(TINY).views.dfd, false, 'so no DFD is offered');
var FLOWS = build({
  'src/server.js': "const express = require('express');\n" +
    "const db = require('./db');\nconst app = express();\n" +
    "app.get('/orders', function (req, res) { db.query('SELECT * FROM orders'); });\n" +
    'app.listen(3000);\n',
  'src/db.js': "const { Pool } = require('pg');\nconst pool = new Pool();\n" +
    'exports.query = function (s) { return pool.query(s); };\n'
});
assert.strictEqual(dfdEmpty(FLOWS), false, 'a served route over a database does');
assert.strictEqual(FF.projectOverview(FLOWS).views.dfd, true, 'and its DFD is offered');

/* 13. every diagnostic is well-formed — the panel branches on these */
var OK = { ERROR: 1, WARNING: 1, INFO: 1, UNSUPPORTED: 1 };
[TRAV, APP, FAKE, SQL, SKIP, HS, TS].forEach(function (p, i) {
  FF.diagnose(p).forEach(function (d) {
    assert.ok(OK[d.level], 'project ' + i + ': level ' + d.level);
    assert.ok(d.code && typeof d.msg === 'string' && d.msg, 'project ' + i + ': body');
    assert.strictEqual(typeof d.line, 'number', 'project ' + i + ': line is a number');
  });
});

/* 14. the dropped-folder walk.
   A real browser drop is the one ingestion path a headless run cannot dispatch:
   webkitGetAsEntry() returns null for a synthetic DataTransferItem, so the walk
   is reachable only by handing readDrop the same duck-typed shapes the DOM would
   — entry.file(cb) and entry.createReader().readEntries(cb), the latter paging
   until it answers empty. Both call shapes are exercised, because the drop
   handler resolves its entries before it calls in (it has to, to tell a lone
   .zip from a folder) and passing entries where items were expected is how this
   path came to load nothing at all. */
function fileEntry(name, text, size) {
  var bytes = enc.encode(text);
  return {
    isFile: true, name: name,
    file: function (ok) {
      ok({ size: typeof size === 'number' ? size : bytes.length,
           arrayBuffer: function () { return Promise.resolve(bytes.buffer.slice(0)); } });
    }
  };
}
function dirEntry(name, kids) {
  return {
    isDirectory: true, name: name,
    createReader: function () {
      var left = kids.slice();
      /* One at a time, so a walk that reads only the first page fails here. */
      return { readEntries: function (ok) { ok(left.length ? [left.shift()] : []); } };
    }
  };
}
function asItem(entry) { return { webkitGetAsEntry: function () { return entry; } }; }

var DROP = [
  dirEntry('app', [
    fileEntry('main.py', 'print(1)\n'),
    dirEntry('db', [fileEntry('schema.sql', 'CREATE TABLE t (id INTEGER PRIMARY KEY);\n')]),
    dirEntry('node_modules', [fileEntry('dep.js', 'module.exports = 1;\n')]),
    fileEntry('huge.bin', 'x', 40 * 1024 * 1024)
  ]),
  fileEntry('README.md', '# top level\n')
];

function dropPaths(list) {
  return FF.readDrop(list).then(function (out) {
    return out.map(function (r) { return r.path + ':' + r.bytes.length; }).sort().join(' ');
  });
}

var WANT = 'README.md:12 app/db/schema.sql:41 app/huge.bin:0 ' +
           'app/main.py:9 app/node_modules/dep.js:0';

Promise.all([dropPaths(DROP), dropPaths(DROP.map(asItem))])
  .then(function (r) {
    assert.strictEqual(r[0], WANT, 'entries walk: nested folders, paged reads, skips kept as stubs');
    assert.strictEqual(r[1], r[0], 'items walk: resolving through webkitGetAsEntry gives the same tree');
    /* And the project built from it agrees the two stubs were not read. */
    var p = FF.buildProject('dropped', [
      { path: 'app/main.py', bytes: enc.encode('print(1)\n') },
      { path: 'app/node_modules/dep.js', bytes: new Uint8Array(0) }
    ]);
    assert.strictEqual(p.files.filter(function (f) { return !f.skip; }).length, 1,
                       'a skipped stub stays skipped once it is in a project');
    console.log('ok — 14 ingestion + detection groups');
  })
  .catch(function (e) {
    console.error('\nFAIL  ' + (e && e.message ? e.message : e));
    process.exit(1);
  });

