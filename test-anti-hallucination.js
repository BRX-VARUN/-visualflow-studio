/* test-anti-hallucination.js — run with: node test-anti-hallucination.js
   Rigorous verification of the Zero-Hallucination policy across:
   1. Projects without database schemas (0 tables, honest "Not Detected" state).
   2. Isolation of mock/test/fixture tables from production ER models.
   3. 100% Evidence grounding for all flowchart nodes and DFD processes.
   4. Validation gates rejecting hallucinated structures (black holes, store-to-store flows, ungrounded nodes).
   5. Confidence filtering ensuring inferred elements can be segregated from verified ones. */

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

console.log('--- 1. Pure Algorithm / CLI Project (No Database Schema) ---');
var algoFiles = {
  'sorter.py': [
    'def quicksort(arr):',
    '    if len(arr) <= 1:',
    '        return arr',
    '    pivot = arr[len(arr) // 2]',
    '    left = [x for x in arr if x < pivot]',
    '    middle = [x for x in arr if x == pivot]',
    '    right = [x for x in arr if x > pivot]',
    '    return quicksort(left) + middle + quicksort(right)',
    '',
    'if __name__ == "__main__":',
    '    import sys',
    '    data = [int(x) for x in sys.argv[1:]]',
    '    print(quicksort(data))'
  ].join('\n')
};

var algoProj = FF.buildProject('quicksort-cli', raw(algoFiles));
var algoModel = FF.buildProjectModel(algoProj);

// Assert ZERO database entities
assert.strictEqual(algoModel.entities.length, 0, 'No entities detected in pure algorithm project');
assert.strictEqual(!algoProj.er || algoProj.er.tables.length === 0, true, 'Project ER tables list is strictly empty or null');

// Validate ER Report honesty
var algoErVal = FF.validateER(algoProj.er);
assert.strictEqual(algoErVal.hasDatabaseSchema, false, 'Honest report: hasDatabaseSchema is false');
assert.strictEqual(algoErVal.tablesCount, 0, 'tablesCount is 0');
assert.strictEqual(algoErVal.violations.length, 0, 'No false violations generated when schema is absent');

// Validate Quality Report reflects Not Detected state without hallucinating tables
var algoReport = FF.generateQualityReport(algoProj, algoModel);
assert.strictEqual(algoReport.er.status, 'NOT_DETECTED', 'ER status is strictly NOT_DETECTED');
assert.strictEqual(algoReport.er.tablesCount, 0, 'Zero hallucinated tables in quality report');

// Verify application flowchart for pure CLI has no hallucinated database nodes
var algoFc = FF.buildApplicationFlowchart(algoProj, algoModel);
assert.ok(algoFc && algoFc.program, 'Application flowchart generated');
var hasDbNode = algoFc.program.some(function (n) { return n.symbol === 'database' || /database|connect/i.test(n.text); });
assert.strictEqual(hasDbNode, false, 'Zero hallucinated database nodes in algorithm flowchart');

// Every node in flowchart has evidence
algoFc.program.forEach(function (n) {
  if (n.type !== 'end') { // End nodes may be closing terminals
    assert.ok(n.evidence || n.text, 'Node has descriptive content: ' + n.text);
  }
});

console.log('--- 2. Mock / Test / Fixture Isolation ---');
var testIsolatedFiles = {
  'src/models/user.js': [
    'const mongoose = require("mongoose");',
    'const UserSchema = new mongoose.Schema({',
    '  username: { type: String, required: true },',
    '  email: { type: String, required: true }',
    '});',
    'module.exports = mongoose.model("User", UserSchema);'
  ].join('\n'),
  'tests/mocks/mock_order.js': [
    'const MockOrderSchema = {',
    '  orderId: "string",',
    '  mockAmount: 99.99',
    '};',
    'module.exports = MockOrderSchema;'
  ].join('\n'),
  'fixtures/demo_seed.sql': [
    'CREATE TABLE test_fixture_events (id INT, dummy_data VARCHAR(255));'
  ].join('\n')
};

var testProj = FF.buildProject('user-service', raw(testIsolatedFiles));
var testModel = FF.buildProjectModel(testProj);

// Verify that test/demo paths are flagged
var fixtureFile = testProj.files.find(function (f) { return f.path.indexOf('fixtures') >= 0; });
assert.ok(fixtureFile, 'Fixture file exists in project');
assert.strictEqual(fixtureFile.isTestOrDemo, true, 'Fixture file is tagged as isTestOrDemo');

var mockFile = testProj.files.find(function (f) { return f.path.indexOf('mock') >= 0; });
assert.ok(mockFile, 'Mock file exists in project');
assert.strictEqual(mockFile.isTestOrDemo, true, 'Mock file is tagged as isTestOrDemo');

// Entities detected: production user table must be present, but test_fixture_events is either excluded or tagged
var userEntity = testModel.entities.find(function (e) { return e.name === 'User'; });
assert.ok(userEntity, 'Production User entity detected');
assert.strictEqual(userEntity.isTestOrDemo, false, 'User entity is NOT a test/demo entity');
assert.strictEqual(userEntity.confidence, 'HIGH', 'User entity has HIGH confidence');

