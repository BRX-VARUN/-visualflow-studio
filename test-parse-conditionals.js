/* test-parse-conditionals.js — run with: node test-parse-conditionals.js
   Comprehensive verification of stack-based indentation parsing,
   IF/ELIF/ELSE/ENDIF matching, syntax error diagnostics (line + expectedIndent),
   flowchart validation/layout integrity, and execution fidelity. */

var assert = require('assert'), fs = require('fs'),
    path = require('path'), vm = require('vm');

var g = { window: {}, console: console, TextDecoder: TextDecoder, TextEncoder: TextEncoder };
g.window.window = g.window;

['core.js', 'shapes.js', 'parse.js', 'generate.js', 'layout.js', 'lang.js',
 'run.js', 'srcparse.js', 'ml.js', 'validate.js', 'ai.js']
  .forEach(function (f) {
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'js', f), 'utf8'), g, { filename: f });
  });

var FF = g.window.FF;

function expectParseErr(code, opts, desc) {
  var caught = null;
  try {
    FF.parseCode(code);
  } catch (e) {
    caught = e;
  }
  assert.ok(caught instanceof FF.ParseError, desc + ' — expected ParseError, got ' + caught);
  if (opts.line !== undefined) {
    assert.strictEqual(caught.line, opts.line, desc + ' — line mismatch (' + caught.message + ')');
  }
  if (opts.expectedIndent !== undefined) {
    assert.strictEqual(caught.expectedIndent, opts.expectedIndent,
      desc + ' — expectedIndent mismatch (' + caught.message + ')');
  }
  if (opts.pattern) {
    assert.ok(opts.pattern.test(caught.message),
      desc + ' — message "' + caught.message + '" did not match ' + opts.pattern);
  }
  return caught;
}

console.log('--- 1. Multi-branch IF / ELIF / ELSE & Nested Conditionals ---');
var nestedSrc = [
  'Start',
  'Input a',
  'Input b',
  'Input c',
  'If a > 0:',
  '    If b > 0:',
  '        If c > 0:',
  '            Set tier = "all_pos"',
  '        Elif c == 0:',
  '            Set tier = "c_zero"',
  '        Else:',
  '            Set tier = "c_neg"',
  '        End if',
  '    Else if b == 0:',
  '        Set tier = "b_zero"',
  '    Else:',
  '        Set tier = "b_neg"',
  '    End if',
  'Elif a == 0:',
  '    Set tier = "a_zero"',
  'Else:',
  '    Set tier = "a_neg"',
  'End if',
  'Output tier',
  'End'
].join('\n');

var irNested = FF.parseCode(nestedSrc);
var canonNested = FF.genCode(irNested);
assert.strictEqual(FF.genCode(FF.parseCode(canonNested)), canonNested, 'Nested IF/ELIF/ELSE/ENDIF round-trips cleanly');

// Verify execution preserves exact branching logic across all paths
[
  ['1\n2\n3', 'all_pos'],
  ['1\n2\n0', 'c_zero'],
  ['1\n2\n-1', 'c_neg'],
  ['1\n0\n5', 'b_zero'],
  ['1\n-2\n5', 'b_neg'],
  ['0\n5\n5', 'a_zero'],
  ['-4\n5\n5', 'a_neg']
].forEach(function (tc) {
  var r = FF.run({ mode: 'pseudocode', program: irNested, stdin: tc[0] });
  assert.strictEqual(r.ok, true, 'Run succeeded for ' + JSON.stringify(tc[0]) + ': ' + (r.error && r.error.msg));
  assert.strictEqual(r.out[0], tc[1], 'Branch output matched ' + tc[1]);
});

// Verify CFG + Layout audit pass with 0 dead nodes and 0 overlaps
var valNested = FF.validateFlowchart(irNested);
assert.strictEqual(valNested.isValid, true, 'Nested conditional CFG is valid');
assert.strictEqual(valNested.stats.deadNodes, 0, '0 dead nodes');
var geoNested = FF.auditFlowLayout(FF.layout(irNested));
assert.strictEqual(geoNested.ok, true, 'Nested conditional layout has 0 overlaps/overflows');

console.log('--- 2. Dialect Variants: ELIF / ELSIF / ELSEIF / FI / Tab Indents ---');
var tabSrc = [
  'Start',
  'Input x',
  'If x >= 90 then',
  '\tSet g = "A"',
  'Elsif x >= 75:',
  '\tSet g = "B"',
  'Elseif x >= 50',
  '\tSet g = "C"',
  'Otherwise:',
  '\tSet g = "F"',
  'Fi',
  'Output g',
  'End'
].join('\n');
var irTab = FF.parseCode(tabSrc);
assert.strictEqual(FF.run({ mode: 'pseudocode', program: irTab, stdin: '78' }).out[0], 'B');
assert.strictEqual(FF.run({ mode: 'pseudocode', program: irTab, stdin: '20' }).out[0], 'F');

