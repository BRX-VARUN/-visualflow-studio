/* test-ai-ml.js — run with: node test-ai-ml.js
   Verifies the Offline ML Classifier (js/ml.js), Hybrid Analyzer integration
   (js/analyze.js), NL-to-Flowchart verification gate, and Anti-Hallucination
   citation auditor (js/ai.js). */

var assert = require('assert'), fs = require('fs'),
    path = require('path'), vm = require('vm');

var g = { window: {}, console: console, TextDecoder: TextDecoder, TextEncoder: TextEncoder };
g.window.window = g.window;

['core.js', 'parse.js', 'generate.js', 'project.js', 'srcparse.js', 'ml.js',
 'analyze.js', 'dfd.js', 'schema.js', 'detect.js', 'projectmodel.js',
 'validate.js', 'ai.js']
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

console.log('--- 1. Offline ML Model Metadata & Probability Invariants ---');
var info = FF.ml.modelInfo();
assert.strictEqual(info.trainedOnSamples, 240, 'Model trained on 240 labeled snippets');
assert.strictEqual(info.numClasses, 10, '10 code classification classes');
assert.ok(info.metrics.cvAccuracy >= 0.80, '5-fold CV accuracy >= 80%: ' + info.metrics.cvAccuracy);
assert.ok(info.metrics.cvMacroF1 >= 0.80, '5-fold CV macro-F1 >= 80%: ' + info.metrics.cvMacroF1);

var probe = FF.ml.classify('function demo(x) { return x * 2; }');
assert.ok(probe && probe.predicted && probe.top3.length === 3, 'Returns ranked top-3 predictions');
var probSum = probe.top3.reduce(function (s, c) { return s + c.prob; }, 0);
assert.ok(probSum <= 1.01 && probSum > 0.2, 'Top-3 probabilities bounded cleanly');

console.log('--- 2. Unseen Multi-Language Generalization ---');
var UNSEEN = [
  {
    expect: 'sorting',
    code: 'def custom_sort(items):\n  for idx in range(len(items)):\n    for pos in range(len(items) - idx - 1):\n      if items[pos] > items[pos + 1]:\n        items[pos], items[pos + 1] = items[pos + 1], items[pos]\n  return items'
  },
  {
    expect: 'searching',
    code: 'function findSortedValue(list, needle) {\n  let lo = 0, hi = list.length - 1;\n  while (lo <= hi) {\n    const mid = (lo + hi) >> 1;\n    if (list[mid] === needle) return mid;\n    if (list[mid] < needle) lo = mid + 1;\n    else hi = mid - 1;\n  }\n  return -1;\n}'
  },
  {
    expect: 'graph_tree',
    code: 'def walk_bfs(adj, root):\n  q = deque([root])\n  visited = {root}\n  while q:\n    curr = q.popleft()\n    for nxt in adj[curr]:\n      if nxt not in visited:\n        visited.add(nxt)\n        q.append(nxt)'
  },
  {
    expect: 'dynamic_prog',
    code: 'function maxCoinWays(coins, total) {\n  const dp = new Array(total + 1).fill(0);\n  dp[0] = 1;\n  for (const coin of coins) {\n    for (let x = coin; x <= total; x++) dp[x] += dp[x - coin];\n  }\n  return dp[total];\n}'
  },
  {
    expect: 'math_num',
    code: 'def compute_gcd(x, y):\n  while y != 0:\n    x, y = y, x % y\n  return x'
  },
  {
    expect: 'string_proc',
    code: 'import re\ndef extract_tokens(raw_text):\n  cleaned = re.sub(r"[^a-z0-9]+", " ", raw_text.lower())\n  return cleaned.split()'
  },
  {
    expect: 'backtracking_rec',
    code: 'def all_perms(nums):\n  out = []\n  def backtrack(path, used):\n    if len(path) == len(nums): out.append(path[:]); return\n    for i in range(len(nums)):\n      if not used[i]:\n        used[i] = True; path.append(nums[i])\n        backtrack(path, used)\n        path.pop(); used[i] = False\n  backtrack([], [False]*len(nums)); return out'
  },
  {
    expect: 'web_api_server',
    code: 'const express = require("express");\nconst app = express();\napp.get("/health", (req, res) => res.status(200).json({ ok: true }));\napp.listen(4000);'
  },
  {
    expect: 'database_crud',
    code: 'CREATE TABLE invoices (\n  id SERIAL PRIMARY KEY,\n  customer_id INTEGER NOT NULL REFERENCES customers(id)\n);'
  },
  {
    expect: 'testing_cli',
    code: 'import pytest\ndef test_total():\n  assert compute_total([1, 2, 3]) == 6'
  }
];

