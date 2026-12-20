/* test-flowchart-engine.js — run with: node test-flowchart-engine.js
   Regression tests for flowchart symbolic standards, structural CFG validation,
   layout/geometry integrity, pre-flight error reporting, and NL-to-flowchart conversion. */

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

function byType(ir, type) {
  var out = [];
  FF.walk(ir, function (n) { if (n.type === type) out.push(n); });
  return out;
}

console.log('--- 1. Symbolic Standards Verification ---');
var symCode = [
  'Start',
  'Input username',
  'Set normalized = username.trim()',
  'If normalized != "" AND NOT isBlocked:',
  '    Call verifyCredentials(normalized)',
  '    Save login attempt to database',
  '    Display "Welcome"',
  'Else:',
  '    Output "Invalid user"',
  'End'
].join('\n');

var symIR = FF.parseCode(symCode);
assert.strictEqual(byType(symIR, 'start')[0].symbol, 'terminator', 'Start maps to oval terminator');
assert.strictEqual(byType(symIR, 'end')[0].symbol, 'terminator', 'End maps to oval terminator');
assert.strictEqual(byType(symIR, 'input')[0].symbol, 'data', 'Input maps to parallelogram');
assert.strictEqual(byType(symIR, 'process')[0].symbol, 'process', 'Standard assignment maps to rectangle');
assert.strictEqual(byType(symIR, 'if')[0].symbol, 'decision', 'If maps to diamond');
assert.strictEqual(byType(symIR, 'call')[0].symbol, 'subroutine', 'Function call maps to predefined process (subroutine)');
assert.notStrictEqual(byType(symIR, 'call')[0].symbol, 'database', 'Function call never defaults to database symbol');
assert.strictEqual(byType(symIR, 'process')[1].symbol, 'database', 'Database persistence op maps to cylinder');

var symRoundTrip = FF.genCode(symIR);
assert.strictEqual(FF.genCode(FF.parseCode(symRoundTrip)), symRoundTrip, 'Database/Subroutine symbols round-trip cleanly');

console.log('--- 2. Strict Syntax & Pre-Flight Validation (No Silent Fixes) ---');
['If :', 'While :', 'For :', 'Else if :', 'Input', 'Output', 'Call', 'Set'].forEach(function (badLine) {
  assert.throws(function () {
    FF.parseCode('Start\n' + badLine + '\nEnd');
  }, FF.ParseError, 'Malformed line throws ParseError explicitly: ' + badLine);
});

assert.throws(function () {
  FF.parseCode('Start\nIf x > 0:\n    Output x\nElse:\nOutput "done"\nEnd');
}, FF.ParseError, 'Empty Else block throws explicit ParseError');

// Unreachable node after Return
var unreachIR = FF.parseCode([
  'Start',
  'Input x',
  'Return x',
  'Set dead = 1',
  'End'
].join('\n'));
var unreachVal = FF.validateFlowchart(unreachIR);
assert.strictEqual(unreachVal.isValid, false, 'Unreachable statement after Return fails pre-flight validation');
assert.ok(unreachVal.errors.some(function (e) { return e.code === 'UNREACHABLE_NODE'; }), 'UNREACHABLE_NODE reported');

// Break outside loop
var badBreakIR = FF.parseCode('Start\nInput x\nIf x > 0:\n    break\nEnd');
var badBreakVal = FF.validateFlowchart(badBreakIR);
assert.strictEqual(badBreakVal.isValid, false, 'break outside loop fails pre-flight validation');
assert.ok(badBreakVal.errors.some(function (e) { return e.code === 'INVALID_LOOP_JUMP'; }), 'INVALID_LOOP_JUMP reported');

// Symbol mismatch warning if someone manually sets database on call
var badSymIR = [
  FF.node('start', 'Start'),
  FF.node('call', 'fetchUser(id)', 'database'),
  FF.node('end', 'End')
];
var badSymVal = FF.validateFlowchart(badSymIR);
assert.ok(badSymVal.warnings.some(function (w) { return w.code === 'SYMBOL_MISMATCH'; }), 'Database symbol on Call flagged');

// Missing condition in raw IR
var missingCondIR = [
  FF.node('start', 'Start'),
  Object.assign(FF.node('if', ''), { then: [FF.node('output', '"ok"')], 'else': [] }),
  FF.node('end', 'End')
];
var missingCondVal = FF.validateFlowchart(missingCondIR);
assert.strictEqual(missingCondVal.isValid, false, 'Empty condition rejected');
assert.ok(missingCondVal.errors.some(function (e) { return e.code === 'MISSING_CONDITION'; }), 'MISSING_CONDITION reported');

