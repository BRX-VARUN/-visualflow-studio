/* test-er.js — run with: node test-er.js
   The 20 cases behind one rule: a primary key, a foreign key or a cardinality is
   drawn only when the source declared it. A TypeScript field whose type happens
   to be another interface is a type reference and nothing more, so most of what
   follows is about what must NOT appear in the diagram.

   The renderer needs a DOM, so the SVG is checked in the browser; everything
   down to the geometry runs here, because layout has a head-less text metric. */

var assert = require('assert'), fs = require('fs'),
    path = require('path'), vm = require('vm');

var g = { window: {}, console: console, TextDecoder: TextDecoder };
g.window.window = g.window;
['core.js', 'project.js', 'srcparse.js', 'layout.js', 'schema.js', 'er.js']
  .forEach(function (f) {
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'js', f), 'utf8'), g,
                       { filename: f });
  });
var FF = g.window.FF;

function proj(files) {
  return FF.buildProject('t', Object.keys(files).map(function (p) {
    return { path: p, bytes: Buffer.from(files[p], 'utf8') };
  }));
}
function sch(files) { return FF.extractSchema(proj(files)); }

/* Joined strings throughout, never arrays: they are built inside the vm context,
   so their prototype is not this realm's Array and deepStrictEqual refuses them. */
function names(m) {
  return m.entities.map(function (e) { return e.name; }).join(',');
}
function ent(m, name) {
  var hit = null;
  m.entities.forEach(function (e) { if (e.name === name) hit = e; });
  assert.ok(hit, name + ' missing from ' + names(m));
  return hit;
}
function at(e, name) {
  var hit = null;
  e.attrs.forEach(function (a) { if (a.name === name) hit = a; });
  assert.ok(hit, e.name + '.' + name + ' missing');
  return hit;
}
/* Everything a relationship claims, on one line: which way it points, what it
   rides on, how it was read and how far that evidence goes. */
function rels(m) {
  var by = {};
  m.entities.forEach(function (e) { by[e.id] = e.name; });
  return m.rels.map(function (r) {
    return by[r.from] + '->' + by[r.to] + ' ' + (r.code ? 'code' : r.kind) +
           ' ' + (r.cols || []).join('+') + '>' + (r.refCols || []).join('+') +
           (r.req ? ' req' : '') + ' ' + r.source + ' ' + r.evidence + ' ' + r.conf;
  }).join(' | ');
}
var cases = 0;
/* 1. the plain case: the child holds the key, so the many end is the child. */
cases++;
var M1 = sch({ 'schema.sql':
  'CREATE TABLE customers (\n  id INTEGER PRIMARY KEY,\n  name TEXT NOT NULL\n);\n' +
  'CREATE TABLE orders (\n  id INTEGER PRIMARY KEY,\n' +
  '  customer_id INTEGER NOT NULL,\n  total NUMERIC,\n' +
  '  FOREIGN KEY (customer_id) REFERENCES customers(id)\n);\n' });
assert.strictEqual(M1.mode, 'database', '1: SQL is a database schema');
assert.strictEqual(M1.from, 'SQL DDL', '1: read from the DDL');
assert.strictEqual(names(M1), 'customers,orders', '1: two tables');
assert.strictEqual(rels(M1),
  'orders->customers 1:N customer_id>id req sql declared 0.98', '1: N:1 to customers');
assert.strictEqual(at(ent(M1, 'customers'), 'id').pk, true, '1: declared PK');
assert.strictEqual(ent(M1, 'customers').pkEv, 'declared', '1: PK evidence');
assert.strictEqual(at(ent(M1, 'orders'), 'customer_id').fk, 'customers.id', '1: FK target');
assert.ok(/is a foreign key on orders and is not UNIQUE/.test(M1.rels[0].why),
          '1: says why it is N:1 — got ' + M1.rels[0].why);
assert.strictEqual(M1.rels[0].file + ':' + M1.rels[0].line, 'schema.sql:9', '1: source line');

/* 2. the same shape with a UNIQUE on the key is 1:1, and only then. */
cases++;
var M2 = sch({ 'schema.sql':
  'CREATE TABLE users (\n  id INTEGER PRIMARY KEY,\n  email TEXT UNIQUE\n);\n' +
  'CREATE TABLE profiles (\n  id INTEGER PRIMARY KEY,\n' +
  '  user_id INTEGER NOT NULL UNIQUE,\n  bio TEXT,\n' +
  '  FOREIGN KEY (user_id) REFERENCES users(id)\n);\n' });
assert.strictEqual(rels(M2),
  'profiles->users 1:1 user_id>id req sql declared 0.98', '2: UNIQUE FK is 1:1');
assert.strictEqual(FF.erNotation(M2.rels[0]).text, '|o--||', '2: one-to-one crow feet');

/* 3. a junction of nothing but its two keys is an N:M, and says so in Names. */
cases++;
var NM = { 'schema.sql':
  'CREATE TABLE students (\n  id INTEGER PRIMARY KEY,\n  name TEXT\n);\n' +
  'CREATE TABLE courses (\n  id INTEGER PRIMARY KEY,\n  title TEXT\n);\n' +
  'CREATE TABLE student_course (\n  student_id INTEGER NOT NULL,\n' +
  '  course_id INTEGER NOT NULL,\n' +
  '  PRIMARY KEY (student_id, course_id),\n' +
  '  FOREIGN KEY (student_id) REFERENCES students(id),\n' +
  '  FOREIGN KEY (course_id) REFERENCES courses(id)\n);\n' };
var M3 = sch(NM), J3 = ent(M3, 'student_course');
assert.strictEqual(J3.pkCols.join('+'), 'student_id+course_id', '3: composite PK');
assert.ok(J3.junction && J3.assoc, '3: a foldable junction');
var V3 = FF.buildER(proj(NM), 'names');
assert.strictEqual(V3.nodes.map(function (n) { return n.name; }).join(','),
                   'students,courses', '3: Names folds the junction away');
assert.strictEqual(V3.links.length + ' ' + V3.links[0].kind + ' ' + V3.links[0].through,
                   '1 N:M student_course', '3: one N:M, and it names the table');
assert.strictEqual(FF.buildER(proj(NM), 'keys').nodes.length, 3, '3: Keys keeps it');
/* 4. a composite key stays composite at both ends. */
cases++;
var M4 = sch({ 'schema.sql':
  'CREATE TABLE parent (\n  a INTEGER,\n  b INTEGER,\n  label TEXT,\n' +
  '  PRIMARY KEY (a, b)\n);\n' +
  'CREATE TABLE child (\n  id INTEGER PRIMARY KEY,\n  pa INTEGER,\n  pb INTEGER,\n' +
  '  FOREIGN KEY (pa, pb) REFERENCES parent(a, b)\n);\n' });
assert.strictEqual(rels(M4), 'child->parent 1:N pa+pb>a+b sql declared 0.98',
                   '4: both column lists survive');
assert.strictEqual(ent(M4, 'parent').pkCols.join('+'), 'a+b', '4: composite PK');
assert.strictEqual(at(ent(M4, 'child'), 'pa').fk, 'parent.a', '4: first FK column');
assert.strictEqual(at(ent(M4, 'child'), 'pb').fk, 'parent.b', '4: second FK column');
assert.strictEqual(M4.rels[0].req, false, '4: nullable, so optional participation');

/* 5. a table pointing at itself is one table and one loop. */
cases++;
var SELF = { 'schema.sql':
  'CREATE TABLE employee (\n  id INTEGER PRIMARY KEY,\n  name TEXT,\n' +
  '  manager_id INTEGER,\n' +
  '  FOREIGN KEY (manager_id) REFERENCES employee(id)\n);\n' };
var M5 = sch(SELF);
assert.strictEqual(names(M5), 'employee', '5: no duplicate entity');
assert.strictEqual(rels(M5), 'employee->employee 1:N manager_id>id sql declared 0.98',
                   '5: a self reference');
var L5 = FF.layoutER(FF.buildER(proj(SELF), 'keys'));
assert.strictEqual(L5.links[0].self, true, '5: drawn as a bracket');
assert.ok(L5.links[0].right > L5.nodes[0].x + L5.nodes[0].w,
          '5: the bracket has room of its own outside the box');
assert.ok(L5.width >= L5.links[0].right, '5: the canvas covers it');

/* 6. Prisma states both the columns and what they reference. */
cases++;
var M6 = sch({ 'prisma/schema.prisma':
  'model User {\n  id    Int    @id @default(autoincrement())\n' +
  '  email String @unique\n  posts Post[]\n}\n' +
  'model Post {\n  id       Int    @id @default(autoincrement())\n' +
  '  title    String\n  authorId Int\n' +
  '  author   User   @relation(fields: [authorId], references: [id])\n}\n' });
assert.strictEqual(M6.from, 'Prisma schema', '6: read as Prisma');
assert.strictEqual(rels(M6), 'Post->User 1:N authorId>id req prisma declared 0.96',
                   '6: one relationship, declared, pointing at the parent');