UNSEEN.forEach(function (u) {
  var res = FF.ml.classify(u.code);
  assert.strictEqual(res.predicted.id, u.expect, 'Expected ' + u.expect + ', got ' + res.predicted.id);
  assert.ok(res.attributions.length >= 1, 'Produces explainable feature attributions for ' + u.expect);
});

console.log('--- 3. Hybrid Analyzer Integration ---');
var proj = FF.buildProject('ml-demo', raw({
  'src/server.js': 'const express = require("express");\nconst app = express();\napp.get("/items", (req, res) => res.json([]));\napp.listen(3000);',
  'db/schema.sql': 'CREATE TABLE items (id SERIAL PRIMARY KEY, title TEXT NOT NULL);',
  'algo/search.py': 'def binary_search(arr, target):\n  lo, hi = 0, len(arr) - 1\n  while lo <= hi:\n    mid = (lo + hi) // 2\n    if arr[mid] == target: return mid\n    if arr[mid] < target: lo = mid + 1\n    else: hi = mid - 1\n  return -1'
}));
proj.analysis = FF.analyzeProject(proj);
assert.ok(proj.analysis.files['algo/search.py'].ml, 'analyzeFile attaches ml classification');
assert.strictEqual(proj.analysis.files['algo/search.py'].ml.predicted.id, 'searching');
assert.ok(proj.analysis.totals.ml.length >= 2, 'analyzeProject aggregates project ML summary');

console.log('--- 4. NL-to-Flowchart Verification Gate ---');
var goodFenced = '```pseudocode\nStart\nInput n\nIf n > 0:\n    Output n\nElse:\n    Output 0\nEnd\n```';
var goodVer = FF.ai.verifyProgram(goodFenced);
assert.strictEqual(goodVer.ok, true, 'Fenced valid pseudocode passes verification gate');
assert.ok(goodVer.nodeCount >= 5, 'Verified IR node count calculated');
assert.ok(goodVer.code.indexOf('```') < 0, 'Fences stripped cleanly during canonicalization');

var badElse = FF.ai.verifyProgram('Start\nElse:\n    Output 1\nEnd');
assert.strictEqual(badElse.ok, false, 'Stray Else rejected by verification gate');
assert.strictEqual(badElse.stage, 'parse');
assert.strictEqual(badElse.line, 2);

var badSymbol = FF.ai.verifyProgram('Start\n@not_a_real_symbol Do work\nEnd');
assert.strictEqual(badSymbol.ok, false, 'Hallucinated @symbol rejected by verification gate');

var emptyProg = FF.ai.verifyProgram('   ');
assert.strictEqual(emptyProg.ok, false, 'Empty output rejected');

console.log('--- 5. Grounded Context & Citation Anti-Hallucination Auditor ---');
var ctx = FF.ai.buildProjectContext(proj);
assert.strictEqual(ctx.projectName, 'ml-demo');
assert.strictEqual(ctx.entities.length, 1);
assert.ok(ctx.files.length === 3);

var groundedReply = 'The API server starts in `src/server.js:4`, and the `items` table is declared in `db/schema.sql:1`.';
var auditOk = FF.ai.verifyResponse(groundedReply, proj);
assert.strictEqual(auditOk.status, 'VERIFIED', 'Grounded citations pass auditor');
assert.strictEqual(auditOk.verifiedCount, 2);
assert.strictEqual(auditOk.ungroundedCount, 0);

var hallucinatedReply = 'Authentication runs in `src/auth_ghost.js:12`, and line 99 of `db/schema.sql:99` defines roles.';
var auditBad = FF.ai.verifyResponse(hallucinatedReply, proj);
assert.strictEqual(auditBad.status, 'FLAGGED', 'Hallucinated file and invalid line are flagged');
assert.strictEqual(auditBad.ungroundedCount, 2);

console.log('--- 6. Offline AI Workflows (Generate + Project Q&A) ---');
Promise.all([
  FF.ai.generateProgram('Binary search on a sorted list', { provider: 'offline' }),
  FF.ai.askProject('Summarize architecture, database tables, and ML classifications', proj, { provider: 'offline' })
]).then(function (results) {
  var genRes = results[0];
  var qaRes = results[1];
  assert.strictEqual(genRes.ok, true, 'Offline prompt generation passes FlowchartValidator');
  assert.ok(genRes.code.indexOf('While') >= 0, 'Synthesized binary search includes While loop');
  assert.strictEqual(qaRes.audit.status, 'VERIFIED', 'Offline project Q&A produces verified citations');
  assert.strictEqual(qaRes.audit.ungroundedCount, 0, 'Zero ungrounded claims in offline Q&A');
  console.log('ok — 6 AI/ML verification groups passed cleanly');
}).catch(function (err) {
  console.error('FAIL:', err);
  process.exit(1);
});
