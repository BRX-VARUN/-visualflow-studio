/* test-projectmodel.js — run with: node test-projectmodel.js
   Verifies ProjectModel, EvidenceGraph, Entry Point detection, Test isolation,
   and Confidence calculations. */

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

console.log('--- 1. Test / Demo Path Classification ---');
assert.strictEqual(FF.isTestOrDemoPath('tests/test_api.py'), true, 'tests directory is test');
assert.strictEqual(FF.isTestOrDemoPath('src/__tests__/app.spec.ts'), true, '__tests__ directory is test');
assert.strictEqual(FF.isTestOrDemoPath('fixtures/mock_data.json'), true, 'fixtures directory is test');
assert.strictEqual(FF.isTestOrDemoPath('demo/sample.js'), true, 'demo directory is test');
assert.strictEqual(FF.isTestOrDemoPath('src/models/user.py'), false, 'production model is not test');
assert.strictEqual(FF.isTestOrDemoPath('src/controllers/order.js'), false, 'production controller is not test');

console.log('--- 2. Source Code Snippet Extraction ---');
var sampleCode = [
  'import os',
  'import sys',
  'def main():',
  '    print("Starting app...")',
  '    return 0',
  'if __name__ == "__main__":',
  '    sys.exit(main())'
].join('\n');

var proj1 = FF.buildProject('test-snippet', raw({ 'src/main.py': sampleCode }));
var snip = FF.getSnippet(proj1, 'src/main.py', 6, 1);
assert.strictEqual(snip.targetLine, 6);
assert.strictEqual(snip.startLine, 5);
assert.strictEqual(snip.endLine, 7);
assert.ok(snip.snippet.indexOf('>    6 | if __name__ == "__main__":') >= 0, 'snippet marks target line with >');

console.log('--- 3. EvidenceGraph Operations ---');
var evGraph = FF.createEvidenceGraph();
var ev1 = evGraph.add('node-1', {
  filePath: 'src/main.py',
  line: 6,
  codeSnippet: 'if __name__ == "__main__":',
  reason: 'Python CLI Entry point',
  rule: 'cli_main',
  confidence: 'HIGH',
  isInferred: false
});

assert.strictEqual(ev1.elementId, 'node-1');
assert.strictEqual(ev1.confidence, 'HIGH');
assert.strictEqual(evGraph.get('node-1').length, 1);
assert.strictEqual(evGraph.getPrimary('node-1').confidence, 'HIGH');

console.log('--- 4. Multi-Language Entry Point Detection ---');
// Node.js project with package.json
var nodeFiles = {
  'package.json': JSON.stringify({ name: 'my-api', main: 'server.js' }),
  'server.js': 'const express = require("express");\nconst app = express();\napp.listen(3000);'
};
var nodeProj = FF.buildProject('node-api', raw(nodeFiles));
var nodeEps = FF.detectEntryPoints(nodeProj);
assert.ok(nodeEps.length >= 1, 'Node entry points detected');
assert.strictEqual(nodeEps[0].type, 'package_main', 'package.json main is prioritized');

// Python WSGI / CLI project
var pyFiles = {
  'app.py': 'from flask import Flask\napp = Flask(__name__)\n\nif __name__ == "__main__":\n    app.run()'
};
var pyProj = FF.buildProject('py-flask', raw(pyFiles));
var pyEps = FF.detectEntryPoints(pyProj);
assert.ok(pyEps.length >= 1, 'Python entry point detected');
assert.ok(pyEps.some(function(e) { return e.type === 'cli_main'; }), 'CLI main detected');

// Go main project
var goFiles = {
  'main.go': 'package main\n\nimport "fmt"\n\nfunc main() {\n    fmt.Println("Hello Go")\n}'
};
var goProj = FF.buildProject('go-app', raw(goFiles));
var goEps = FF.detectEntryPoints(goProj);
assert.ok(goEps.length >= 1, 'Go entry point detected');
assert.strictEqual(goEps[0].type, 'go_main', 'Go func main() detected');

// Rust main project
var rustFiles = {
  'src/main.rs': 'fn main() {\n    println!("Hello Rust!");\n}'
};
var rustProj = FF.buildProject('rust-app', raw(rustFiles));
var rustEps = FF.detectEntryPoints(rustProj);
assert.ok(rustEps.length >= 1, 'Rust entry point detected');
assert.strictEqual(rustEps[0].type, 'rust_main', 'Rust fn main() detected');

// Java main project
var javaFiles = {
  'src/Main.java': 'public class Main {\n    public static void main(String[] args) {\n        System.out.println("Hello Java");\n    }\n}'
};
var javaProj = FF.buildProject('java-app', raw(javaFiles));
var javaEps = FF.detectEntryPoints(javaProj);
assert.ok(javaEps.length >= 1, 'Java entry point detected');
assert.strictEqual(javaEps[0].type, 'java_main', 'Java public static void main detected');

console.log('--- 5. Full ProjectModel Unified Construction ---');
var fullProjFiles = {
  'package.json': JSON.stringify({ name: 'store-app', main: 'index.js' }),
  'index.js': 'const express = require("express");\nconst app = express();\napp.listen(8080);',
  'schema.sql': 'CREATE TABLE users (id INT PRIMARY KEY, email VARCHAR(255) UNIQUE);\nCREATE TABLE orders (id INT PRIMARY KEY, user_id INT REFERENCES users(id));',
  'tests/test_store.js': 'const assert = require("assert");\nit("works", () => {});'
};
var fullProj = FF.buildProject('store-app', raw(fullProjFiles));
var model = FF.buildProjectModel(fullProj);

assert.ok(model, 'ProjectModel was constructed');
assert.strictEqual(model.name, 'store-app');
assert.ok(model.entryPoints.length >= 1, 'Entry points mapped');
assert.strictEqual(model.entities.length, 2, 'Two SQL tables extracted in ProjectModel');
assert.strictEqual(model.relationships.length, 1, 'One foreign key relationship mapped');
assert.strictEqual(model.metrics.totalFiles, 4, 'Total files counted');
assert.strictEqual(model.metrics.testFiles, 1, 'One test file isolated');
assert.strictEqual(model.confidence.erConfidence, 'HIGH', 'ER confidence is HIGH from SQL schema');
assert.strictEqual(model.confidence.overall, 'HIGH', 'Overall confidence is HIGH');
assert.ok(model.confidence.score >= 75, 'Confidence score >= 75');

// Check evidence references
assert.ok(model.entities[0].evidenceRef, 'Entity has evidence reference');
assert.ok(model.entities[0].evidenceRef.filePath === 'schema.sql', 'Evidence points to schema.sql');
assert.ok(model.relationships[0].evidenceRef, 'Relationship has evidence reference');

console.log('ok — 5 ProjectModel + EvidenceGraph test groups passed');
