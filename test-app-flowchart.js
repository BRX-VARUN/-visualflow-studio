/* test-app-flowchart.js — run with: node test-app-flowchart.js
   Verifies Application Flowchart synthesis from detected entry points,
   runtime branching, terminator handling, and evidence linkage. */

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

console.log('--- 1. Application Flowchart with Node.js Server + SQL Database ---');
var appFiles = {
  'package.json': JSON.stringify({ name: 'api-service', main: 'app.js' }),
  'app.js': 'const express = require("express");\nconst app = express();\napp.listen(5000);',
  'schema.sql': 'CREATE TABLE customers (id INT PRIMARY KEY, name VARCHAR(100));'
};
var appProj = FF.buildProject('api-service', raw(appFiles));
var model = FF.buildProjectModel(appProj);
var fc = FF.buildApplicationFlowchart(appProj, model);

assert.ok(fc, 'Flowchart was generated');
assert.ok(fc.program.length >= 6, 'Flowchart contains balanced set of nodes');
assert.strictEqual(fc.program[0].type, 'start', 'First node is Start');

var startNode = fc.program[0];
assert.ok(startNode.evidence, 'Start node carries evidence');
assert.strictEqual(startNode.evidence.filePath, 'app.js', 'Start node evidence points to entry file');

// Check that database connection node and decision node exist
var hasDbNode = fc.program.some(function (n) { return n.symbol === 'database' || n.text.indexOf('Database') >= 0; });
assert.strictEqual(hasDbNode, true, 'Database connection node exists in application flow');

var hasDecision = fc.program.some(function (n) { return n.type === 'if'; });
assert.strictEqual(hasDecision, true, 'Validation or connection decision node exists');

// Verify FlowchartValidator passes on this IR
var valRes = FF.validateFlowchart(fc.program);
assert.strictEqual(valRes.isValid, true, 'Generated application flowchart is valid IR');

console.log('--- 2. Application Flowchart with Python CLI (No Database) ---');
var cliFiles = {
  'cli.py': 'import sys\ndef main():\n    print("Processing...")\nif __name__ == "__main__":\n    main()'
};
var cliProj = FF.buildProject('cli-tool', raw(cliFiles));
var cliModel = FF.buildProjectModel(cliProj);
var cliFc = FF.buildApplicationFlowchart(cliProj, cliModel);

assert.ok(cliFc, 'CLI Flowchart generated');
assert.strictEqual(cliFc.program[0].type, 'start');
assert.ok(cliFc.program[0].text.indexOf('cli.py') >= 0 || cliFc.program[0].text.indexOf('main') >= 0, 'Start references CLI entry');

// Because there is no database, no database node should be hallucinated
var cliHasDb = cliFc.program.some(function (n) { return n.symbol === 'database'; });
assert.strictEqual(cliHasDb, false, 'No database node hallucinated for pure CLI project');

console.log('ok — 2 Application Flowchart test groups passed');