assert.strictEqual(ent(M6, 'User').pkEv, 'declared', '6: @id is a declared PK');
assert.strictEqual(at(ent(M6, 'User'), 'email').uniq, true, '6: @unique');

/* 7-11. one relationship each, from the ORM's own declaration, with both ends
   resolved: the child column the ORM names, and the parent column it points at —
   quoted where the source spelled it out, otherwise the parent's declared key. */
var ORM = [
  ['django', 'Django models', { 'app/models.py':
    'from django.db import models\n\n' +
    'class Author(models.Model):\n    name = models.CharField(max_length=100)\n\n' +
    'class Book(models.Model):\n    title = models.CharField(max_length=200)\n' +
    '    author = models.ForeignKey(Author, on_delete=models.CASCADE)\n' },
   'Book->Author 1:N author_id>id req django framework-declared 0.9', 'pk'],
  ['sqlalchemy', 'SQLAlchemy models', { 'db/models.py':
    'from sqlalchemy import Column, Integer, String, ForeignKey\n' +
    'from sqlalchemy.orm import relationship\n\nBase = declarative_base()\n\n' +
    'class Team(Base):\n    __tablename__ = \'teams\'\n' +
    '    id = Column(Integer, primary_key=True)\n    name = Column(String)\n\n' +
    'class Player(Base):\n    __tablename__ = \'players\'\n' +
    '    id = Column(Integer, primary_key=True)\n' +
    '    team_id = Column(Integer, ForeignKey(\'teams.id\'), nullable=False)\n' },
   'Player->Team 1:N team_id>id req sqlalchemy framework-declared 0.9', 'declared'],
  ['typeorm', 'TypeORM entities', { 'src/entity.ts':
    '@Entity()\nexport class Album {\n  @PrimaryGeneratedColumn()\n  id: number;\n\n' +
    '  @Column()\n  title: string;\n\n' +
    '  @OneToMany(() => Track, track => track.album)\n  tracks: Track[];\n}\n\n' +
    '@Entity()\nexport class Track {\n  @PrimaryGeneratedColumn()\n  id: number;\n\n' +
    '  @ManyToOne(() => Album, album => album.tracks)\n' +
    '  @JoinColumn({ name: \'album_id\' })\n  album: Album;\n}\n' },
   'Track->Album 1:N album_id>id typeorm framework-declared 0.9', 'pk'],
  ['mongoose', 'Mongoose schemas', { 'models.js':
    'var mongoose = require(\'mongoose\');\n' +
    'var authorSchema = new mongoose.Schema({\n' +
    '  name: { type: String, required: true }\n});\n' +
    'var bookSchema = new mongoose.Schema({\n  title: String,\n' +
    '  author: { type: mongoose.Schema.Types.ObjectId, ref: \'Author\' }\n});\n' +
    'var Author = mongoose.model(\'Author\', authorSchema);\n' +
    'var Book = mongoose.model(\'Book\', bookSchema);\n' },
   'Book->Author 1:N author>_id mongoose framework-declared 0.88', 'pk'],
  ['sequelize', 'Sequelize models', { 'models.js':
    'var { DataTypes } = require(\'sequelize\');\n' +
    'var Owner = sequelize.define(\'Owner\', { name: DataTypes.STRING });\n' +
    'var Pet = sequelize.define(\'Pet\', { name: DataTypes.STRING });\n' +
    'Pet.belongsTo(Owner, { foreignKey: \'owner_id\' });\n' +
    'Owner.hasMany(Pet, { foreignKey: \'owner_id\' });\n' },
   'Pet->Owner 1:N owner_id>id sequelize framework-declared 0.86', 'pk']
];
ORM.forEach(function (t) {
  cases++;
  var m = sch(t[2]);
  assert.strictEqual(m.mode, 'database', t[0] + ': a database schema');
  assert.strictEqual(m.from, t[1], t[0] + ': read by the right pass');
  assert.strictEqual(rels(m), t[3], t[0] + ': one relationship');
  /* Both sides of the same relation are declared in every one of these fixtures;
     two lines between one pair would be the same fact drawn twice. */
  assert.strictEqual(m.rels.length, 1, t[0] + ': the mirrored side merged');
  /* A parent column read out of the file and one resolved from the parent's key
     are both usable and are not the same claim, so they stay told apart. */
  assert.strictEqual(m.rels[0].refFrom, t[4], t[0] + ': how the far end was resolved');
});

/* 11b. JPA writes the same two halves as TypeORM with `=` instead of `:`, and the
   flavour is decided by the language, so Java gets its own fixture rather than
   riding on the TypeScript one. `referencedColumnName` names the parent column
   outright, which is a stronger claim than reading the parent's key. */
cases++;
var M11b = sch({ 'src/main/java/Shop.java':
  'import javax.persistence.*;\n\n' +
  '@Entity\n@Table(name = "teams")\npublic class Team {\n' +
  '    @Id\n    private Long id;\n    private String name;\n}\n\n' +
  '@Entity\n@Table(name = "players")\npublic class Player {\n' +
  '    @Id\n    private Long id;\n\n' +
  '    @ManyToOne(optional = false)\n' +
  '    @JoinColumn(name = "team_id", referencedColumnName = "id")\n' +
  '    private Team team;\n}\n' });
assert.strictEqual(M11b.mode, 'database', '11b: a database schema');
assert.strictEqual(M11b.from, 'JPA entities', '11b: read as JPA, not TypeORM');
assert.strictEqual(names(M11b), 'Team,Player', '11b: both entities');
assert.strictEqual(ent(M11b, 'Team').table, 'teams', '11b: @Table names the table');
assert.strictEqual(rels(M11b),
  'Player->Team 1:N team_id>id req jpa framework-declared 0.9',
  '11b: both ends, the column, and that it is mandatory');
assert.strictEqual(M11b.rels[0].refFrom, 'declared',
  '11b: the parent column was spelled out, not inferred');
assert.strictEqual(at(ent(M11b, 'Player'), 'team_id').fk, 'Team.id',
  '11b: the column carries the far end too');

/* 12. props, options and config are arguments, not tables. Nothing is drawn. */
cases++;
var M12 = sch({ 'src/ui.ts':
  'export interface UserProps {\n  name: string;\n  age: number;\n}\n' +
  'export interface ButtonProps {\n  label: string;\n  onClick: () => void;\n}\n' +
  'export interface Config {\n  debug: boolean;\n  retries: number;\n}\n' +
  'export interface Options {\n  timeout: number;\n}\n' });
assert.strictEqual(M12.mode, 'empty', '12: no schema and no code model worth one');
assert.strictEqual(names(M12), '', '12: nothing promoted to an entity');
assert.strictEqual(M12.rejected.map(function (x) { return x.name; }).join(','),
                   'UserProps,ButtonProps,Config,Options', '12: all four turned down');
assert.ok(/left out as component props/.test(M12.notes.join(' ')), '12: says why');
/* 13. two interfaces that name each other are a code model, never a key. */
cases++;
var TY = { 'src/types.ts':
  'export interface User {\n  id: string;\n  name: string;\n  email: string;\n' +
  '  posts: Post[];\n}\n' +
  'export interface Post {\n  id: string;\n  title: string;\n  body: string;\n' +
  '  author: User;\n}\n' };
var M13 = sch(TY);
assert.strictEqual(M13.mode, 'code-model', '13: a code model, not a schema');
assert.strictEqual(rels(M13), 'Post->User code > class weak-inferred 0.4',
                   '13: one association, no columns, weak evidence');
assert.strictEqual(FF.erNotation(M13.rels[0]).kind, 'association', '13: not a cardinality');
assert.strictEqual(FF.erNotation(M13.rels[0]).text, '------', '13: no crow feet either');
M13.entities.forEach(function (e) {
  assert.strictEqual(e.pkEv, 'unsupported', '13: no PK is claimed for ' + e.name);
  assert.strictEqual(e.pkCols.length, 0, '13: no PK columns for ' + e.name);
  e.attrs.forEach(function (a) {
    assert.strictEqual(a.fk, '', '13: ' + e.name + '.' + a.name + ' must not be an FK');
  });
});
assert.strictEqual(at(ent(M13, 'Post'), 'author').ref, 'User', '13: a type reference');
assert.ok(/No database schema was detected/.test(M13.notes.join(' ')), '13: says so');

/* 14. a framework type is a value. It is not an entity and it is not a key. */
cases++;
var M14 = sch({ 'src/card.ts':
  'export interface Card {\n  title: string;\n  subtitle: string;\n  slug: string;\n' +
  '  children: React.ReactNode;\n' +
  '  onChange: (value: string) => void;\n' +
  '  style?: React.CSSProperties;\n' +
  '  callback: () => void;\n}\n' });
assert.strictEqual(names(M14), '', '14: a props-shaped record is not drawn');
assert.strictEqual(M14.rels.length, 0, '14: and nothing is joined to it');
assert.strictEqual(M14.rejected.map(function (x) { return x.name; }).join(','), 'Card',
                   '14: turned down on its shape, not only its name');

