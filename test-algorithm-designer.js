/* test-algorithm-designer.js — run with: node test-algorithm-designer.js
   End-to-end verification of VisualFlow Studio's 6-stage Problem-to-Algorithm,
   Flowchart, and Code engine (Stage 1 Analysis -> Stage 2 Algorithm Choice ->
   Stage 3 Numbered Pseudocode -> Stage 4 Flowchart/CFG/Layout -> Stage 5 Code ->
   Stage 6 10-point Self-Verification Checklist). */

var assert = require('assert'), fs = require('fs'),
    path = require('path'), vm = require('vm');

var g = { window: {}, console: console, TextDecoder: TextDecoder, TextEncoder: TextEncoder };
g.window.window = g.window;

['core.js', 'shapes.js', 'parse.js', 'generate.js', 'layout.js', 'srcparse.js',
 'ml.js', 'validate.js', 'ai.js']
  .forEach(function (f) {
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'js', f), 'utf8'), g, { filename: f });
  });

var FF = g.window.FF;

console.log('--- 1. Constrained Flight Routing: Full 6-Stage Pipeline & Live Execution ---');
var flightPrompt = [
  'Given flights (from, to, cost, departure, arrival), find the cheapest itinerary',
  'from source to destination with at most 2 stops.',
  'Rules:',
  '- A layover shorter than 1 hour is invalid.',
  '- A layover longer than 12 hours adds $100 hotel fee per night.',
  'Tie-break equal costs by shortest duration then fewest stops.'
].join('\n');