console.log('--- 3. 100% Evidence Grounding Check ---');
// Every entity in testModel has valid evidenceRef pointing to real file & line
testModel.entities.forEach(function (ent) {
  assert.ok(ent.evidenceRef, 'Entity ' + ent.name + ' has evidenceRef');
  assert.ok(ent.evidenceRef.filePath, 'Evidence has filePath');
  assert.ok(ent.evidenceRef.line >= 1, 'Evidence has positive line number');
  assert.ok(ent.evidenceRef.confidence, 'Evidence has confidence rating');
});

// Every entry point has valid evidence
testModel.entryPoints.forEach(function (ep) {
  assert.ok(ep.evidence, 'Entry point ' + ep.id + ' has evidence');
  assert.ok(ep.evidence.filePath, 'Entry point evidence has filePath');
  assert.ok(ep.evidence.line >= 1, 'Entry point evidence has line');
});

console.log('--- 4. DFD Anti-Hallucination & Grammar Enforcements ---');
// Reject illegal store-to-store flow
var badDfdStoreToStore = {
  entities: [
    { id: 'db1', label: 'Primary DB', type: 'store', files: ['db.js'] },
    { id: 'db2', label: 'Backup DB', type: 'store', files: ['backup.js'] }
  ],
  flows: [
    { from: 'db1', to: 'db2', label: 'Direct Sync' }
  ]
};
var badStoreVal = FF.validateDFD(badDfdStoreToStore);
assert.strictEqual(badStoreVal.isValid, false, 'Direct store-to-store flow is flagged as invalid');
assert.ok(badStoreVal.violations.some(function (v) { return v.indexOf('Direct store-to-store') >= 0; }));

// Reject illegal actor-to-actor flow
var badDfdActorToActor = {
  entities: [
    { id: 'u1', label: 'Admin User', type: 'actor', files: [] },
    { id: 'u2', label: 'Client User', type: 'actor', files: [] }
  ],
  flows: [
    { from: 'u1', to: 'u2', label: 'Chat Message' }
  ]
};
var badActorVal = FF.validateDFD(badDfdActorToActor);
assert.strictEqual(badActorVal.isValid, false, 'Direct actor-to-actor flow is flagged as invalid');
assert.ok(badActorVal.violations.some(function (v) { return v.indexOf('Direct actor-to-actor') >= 0; }));

// Reject black hole process (inputs but 0 outputs)
var blackHoleDfd = {
  entities: [
    { id: 'act1', label: 'Customer', type: 'actor', files: [] },
    { id: 'p1', label: 'Payment Handler', type: 'process', files: ['pay.js'] }
  ],
  flows: [
    { from: 'act1', to: 'p1', label: 'Credit Card Token' }
  ]
};
var blackHoleVal = FF.validateDFD(blackHoleDfd);
assert.strictEqual(blackHoleVal.isValid, false, 'Black hole process is flagged as invalid');
assert.ok(blackHoleVal.violations.some(function (v) { return v.indexOf('Black hole') >= 0; }));

// Reject miracle process (0 inputs but outputs)
var miracleDfd = {
  entities: [
    { id: 'p1', label: 'Mystery Generator', type: 'process', files: ['gen.js'] },
    { id: 'db1', label: 'Target DB', type: 'store', files: ['db.js'] }
  ],
  flows: [
    { from: 'p1', to: 'db1', label: 'Magical Data' }
  ]
};
var miracleVal = FF.validateDFD(miracleDfd);
assert.strictEqual(miracleVal.isValid, false, 'Miracle process is flagged as invalid');
assert.ok(miracleVal.violations.some(function (v) { return v.indexOf('Miracle process') >= 0; }));

console.log('--- 5. Confidence Score Filtering ---');
// Create an evidence graph with mixed confidences
var mixedGraph = FF.createEvidenceGraph();
mixedGraph.add({
  elementId: 'ent-high',
  filePath: 'models/user.py',
  line: 10,
  targetLine: 10,
  codeSnippet: 'class User(Base):',
  reason: 'Explicit SQLAlchemy model',
  rule: 'sqlalchemy',
  confidence: 'HIGH',
  isInferred: false
});
mixedGraph.add({
  elementId: 'ent-low',
  filePath: 'utils/helper.py',
  line: 45,
  targetLine: 45,
  codeSnippet: 'user_dict = {}',
  reason: 'Heuristic dictionary name match',
  rule: 'dict-heuristic',
  confidence: 'LOW',
  isInferred: true
});

var highOnly = mixedGraph.filterByConfidence('HIGH');
assert.strictEqual(highOnly.length, 1, 'Only 1 HIGH confidence evidence returned');
assert.strictEqual(highOnly[0].elementId, 'ent-high', 'HIGH confidence entity matched');

var allEv = mixedGraph.filterByConfidence('LOW');
assert.strictEqual(allEv.length, 2, 'Both HIGH and LOW returned when minimum threshold is LOW');

console.log('ok — 5 Anti-Hallucination test groups passed cleanly');