/* 15. a wrapper is not an entity, and its type expression must survive whole. */
cases++;
var M15 = sch({ 'src/lib.ts':
  'export interface Library {\n  id: string;\n  name: string;\n  city: string;\n' +
  '  books: Array<User>;\n  index: Map<string, User>;\n  slice: Partial<User>;\n' +
  '  pending: Promise<User>;\n  meta: Record<string, string>;\n' +
  '  tags: string[];\n  status: "open" | "closed";\n}\n' +
  'export interface User {\n  id: string;\n  name: string;\n  city: string;\n}\n' });
assert.strictEqual(names(M15), 'Library,User', '15: no Array, Map, Partial or Record box');
var L15 = ent(M15, 'Library');
assert.strictEqual(at(L15, 'status').type, '"open" | "closed"',
                   '15: a union of literals is one type, quotes and all');
assert.strictEqual(at(L15, 'meta').type, 'Record<string, string>', '15: nested generic intact');
assert.strictEqual(at(L15, 'meta').ref, '', '15: Record points at nothing');
assert.strictEqual(at(L15, 'pending').ref, '', '15: a promise is a pending call, not a row');
assert.strictEqual(at(L15, 'books').ref, 'User', '15: through the wrapper to the record');
/* Three fields mention User; one line, because they are all the same statement:
   this type refers to that one. Two, drawn in opposite directions, said nothing. */
assert.strictEqual(rels(M15), 'Library->User code > class weak-inferred 0.4',
                   '15: one association for the pair');
assert.strictEqual(M15.rels[0].also.join(','), 'slice,books', '15: the other fields listed');
/* ---------- geometry ------------------------------------------------------ */
/* The path string is what the reader actually sees, so the collision checks read
   it rather than the fields it was built from. M/L/H/V is all the ER draws. */
function pts(d) {
  var out = [], x = 0, y = 0, a = d.trim().split(/\s+/);
  a.forEach(function (tok, i) {
    if (tok === 'M' || tok === 'L') { x = +a[i + 1]; y = +a[i + 2]; out.push([x, y]); }
    else if (tok === 'H') { x = +a[i + 1]; out.push([x, y]); }
    else if (tok === 'V') { y = +a[i + 1]; out.push([x, y]); }
  });
  return out;
}
/* Liang-Barsky: a line that only clips a corner still reads as touching. */
function hits(x1, y1, x2, y2, s) {
  var dx = x2 - x1, dy = y2 - y1, lo = 0, hi = 1;
  var p = [-dx, dx, -dy, dy], q = [x1 - s.x, s.x + s.w - x1, y1 - s.y, s.y + s.h - y1];
  for (var i = 0; i < 4; i++) {
    if (!p[i]) { if (q[i] < 0) return false; continue; }
    var t = q[i] / p[i];
    if (p[i] < 0) { if (t > lo) lo = t; } else if (t < hi) hi = t;
  }
  return lo <= hi;
}
function audit(lay) {
  var over = [], cross = [], cols = {};
  lay.nodes.forEach(function (a, i) {
    cols[a.x] = 1;
    lay.nodes.forEach(function (b, j) {
      if (j > i && a.x < b.x + b.w && b.x < a.x + a.w &&
          a.y < b.y + b.h && b.y < a.y + a.h) over.push(a.name + ' & ' + b.name);
    });
  });
  lay.links.forEach(function (l) {
    var p = pts(l.d);
    for (var i = 0; i + 1 < p.length; i++) {
      lay.nodes.forEach(function (s) {
        if (s.id === l.from || s.id === l.to) return;
        if (hits(p[i][0], p[i][1], p[i + 1][0], p[i + 1][1], s)) {
          cross.push(l.from + '->' + l.to + ' through ' + s.name);
        }
      });
    }
  });
  return { over: over.join('; '), cross: cross.join('; '),
           cols: Object.keys(cols).length,
           sig: lay.nodes.map(function (n) { return n.name + '@' + n.x + ',' + n.y; })
                  .join(';') + '|' + lay.links.map(function (l) { return l.d; }).join(';') };
}
/* 16. sixty tables: nothing overlaps, nothing is a mile-long column, and the
       same schema lays out the same way twice. */
cases++;
var BIG = '';
for (var h = 0; h < 12; h++) {
  BIG += 'CREATE TABLE hub' + h + ' (\n  id INTEGER PRIMARY KEY,\n  name TEXT\n);\n';
  for (var k = 0; k < 4; k++) {
    BIG += 'CREATE TABLE leaf' + h + '_' + k + ' (\n  id INTEGER PRIMARY KEY,\n' +
           '  hub_id INTEGER NOT NULL,\n  label TEXT,\n  amount NUMERIC,\n' +
           '  FOREIGN KEY (hub_id) REFERENCES hub' + h + '(id)\n);\n';
  }
}
var B16 = FF.buildER(proj({ 'schema.sql': BIG }), 'keys');
var L16 = FF.layoutER(B16), A16 = audit(L16);
assert.strictEqual(L16.nodes.length, 60, '16: all sixty drawn');
assert.strictEqual(A16.over, '', '16: no two boxes overlap');
assert.strictEqual(A16.cross, '', '16: no line crosses a box it does not join');
assert.ok(A16.cols >= 6, '16: laid out in columns, not one stack — got ' + A16.cols);
assert.ok(L16.width > L16.height, '16: wider than tall, as a screen is');
assert.strictEqual(B16.compact, true, '16: a schema this size is drawn compact');
assert.ok(/compact/.test(L16.note), '16: and the note says so');
assert.strictEqual(audit(FF.layoutER(FF.buildER(proj({ 'schema.sql': BIG }), 'keys'))).sig,
                   A16.sig, '16: deterministic');
/* A compact box shows a limited list and says how much it is not showing. */
var C16 = L16.nodes[0];
assert.ok(C16.total >= C16.shown, '16: counts what it left out');
assert.ok(L16.width >= Math.max.apply(null, L16.nodes.map(function (n) {
  return n.x + n.w; })) , '16: the canvas covers every box');

/* 17. a dense schema in all three views: still nothing drawn through a box. */
cases++;
var DENSE = 'CREATE TABLE hub (\n  id INTEGER PRIMARY KEY,\n  name TEXT\n);\n';
for (var i = 0; i < 9; i++) {
  DENSE += 'CREATE TABLE t' + i + ' (\n  id INTEGER PRIMARY KEY,\n' +
           '  hub_id INTEGER NOT NULL,\n' + (i ? '  prev_id INTEGER,\n' : '') +
           '  label TEXT,\n  FOREIGN KEY (hub_id) REFERENCES hub(id)' +
           (i ? ',\n  FOREIGN KEY (prev_id) REFERENCES t' + (i - 1) + '(id)' : '') + '\n);\n';
}
['names', 'keys', 'fields'].forEach(function (v) {
  var lay = FF.layoutER(FF.buildER(proj({ 'schema.sql': DENSE }), v)), a = audit(lay);
  assert.strictEqual(lay.links.length, 17, v + ': every join drawn');
  assert.strictEqual(a.over, '', '17/' + v + ': no overlap');
  assert.strictEqual(a.cross, '', '17/' + v + ': no line through a third box');
});
/* 18. the same relation declared three times over is still one relationship. */
cases++;
var M18 = sch({ 'db/models.py':
  'from sqlalchemy import Column, Integer, String, ForeignKey\n' +
  'from sqlalchemy.orm import relationship\n\nBase = declarative_base()\n\n' +
  'class Author(Base):\n    __tablename__ = \'authors\'\n' +
  '    id = Column(Integer, primary_key=True)\n' +
  '    books = relationship(\'Book\', back_populates=\'author\')\n\n' +
  'class Book(Base):\n    __tablename__ = \'books\'\n' +
  '    id = Column(Integer, primary_key=True)\n' +
  '    author_id = Column(Integer, ForeignKey(\'authors.id\'), nullable=False)\n' +
  '    author = relationship(\'Author\', back_populates=\'books\')\n' });
assert.strictEqual(M18.rels.length, 1, '18: three declarations, one line');
assert.strictEqual(rels(M18), 'Book->Author 1:N author_id>id req sqlalchemy framework-declared 0.9',
                   '18: and it kept both columns the FK actually named');

/* 19. two paths between the same pair are two relationships, not one. */
cases++;
var M19 = sch({ 'schema.sql':
  'CREATE TABLE users (\n  id INTEGER PRIMARY KEY,\n  name TEXT\n);\n' +
  'CREATE TABLE messages (\n  id INTEGER PRIMARY KEY,\n' +
  '  sender_id INTEGER NOT NULL,\n  receiver_id INTEGER NOT NULL,\n  body TEXT,\n' +
  '  FOREIGN KEY (sender_id) REFERENCES users(id),\n' +
  '  FOREIGN KEY (receiver_id) REFERENCES users(id)\n);\n' });
assert.strictEqual(rels(M19),
  'messages->users 1:N sender_id>id req sql declared 0.98 | ' +
  'messages->users 1:N receiver_id>id req sql declared 0.98',
  '19: both kept, each with its own column');
