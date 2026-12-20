/* test-validate.js — run with: node test-validate.js
   Verifies ERValidator, DFDValidator, FlowchartValidator, and Architecture Quality Report. */

var assert = require('assert'), fs = require('fs'),
    path = require('path'), vm = require('vm');

var g = { window: {}, console: console, TextDecoder: TextDecoder, TextEncoder: TextEncoder };
g.window.window = g.window;

['core.js', 'project.js', 'srcparse.js', 'analyze.js', 'dfd.js', 'schema.js',
 'detect.js', 'projectmodel.js', 'validate.js']
  .forEach(function (f) {
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'js', f), 'utf8'), g, { filename: f });
  });

var FF = g.window.FF;
var enc = new TextEncoder();

function raw(files) {
  return Object.keys(files).map(function (p) {
    return { path: p, bytes: enc.encode(files[p]) };
  });
}

console.log('--- 1. ER Validator Tests ---');
// Empty schema
var emptyRes = FF.validateER({ entities: [] });
assert.strictEqual(emptyRes.isValid, true, 'Empty schema is valid (correctly reports no tables)');
assert.strictEqual(emptyRes.info[0].code, 'NO_DATABASE_SCHEMA');

// Missing PK warning in database mode
var noPkSchema = {
  mode: 'database',
  entities: [{ name: 'items', attrs: [{ name: 'title', type: 'VARCHAR' }] }],
  rels: []
};
var noPkRes = FF.validateER(noPkSchema);
assert.ok(noPkRes.warnings.some(function (w) { return w.code === 'NO_PRIMARY_KEY'; }), 'Flags missing PK');

// Dangling relationship
var danglingSchema = {
  mode: 'database',
  entities: [{ name: 'users', attrs: [{ name: 'id', pk: true }] }],
  rels: [{ from: { name: 'nonexistent' }, to: { name: 'users' }, kind: '1:N' }]
};
var danglingRes = FF.validateER(danglingSchema);
assert.strictEqual(danglingRes.isValid, false, 'Invalid due to dangling from entity');
assert.ok(danglingRes.errors.some(function (e) { return e.code === 'DANGLING_REL_FROM'; }), 'Flags dangling relationship');

console.log('--- 2. DFD Validator Tests ---');
// Rule 1: Store to store direct flow violation
var storeToStoreDFD = {
  nodes: [
    { id: 'd1', kind: 'store', label: 'FileStore' },
    { id: 'd2', kind: 'store', label: 'Database' }
  ],
  flows: [
    { from: 'd1', to: 'd2', label: 'direct copy' }
  ]
};
var dfdVal1 = FF.validateDFD(storeToStoreDFD, 1);
assert.strictEqual(dfdVal1.isValid, false, 'Direct store to store flow is invalid');
assert.ok(dfdVal1.errors.some(function (e) { return e.code === 'STORE_TO_STORE_FLOW'; }), 'Caught STORE_TO_STORE_FLOW');

// Rule 2: Actor to Actor direct flow violation
var actorToActorDFD = {
  nodes: [
    { id: 'a1', kind: 'actor', label: 'User' },
    { id: 'a2', kind: 'actor', label: 'Payment Gateway' }
  ],
  flows: [
    { from: 'a1', to: 'a2', label: 'card data' }
  ]
};
var dfdVal2 = FF.validateDFD(actorToActorDFD, 1);
assert.strictEqual(dfdVal2.isValid, false, 'Direct actor to actor flow is invalid');
assert.ok(dfdVal2.errors.some(function (e) { return e.code === 'ACTOR_TO_ACTOR_FLOW'; }), 'Caught ACTOR_TO_ACTOR_FLOW');

// Black hole process warning
var blackHoleDFD = {
  nodes: [
    { id: 'a1', kind: 'actor', label: 'User' },
    { id: 'p1', kind: 'process', label: 'Process Everything' }
  ],
  flows: [
    { from: 'a1', to: 'p1', label: 'input data' }
  ]
};
var dfdVal3 = FF.validateDFD(blackHoleDFD, 1);
assert.ok(dfdVal3.warnings.some(function (w) { return w.code === 'BLACK_HOLE_PROCESS'; }), 'Caught black hole process');

console.log('--- 3. Flowchart Validator Tests ---');
var validFlowchart = [
  FF.node('start', 'Start'),
  FF.node('process', 'Do Something'),
  FF.node('end', 'End')
];
var fcVal = FF.validateFlowchart(validFlowchart);
assert.strictEqual(fcVal.isValid, true, 'Valid flowchart accepted');
assert.strictEqual(fcVal.stats.nodes, 3);
assert.strictEqual(fcVal.stats.terminators, 2);

console.log('--- 4. Quality Report Generation ---');
var sampleProj = FF.buildProject('quality-demo', raw({
  'server.js': 'const express = require("express"); const app = express(); app.listen(8080);',
  'schema.sql': 'CREATE TABLE accounts (id INT PRIMARY KEY, name VARCHAR(100));'
}));
var pm = FF.buildProjectModel(sampleProj);
var report = FF.generateQualityReport(pm);

assert.ok(report, 'Report generated');
assert.ok(report.overallScore >= 70, 'Score is healthy');
assert.ok(['A+', 'A', 'B'].indexOf(report.grade) >= 0, 'High grade awarded');
assert.ok(report.evidenceCoverage >= 50, 'Evidence coverage calculated');
assert.ok(report.summaryMarkdown.indexOf('# VisualFlow Studio — Architecture & Diagram Quality Report') >= 0, 'Markdown generated');
assert.ok(report.summaryMarkdown.indexOf('Anti-Hallucination Guarantee') >= 0, 'Anti-hallucination guarantee included');

console.log('ok — 4 Validation + Quality Report test groups passed');