// Numbered Algorithm view with nested ELIF/ELSE/ENDIF
var algoSrc = [
  '1. Start',
  '2. Input n',
  '3. If n > 10:',
  '    3.1. Output "high"',
  '3. Else if n > 0:',
  '    3.2. Output "low"',
  '3. Else:',
  '    3.3. Output "non-pos"',
  '3. End if',
  '4. End'
].join('\n');
var irAlgo = FF.parseAlgorithm(algoSrc);
assert.strictEqual(FF.run({ mode: 'pseudocode', program: irAlgo, stdin: '5' }).out[0], 'low');

console.log('--- 3. Unmatched IF / ELIF / ELSE / ENDIF & Exact Indent Errors ---');
expectParseErr('Start\nElse:\n    Output 1\nEnd',
  { line: 2, expectedIndent: null, pattern: /Unmatched "else"/i },
  'Unmatched Else at root');

expectParseErr('Start\nElif x > 0:\n    Output 1\nEnd',
  { line: 2, expectedIndent: null, pattern: /Unmatched "else if"/i },
  'Unmatched Elif at root');

expectParseErr('Start\nEnd if\nEnd',
  { line: 2, expectedIndent: null, pattern: /Unmatched "End if"/i },
  'Unmatched End if with no open If');

expectParseErr('Start\nIf x > 0:\n    Output 1\nEnd if\nEnd if\nEnd',
  { line: 5, expectedIndent: null, pattern: /Unmatched "End if"/i },
  'Duplicate End if after If already closed');

expectParseErr('Start\nIf x > 0:\n    Output 1\nEnd if\nElse:\n    Output 2\nEnd',
  { line: 5, expectedIndent: null, pattern: /Unmatched "else"/i },
  'Else after End if cannot attach to closed If');

expectParseErr('Start\nIf x > 0:\n    Output 1\n  Else:\n    Output 2\nEnd',
  { line: 4, expectedIndent: 0, pattern: /expected 0 spaces/i },
  'Mis-indented Else (2 spaces vs 0 spaces)');

expectParseErr('Start\nIf x > 0:\n    Output 1\n    Elif x == 0:\n        Output 0\nEnd',
  { line: 4, expectedIndent: 0, pattern: /expected 0 spaces/i },
  'Mis-indented Elif aligned with body instead of If');

expectParseErr('Start\nIf a > 0:\n    If b > 0:\n        Output 1\n  Else:\n        Output 2\nEnd',
  { line: 5, expectedIndent: 0, pattern: /expected 0 spaces/i },
  'Else at 2 spaces after inner If closes reports outer If expected indent 0');

expectParseErr('Start\nIf x > 0:\n    Output 1\n    End if\nEnd',
  { line: 4, expectedIndent: 0, pattern: /expected 0 spaces/i },
  'Mis-indented End if inside body');

expectParseErr('Start\nIf a > 0:\n    While b > 0:\n        Set b = b - 1\n    End if\nEnd',
  { line: 5, expectedIndent: 4, pattern: /expected "end while"/i },
  'End if attempting to close While loop');

expectParseErr('Start\nIf x > 0:\n    Output 1\nElse:\n    Output 2\nElse:\n    Output 3\nEnd',
  { line: 6, expectedIndent: 0, pattern: /already has an "else"/i },
  'Duplicate Else branch');

expectParseErr('Start\nIf x > 0:\n    Output 1\nElse:\n    Output 2\nElif x == 0:\n    Output 3\nEnd',
  { line: 6, expectedIndent: 0, pattern: /already has an "else"/i },
  'Elif appearing after Else');

expectParseErr('Start\nIf x > 0:\n        Output 1\n    Output 2\nEnd',
  { line: 4, expectedIndent: 8, pattern: /expected 8 spaces/i },
  'Inconsistent unindent inside same If branch');

expectParseErr('Start\n    Set orphan = 1\nEnd',
  { line: 2, expectedIndent: 0, pattern: /expected 0 spaces/i },
  'Unexpected indent at root');

console.log('--- 4. Empty Branches, Invalid Conditions & Pre-Flowchart Validation ---');
expectParseErr('Start\nIf x > 0:\nOutput "unindented"\nEnd',
  { line: 3, expectedIndent: 4, pattern: /requires an indented body/i },
  'If with unindented following statement');