/* Drawn apart, or one hides the other and reads as a single join. */
var L19 = FF.layoutER(FF.buildER(proj({ 'schema.sql':
  'CREATE TABLE users (\n  id INTEGER PRIMARY KEY\n);\n' +
  'CREATE TABLE messages (\n  id INTEGER PRIMARY KEY,\n' +
  '  sender_id INTEGER NOT NULL,\n  receiver_id INTEGER NOT NULL,\n' +
  '  FOREIGN KEY (sender_id) REFERENCES users(id),\n' +
  '  FOREIGN KEY (receiver_id) REFERENCES users(id)\n);\n' }), 'keys'));
assert.notStrictEqual(L19.links[0].d, L19.links[1].d, '19: two distinct paths');

/* 20. the export stylesheet stands alone: the page's variables are not in the
       file the user saves, and every class the renderer emits is styled there.
       That the SVG serialises at all needs a DOM, and is checked in the browser. */
cases++;
var ER = fs.readFileSync(path.join(__dirname, 'js', 'er.js'), 'utf8');
var CSS = ER.slice(ER.indexOf('EXPORT_CSS'), ER.indexOf('FF.erSvgString'));
assert.ok(CSS.length > 400, '20: found the export stylesheet');
['ff-er-box', 'ff-er-head', 'ff-er-name', 'ff-er-sub', 'ff-er-attr', 'ff-er-type',
 'ff-er-badge', 'ff-er-div', 'ff-er-weak', 'ff-er-path', 'ff-er-tick', 'ff-er-ring',
 'ff-er-foot', 'ff-er-label', 'ff-er-label-bg', 'ff-er-blank',
 'ff-e-class', 'ff-e-model', 'ff-e-collection',
 'is-code', 'is-junction', 'is-assoc', 'is-ext', 'is-pk', 'is-uniq', 'is-ref',
 'is-soft', 'is-id'].forEach(function (c) {
  assert.ok(CSS.indexOf(c) >= 0, '20: ' + c + ' is not styled in the export');
});
fs.readdirSync(path.join(__dirname, 'js')).forEach(function (f) {
  if (!/\.js$/.test(f)) return;
  assert.ok(fs.readFileSync(path.join(__dirname, 'js', f), 'utf8').indexOf('var(--') < 0,
            '20: js/' + f + ' names a CSS variable, which an exported SVG cannot resolve');
});

/* 21. a Mongoose virtual is the one place the framework names both ends of a
       join, so both are kept, and the edge is turned to run from the document
       that actually holds the reference. */
cases++;
var M21 = sch({ 'models.js':
  'var mongoose = require(\'mongoose\');\n' +
  'var postSchema = new mongoose.Schema({ title: String });\n' +
  'var commentSchema = new mongoose.Schema({ body: String,\n' +
  '  post: { type: mongoose.Schema.Types.ObjectId, ref: \'Post\' } });\n' +
  'postSchema.virtual(\'comments\', { ref: \'Comment\', localField: \'_id\',\n' +
  '  foreignField: \'post\' });\n' +
  'var Post = mongoose.model(\'Post\', postSchema);\n' +
  'var Comment = mongoose.model(\'Comment\', commentSchema);\n' });
assert.strictEqual(rels(M21), 'Comment->Post 1:N post>_id mongoose framework-declared 0.88',
  '21: the virtual and the ref are one join, from the child, with both columns');

/* 22. a parent with no declared key cannot have its column resolved, and the
       arrow says so instead of pointing at an invented `id`. */
cases++;
var M22 = sch({ 'models.js':
  'var mongoose = require(\'mongoose\');\n' +
  'var tagSchema = new mongoose.Schema({ label: String }, { _id: false });\n' +
  'var postSchema = new mongoose.Schema({ title: String,\n' +
  '  tag: { type: mongoose.Schema.Types.ObjectId, ref: \'Tag\' } });\n' +
  'var Tag = mongoose.model(\'Tag\', tagSchema);\n' +
  'var Post = mongoose.model(\'Post\', postSchema);\n' });
var R22 = M22.rels[0];
assert.strictEqual(R22.refCols.length, 0, '22: no parent column was invented');
assert.strictEqual(R22.refFrom, '', '22: and none was claimed to be declared');
assert.ok(/referenced column unknown/.test(R22.why),
  '22: the gap is stated, not left blank: ' + R22.why);

/* 23. migrations. The DDL a project writes through a function call is still the
   DDL, so each of these is read for its tables, its columns, its keys and its
   references — statically, never run. One fixture per spelling that actually
   turns up: the knex builder with its chain wrapped over five lines, a composite
   primary key declared after the columns, Sequelize's queryInterface object
   literal, and Alembic both ways round. */