console.log('--- 3. Regression Suite Across 5 Scenarios (CFG + Layout Audit) ---');
var SCENARIOS = [
  {
    name: '1. Simple linear login',
    code: [
      'Start',
      'Manual input username',
      'Manual input password',
      'Call validateFormat(username, password)',
      '@database Query user record from database',
      'Display "Welcome"',
      'End'
    ].join('\n')
  },
  {
    name: '2. Nested conditional logic with Boolean expressions',
    code: [
      'Start',
      'Input age',
      'Input hasLicense',
      'Input isSuspended',
      'If age >= 18 AND hasLicense AND NOT isSuspended:',
      '    If age >= 25 OR hasCleanRecord:',
      '        Display "Approved standard rate"',
      '    Else:',
      '        Display "Approved novice surcharge"',
      'Else:',
      '    Display "Application rejected"',
      'End'
    ].join('\n')
  },
  {
    name: '3. State-dependent 3-attempt login with account locking',
    code: [
      'Start',
      'Set attempts = 0',
      'Set authenticated = false',
      '@database Load account status from database',
      'If accountLocked:',
      '    Display "Account is locked"',
      'Else:',
      '    While attempts < 3 AND NOT authenticated:',
      '        Manual input username',
      '        Manual input password',
      '        Call verifyCredentials(username, password)',
      '        If credentialsValid:',
      '            Set authenticated = true',
      '        Else:',
      '            Set attempts = attempts + 1',
      '            Display "Invalid credentials"',
      '    If authenticated:',
      '        Display "Login successful"',
      '    Else:',
      '        @database Lock account in database',
      '        Display "Account locked after 3 failed attempts"',
      'End'
    ].join('\n')
  },
  {
    name: '4. Complex nested loops (For / Do-Until / Break / Continue) + DB calls',
    code: [
      'Start',
      'Input batchCount',
      'For b = 1 to batchCount:',
      '    Call loadBatch(b)',
      '    If batchEmpty:',
      '        continue',
      '    Set retries = 0',
      '    Do:',
      '        Call processBatch(b)',
      '        Set retries = retries + 1',
      '    Until batchDone OR retries >= 3',
      '    If batchFailed:',
      '        @database Save failed batch state to database',
      '        break',
      '    @database Persist batch summary to database',
      'Output "Batch run finished"',
      'End'
    ].join('\n')
  },
  {
    name: '5. All-terminating If/Else branches (no unreachable End bolted on)',
    code: [
      'Start',
      'Input score',
      'If score >= 50:',
      '    Return "PASS"',
      'Else:',
      '    Return "FAIL"'
    ].join('\n')
  }
];

SCENARIOS.forEach(function (sc) {
  var ir = FF.parseCode(sc.code);
  var val = FF.validateFlowchart(ir);
  assert.strictEqual(val.isValid, true, sc.name + ' passes CFG validation: ' + JSON.stringify(val.errors));
  assert.strictEqual(val.stats.unreachableNodes, 0, sc.name + ' has 0 unreachable nodes');
  assert.strictEqual(val.stats.deadNodes, 0, sc.name + ' has 0 dead nodes');

  var lay = FF.layout(ir);
  var geo = FF.auditFlowLayout(lay);
  assert.strictEqual(geo.ok, true, sc.name + ' passes geometric layout audit: ' + JSON.stringify(geo));
  assert.strictEqual(geo.nodeOverlaps, 0, sc.name + ' has 0 overlapping nodes');
  assert.strictEqual(geo.textOverflows, 0, sc.name + ' has 0 text overflows');
  assert.strictEqual(geo.outOfBounds, 0, sc.name + ' has 0 out-of-bounds edges/nodes');
});

console.log('--- 4. NL-to-Flowchart Conversion, Preservation & Recommendations ---');
Promise.all([
  FF.ai.generateProgram('3-attempt login with account locking', { provider: 'offline' }),
  FF.ai.generateProgram('Retry failed operation with error handling and database log', { provider: 'offline' }),
  FF.ai.generateProgram('Input score. If score >= 60 then Display "Pass" else Display "Fail".', { provider: 'offline' })
]).then(function (results) {
  var loginVer = results[0];
  var retryVer = results[1];
  var nlVer = results[2];

  assert.strictEqual(loginVer.ok, true, '3-attempt login NL generation passes CFG & layout audit');
  assert.ok(loginVer.code.indexOf('Call verifyCredentials') >= 0, 'Uses Predefined Process for credential verification');
  assert.ok(loginVer.code.indexOf('@database Lock account') >= 0, 'Uses Database cylinder for account lock');
  assert.strictEqual(retryVer.ok, true, 'Retry mechanism NL generation passes CFG & layout audit');
  assert.strictEqual(nlVer.ok, true, 'Structured multi-clause NL converts & verifies cleanly');
  assert.ok(nlVer.code.indexOf('If score >= 60:') >= 0 && nlVer.code.indexOf('Else:') >= 0, 'Preserves exact NL condition and branches');

  // Verify separate recommendations on an If without Else
  var noElseVer = FF.ai.verifyProgram('Start\nInput token\nIf token == "secret":\n    Output "Granted"\nEnd');
  assert.strictEqual(noElseVer.ok, true, 'Valid single-branch If accepted without inventing an Else');
  assert.strictEqual(noElseVer.code.indexOf('Else:'), -1, 'Original logic preserved (no Else invented)');
  assert.ok(noElseVer.recommendations.length >= 1, 'Suggests missing Else separately as a recommendation');

  console.log('ok — 4 Flowchart Generation, CFG Validation & Layout Regression groups passed');
}).catch(function (err) {
  console.error('FAIL:', err);
  process.exit(1);
});