Promise.all([
  FF.ai.designSolution(flightPrompt, { provider: 'offline' }),
  FF.ai.designSolution('Schedule the maximum number of non-overlapping meetings from intervals (start, end).', { provider: 'offline' }),
  FF.ai.designSolution('Binary search on a sorted list', { provider: 'offline' }),
  FF.ai.designSolution('The candidate record is longer than allowed threshold in queue. Input speed. Set total = speed * 2. Output total.', { provider: 'offline' })
]).then(function (results) {
  var flightRes = results[0];
  var schedRes = results[1];
  var bsRes = results[2];
  var proseRes = results[3];

  // Stage 1 checks
  assert.strictEqual(flightRes.ok, true, 'Flight routing passes parse, CFG, and layout verification: ' + flightRes.error);
  var d = flightRes.design;
  assert.ok(d && d.stage1 && d.stage2 && d.stage3 && d.stage4 && d.stage5 && d.stage6, 'All 6 stages attached to result');
  assert.ok(d.stage1.inputs.length >= 4, 'Stage 1 extracts typed inputs');
  assert.ok(d.stage1.entities.some(function (e) { return e.name === 'Flight'; }), 'Stage 1 extracts Flight entity fields');
  assert.ok(d.stage1.rules.some(function (r) { return r.category === 'FILTER'; }), 'Stage 1 classifies FILTER rule');
  assert.ok(d.stage1.rules.some(function (r) { return r.category === 'COST/MODIFIER'; }), 'Stage 1 classifies COST/MODIFIER rule');
  assert.ok(d.stage1.rules.some(function (r) { return r.category === 'TIE-BREAKER'; }), 'Stage 1 classifies TIE-BREAKER rule');
  assert.ok(d.stage1.rules.some(function (r) { return r.category === 'TERMINATION/RESULT' && r.location === 'after loop'; }), 'Stage 1 places termination check after loop');
  assert.ok(d.stage1.edgeCases.length >= 4, 'Stage 1 enumerates edge cases');

  // Stage 2 checks
  assert.ok(/Dijkstra|Best-First/i.test(d.stage2.algorithmName), 'Stage 2 selects Modified Dijkstra algorithm');
  assert.ok(d.stage2.dataStructures.length >= 3, 'Stage 2 specifies concrete graph/pq/map structures');
  assert.ok(d.stage2.stateTracked.indexOf('stops') >= 0 && d.stage2.stateTracked.indexOf('cost') >= 0, 'Stage 2 defines tracked state');

  // Stage 3 checks (sibling Else if, post-loop not-found check, numbered steps round-trippable)
  assert.ok(d.stage3.canonicalCode.indexOf('Else if') >= 0, 'Stage 3 uses sibling Else if rather than nested IFs for layover rule');
  assert.ok(d.stage3.canonicalCode.lastIndexOf('If bestRoute == null:') > d.stage3.canonicalCode.indexOf('While '), 'Not-found check sits strictly after loop');
  assert.ok(d.stage3.assumptions.length >= 1, 'Documents layover hotel night assumption');
  assert.ok(FF.parseAlgorithm(d.stage3.numberedPseudocode).length > 5, 'Stage 3 numbered pseudocode round-trips cleanly');

  // Stage 4 checks (symbol standards + two-exit decisions + loop back-edges + 0 overlaps)
  assert.ok(d.stage4.incompleteDecisions.length === 0, 'All Stage 4 decisions have 2 outgoing exits');
  assert.ok(d.stage4.missingBackEdges.length === 0, 'All Stage 4 loops have visible back-edges');
  assert.ok(d.stage4.nodes.some(function (n) { return n.shape === 'Oval'; }), 'Stage 4 contains Oval Start/End');
  assert.ok(d.stage4.nodes.some(function (n) { return n.shape === 'Diamond'; }), 'Stage 4 contains Diamond decisions');
  assert.ok(d.stage4.nodes.some(function (n) { return n.shape === 'Parallelogram'; }), 'Stage 4 contains Parallelogram I/O');
  assert.ok(d.stage4.nodes.some(function (n) { return n.shape === 'Predefined Process'; }), 'Stage 4 contains Predefined Process calls');
  var layFlight = FF.auditFlowLayout(FF.layout(flightRes.ir));
  assert.strictEqual(layFlight.ok, true, 'Flight routing flowchart layout has 0 overlaps/overflows');

  // Stage 5 checks + live execution of generated JS code on edge cases & tie-breakers
  var jsCode = d.stage5.codeByLang.javascript;
  var pyCode = d.stage5.codeByLang.python;
  assert.ok(jsCode.indexOf('function findBestRoute') >= 0 && pyCode.indexOf('def find_best_route') >= 0, 'Stage 5 produces runnable JS & Python');
  assert.ok(jsCode.indexOf('// Step') >= 0 && pyCode.indexOf('# Step') >= 0, 'Stage 5 comments reference pseudocode steps');

  var sandbox = { console: { log: function () {} } };
  vm.runInNewContext(jsCode, sandbox);
  var findBestRoute = sandbox.findBestRoute;

  // Test case A: Sample route with >12h layover (14h -> +1 hotel night = 420 < 450 direct)
  var flightsA = [
    { from: 'NYC', to: 'ORD', cost: 120, dep: 8, arr: 10 },
    { from: 'ORD', to: 'LAX', cost: 200, dep: 24, arr: 28 },
    { from: 'NYC', to: 'LAX', cost: 450, dep: 9, arr: 15 }
  ];
  var ansA = findBestRoute(flightsA, 'NYC', 'LAX', 2, 100);
  assert.strictEqual(ansA.cost, 420);
  assert.strictEqual(ansA.stops, 1);
  assert.deepStrictEqual(Array.from(ansA.path), ['NYC', 'ORD', 'LAX']);

  // Test case B: K = 0 direct-only filter excludes 1-stop cheaper flight -> picks direct 450
  var ansB = findBestRoute(flightsA, 'NYC', 'LAX', 0, 100);
  assert.strictEqual(ansB.cost, 450);
  assert.strictEqual(ansB.stops, 0);
  assert.deepStrictEqual(Array.from(ansB.path), ['NYC', 'LAX']);

  // Test case C: Layover < 1h (0.5h) skipped -> falls back to valid route or null
  var flightsC = [
    { from: 'A', to: 'B', cost: 50, dep: 1, arr: 5 },
    { from: 'B', to: 'C', cost: 50, dep: 5.5, arr: 7 }
  ];
  assert.strictEqual(findBestRoute(flightsC, 'A', 'C', 2, 100), null, 'Layover < 1h properly rejected as invalid');

  // Test case D: Multi-night layover (25h -> ceil(25/24) = 2 hotel nights = +200)
  var flightsD = [
    { from: 'A', to: 'B', cost: 100, dep: 0, arr: 2 },
    { from: 'B', to: 'C', cost: 100, dep: 27, arr: 30 }
  ];
  var ansD = findBestRoute(flightsD, 'A', 'C', 2, 100);
  assert.strictEqual(ansD.cost, 400, '25h layover bills ceil(25/24)=2 hotel nights (+200)');

  // Test case E: Tie-breakers (equal cost $300 -> prefers shorter duration; if equal duration -> prefers fewer stops)
  var flightsTieDur = [
    { from: 'A', to: 'X', cost: 150, dep: 0, arr: 5 },
    { from: 'X', to: 'Z', cost: 150, dep: 7, arr: 12 },   // cost=300, duration=12, stops=1
    { from: 'A', to: 'Y', cost: 150, dep: 0, arr: 3 },
    { from: 'Y', to: 'Z', cost: 150, dep: 5, arr: 8 }     // cost=300, duration=8, stops=1
  ];
  var ansTieDur = findBestRoute(flightsTieDur, 'A', 'Z', 2, 100);
  assert.deepStrictEqual(Array.from(ansTieDur.path), ['A', 'Y', 'Z'], 'Equal cost selects shorter total duration');

  var flightsTieStops = [
    { from: 'A', to: 'Z', cost: 300, dep: 0, arr: 10 },   // cost=300, dur=10, stops=0
    { from: 'A', to: 'B', cost: 150, dep: 0, arr: 4 },
    { from: 'B', to: 'Z', cost: 150, dep: 6, arr: 10 }    // cost=300, dur=10, stops=1
  ];
  var ansTieStops = findBestRoute(flightsTieStops, 'A', 'Z', 2, 100);
  assert.strictEqual(ansTieStops.stops, 0, 'Equal cost and duration selects fewest stops');

  // Test case F: Edge cases (empty, K < 0, source == destination, unreachable)
  assert.strictEqual(findBestRoute([], 'A', 'B', 2, 100), null, 'Empty flights returns null');
  assert.strictEqual(findBestRoute(flightsA, 'NYC', 'LAX', -1, 100), null, 'Negative K returns null');
  var ansSelf = findBestRoute(flightsA, 'NYC', 'NYC', 2, 100);
  assert.strictEqual(ansSelf.cost, 0, 'source == destination returns 0 cost');
  assert.strictEqual(ansSelf.stops, 0, 'source == destination returns 0 stops');
  assert.deepStrictEqual(Array.from(ansSelf.path), ['NYC'], 'source == destination returns [source]');
  assert.strictEqual(findBestRoute(flightsA, 'NYC', 'UNKNOWN', 2, 100), null, 'Unreachable returns null');

  // Stage 6 checklist on flight routing
  assert.strictEqual(d.stage6.passed, true, 'All 10 Stage 6 verification checks pass');
  assert.strictEqual(d.stage6.passCount, 10);

  console.log('--- 2. Interval Scheduling & Binary Search 6-Stage Verification ---');
  [schedRes, bsRes].forEach(function (res, i) {
    assert.strictEqual(res.ok, true, 'Designed solution #' + i + ' passes CFG & layout audits');
    assert.strictEqual(res.design.stage6.passed, true, 'Designed solution #' + i + ' passes 10/10 Stage 6 self-verify');
    assert.strictEqual(res.design.stage4.incompleteDecisions.length, 0);
    assert.strictEqual(res.design.stage4.missingBackEdges.length, 0);
    ['python', 'javascript', 'java', 'dart', 'cpp'].forEach(function (lang) {
      assert.ok(res.design.stage5.codeByLang[lang] && res.design.stage5.codeByLang[lang].length > 20, 'Stage 5 generates ' + lang + ' export');
    });
  });

  console.log('--- 3. Passive Problem-Prose Normalization (Stage 6 #10) ---');
  assert.strictEqual(proseRes.ok, true, 'Custom prose normalized into valid flowchart IR');
  assert.strictEqual(proseRes.design.stage6.items[9].status, 'fixed', 'Stage 6 #10 marks passive problem prose normalized into Call/process operation as fixed');
  assert.strictEqual(proseRes.design.stage6.passed, true);

  console.log('ok — All 6-Stage Algorithm Designer & Verifier tests passed');
}).catch(function (err) {
  console.error('FAIL:', err);
  process.exit(1);
});