function cols(e) {
  return e.attrs.map(function (a) {
    return a.name + (a.type ? ':' + a.type : '') + (a.pk ? ' PK' : '') +
           (a.uniq ? ' UQ' : '') + (a.req ? ' NN' : '') + (a.fk ? ' ->' + a.fk : '');
  }).join(' | ');
}
var MIG = [
  ['knex', { 'migrations/001_init.js':
    'exports.up = function (knex) {\n' +
    '  return knex.schema.createTable(\'users\', function (table) {\n' +
    '    table.increments(\'id\');\n' +
    '    table.string(\'email\', 255).notNullable().unique();\n' +
    '    table.string(\'name\');\n' +
    '    table.timestamps();\n' +
    '  })\n' +
    '  .createTable(\'posts\', function (t) {\n' +
    '    t.increments(\'id\');\n' +
    '    t.integer(\'user_id\')\n' +
    '      .unsigned()\n' +
    '      .notNullable()\n' +
    '      .references(\'id\')\n' +
    '      .inTable(\'users\')\n' +
    '      .onDelete(\'CASCADE\');\n' +
    '    t.uuid(\'org_id\').references(\'organizations.id\');\n' +
    '    t.text(\'body\').nullable();\n' +
    '  });\n};\n' },
   'users,posts,organizations', 'migration scripts', false,
   'posts->users 1:N user_id>id req migration framework-declared 0.92 | ' +
   'posts->organizations 1:N org_id>id migration framework-declared 0.92'],
  ['knex composite', { 'migrations/002.js':
    'exports.up = function (knex) {\n' +
    '  return knex.schema.createTable(\'enrolment\', function (t) {\n' +
    '    t.integer(\'student_id\').notNullable();\n' +
    '    t.integer(\'course_id\').notNullable();\n' +
    '    t.primary([\'student_id\', \'course_id\']);\n' +
    '    t.foreign(\'student_id\').references(\'id\').inTable(\'students\');\n' +
    '    t.foreign(\'course_id\').references(\'id\').inTable(\'courses\');\n' +
    '  });\n};\n' +
    'exports.down = function (knex) { return knex.schema.dropTable(\'enrolment\'); };\n' },
   'enrolment,students,courses', 'migration scripts', false,
   'enrolment->students 1:N student_id>id req migration framework-declared 0.92 | ' +
   'enrolment->courses 1:N course_id>id req migration framework-declared 0.92'],
  ['queryInterface', { 'migrations/20240101-users.js':
    'module.exports = {\n' +
    '  up: async (queryInterface, Sequelize) => {\n' +
    '    await queryInterface.createTable(\'Roles\', {\n' +
    '      id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true },\n' +
    '      name: { type: Sequelize.STRING, allowNull: false, unique: true }\n' +
    '    });\n' +
    '    await queryInterface.createTable(\'Users\', {\n' +
    '      id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true },\n' +
    '      email: { type: Sequelize.STRING, allowNull: false },\n' +
    '      roleId: { type: Sequelize.INTEGER, references: { model: \'Roles\', key: \'id\' } }\n' +
    '    });\n' +
    '    await queryInterface.addColumn(\'Users\', \'nickname\', { type: Sequelize.STRING });\n' +
    '  }\n};\n' },
   'Roles,Users', 'migration scripts', false,
   'Users->Roles 1:N roleId>id migration framework-declared 0.92'],
  ['alembic', { 'alembic/versions/abc_init.py':
    'from alembic import op\nimport sqlalchemy as sa\n\n' +
    'def upgrade():\n' +
    '    op.create_table(\'users\',\n' +
    '        sa.Column(\'id\', sa.Integer(), nullable=False),\n' +
    '        sa.Column(\'email\', sa.String(length=255), nullable=False),\n' +
    '        sa.PrimaryKeyConstraint(\'id\'),\n' +
    '        sa.UniqueConstraint(\'email\')\n' +
    '    )\n' +
    '    op.create_table(\'orders\',\n' +
    '        sa.Column(\'id\', sa.Integer(), nullable=False),\n' +
    '        sa.Column(\'user_id\', sa.Integer(), nullable=False),\n' +
    '        sa.Column(\'total\', sa.Numeric(10, 2), nullable=True),\n' +
    '        sa.ForeignKeyConstraint([\'user_id\'], [\'users.id\']),\n' +
    '        sa.PrimaryKeyConstraint(\'id\')\n' +
    '    )\n' +
    '    op.add_column(\'orders\', sa.Column(\'note\', sa.Text(), nullable=True))\n' +
    '    op.create_index(\'ix_orders_code\', \'orders\', [\'code\'], unique=True)\n\n' +
    'def downgrade():\n    op.drop_table(\'orders\')\n' },
   'users,orders', 'Alembic migrations', false,
   'orders->users 1:N user_id>id req alembic framework-declared 0.92'],
  ['alembic create_foreign_key', { 'alembic/versions/def_fk.py':
    'from alembic import op\nimport sqlalchemy as sa\n\n' +
    'def upgrade():\n' +
    '    op.create_table(\'teams\', sa.Column(\'code\', sa.String(), primary_key=True))\n' +
    '    op.create_table(\'players\', sa.Column(\'id\', sa.Integer(), primary_key=True),' +
    ' sa.Column(\'team_code\', sa.String(), nullable=False))\n' +
    '    op.create_foreign_key(\'fk_players_team\', \'players\', \'teams\',' +
    ' [\'team_code\'], [\'code\'])\n' },
   'teams,players', 'Alembic migrations', false,
   'players->teams 1:N team_code>code req alembic framework-declared 0.92'],
  /* Sequelize declares a foreign key as a separate constraint far more often than
     inline, and `references` inside `addConstraint` is spelled differently from
     `references` inside a column. */
  ['queryInterface addConstraint', { 'migrations/20240202-fk.js':
    'module.exports = {\n' +
    '  up: async (q, S) => {\n' +
    '    await q.createTable(\'authors\', {\n' +
    '      id: { type: S.INTEGER, primaryKey: true },\n' +
    '      name: { type: S.STRING, allowNull: false }\n' +
    '    });\n' +
    '    await q.createTable(\'books\', {\n' +
    '      id: { type: S.INTEGER, primaryKey: true },\n' +
    '      author_id: { type: S.INTEGER, allowNull: false },\n' +
    '      isbn: { type: S.STRING }\n' +
    '    });\n' +
    '    await q.addConstraint(\'books\', {\n' +
    '      fields: [\'isbn\'],\n' +
    '      type: \'unique\',\n' +
    '      name: \'uq_books_isbn\'\n' +
    '    });\n' +
    '    await q.addConstraint(\'books\', {\n' +
    '      fields: [\'author_id\'],\n' +
    '      type: \'foreign key\',\n' +
    '      name: \'fk_books_author\',\n' +
    '      references: { table: \'authors\', field: \'id\' },\n' +
    '      onDelete: \'cascade\'\n' +
    '    });\n' +
    '  },\n' +
    '  down: async (q) => { await q.dropTable(\'books\'); }\n};\n' },
   'authors,books', 'migration scripts', false,
   'books->authors 1:N author_id>id req migration framework-declared 0.92'],
  /* Part 8: the foreign key arrives two migrations after the tables it joins. */
  ['migration order', {
    'migrations/001-users.js':
      'module.exports = {\n' +
      '  up: async (q, S) => { await q.createTable(\'users\', {\n' +
      '    id: { type: S.INTEGER, primaryKey: true },\n' +
      '    email: { type: S.STRING, allowNull: false, unique: true }\n' +
      '  }); },\n' +
      '  down: async (q) => { await q.dropTable(\'users\'); }\n};\n',
    'migrations/002-orders.js':
      'module.exports = {\n' +
      '  up: async (q, S) => { await q.createTable(\'orders\', {\n' +
      '    id: { type: S.INTEGER, primaryKey: true },\n' +
      '    total: { type: S.DECIMAL, allowNull: false },\n' +
      '    legacy_ref: { type: S.STRING }\n' +
      '  }); },\n' +
      '  down: async (q) => { await q.dropTable(\'orders\'); }\n};\n',
    'migrations/003-order-customer.js':
      'module.exports = {\n' +
      '  up: async (q, S) => {\n' +
      '    await q.addColumn(\'orders\', \'customer_id\', { type: S.INTEGER, allowNull: false });\n' +
      '    await q.addConstraint(\'orders\', {\n' +
      '      fields: [\'customer_id\'],\n' +
      '      type: \'foreign key\',\n' +
      '      name: \'fk_orders_customer\',\n' +
      '      references: { table: \'users\', field: \'id\' }\n' +
      '    });\n' +
      '    await q.removeColumn(\'orders\', \'legacy_ref\');\n' +
      '  },\n' +
      '  down: async (q) => {\n' +
      '    await q.removeConstraint(\'orders\', \'fk_orders_customer\');\n' +
      '    await q.removeColumn(\'orders\', \'customer_id\');\n' +
      '  }\n};\n'
  }, 'users,orders', 'migration scripts', false,
   'orders->users 1:N customer_id>id req migration framework-declared 0.92'],
  /* SQLite cannot ALTER, so Alembic rebuilds the table in a batch block where the
     table is named once and every operation inside it leaves it out. */
  ['alembic batch', {
    'alembic/versions/aaa_init.py':
      'from alembic import op\nimport sqlalchemy as sa\n\n' +
      'def upgrade():\n' +
      '    op.create_table(\'customers\', sa.Column(\'id\', sa.Integer(), primary_key=True),\n' +
      '        sa.Column(\'email\', sa.String(200), nullable=False))\n' +
      '    op.create_table(\'invoices\', sa.Column(\'id\', sa.Integer(), primary_key=True),\n' +
      '        sa.Column(\'amount\', sa.Numeric(10, 2), nullable=False),\n' +
      '        sa.Column(\'draft_note\', sa.Text(), nullable=True))\n\n' +
      'def downgrade():\n    op.drop_table(\'invoices\')\n    op.drop_table(\'customers\')\n',
    'alembic/versions/bbb_batch.py':
      'from alembic import op\nimport sqlalchemy as sa\n\n' +
      'def upgrade():\n' +
      '    with op.batch_alter_table(\'invoices\') as batch_op:\n' +
      '        batch_op.add_column(sa.Column(\'customer_id\', sa.Integer(), nullable=False))\n' +
      '        batch_op.create_foreign_key(\'fk_inv_cust\', \'customers\', [\'customer_id\'], [\'id\'])\n' +
      '        batch_op.create_unique_constraint(\'uq_inv_amount\', [\'amount\'])\n' +
      '        batch_op.drop_column(\'draft_note\')\n' +
      '    op.create_index(\'ix_cust_email\', \'customers\', [\'email\'], unique=True)\n\n' +
      'def downgrade():\n' +
      '    with op.batch_alter_table(\'invoices\') as batch_op:\n' +
      '        batch_op.drop_constraint(\'fk_inv_cust\')\n'
  }, 'customers,invoices', 'Alembic migrations', false,
   'invoices->customers 1:N customer_id>id req alembic framework-declared 0.92'],
  /* The same call written with keywords instead of positions. */
  ['alembic keyword fk', { 'alembic/versions/ccc_kw.py':
    'from alembic import op\nimport sqlalchemy as sa\n\n' +
    'def upgrade():\n' +
    '    op.create_table(\'depots\', sa.Column(\'code\', sa.String(8), primary_key=True))\n' +
    '    op.create_table(\'vans\', sa.Column(\'id\', sa.Integer(), primary_key=True),\n' +
    '        sa.Column(\'depot_code\', sa.String(8), nullable=True))\n' +
    '    op.create_foreign_key(\n' +
    '        constraint_name=\'fk_vans_depot\',\n' +
    '        source_table=\'vans\',\n' +
    '        referent_table=\'depots\',\n' +
    '        local_cols=[\'depot_code\'],\n' +
    '        remote_cols=[\'code\'],\n' +
    '    )\n' },
   'depots,vans', 'Alembic migrations', false,
   'vans->depots 1:N depot_code>code alembic framework-declared 0.92']
];
MIG.forEach(function (t) {
  cases++;
  var m = sch(t[1]);
  assert.strictEqual(m.mode, 'database', t[0] + ': a migration is a schema');
  assert.strictEqual(names(m), t[2], t[0] + ': the tables it declares, and no others');
  assert.strictEqual(m.from, t[3], t[0] + ': read as ' + t[3]);
  assert.strictEqual(rels(m), t[5], t[0] + ': ' + t[5]);
  /* Migrations are replayed in file order and the `down` half is skipped, so a
     table created by `up` and dropped again by `down` survives — `migDrop` is now
     reserved for a drop that could not be applied because its target was never
     read, which is the only case where the diagram may overstate the schema. */
  assert.strictEqual(!!m.migDrop, t[4], t[0] + ': unappliable drops disclosed');
  assert.ok(m.migOps.length > 0, t[0] + ': the operations are journalled');
  assert.ok(m.notes.join(' ').indexOf('migration operations were read, in file order') >= 0 ||
            m.notes.join(' ').indexOf('migration operation was read, in file order') >= 0,
            t[0] + ': and the journal is disclosed in the notes');
});