expectParseErr('Start\nIf x > 0:\nElse:\n    Output 2\nEnd',
  { line: 2, expectedIndent: 4, pattern: /empty body/i },
  'If with empty then branch before Else');

expectParseErr('Start\nIf x > 0:\n    Output 1\nElif x < 0:\nElse:\n    Output 3\nEnd',
  { line: 4, expectedIndent: 4, pattern: /empty body/i },
  'Elif with empty body before Else');

expectParseErr('Start\nIf x > 0:\nEnd if\nEnd',
  { line: 2, expectedIndent: 4, pattern: /empty body/i },
  'If immediately closed by End if');

expectParseErr('Start\nIf then\n    Output 1\nEnd',
  { line: 2, pattern: /missing a condition/i },
  'If then with no condition rejected (not treated as condition="then")');

expectParseErr('Start\nElse if then\n    Output 1\nEnd',
  { line: 2, pattern: /missing a condition/i },
  'Else if then with no condition rejected');

expectParseErr('Start\nIf x > 0:\n    Output 1\nElse x < 0:\n    Output 2\nEnd',
  { line: 4, pattern: /Unexpected condition\/text after "else"/i },
  'Else with accidental condition rejected');

expectParseErr('Start\nIf x > 0:\n    Output 1\nEnd if x\nEnd',
  { line: 4, pattern: /Unexpected text after "end if"/i },
  'End if with trailing arguments rejected');

// Verify pre-flight flowchart gate rejects invalid conditionals before drawing
var preflightBad = FF.ai.verifyProgram('Start\nIf x > 0:\n    Output 1\n  Else:\n    Output 2\nEnd');
assert.strictEqual(preflightBad.ok, false, 'Pre-flight flowchart gate rejects mis-indented Else');
assert.strictEqual(preflightBad.stage, 'parse');
assert.strictEqual(preflightBad.line, 4);

console.log('--- 5. Loops Nested Inside Conditionals & Conditionals Inside Loops ---');
var comboSrc = [
  'Start',
  'Input n',
  'For i = 1 to n:',
  '    If i % 2 == 0:',
  '        If i % 4 == 0:',
  '            Output "div4"',
  '        Else:',
  '            Output "even"',
  '        End if',
  '    Else:',
  '        Output "odd"',
  '    End if',
  'End for',
  'End'
].join('\n');
var irCombo = FF.parseCode(comboSrc);
var valCombo = FF.validateFlowchart(irCombo);
assert.strictEqual(valCombo.isValid, true, 'Nested conditionals inside For loop pass CFG validation');
var geoCombo = FF.auditFlowLayout(FF.layout(irCombo));
assert.strictEqual(geoCombo.ok, true, 'Nested conditionals inside For loop pass geometric audit');
var runCombo = FF.run({ mode: 'pseudocode', program: irCombo, stdin: '4' });
assert.strictEqual(runCombo.ok, true);
assert.strictEqual(runCombo.out.join(','), 'odd,even,odd,div4');

console.log('--- 6. Full Root-Cause Regression Suite (12 Scenarios + AI/Tab/Brace/Step) ---');

// (1) Simple IF/ELSE
var irSimple = FF.parseCode('Start\nInput x\nIf x > 0:\n    Output "pos"\nElse:\n    Output "nonpos"\nEnd');
assert.strictEqual(FF.run({ mode: 'pseudocode', program: irSimple, stdin: '5' }).out[0], 'pos');
assert.strictEqual(FF.run({ mode: 'pseudocode', program: irSimple, stdin: '0' }).out[0], 'nonpos');

// (2) Nested IF/ELSE (inner Else must NOT close parent IF)
var irNest2 = FF.parseCode([
  'Start',
  'Input a',
  'Input b',
  'If a > 0:',
  '    If b > 0:',
  '        Output "ab"',
  '    Else:',
  '        Output "a_only"',
  'Else:',
  '    Output "no_a"',
  'End'
].join('\n'));
assert.strictEqual(FF.run({ mode: 'pseudocode', program: irNest2, stdin: '1\n1' }).out[0], 'ab');
assert.strictEqual(FF.run({ mode: 'pseudocode', program: irNest2, stdin: '1\n0' }).out[0], 'a_only');
assert.strictEqual(FF.run({ mode: 'pseudocode', program: irNest2, stdin: '0\n1' }).out[0], 'no_a');

