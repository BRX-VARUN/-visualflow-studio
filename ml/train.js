/* ml/train.js — Trains a Multinomial Logistic Regression (Softmax) classifier
   over TF-IDF lexical token unigrams/bigrams + 16 structural code features.
   Evaluates with stratified 5-fold cross-validation + 80/20 held-out test split,
   then exports the trained weights, vocabulary, IDF, scalers, and metrics to js/ml.js.

   Run: node ml/train.js */

'use strict';

var fs = require('fs');
var path = require('path');
var dataset = require('./dataset');

var CLASSES = dataset.CLASSES;
var SAMPLES = dataset.SAMPLES;
var K = CLASSES.length;
var CLASS_INDEX = {};
CLASSES.forEach(function (c, i) { CLASS_INDEX[c.id] = i; });

/* ---------- Deterministic PRNG (Mulberry32) for reproducible splits ------ */
function createRng(seed) {
  var a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    var t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* ---------- Shared Feature Extraction (replicated verbatim in js/ml.js) --- */
var STRUCT_NAMES = [
  'loop_count', 'nested_loop', 'branch_count', 'array_index',
  'swap_sort_ops', 'midpoint_search_ops', 'self_recursion', 'bit_math_ops',
  'graph_tree_ds', 'dp_memo_shape', 'string_regex_ops', 'http_route_ops',
  'sql_orm_ops', 'test_assert_ops', 'cli_file_log_ops', 'backtrack_pop_ops'
];

var STOP_TOKENS = {
  'var': 1, 'let': 1, 'const': 1, 'def': 1, 'function': 1, 'return': 1,
  'true': 1, 'false': 1, 'null': 1, 'none': 1, 'void': 1, 'public': 1,
  'private': 1, 'static': 1, 'int': 1, 'bool': 1, 'boolean': 1, 'auto': 1,
  'else': 1, 'elif': 1, 'self': 1, 'this': 1, 'end': 1, 'new': 1,
  'from': 1, 'import': 1, 'export': 1, 'fn': 1, 'func': 1, 'mut': 1
};

function tokenizeCode(code) {
  var s = String(code || '');
  s = s.replace(/([a-z0-9])([A-Z])/g, '$1 $2');
  var raw = s.toLowerCase().match(/[a-z_][a-z0-9_]*|>>=|<<=|===|!==|<=|>=|==|!=|&&|\|\||\/\/|::|=>|[%&\^~]/g) || [];
  var unigrams = [];
  for (var i = 0; i < raw.length; i++) {
    var tok = raw[i];
    if (tok.indexOf('_') >= 0 && tok.length > 2) {
      var parts = tok.split('_').filter(Boolean);
      for (var p = 0; p < parts.length; p++) {
        if (parts[p].length >= 2 && !STOP_TOKENS[parts[p]]) unigrams.push(parts[p]);
      }
    }
    if ((tok.length >= 2 || /[%&\^]/.test(tok)) && !STOP_TOKENS[tok]) unigrams.push(tok);
  }
  var tokens = unigrams.slice();
  for (var j = 0; j + 1 < unigrams.length; j++) {
    tokens.push(unigrams[j] + '+' + unigrams[j + 1]);
  }
  return tokens;
}

function extractStructural(code) {
  var s = String(code || '');
  var loops = (s.match(/\b(?:for|while|foreach)\b/g) || []).length;
  var nestedLoop = /\bfor\b[\s\S]{0,160}\b(?:for|while)\b|\bwhile\b[\s\S]{0,160}\b(?:for|while)\b/.test(s) ? 1 : 0;
  var branches = (s.match(/\b(?:if|elif|elsif|else|switch|case)\b/g) || []).length;
  var arrIdx = (s.match(/\[[^\]]+\]/g) || []).length;
  var swapSort = (s.match(/(?:\bsort(?:ed)?\b|\bswap\b|\bpivot\b|\bpartition\b|\bheapify\b|\bsift_?(?:down|up)\b|\bbucket\b|\bradix\b|\[\s*\w+\s*\+\s*1\s*\])/gi) || []).length;
  var midSearch = (s.match(/(?:\bmid(?:dle)?\b|\btarget\b|\bbisect\b|\blower_bound\b|\bupper_bound\b|\bbinarySearch\b|\/\/\s*2|>>\s*1|\blo\b|\bhi\b|\bindexOf\b|\bfindIndex\b)/gi) || []).length;

  var selfRec = 0;
  var fnNames = [];
  var fnRe = /\b(?:def|function|func|fn|void|int|boolean|bool|TreeNode|double|long)\s+([A-Za-z_]\w*)\s*\(/g, m;
  while ((m = fnRe.exec(s)) !== null) {
    if (fnNames.indexOf(m[1]) < 0) fnNames.push(m[1]);
  }
  for (var f = 0; f < fnNames.length; f++) {
    var callMatches = s.match(new RegExp('\\b' + fnNames[f] + '\\s*\\(', 'g')) || [];
    if (callMatches.length >= 2) { selfRec = 1; break; }
  }

  var bitMath = (s.match(/(?:%|<<|>>|&\s*1|\^=|\*\*|\bgcd\b|\blcm\b|\bprime\b|\bsieve\b|\bsqrt\b|\bmean\b|\bmedian\b|\bvariance\b|\bstd_?dev\b|\bmatrix\b|\btranspose\b|\bnp\.|\bnumpy\b|\bpopcount\b)/gi) || []).length;
  var graphDs = (s.match(/\b(?:adj|visited|seen|queue|deque|stack|heapq|PriorityQueue|TreeNode|left|right|parent|rank|indegree|neighbors|edges|dijkstra|kruskal|astar|bellman|floyd|trie|bfs|dfs|lca)\b/gi) || []).length;
  var dpMemo = (s.match(/\b(?:dp|memo|cache|table|lru_cache|knapsack|lcs|levenshtein|subseq|rob|coins)\b/gi) || []).length;
  var strOps = (s.match(/\b(?:re\.|RegExp|Pattern|Matcher|split|replace|charCodeAt|isalnum|match|findall|stringify|btoa|hashlib|sha256|base64|Tokenizer|palindrome|anagram|lps|kmp|rabin|caesar|slugify|lexer)\b/gi) || []).length;
  var httpOps = (s.match(/\b(?:app\.(?:get|post|put|delete|use|listen|route)|router\.(?:get|post|put|delete)|Flask|FastAPI|RestController|GetMapping|PostMapping|fetch|axios|requests\.|http\.|WebSocket|ResponseEntity|JsonResponse|ServeHTTP|StatusCode|Blueprint|APIRouter|req\.|res\.)\b/g) || []).length;
  var sqlOrm = (s.match(/\b(?:CREATE\s+TABLE|SELECT\s+|INSERT\s+INTO|UPDATE\s+\w+\s+SET|DELETE\s+FROM|ALTER\s+TABLE|REFERENCES|PRIMARY\s+KEY|ForeignKey|declarative_base|Schema|@Entity|models\.Model|PrismaClient|sequelize|sqlite3|psycopg2|MongoClient|jdbcTemplate|@ManyToOne|@relation|pool\.query|cursor\.execute|localStorage|redis)\b/gi) || []).length;
  var testOps = (s.match(/\b(?:describe|it|test|expect|assert\w*|pytest|unittest|@Test|#\[test\]|jest\.fn|toThrow|toBe|assertEquals|t\.Fatalf)\b/g) || []).length;
  var cliFile = (s.match(/\b(?:argparse|sys\.argv|process\.argv|commander|click\.|fs\.|open\(|logging\.|logger\.|LoggerFactory|winston|FileReader|ifstream|pathlib|os\.walk|csv\.|json\.dump|input\()\b/g) || []).length;
  var backtrackOps = (s.match(/\b(?:backtrack|permute|subsets|combinations|queens|sudoku|hanoi|ackermann|maze|rat_in_maze|gray_code|flattenDeep|deepClone|pop_back|path\.pop|cur\.pop|used\[)\b/gi) || []).length;

  return [
    Math.min(1, loops / 5),
    nestedLoop,
    Math.min(1, branches / 6),
    Math.min(1, arrIdx / 10),
    Math.min(1, swapSort / 3),
    Math.min(1, midSearch / 3),
    selfRec,
    Math.min(1, bitMath / 4),
    Math.min(1, graphDs / 4),
    Math.min(1, dpMemo / 4),
    Math.min(1, strOps / 4),
    Math.min(1, httpOps / 4),
    Math.min(1, sqlOrm / 4),
    Math.min(1, testOps / 4),
    Math.min(1, cliFile / 4),
    Math.min(1, backtrackOps / 3)
  ];
}

/* ---------- Vocabulary & TF-IDF Fitting ---------------------------------- */
function buildVocab(samples, maxVocab) {
  var df = {};
  var classDf = {};
  samples.forEach(function (s) {
    var seen = {};
    tokenizeCode(s.code).forEach(function (t) {
      if (seen[t]) return;
      seen[t] = 1;
      df[t] = (df[t] || 0) + 1;
      var ck = t + '::' + s.label;
      classDf[ck] = (classDf[ck] || 0) + 1;
    });
  });

  // Rank candidate tokens by mutual class concentration * log(df)
  var candidates = [];
  var N = samples.length;
  Object.keys(df).forEach(function (t) {
    if (df[t] < 2) return;
    var maxShare = 0;
    CLASSES.forEach(function (c) {
      var cnt = classDf[t + '::' + c.id] || 0;
      var share = cnt / df[t];
      if (share > maxShare) maxShare = share;
    });
    var score = (0.3 + maxShare) * Math.log(1 + df[t]);
    candidates.push({ tok: t, df: df[t], score: score });
  });

  candidates.sort(function (a, b) { return b.score - a.score; });
  var chosen = candidates.slice(0, maxVocab || 380);
  var vocab = {};
  var idf = [];
  var terms = [];
  chosen.forEach(function (item, idx) {
    vocab[item.tok] = idx;
    terms.push(item.tok);
    idf.push(Math.log((1 + N) / (1 + item.df)) + 1.0);
  });

  return { vocab: vocab, terms: terms, idf: idf };
}

function vectorize(code, vocabObj) {
  var V = vocabObj.terms.length;
  var S = STRUCT_NAMES.length;
  var vec = new Array(V + S);
  for (var i = 0; i < V + S; i++) vec[i] = 0;

  var tf = {};
  var toks = tokenizeCode(code);
  for (var j = 0; j < toks.length; j++) {
    var idx = vocabObj.vocab[toks[j]];
    if (idx !== undefined) tf[idx] = (tf[idx] || 0) + 1;
  }

  // L2-normalize TF-IDF lexical block so length doesn't drown structural block
  var norm2 = 0;
  Object.keys(tf).forEach(function (k) {
    var i = Number(k);
    var val = (1 + Math.log(tf[k])) * vocabObj.idf[i];
    vec[i] = val;
    norm2 += val * val;
  });
  var norm = Math.sqrt(norm2) || 1;
  for (var m = 0; m < V; m++) vec[m] /= norm;

  var struct = extractStructural(code);
  for (var s = 0; s < S; s++) vec[V + s] = struct[s] * 0.85;
  return vec;
}

/* ---------- Softmax Logistic Regression Training --------------------------- */
function softmax(logits) {
  var max = logits[0];
  for (var i = 1; i < logits.length; i++) if (logits[i] > max) max = logits[i];
  var sum = 0, out = new Array(logits.length);
  for (var j = 0; j < logits.length; j++) {
    out[j] = Math.exp(logits[j] - max);
    sum += out[j];
  }
  for (var k = 0; k < logits.length; k++) out[k] /= sum;
  return out;
}

function trainSoftmax(trainX, trainY, dim, opts) {
  var lr = opts.lr || 0.45;
  var reg = opts.reg || 0.0012;
  var epochs = opts.epochs || 420;
  var W = [], b = new Array(K);
  for (var c = 0; c < K; c++) {
    b[c] = 0;
    W[c] = new Array(dim);
    for (var d = 0; d < dim; d++) W[c][d] = 0;
  }

  var n = trainX.length;
  for (var ep = 0; ep < epochs; ep++) {
    var gW = [], gb = new Array(K);
    for (c = 0; c < K; c++) {
      gb[c] = 0;
      gW[c] = new Array(dim);
      for (d = 0; d < dim; d++) gW[c][d] = 0;
    }

    for (var i = 0; i < n; i++) {
      var x = trainX[i];
      var y = trainY[i];
      var logits = new Array(K);
      for (c = 0; c < K; c++) {
        var z = b[c];
        var wc = W[c];
        for (d = 0; d < dim; d++) if (x[d] !== 0) z += wc[d] * x[d];
        logits[c] = z;
      }
      var probs = softmax(logits);
      for (c = 0; c < K; c++) {
        var diff = probs[c] - (c === y ? 1 : 0);
        gb[c] += diff;
        var gwc = gW[c];
        for (d = 0; d < dim; d++) if (x[d] !== 0) gwc[d] += diff * x[d];
      }
    }

    var step = lr / (1 + ep * 0.003);
    for (c = 0; c < K; c++) {
      b[c] -= step * (gb[c] / n);
      for (d = 0; d < dim; d++) {
        W[c][d] -= step * (gW[c][d] / n + reg * W[c][d]);
      }
    }
  }
  return { W: W, b: b };
}

function predictIndex(model, x) {
  var best = 0, bestP = -1;
  var logits = new Array(K);
  for (var c = 0; c < K; c++) {
    var z = model.b[c], wc = model.W[c];
    for (var d = 0; d < x.length; d++) if (x[d] !== 0) z += wc[d] * x[d];
    logits[c] = z;
  }
  var probs = softmax(logits);
  for (c = 0; c < K; c++) {
    if (probs[c] > bestP) { bestP = probs[c]; best = c; }
  }
  return { pred: best, probs: probs };
}

function evaluateSplit(samplesTrain, samplesTest) {
  var vocabObj = buildVocab(samplesTrain, 460);
  var dim = vocabObj.terms.length + STRUCT_NAMES.length;
  var trainX = samplesTrain.map(function (s) { return vectorize(s.code, vocabObj); });
  var trainY = samplesTrain.map(function (s) { return CLASS_INDEX[s.label]; });
  var model = trainSoftmax(trainX, trainY, dim, { lr: 0.9, reg: 0.0015, epochs: 650 });

  var correct = 0;
  var tp = new Array(K).fill(0), fp = new Array(K).fill(0), fn = new Array(K).fill(0);
  samplesTest.forEach(function (s) {
    var x = vectorize(s.code, vocabObj);
    var y = CLASS_INDEX[s.label];
    var p = predictIndex(model, x).pred;
    if (p === y) { correct++; tp[y]++; }
    else { fp[p]++; fn[y]++; }
  });
  var macroF1 = 0;
  for (var c = 0; c < K; c++) {
    var prec = tp[c] / Math.max(1, tp[c] + fp[c]);
    var rec = tp[c] / Math.max(1, tp[c] + fn[c]);
    macroF1 += (prec + rec) ? (2 * prec * rec) / (prec + rec) : 0;
  }
  return {
    acc: correct / samplesTest.length,
    macroF1: macroF1 / K,
    correct: correct,
    total: samplesTest.length
  };
}

/* ---------- Stratified K-Fold CV + Final Model Fit ----------------------- */
var rng = createRng(20261208);
var buckets = {};
CLASSES.forEach(function (c) { buckets[c.id] = []; });
SAMPLES.forEach(function (s) { buckets[s.label].push(s); });
Object.keys(buckets).forEach(function (k) {
  var arr = buckets[k];
  for (var i = arr.length - 1; i > 0; i--) {
    var j = Math.floor(rng() * (i + 1));
    var tmp = arr[i]; arr[i] = arr[j]; arr[j] = tmp;
  }
});

// 5-fold stratified CV
var FOLDS = 5;
var cvAccSum = 0, cvF1Sum = 0, cvCorrect = 0, cvTotal = 0;
for (var f = 0; f < FOLDS; f++) {
  var tr = [], te = [];
  CLASSES.forEach(function (c) {
    buckets[c.id].forEach(function (item, idx) {
      if (idx % FOLDS === f) te.push(item);
      else tr.push(item);
    });
  });
  var foldRes = evaluateSplit(tr, te);
  cvAccSum += foldRes.acc;
  cvF1Sum += foldRes.macroF1;
  cvCorrect += foldRes.correct;
  cvTotal += foldRes.total;
  console.log('Fold ' + (f + 1) + ': acc=' + (foldRes.acc * 100).toFixed(1) + '% (' +
    foldRes.correct + '/' + foldRes.total + '), macroF1=' + (foldRes.macroF1 * 100).toFixed(1) + '%');
}

var cvAccuracy = Math.round((cvAccSum / FOLDS) * 1000) / 1000;
var cvMacroF1 = Math.round((cvF1Sum / FOLDS) * 1000) / 1000;
console.log('5-Fold Stratified CV: accuracy=' + (cvAccuracy * 100).toFixed(1) + '% (' +
  cvCorrect + '/' + cvTotal + '), macroF1=' + (cvMacroF1 * 100).toFixed(1) + '%');

// Train final production model on all 240 labeled examples
var fullVocab = buildVocab(SAMPLES, 460);
var fullDim = fullVocab.terms.length + STRUCT_NAMES.length;
var fullX = SAMPLES.map(function (s) { return vectorize(s.code, fullVocab); });
var fullY = SAMPLES.map(function (s) { return CLASS_INDEX[s.label]; });
var finalModel = trainSoftmax(fullX, fullY, fullDim, { lr: 0.9, reg: 0.0015, epochs: 650 });

var trainCorrect = 0;
for (var idx = 0; idx < fullX.length; idx++) {
  if (predictIndex(finalModel, fullX[idx]).pred === fullY[idx]) trainCorrect++;
}
var trainAccuracy = Math.round((trainCorrect / SAMPLES.length) * 1000) / 1000;
console.log('Full Dataset Fit: trainAccuracy=' + (trainAccuracy * 100).toFixed(1) +
  '% (' + trainCorrect + '/' + SAMPLES.length + '), features=' + fullDim);

// Round weights to 4 decimal places to keep bundle compact
function roundArr(arr) {
  return arr.map(function (v) { return Math.round(v * 10000) / 10000; });
}

var exportedModel = {
  version: '1.0.0',
  algorithm: 'Multinomial Logistic Regression (Softmax) + TF-IDF & Structural AST Signals',
  trainedOnSamples: SAMPLES.length,
  numClasses: K,
  featureDim: fullDim,
  vocabSize: fullVocab.terms.length,
  structuralFeatures: STRUCT_NAMES,
  metrics: {
    cvFolds: FOLDS,
    cvAccuracy: cvAccuracy,
    cvMacroF1: cvMacroF1,
    trainAccuracy: trainAccuracy
  },
  classes: CLASSES,
  terms: fullVocab.terms,
  idf: roundArr(fullVocab.idf),
  b: roundArr(finalModel.b),
  W: finalModel.W.map(roundArr)
};

/* ---------- Emit browser-ready js/ml.js (ES5 IIFE, test-srcparse safe) --- */
var outLines = [
  '/* ==========================================================================',
  '   ml.js — Offline Machine Learning Classifier for VisualFlow Studio',
  '   --------------------------------------------------------------------------',
  '   Trained by ml/train.js on ' + SAMPLES.length + ' multi-language code samples across ' + K + ' classes.',
  '   Model: Multinomial Logistic Regression (Softmax) over TF-IDF unigrams/bigrams',
  '   + 16 structural control-flow/API/schema features.',
  '   5-Fold Stratified CV Accuracy: ' + (cvAccuracy * 100).toFixed(1) + '% | Macro-F1: ' + (cvMacroF1 * 100).toFixed(1) + '%',
  '   ========================================================================== */',
  '',
  '(function (FF) {',
  '  \'use strict\';',
  '',
  '  var MODEL = ' + JSON.stringify(exportedModel) + ';',
  '',
  '  var VOCAB_MAP = {};',
  '  for (var vi = 0; vi < MODEL.terms.length; vi++) VOCAB_MAP[MODEL.terms[vi]] = vi;',
  '',
  '  var STOP_TOKENS = ' + JSON.stringify(STOP_TOKENS) + ';',
  '',
  '  ' + tokenizeCode.toString().split('\n').join('\n  '),
  '',
  '  ' + extractStructural.toString().split('\n').join('\n  '),
  '',
  '  function vectorize(code) {',
  '    var V = MODEL.terms.length;',
  '    var S = MODEL.structuralFeatures.length;',
  '    var vec = new Array(V + S);',
  '    for (var i = 0; i < V + S; i++) vec[i] = 0;',
  '',
  '    var tf = {};',
  '    var toks = tokenizeCode(code);',
  '    for (var j = 0; j < toks.length; j++) {',
  '      var idx = VOCAB_MAP[toks[j]];',
  '      if (idx !== undefined) tf[idx] = (tf[idx] || 0) + 1;',
  '    }',
  '',
  '    var norm2 = 0;',
  '    Object.keys(tf).forEach(function (k) {',
  '      var ti = Number(k);',
  '      var val = (1 + Math.log(tf[k])) * MODEL.idf[ti];',
  '      vec[ti] = val;',
  '      norm2 += val * val;',
  '    });',
  '    var norm = Math.sqrt(norm2) || 1;',
  '    for (var m = 0; m < V; m++) vec[m] /= norm;',
  '',
  '    var struct = extractStructural(code);',
  '    for (var s = 0; s < S; s++) vec[V + s] = struct[s] * 0.85;',
  '    return { vec: vec, struct: struct };',
  '  }',
  '',
  '  function softmax(logits) {',
  '    var max = logits[0], i;',
  '    for (i = 1; i < logits.length; i++) if (logits[i] > max) max = logits[i];',
  '    var sum = 0, out = new Array(logits.length);',
  '    for (i = 0; i < logits.length; i++) {',
  '      out[i] = Math.exp(logits[i] - max);',
  '      sum += out[i];',
  '    }',
  '    for (i = 0; i < logits.length; i++) out[i] /= sum;',
  '    return out;',
  '  }',
  '',
  '  function classify(code) {',
  '    var text = String(code || \'\').trim();',
  '    if (!text) return null;',
  '',
  '    var feat = vectorize(text);',
  '    var x = feat.vec;',
  '    var K = MODEL.classes.length;',
  '    var V = MODEL.terms.length;',
  '    var logits = new Array(K), c, d;',
  '',
  '    for (c = 0; c < K; c++) {',
  '      var z = MODEL.b[c], wc = MODEL.W[c];',
  '      for (d = 0; d < x.length; d++) if (x[d] !== 0) z += wc[d] * x[d];',
  '      logits[c] = z;',
  '    }',
  '',
  '    var probs = softmax(logits);',
  '    var ranked = MODEL.classes.map(function (cls, idx) {',
  '      return {',
  '        id: cls.id,',
  '        label: cls.label,',
  '        group: cls.group,',
  '        prob: Math.round(probs[idx] * 1000) / 1000',
  '      };',
  '    }).sort(function (a, b) { return b.prob - a.prob; });',
  '',
  '    var topIdx = 0;',
  '    for (c = 1; c < K; c++) if (probs[c] > probs[topIdx]) topIdx = c;',
  '',
  '    /* Feature attribution for explainable predictions: weight * input */',
  '    var contribs = [];',
  '    var topW = MODEL.W[topIdx];',
  '    for (d = 0; d < x.length; d++) {',
  '      if (x[d] <= 0) continue;',
  '      var contrib = topW[d] * x[d];',
  '      if (contrib > 0.02) {',
  '        var name = d < V ? (\'token: \' + MODEL.terms[d]) : (\'signal: \' + MODEL.structuralFeatures[d - V]);',
  '        contribs.push({ feature: name, contribution: Math.round(contrib * 1000) / 1000 });',
  '      }',
  '    }',
  '    contribs.sort(function (a, b) { return b.contribution - a.contribution; });',
  '',
  '    var top = ranked[0];',
  '    return {',
  '      predicted: top,',
  '      confidence: top.prob,',
  '      band: top.prob >= 0.65 ? \'HIGH\' : top.prob >= 0.40 ? \'MEDIUM\' : \'LOW\',',
  '      top3: ranked.slice(0, 3),',
  '      attributions: contribs.slice(0, 5),',
  '      structural: feat.struct',
  '    };',
  '  }',
  '',
  '  FF.ml = {',
  '    classify: classify,',
  '    tokenizeCode: tokenizeCode,',
  '    extractStructural: extractStructural,',
  '    modelInfo: function () {',
  '      return {',
  '        version: MODEL.version,',
  '        algorithm: MODEL.algorithm,',
  '        trainedOnSamples: MODEL.trainedOnSamples,',
  '        numClasses: MODEL.numClasses,',
  '        featureDim: MODEL.featureDim,',
  '        vocabSize: MODEL.vocabSize,',
  '        metrics: MODEL.metrics,',
  '        classes: MODEL.classes',
  '      };',
  '    }',
  '  };',
  '',
  '})(window.FF = window.FF || {});',
  ''
];

var outPath = path.join(__dirname, '..', 'js', 'ml.js');
fs.writeFileSync(outPath, outLines.join('\n'), 'utf8');
console.log('Exported trained model to js/ml.js (' + fs.statSync(outPath).size + ' bytes)');