/* 23b. the columns themselves, where the typing is worth pinning down: a chain
   wrapped over five lines, a length inside a type, and `timestamps()` — which
   names no column and must not invent one. */
cases++;
var M23 = sch(MIG[0][1]);
assert.strictEqual(cols(ent(M23, 'users')),
  'id:increments PK NN | email:string(255) UQ NN | name:string',
  '23b: knex columns, with timestamps() adding none');
assert.strictEqual(cols(ent(M23, 'posts')),
  'id:increments PK NN | user_id:integer NN ->users.id | ' +
  'org_id:uuid ->organizations.id | body:text',
  '23b: and the wrapped .references().inTable() chain read as one column');
var M23b = sch(MIG[3][1]);
assert.strictEqual(cols(ent(M23b, 'orders')),
  'id:Integer() PK NN | user_id:Integer() NN ->users.id | total:Numeric(10, 2) | ' +
  'note:Text() | code UQ',
  '23b: Alembic columns, including the one added by op.add_column');

/* 23c. Part 8's bookkeeping: the journal, in order, and the drops actually taken
   out of the model. The `up` half of 003 removes a column and the `down` half puts
   the foreign key back — reading both would undo the migration. */
cases++;
var M23c = sch(MIG[6][1]);
assert.strictEqual(cols(ent(M23c, 'orders')),
  'id:INTEGER PK NN | total:DECIMAL NN | customer_id:INTEGER NN ->users.id',
  '23c: legacy_ref was created by 002 and removed by 003, so it is gone');
assert.strictEqual(M23c.migOps.map(function (o) { return o.op; }).join(' | '),
  'create table | create table | add column | add constraint | remove column',
  '23c: and every operation is journalled in the order it ran');
assert.strictEqual(M23c.migOps[4].table + '.' + M23c.migOps[4].col, 'orders.legacy_ref',
  '23c: with the table and column it named');
assert.strictEqual(M23c.migOps[2].file, '003-order-customer.js',
  '23c: and the file it came from');
assert.strictEqual(M23c.rels.length, 1,
  '23c: the down half is skipped, so removeConstraint does not undo the FK');
assert.ok(M23c.notes.join(' ').indexOf('1 × remove column') >= 0,
  '23c: the tally is disclosed');

/* 23d. A batch block whose `drop_column` really does remove the column, and whose
   `down` half must not remove the foreign key it re-drops. */
cases++;
var M23d = sch(MIG[7][1]);
assert.strictEqual(cols(ent(M23d, 'invoices')),
  'id:Integer() PK NN | amount:Numeric(10, 2) UQ NN | customer_id:Integer() NN ->customers.id',
  '23d: batch_op.add_column, create_unique_constraint and drop_column all applied');
assert.strictEqual(cols(ent(M23d, 'customers')), 'id:Integer() PK NN | email:String(200) UQ NN',
  '23d: and op.create_index(unique=True) outside the block still lands');

/* 23e. Recognised and unreadable is a third answer, and it has to be said out
   loud: a table name built from a variable is not a table named `undefined`. */
cases++;
var M23e = sch({ 'migrations/004-computed.js':
  'const T = process.env.PREFIX + \'_users\';\n' +
  'module.exports = {\n' +
  '  up: async (q, S) => {\n' +
  '    await q.createTable(\'widgets\', { id: { type: S.INTEGER, primaryKey: true } });\n' +
  '    await q.createTable(T, { id: { type: S.INTEGER, primaryKey: true } });\n' +
  '    await q.renameTable(\'widgets\', \'gadgets\');\n' +
  '    await q.addConstraint(\'widgets\', { fields: cols, type: \'foreign key\' });\n' +
  '  }\n};\n' });
assert.strictEqual(names(M23e), 'widgets', '23e: only the table that was named is drawn');
assert.strictEqual(M23e.rels.length, 0, '23e: and no relationship is invented');
assert.strictEqual(M23e.migUnres.length, 3,
  '23e: the computed name, the rename and the computed constraint are all unresolved');
assert.ok(M23e.notes.join(' ').indexOf('could not be read statically') >= 0,
  '23e: and the reader says so');

/* 23f. A drop whose target was never read cannot be applied, and that is the one
   case where the diagram may still overstate the schema. */
cases++;
var M23f = sch({ 'migrations/005-drop-old.js':
  'module.exports = {\n' +
  '  up: async (q) => {\n' +
  '    await q.createTable(\'keepers\', { id: { type: \'INTEGER\', primaryKey: true } });\n' +
  '    await q.dropTable(\'archived_thing\');\n' +
  '  }\n};\n' });
assert.strictEqual(names(M23f), 'keepers', '23f: the dropped table is not conjured up to drop it');
assert.strictEqual(M23f.migDrop, true, '23f: and the unappliable drop is flagged');
assert.ok(M23f.notes.join(' ').indexOf('could not be applied') >= 0,
  '23f: with a note saying the diagram may overstate the schema');

/* 24. the case this was built for: a TypeScript file with no persistence in it.
   One interface holds data; the rest are component props, an options bag and a
   store. None of them is a table, and the default view says so rather than
   drawing four boxes and calling them a schema. */
cases++;
var UI = { 'src/style.ts':
  'export interface StyleData { id: string; name: string; tokens: string[]; }\n' +
  'export interface StyleCardProps { style: StyleData; onSelect: (s: StyleData) => void; }\n' +
  'export interface StylePreviewProps { style: StyleData; scale?: number; }\n' +
  'export interface InitOptions { root: HTMLElement; theme?: string; }\n' +
  'export class StyleStore { items: StyleData[] = []; add(s: StyleData) { this.items.push(s); } }\n' };
var M24 = sch(UI);
assert.strictEqual(M24.mode, 'code-model', '24: no schema was found, and none is claimed');
assert.strictEqual(names(M24), 'StyleData', '24: only the data shape survived');
assert.strictEqual(M24.rejected.map(function (r) { return r.name; }).join(','),
  'StyleCardProps,StylePreviewProps,InitOptions,StyleStore',
  '24: and the four that are not data were rejected by name');
var B24 = FF.buildER(proj(UI), 'fields', '', false);
assert.strictEqual(B24.empty, true, '24: the database view is empty');
assert.strictEqual(B24.nodes.length, 0, '24: with nothing drawn');
assert.strictEqual(B24.offer, true, '24: the code model is offered, not imposed');
assert.ok(/^No database schema detected\./.test(B24.note),
  '24: in those words: ' + B24.note);

/* 25. and when the code model is asked for, it stays a code model: a field whose
   type is another type is an association, and nothing in it is a key. */
cases++;
var C25 = FF.buildER(proj({ 'src/style.ts':
  'export interface StyleData { id: string; name: string; tokens: string[]; }\n' +
  'export interface StyleSet { id: string; label: string; styles: StyleData[]; }\n' }),
  'fields', '', true);
assert.strictEqual(C25.code, true, '25: it says it is the code model');
assert.strictEqual(C25.nodes.length + ' ' + C25.links.length, '2 1', '25: two types, one association');
assert.ok(/nothing here is a key/.test(C25.note), '25: and the strip says so');
var N25 = FF.erNotation(C25.links[0]);
assert.strictEqual(N25.kind, 'association', '25: not a cardinality');
assert.strictEqual(N25.ends.join('/'), 'none/none', '25: so no crow\'s foot on either end');
assert.strictEqual(C25.links[0].refCols.length + C25.links[0].cols.length, 0,
  '25: no columns, because a type reference has none');
assert.strictEqual(C25.links[0].req, false, '25: and no NOT NULL to claim');
C25.nodes.forEach(function (n) {
  assert.strictEqual(n.pkEv, 'unsupported', '25: ' + n.name + ' declares no key');
  n.attrs.forEach(function (a) {
    assert.ok(!a.pk && !a.fk && !a.uniq, '25: ' + n.name + '.' + a.name + ' is not a key');
  });
});

/* 26. every database box carries where it came from and how much that is worth,
   on the box itself — not only in a panel the reader has to open. The code model
   carries none of it, because "confidence 0.40" next to a type that was never a
   table invites exactly the reading item 3 forbids. */
cases++;
var P26 = proj({ 'db/schema.sql':
  'CREATE TABLE customers (\n  id INTEGER PRIMARY KEY,\n  email TEXT NOT NULL UNIQUE\n);\n' +
  'CREATE TABLE orders (\n  id INTEGER PRIMARY KEY,\n' +
  '  customer_id INTEGER NOT NULL REFERENCES customers(id),\n  total NUMERIC\n);\n' });
var L26 = FF.layoutER(FF.buildER(P26, 'fields', '', false));
assert.strictEqual(L26.nodes[0].sub.join(' / '), 'SQL DDL · 0.98',
  '26: the reader and its confidence, under the name');
assert.strictEqual(L26.nodes[0].head, 46, '26: and the head grew to hold the line');
var K26 = FF.layoutER(FF.buildER(P26, 'keys', '', false));
assert.strictEqual(K26.nodes[1].sub.join(' / '), 'SQL DDL · 0.98 / +1 more',
  '26: with the columns not shown counted beside it');