// (3) Three levels of nested IF (without End if, relying purely on stack + indent)
var irNest3 = FF.parseCode([
  'Start',
  'Input x',
  'Input y',
  'Input z',
  'If x == 1:',
  '    If y == 1:',
  '        If z == 1:',
  '            Output "111"',
  '        Else:',
  '            Output "110"',
  '    Else:',
  '        Output "10_"',
  'Else:',
  '    Output "0__"',
  'End'
].join('\n'));
assert.strictEqual(FF.run({ mode: 'pseudocode', program: irNest3, stdin: '1\n1\n1' }).out[0], '111');
assert.strictEqual(FF.run({ mode: 'pseudocode', program: irNest3, stdin: '1\n1\n0' }).out[0], '110');
assert.strictEqual(FF.run({ mode: 'pseudocode', program: irNest3, stdin: '1\n0\n1' }).out[0], '10_');
assert.strictEqual(FF.run({ mode: 'pseudocode', program: irNest3, stdin: '0\n1\n1' }).out[0], '0__');

// (4) Multiple independent IF/ELSE blocks (both sequential at root and sequential inside another IF)
var irMultiIndep = FF.parseCode([
  'Start',
  'Input a',
  'Input b',
  'Set tag = ""',
  'If a > 0:',
  '    Set tag = tag + "A"',
  'Else:',
  '    Set tag = tag + "a"',
  'If b > 0:',
  '    If a > 10:',
  '        Set tag = tag + "1"',
  '    Else:',
  '        Set tag = tag + "2"',
  '    If b > 10:',
  '        Set tag = tag + "X"',
  '    Else:',
  '        Set tag = tag + "x"',
  'Else:',
  '    Set tag = tag + "b"',
  'Output tag',
  'End'
].join('\n'));
assert.strictEqual(FF.run({ mode: 'pseudocode', program: irMultiIndep, stdin: '15\n12' }).out[0], 'A1X');
assert.strictEqual(FF.run({ mode: 'pseudocode', program: irMultiIndep, stdin: '-3\n5' }).out[0], 'a2x');
assert.strictEqual(FF.run({ mode: 'pseudocode', program: irMultiIndep, stdin: '5\n-1' }).out[0], 'Ab');

// (5) IF without ELSE followed by enclosing ELSE
var irNoElse = FF.parseCode([
  'Start',
  'Input x',
  'Input y',
  'Set out = "init"',
  'If x > 0:',
  '    If y > 0:',
  '        Set out = "xy"',
  'Else:',
  '    Set out = "not_x"',
  'Output out',
  'End'
].join('\n'));
assert.strictEqual(FF.run({ mode: 'pseudocode', program: irNoElse, stdin: '1\n-1' }).out[0], 'init');
assert.strictEqual(FF.run({ mode: 'pseudocode', program: irNoElse, stdin: '-1\n1' }).out[0], 'not_x');

// (6) ELSE without IF & (7) Duplicate ELSE verified above; verify no premature pop on dedented ELSE
expectParseErr('Start\nWhile running:\n    If x > 0:\n        Output 1\nElse:\n    Output 2\nEnd',
  { line: 5, expectedIndent: 4, pattern: /expected 4 spaces to match "if" on line 3/i },
  'Dedented Else after Loop->If preserves open If for exact expectedIndent error instead of false no-open-if');

// (8) Mixed tabs and spaces across nesting levels and within indent prefixes
var mixedWsSrc = [
  'Start',
  'Input a',
  'Input b',
  'If a > 0:',
  '\tIf b > 0:',
  '\t    Output "tab_spaces"',
  '    Else:',
  '  \t    Output "spaces_tab"',
  'Else:',
  '\tOutput "else_tab"',
  'End'
].join('\n');
var irMixed = FF.parseCode(mixedWsSrc);
assert.strictEqual(FF.run({ mode: 'pseudocode', program: irMixed, stdin: '1\n1' }).out[0], 'tab_spaces');
assert.strictEqual(FF.run({ mode: 'pseudocode', program: irMixed, stdin: '1\n0' }).out[0], 'spaces_tab');
assert.strictEqual(FF.run({ mode: 'pseudocode', program: irMixed, stdin: '0\n1' }).out[0], 'else_tab');

// (9) IF/ELSE inside WHILE loop + (10) Nested IF/ELSE inside FOR loop
var whileIfSrc = [
  'Start',
  'Input n',
  'Set s = ""',
  'While n > 0:',
  '    If n % 2 == 0:',
  '        Set s = s + "E"',
  '    Else:',
  '        Set s = s + "O"',
  '    Set n = n - 1',
  'Output s',
  'End'
].join('\n');
assert.strictEqual(FF.run({ mode: 'pseudocode', program: FF.parseCode(whileIfSrc), stdin: '4' }).out[0], 'EOEO');