/* A stub the schema only ever referenced is worth less than one it declared, and
   the number on the box is the discounted one. */
var X26 = FF.layoutER(FF.buildER(proj({ 'db/s.sql':
  'CREATE TABLE a (id INTEGER PRIMARY KEY, b_id INTEGER REFERENCES b(id));\n' }),
  'keys', '', false));
X26.nodes.forEach(function (n) {
  assert.strictEqual(n.sub[0], 'SQL DDL · ' + (n.external ? '0.69' : '0.98'),
                     '26: ' + n.name + ' shows its own confidence');
});
var C26 = FF.layoutER(FF.buildER(proj({ 'src/t.ts':
  'export interface StyleData { id: string; name: string; }\n' }), 'fields', '', true));
assert.strictEqual(C26.nodes[0].sub.length, 0, '26: no evidence badge in the code model');

/* 27. past the cap the diagram says what it is not showing, in the count's own
   words, before it says anything else. */
cases++;
var many = '';
for (var i27 = 1; i27 <= 245; i27++) {
  many += 'CREATE TABLE t' + i27 + ' (\n  id INTEGER PRIMARY KEY,\n  name TEXT\n);\n';
}
var P27 = proj({ 'db/schema.sql': many });
var M27 = FF.extractSchema(P27);
assert.strictEqual(M27.entities.length, 240, '27: capped at 240');
assert.strictEqual(M27.found, 245, '27: having found 245');
assert.strictEqual(M27.dropped, 5, '27: and it knows how many it dropped');
assert.ok(M27.notes.join(' ').indexOf('240 of 245 entities displayed') >= 0,
  '27: the count is disclosed');
assert.ok(M27.notes.join(' ').indexOf('not the whole schema') >= 0,
  '27: and so is what that means');
var B27 = FF.buildER(P27, 'keys', '', false);
assert.ok(/^incomplete — 240 of 245 entities displayed \(capped\)/.test(B27.note),
  '27: and the canvas strip leads with it: ' + B27.note);
assert.strictEqual(B27.nodes.length, 240, '27: 240 boxes, as advertised');

/* 28. a self-loop bracket reaches past what is next to it and no further. It used
   to clear every box further right that happened to share its rows, which on a wide
   canvas dragged one loop's two stubs through a dozen unrelated tables. */
cases++;
var wide28 = 'CREATE TABLE employees (\n  id INTEGER PRIMARY KEY,\n' +
             '  manager_id INTEGER REFERENCES employees(id),\n  name TEXT\n);\n';
for (var i28 = 1; i28 <= 14; i28++) {
  wide28 += 'CREATE TABLE o' + i28 + ' (\n  id INTEGER PRIMARY KEY,\n  v TEXT\n);\n';
}
var L28 = FF.layoutER(FF.buildER(proj({ 'db/schema.sql': wide28 }), 'keys', '', false));
var loop28 = null, emp28 = null;
L28.links.forEach(function (l) { if (l.self) loop28 = l; });
L28.nodes.forEach(function (n) { if (n.name === 'employees') emp28 = n; });
assert.ok(loop28 && emp28, '28: the self-reference is drawn as a loop');
assert.ok(loop28.sx1 - (emp28.x + emp28.w) < 80,
  '28: the bracket stays beside its own box, not ' +
  Math.round(loop28.sx1 - (emp28.x + emp28.w)) + 'px out');
/* Nothing the loop draws may cross another table: separating-axis, so a stub that
   only lands on a border to attach there does not count. */
function cuts28(s, r) {
  var bx = r.x + 1, by = r.y + 1, bw = r.w - 2, bh = r.h - 2;
  if (Math.max(s[0], s[2]) <= bx || Math.min(s[0], s[2]) >= bx + bw) return false;
  if (Math.max(s[1], s[3]) <= by || Math.min(s[1], s[3]) >= by + bh) return false;
  var dx = s[2] - s[0], dy = s[3] - s[1], pos = 0, neg = 0;
  [[bx, by], [bx + bw, by], [bx, by + bh], [bx + bw, by + bh]].forEach(function (c) {
    var cr = dx * (c[1] - s[1]) - dy * (c[0] - s[0]);
    if (cr > 0) pos++; else if (cr < 0) neg++;
  });
  return pos !== 4 && neg !== 4;
}
var t28 = loop28.d.split(/\s+/), px = +t28[1], py = +t28[2], seg28 = [];
for (var k28 = 3; k28 < t28.length; k28 += 2) {
  var nx28 = t28[k28] === 'H' ? +t28[k28 + 1] : px;
  var ny28 = t28[k28] === 'V' ? +t28[k28 + 1] : py;
  seg28.push([px, py, nx28, ny28]);
  px = nx28; py = ny28;
}
seg28.forEach(function (s) {
  L28.nodes.forEach(function (r) {
    if (r.id === loop28.from) return;
    assert.ok(!cuts28(s, r), '28: the loop runs through ' + r.name);
  });
});
/* And its label goes with it. */
var lr28 = { x: loop28.lx - 6, y: loop28.ly - 9, w: loop28.lw, h: 17 };
L28.nodes.forEach(function (r) {
  assert.ok(!(lr28.x < r.x + r.w && r.x < lr28.x + lr28.w &&
              lr28.y < r.y + r.h && r.y < lr28.y + lr28.h),
    '28: the loop label sits on ' + r.name);
});

/* 29. the row count is a control, not a consequence of the schema's size. Auto is
   what it always was — folded past twenty tables — and the two overrides say so
   explicitly in both directions. Every caller written before the argument existed
   passes four arguments, so auto has to be what absent means. */
cases++;
var big29 = '';
for (var i29 = 1; i29 <= 24; i29++) {
  big29 += 'CREATE TABLE b' + i29 + ' (\n  id INTEGER PRIMARY KEY,\n' +
           '  a TEXT,\n  b TEXT,\n  c TEXT,\n  d TEXT,\n  e TEXT,\n  f TEXT,\n' +
           '  g TEXT,\n  h TEXT,\n  i TEXT,\n  j TEXT\n);\n';
}
var P29 = proj({ 'db/schema.sql': big29 });
assert.strictEqual(FF.buildER(P29, 'fields', '', false).compact, true,
  '29: past twenty tables the default folds the column lists');
assert.strictEqual(FF.buildER(P29, 'fields', '', false, 'auto').compact, true,
  '29: and "auto" is that same default said out loud');
assert.strictEqual(FF.buildER(P29, 'fields', '', false, 'full').compact, false,
  '29: "full" opens them');
var small29 = proj({ 'db/schema.sql':
  'CREATE TABLE one (\n  id INTEGER PRIMARY KEY,\n  a TEXT,\n  b TEXT,\n' +
  '  c TEXT,\n  d TEXT,\n  e TEXT,\n  f TEXT,\n  g TEXT,\n  h TEXT,\n  i TEXT\n);\n' });
assert.strictEqual(FF.buildER(small29, 'fields', '', false).compact, false,
  '29: a small schema is not folded');
assert.strictEqual(FF.buildER(small29, 'fields', '', false, 'compact').compact, true,
  '29: "compact" folds it anyway');
/* And folding is a real difference in what gets drawn, not just a flag. */
var full29 = FF.layoutER(FF.buildER(P29, 'fields', '', false, 'full'));
var fold29 = FF.layoutER(FF.buildER(P29, 'fields', '', false, 'compact'));
assert.strictEqual(full29.nodes[0].rows.length, 11, '29: full draws all eleven columns');
assert.ok(fold29.nodes[0].rows.length < full29.nodes[0].rows.length,
  '29: compact draws fewer');
assert.strictEqual(full29.nodes.length, fold29.nodes.length,
  '29: and neither of them drops a table');

/* 30. every drawn row keeps the column's real name beside its printed one. The
   printed one is decorated with * or ? and clipped to fit the box, so matching a
   relationship's columns against it would miss exactly the long names a reader most
   needs highlighted. */
cases++;
var L30 = FF.layoutER(FF.buildER(proj({ 'db/schema.sql':
  'CREATE TABLE parent (\n  id INTEGER PRIMARY KEY\n);\n' +
  'CREATE TABLE child (\n  id INTEGER PRIMARY KEY,\n' +
  '  a_very_long_foreign_key_column_name_indeed INTEGER NOT NULL ' +
  'REFERENCES parent(id),\n  nullable_thing TEXT\n);\n' }), 'fields', '', false));
var kid30 = null;
L30.nodes.forEach(function (n) { if (n.name === 'child') kid30 = n; });
assert.ok(kid30, '30: the child table is drawn');
var keys30 = kid30.rows.map(function (r) { return r.key; });
assert.strictEqual(keys30.join(','),
  'id,a_very_long_foreign_key_column_name_indeed,nullable_thing',
  '30: the keys are the raw column names');
var long30 = kid30.rows[1];
assert.ok(long30.name !== long30.key,
  '30: and the printed name is not the raw one — it was clipped or decorated');
var lnk30 = L30.links[0];
assert.strictEqual(lnk30.cols.join(','), 'a_very_long_foreign_key_column_name_indeed',
  '30: which is what the relationship names its column');
assert.ok(keys30.indexOf(lnk30.cols[0]) >= 0,
  '30: so the PK/FK highlight can find the row it belongs to');

/* 31. a column carries the file it was declared in, not just the line — and the two
   are set together. A migration adds columns to a table declared somewhere else, so
   the entity's own file is the wrong answer and half a citation is worse than none:
   it points a reader at the wrong line of the right file. */
cases++;
var M31 = sch({
  'db/schema.sql':
    'CREATE TABLE users (\n' +
    '  id INTEGER PRIMARY KEY,\n' +
    '  email TEXT NOT NULL\n' +
    ');\n',
  'db/migrations/002-orders.sql':
    'CREATE TABLE orders (\n' +
    '  id INTEGER PRIMARY KEY,\n' +
    '  user_id INTEGER NOT NULL REFERENCES users(id)\n' +
    ');\n' +
    'ALTER TABLE users ADD COLUMN plan TEXT;\n'
});
var u31 = ent(M31, 'users'), o31 = ent(M31, 'orders');
assert.strictEqual(u31.file, 'schema.sql', '31: users was declared in schema.sql');
assert.strictEqual(at(u31, 'email').file, 'schema.sql',
  '31: and so was the column beside it');
assert.strictEqual(at(u31, 'plan').file, 'migrations/002-orders.sql',
  '31: but the column a migration added cites the migration, not the CREATE TABLE');
assert.strictEqual(o31.file, 'migrations/002-orders.sql', '31: orders came from the migration');
assert.strictEqual(at(o31, 'user_id').file, 'migrations/002-orders.sql',
  '31: with its foreign key column');
assert.ok(at(u31, 'plan').file !== u31.file,
  '31: which is the whole point — a column\'s file is not the entity\'s file');
M31.entities.forEach(function (e) {
  e.attrs.forEach(function (a) {
    assert.strictEqual(!!a.file, !!a.line,
      '31: ' + e.name + '.' + a.name + ' has one of file/line without the other');
  });
});
/* And the one column finish() invents for itself belongs to no single file, so it
   must not borrow whichever one happened to be read last. */
var M31b = sch({ 'db/s.sql':
  'CREATE TABLE a (\n  id INTEGER PRIMARY KEY\n);\n' +
  'CREATE TABLE b (\n  id INTEGER PRIMARY KEY,\n' +
  '  a_id INTEGER REFERENCES a\n);\n' });
assert.strictEqual(M31b.rels.length, 1, '31: the column-less reference still resolved');
assert.strictEqual(rels(M31b), 'b->a 1:N a_id>id sql declared 0.98',
  '31: onto the parent primary key');

/* 32. selection is a state of the app, so none of it is in the export stylesheet
   and none of the classes it uses survive a save. The strip itself needs a DOM and
   is checked in the browser; that the palette carries no rule for them is checkable
   here, and is the half that would silently ship a dimmed diagram. */
cases++;
['is-dim', 'is-near', 'is-linked', 'is-hot', 'is-selected'].forEach(function (c) {
  assert.ok(CSS.indexOf(c) < 0,
    '32: the export stylesheet styles ' + c + ', which is a UI state');
});
var RND = fs.readFileSync(path.join(__dirname, 'js', 'render.js'), 'utf8');
['is-dim', 'is-near', 'is-linked', 'is-hot', 'is-selected'].forEach(function (c) {
  assert.ok(RND.indexOf(c) >= 0, '32: the exporter does not strip ' + c);
});

/* 33 — a code-model association is named by its field and made of no column.
   Both halves matter to the Why? panel: it has to say WHICH field was typed as
   the other record ("Post.author is typed as User"), and it must never have a
   column list to mistake for a foreign key. `label` carries the first; the
   absence of `cols` guarantees the second. */
cases++;
var M33 = sch({
  'front/src/model.ts':
    'export interface User {\n  id: number;\n  email: string;\n  posts: Post[];\n}\n' +
    'export interface Post {\n  id: number;\n  title: string;\n  author: User;\n' +
    '  comments: Comment[];\n}\n' +
    'export interface Comment {\n  id: number;\n  text: string;\n  post: Post;\n}\n'
});
assert.strictEqual(M33.mode, 'code-model', '33: no database was declared here');
assert.strictEqual(M33.rels.length, 2, '33: two associations, both read off a field');
M33.rels.forEach(function (r) {
  assert.ok(r.code, '33: ' + r.id + ' is a code association');
  assert.ok(r.label, '33: ' + r.id + ' has no field name for the Why? panel to cite');
  assert.strictEqual((r.cols || []).length, 0,
    '33: ' + r.id + ' carries a column list, which reads as a foreign key');
  assert.strictEqual((r.refCols || []).length, 0,
    '33: ' + r.id + ' claims a referenced column nothing declared');
  assert.ok(r.why, '33: ' + r.id + ' has no reason to show');
});
assert.strictEqual(M33.rels.map(function (r) { return r.label; }).sort().join(','),
  'author,post', '33: named by the fields they were read off');
M33.entities.forEach(function (e) {
  e.attrs.forEach(function (a) {
    assert.ok(!a.pk && !a.fk,
      '33: ' + e.name + '.' + a.name + ' was made a key in a project with no database');
  });
});

/* 34 — a quoted identifier is whatever sits between the quotes, and real dumps
   put spaces, dashes and dollars in there in four different quoting styles. Each
   pattern that names a table or a column used to carry its own copy of the
   character class [`"\[\]\w.$]+, which reads `CREATE TABLE "order items"` as
   nothing at all: no entity, no relationship, no error either. One file here in
   all four styles, with the keys crossing between them, because a FK is matched
   on the cleaned name and not on the quoting it arrived in. */
cases++;
var M34 = sch({ 'db/schema.sql':
  'CREATE TABLE "my-table" (\n  id INTEGER PRIMARY KEY\n);\n' +
  'CREATE TABLE "order items" (\n  id INTEGER PRIMARY KEY,\n' +
  '  "unit price" NUMERIC NOT NULL,\n' +
  '  "my-table_id" INTEGER NOT NULL REFERENCES "my-table"(id)\n);\n' +
  'CREATE TABLE `back ticked` (\n  `id` INTEGER PRIMARY KEY,\n' +
  '  `order items_id` INTEGER NOT NULL,\n' +
  '  FOREIGN KEY (`order items_id`) REFERENCES `order items`(`id`)\n);\n' +
  'CREATE TABLE [dbo].[Bracket Table] (\n  [Id] INT PRIMARY KEY,\n' +
  '  [Back Ref] INT UNIQUE REFERENCES [back ticked]([id])\n);\n' });
assert.strictEqual(M34.mode, 'database', '34: still a database');
assert.strictEqual(names(M34), 'my-table,order items,back ticked,Bracket Table',
  '34: four tables, one per quoting style, the qualifier dropped from [dbo].[…]');
/* The column reader stops at the closing quote, not at the first space: a
   `"unit price" NUMERIC` read as a character class became the column `unit`. */
assert.strictEqual(ent(M34, 'order items').attrs.map(function (a) {
  return a.name + ':' + a.type;
}).join(','), 'id:INTEGER,unit price:NUMERIC,my-table_id:INTEGER',
  '34: a spaced column keeps its whole name and its type');
assert.strictEqual(rels(M34),
  'order items->my-table 1:N my-table_id>id req sql declared 0.98 | ' +
  'back ticked->order items 1:N order items_id>id req sql declared 0.98 | ' +
  'Bracket Table->back ticked 1:1 Back Ref>id sql declared 0.98',
  '34: inline and table-level FKs resolve across quoting styles, UNIQUE still 1:1');
assert.strictEqual(at(ent(M34, 'Bracket Table'), 'Id').pk, true,
  '34: a bracketed PK is a PK');
assert.strictEqual(at(ent(M34, 'back ticked'), 'order items_id').fk, 'order items.id',
  '34: and a back-ticked FK names the spaced table it points at');

/* 34b. the same names arriving the other way — ALTER TABLE ONLY "…" ADD
   CONSTRAINT, which is how pg_dump writes every foreign key it has. */
cases++;
var M34b = sch({ 'db/s.sql':
  'CREATE TABLE "my-table" (\n  id INTEGER PRIMARY KEY\n);\n' +
  'CREATE TABLE "order items" (\n  id INTEGER PRIMARY KEY,\n' +
  '  "my-table_id" INTEGER NOT NULL\n);\n' +
  'ALTER TABLE ONLY "order items"\n' +
  '  ADD CONSTRAINT "oi fk" FOREIGN KEY ("my-table_id") REFERENCES "my-table"(id);\n' });
assert.strictEqual(rels(M34b),
  'order items->my-table 1:N my-table_id>id req sql declared 0.98',
  '34b: a quoted ALTER names the same table the quoted CREATE did');

console.log('ok — ' + cases + ' ER cases');