// (11) Multiple ELSE IF conditions (5 branches)
var multiElifSrc = [
  'Start',
  'Input n',
  'If n == 1:',
  '    Output "one"',
  'Else if n == 2:',
  '    Output "two"',
  'Elif n == 3:',
  '    Output "three"',
  'Elsif n == 4:',
  '    Output "four"',
  'Else:',
  '    Output "other"',
  'End'
].join('\n');
var irMultiElif = FF.parseCode(multiElifSrc);
assert.strictEqual(FF.run({ mode: 'pseudocode', program: irMultiElif, stdin: '3' }).out[0], 'three');
assert.strictEqual(FF.run({ mode: 'pseudocode', program: irMultiElif, stdin: '4' }).out[0], 'four');
assert.strictEqual(FF.run({ mode: 'pseudocode', program: irMultiElif, stdin: '9' }).out[0], 'other');

// (12) Deeply nested conditions (4 levels deep, plus explicit mixed End if & comments & braces & Step: numbering)
var deep4Src = [
  'Start',
  'Input p',
  'Input q',
  'Input r',
  'Input s',
  'If p > 0: # level 1',
  '    If q > 0:',
  '        If r > 0:',
  '            If s > 0:',
  '                Output "4_yes"',
  '            Else:',
  '                Output "4_no"',
  '            End if',
  '        Else: # level 3 else',
  '            Output "3_no"',
  '    Else:',
  '        Output "2_no"',
  'Else:',
  '    Output "1_no"',
  'End'
].join('\n');
var irDeep4 = FF.parseCode(deep4Src);
assert.strictEqual(FF.validateFlowchart(irDeep4).isValid, true, '4-level deep IF/ELSE CFG valid');
assert.strictEqual(FF.run({ mode: 'pseudocode', program: irDeep4, stdin: '1\n1\n1\n1' }).out[0], '4_yes');
assert.strictEqual(FF.run({ mode: 'pseudocode', program: irDeep4, stdin: '1\n1\n1\n0' }).out[0], '4_no');
assert.strictEqual(FF.run({ mode: 'pseudocode', program: irDeep4, stdin: '1\n1\n0\n1' }).out[0], '3_no');

// Brace syntax `} else if` / `} else {`, single-line `If ... then ... else ...`, and `Step N:` Algorithm mode
var braceIr = FF.parseCode('Start\nInput x\nIf (x > 10) {\n    Output "hi"\n} Else if (x > 0) {\n    Output "mid"\n} Else {\n    Output "lo"\n}\nEnd');
assert.strictEqual(FF.run({ mode: 'pseudocode', program: braceIr, stdin: '5' }).out[0], 'mid');

var singleLineIr = FF.parseCode('Start\nInput x\nIf x > 0 then Output "P" else if x == 0 then Output "Z" else Output "N"\nEnd');
assert.strictEqual(FF.run({ mode: 'pseudocode', program: singleLineIr, stdin: '0' }).out[0], 'Z');

var stepColonAlgoIr = FF.parseAlgorithm('Step 1: Start\nStep 2: Input x\nStep 3: If x > 0:\n    Step 3.1: Output "ok"\nStep 4: Else:\n    Step 4.1: Output "no"\nStep 5: End');
assert.strictEqual(FF.run({ mode: 'pseudocode', program: stepColonAlgoIr, stdin: '-1' }).out[0], 'no');

// AI Copilot Offline NL synthesizer with ELIF and nested IF/ELSE produces verified flowcharts (no REJECTED parse error)
Promise.all([
  FF.ai.generateProgram('Input score. If score >= 90 then Output "A" else if score >= 75 then Output "B" else Output "C".', { provider: 'offline' }),
  FF.ai.generateProgram('Input n. If n > 0 then Output "Pos". Else if n == 0 then Output "Zero". Else Output "Neg".', { provider: 'offline' }),
  FF.ai.generateProgram('Input a. Input b. If a > 0. If b > 0 then Output "both". Else Output "a only". Else Output "neither".', { provider: 'offline' })
]).then(function (aiRes) {
  aiRes.forEach(function (ver, idx) {
    assert.strictEqual(ver.ok, true, 'AI NL conditional case #' + (idx + 1) + ' verified cleanly (got: ' + ver.error + '\n' + ver.rawCode + ')');
  });
  console.log('ok — 6 Conditional, Stack-Indentation & AI Regression test groups passed');
}).catch(function (err) {
  console.error('FAIL:', err);
  process.exit(1);
});
